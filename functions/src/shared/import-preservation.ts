import { z } from 'zod';
import * as admin from 'firebase-admin';
import { ActivityTypes, ServiceNames, type EventInterface } from '@sports-alliance/sports-lib';
import { getActivityCreatorNameCarryover } from '../../../shared/activity-creator-name';
import { preserveEventTagsOnRewrite } from '../../../shared/event-tags';
import { sanitizeActivityFirestoreWritePayload, sanitizeEventFirestoreWritePayload } from '../../../shared/firestore-write-sanitizer';
import { getActivitySourceWindow, resolveActivityIdentityAssignments, type ActivityIdentityLike } from './activity-identity-matcher';
import { readActivitySourceIdentity } from '../../../shared/activity-source-identity';
import { prepareActivitySourceBindings, savedActivityIdentity, type SavedActivitySource, type ActivityBindingPlan } from './activity-source-binding';
import { ActivityIdentityConflictError, isActivityIdentityConflict, POSSIBLE_DUPLICATE_SUMMARY } from './activity-identity-conflict';
import { readProviderSummaryStart, type ProviderWorkoutConflictSource } from './provider-summary-conflict';
import { compareRecordingFITs, isSameProviderRecording, providerRecordingService, readPinnedRecordingFIT } from './provider-recording-identity';
import { retainedSourceReferences, retainedSourceRevision } from './retained-activity-source';
import { EVENT_DUPLICATE_THRESHOLD_MS } from './id-generator';
import { isPrivateWorkout, privateWorkoutPrefix } from '../../../shared/private-workout';
import { AmbiguousProviderRecordingError, IndependentProviderRecordingError, isExactRecordingCopy, isCrossProviderRunCopy, isGarminActivityCopy, ProviderImportDuplicateError, ProviderImportInProgressError } from './provider-import-duplicate';
import { getContentAddressedOriginalPath } from './storage-file-save';
import { InvalidGoogleRecording, parseGoogleRecording } from '../google-health/workout';
import { MAX_ACTIVITY_UPLOAD_BYTES } from './activity-processing-config';
import { prepareTrainingLoadMetadata } from '../training-load/training-load-metadata';
import { EventWriteSkippedForDeletedEventError, type PreparedTrainingLoadWrite } from '../training-load/training-load-source-write';
import type { TrainingLoadMetadata } from '../../../shared/training-load-policy';
import { ACTIVITY_ELEVATION_METRICS, activityElevationMetric, applyActivityAscentCorrection, applyCorrectedEventAscent, isTerrainAscentActivity, readAscentCorrection,
  type AscentCorrectedActivity } from '../../../shared/activity-ascent';

const sampleCounts = z.record(z.string(), z.int().nonnegative());
const missingStorageObject = z.object({ code: z.literal(404) });

async function isRetainedGoogleCopy(prefix: string, original: ReturnType<typeof retainedSourceReferences>[number],
  saved: ActivityIdentityLike, incoming: ActivityIdentityLike): Promise<boolean> {
  if (!/^sources\/[0-9a-f]{64}\/original\.tcx$/.test(original.path.slice(prefix.length))
    || original.generation !== undefined && !/^\d+$/.test(original.generation)) return false;

  const bucket = admin.storage().bucket();

  if (original.bucket && original.bucket !== bucket.name) return false;

  // Staged Google imports have no generation. Verify their bytes against the retained path.
  const chunks: Buffer[] = [];
  let size = 0;

  try {
    const file = bucket.file(original.path, original.generation ? { generation: original.generation } : undefined);

    for await (const chunk of file.createReadStream({ start: 0, end: MAX_ACTIVITY_UPLOAD_BYTES })) {
      size += chunk.length;

      if (size > MAX_ACTIVITY_UPLOAD_BYTES) return false;

      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (missingStorageObject.safeParse(error).success) return false;

    throw new Error('Could not read the retained Google TCX for copy verification.');
  }

  const bytes = Buffer.concat(chunks);

  if (!bytes.length || getContentAddressedOriginalPath(prefix + 'original.tcx', bytes) !== original.path) return false;

  try {
    const recording = await parseGoogleRecording(bytes, original.googleHealthExerciseType);

    // A summary alone cannot establish that a later detailed FIT is already retained.
    if (!recording || !Object.keys(recording.samples).length || !recording.originalTcxSport || recording.originalTcxSport === ActivityTypes.unknown
      || recording.originalTcxSport !== incoming.type
      || recording.event.getActivities().length !== 1) return false;

    const [retained] = recording.event.getActivities();

    const retainedIdentity = {
      type: retained.type, startDate: retained.startDate, endDate: retained.endDate,
      getStat: (type: string) => retained.getStat(type) ?? null,
    };

    return isExactRecordingCopy(saved, retainedIdentity) && isExactRecordingCopy(saved, incoming, retained.type);
  } catch (error) {
    if (error instanceof InvalidGoogleRecording) return false;

    throw error;
  }
}

export const IMPORTED_EVENT_EDIT_FIELDS = ['name', 'description', 'privacy', 'notes', 'rpe', 'feeling'] as const;

/** Apply to the live document inside the existing guarded write transaction. */
export function preserveImportedEventEdits(incoming: admin.firestore.DocumentData, existing: admin.firestore.DocumentData | null): admin.firestore.DocumentData {
  const result = preserveEventTagsOnRewrite(incoming, existing);

  for (const field of IMPORTED_EVENT_EDIT_FIELDS) {
    if (existing && Object.prototype.hasOwnProperty.call(existing, field)) result[field] = existing[field];
  }

  if (isPrivateWorkout(incoming) || (existing && isPrivateWorkout(existing))) {
    result.privateWorkout = true;
    result.privacy = 'private';
  }

  if (existing && (incoming.stats || existing.stats)) {
    const stats = { ...incoming.stats };

    for (const type of ['Feeling', 'Rated Perceived Exertion']) {
      if (Object.prototype.hasOwnProperty.call(existing.stats ?? {}, type)) stats[type] = existing.stats[type];
      else delete stats[type]; // A cleared rating must not return from the original file.
    }

    result.stats = stats;
  }

  return sanitizeEventFirestoreWritePayload(result);
}

export function preserveImportedActivityEdits(incoming: admin.firestore.DocumentData, existing: admin.firestore.DocumentData | null): admin.firestore.DocumentData {
  for (const metric of ACTIVITY_ELEVATION_METRICS) {
    const { field } = activityElevationMetric(metric);

    if (readAscentCorrection(existing?.[field]) && !readAscentCorrection(incoming[field]))
      throw new Error(`A saved ${metric} correction was not safely matched. Reload the recording before reimporting.`);

    if (readAscentCorrection(incoming[field]) && !isTerrainAscentActivity(incoming.type)) throw new ActivityIdentityConflictError();
  }

  const name = getActivityCreatorNameCarryover(existing?.creator?.name, incoming.creator?.name);

  return sanitizeActivityFirestoreWritePayload({ ...incoming,
    ...(name ? { creator: { ...incoming.creator, name } } : {}),
    ...(existing?.sourceActivityKey ? { sourceActivityKey: existing.sourceActivityKey } : {}),
  });
}

/** Bind corrections only to strict source identities, never the device-name fallback. */
function prepareAscentCarryover(event: EventInterface,
  documents: Array<Pick<admin.firestore.QueryDocumentSnapshot, 'id' | 'data'>>,
  binding: ActivityBindingPlan, allowSourceWindowMatch = false): () => void {
  const corrected = documents.flatMap((document, index) => ACTIVITY_ELEVATION_METRICS.map(metric => ({
    index, metric, correction: readAscentCorrection(document.data()[activityElevationMetric(metric).field]),
  }))).filter(item => item.correction !== null);

  if (!corrected.length) return () => undefined;
  const activities = event.getActivities();

  const strictAssignments = resolveActivityIdentityAssignments(documents.map(savedActivityIdentity),
    activities as ActivityIdentityLike[], { requireStrictMatch: true, allowSourceWindowMatch }).assignments;

  const assignments = corrected.map(item => {
    const match = [...strictAssignments].find(([, existingIndex]) => existingIndex === item.index);

    // A correction can validate the chosen ID pairing, never choose a different saved leg.
    if (!match || binding.assignments.get(match[0]) !== item.index || !isTerrainAscentActivity(activities[match[0]].type))
      throw new ActivityIdentityConflictError();

    return { parsedIndex: match[0], metric: item.metric, correction: item.correction };
  });

  return () => {
    assignments.forEach(({ parsedIndex, metric, correction }) =>
      applyActivityAscentCorrection(event.getActivities()[parsedIndex] as AscentCorrectedActivity, correction, true, metric));
    applyCorrectedEventAscent(event);
  };
}

function assertLegacyPendingSources(metadata: TrainingLoadMetadata | undefined, documents: SavedActivitySource[]): void {
  if (!metadata?.sourceWritePending) return;

  const frozen = new Map(Object.values(metadata.legs ?? metadata.legacyLegs ?? {})
    .filter(leg => leg.activityId).map(leg => [leg.activityId, leg]));

  for (const document of documents) {
    if (readActivitySourceIdentity(document.data().sourceIdentity, document.id)) continue;
    const leg = frozen.get(document.id);

    if (!leg) {
      if (Object.prototype.hasOwnProperty.call(metadata.controls ?? {}, document.id)) throw new ActivityIdentityConflictError();
      continue;
    }

    // An older interrupted writer could reuse an ID for a different leg. The live document alone cannot certify it.
    const window = getActivitySourceWindow(savedActivityIdentity(document));

    if (!window || window.startMs !== leg.identity?.startMs || window.endMs !== leg.identity?.endMs)
      throw new ActivityIdentityConflictError();
  }
}

/** Read live corrections inside the existing source reservation, including edits made during a long file parse. */
export async function prepareReparsedEventWrite(uid: string, event: EventInterface,
  expectedSourceRevision?: string): Promise<PreparedTrainingLoadWrite> {
  let prepared = false;
  let apply: () => void = () => undefined;
  let verifiedActivityIds: ReadonlySet<string> = new Set();

  const finish = await prepareTrainingLoadMetadata(uid, event, async (db, transaction) => {
    if (prepared) return verifiedActivityIds;
    const parentRef = db.doc(`users/${uid}/events/${event.getID()}`);
    const [parent, metadataDoc] = await transaction.getAll(parentRef, parentRef.collection('metaData').doc('trainingLoad'));

    if (!parent.exists) throw new EventWriteSkippedForDeletedEventError(uid, event.getID()!);

    if (expectedSourceRevision !== undefined && expectedSourceRevision !== retainedSourceRevision(parent.data() ?? {}))
      throw new Error('Recording source changed while reparsing; retry from the current original files.');
    const metadata = metadataDoc.data() as TrainingLoadMetadata | undefined;
    const recovering = metadata?.sourceWritePending || parent.data()?.benchmarkSourceWritePending;

    const activeIds = recovering ? [...new Set(Object.values(metadata?.legs ?? metadata?.legacyLegs ?? {})
      .flatMap(leg => leg.activityId ? [leg.activityId] : []))] : [];

    if (activeIds.length > 100) throw new Error('Elevation correction matching supports at most 100 activities.');
    let sourceDocs: SavedActivitySource[];

    if (activeIds.length) {
      // An interrupted reparse can leave both old and new IDs. The server-owned leg snapshot
      // identifies the active source; partial copies must not make its correction ambiguous.
      const children = await transaction.getAll(...activeIds.map(id => db.doc(`users/${uid}/activities/${id}`)));
      sourceDocs = children.map(child => {
        const data = child.data();

        if (!data || data.eventID !== event.getID())
          throw new ActivityIdentityConflictError();

        return { id: child.id, data: () => data };
      });
    } else {
      const children = await transaction.get(db.collection(`users/${uid}/activities`)
        .where('eventID', '==', event.getID()).limit(101));

      if (children.size > 100) throw new Error('Elevation correction matching supports at most 100 activities.');
      sourceDocs = children.docs;
    }

    assertLegacyPendingSources(metadata, sourceDocs);

    const plan = prepareActivitySourceBindings(event, sourceDocs, {
      allowSourceWindowMatch: true, allowNewActivities: true, allowRemovedActivities: true,
    });

    const corrected = prepareAscentCarryover(event, sourceDocs, plan, true);
    verifiedActivityIds = plan.verifiedActivityIds;
    apply = () => { plan.apply(); corrected(); };

    return verifiedActivityIds;
  });

  prepared = true;
  apply();

  return finish;
}

/** Validate identities in the reservation transaction, before it can mark saved load pending. */
export async function prepareImportedEventWrite(
  uid: string, event: EventInterface,
  authorize?: (db: admin.firestore.Firestore, transaction: admin.firestore.Transaction) => Promise<void>,
  providerMetadata?: Record<string, unknown>,
  conflictSource?: ProviderWorkoutConflictSource,
  googleExactCopySport?: ActivityTypes,
  lookupCrossProviderCopies = false,
  authorizeIndependence?: (db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => Promise<void>,
  independentProof?: IndependentProviderRecordingError,
  retainedDuplicateEventID?: string,
): Promise<PreparedTrainingLoadWrite> {
  let prepared = false;
  let applyIdentities: () => void = () => undefined;
  let verifiedActivityIds: ReadonlySet<string> = new Set();

  const finish = await prepareTrainingLoadMetadata(uid, event, async (db, transaction) => {
    await authorize?.(db, transaction);

    if (!prepared) {
      // An existing settlement may only be re-verified against its recorded target.
      const alternate = retainedDuplicateEventID !== event.getID() ? retainedDuplicateEventID : undefined;

      const result = await prepareImportedActivityIdentities(uid, event, db, transaction, providerMetadata, conflictSource,
        googleExactCopySport, lookupCrossProviderCopies, authorizeIndependence, independentProof, alternate, retainedDuplicateEventID);

      if (!result) throw new ActivityIdentityConflictError();

      // Replaying an acknowledged alias may prove another skip, but cannot create or
      // rewrite a recording just because its retained source no longer matches the bucket lookup.
      if (retainedDuplicateEventID) throw new ProviderImportInProgressError();

      applyIdentities = result.apply;
      verifiedActivityIds = result.verifiedActivityIds;
    }

    return verifiedActivityIds;
  });

  prepared = true;
  // Firestore can retry preparation. Only the committed attempt may change the parsed IDs/keys.
  applyIdentities();

  return finish;
}

/** Reuse persisted IDs, rather than adding legacy index IDs beside a prior reparse's source IDs. */
async function prepareImportedActivityIdentities(
  uid: string, event: EventInterface, db: admin.firestore.Firestore, transaction: admin.firestore.Transaction,
  providerMetadata: Record<string, unknown> | undefined,
  conflictSource: ProviderWorkoutConflictSource | undefined,
  googleExactCopySport: ActivityTypes | undefined,
  lookupCrossProviderCopies: boolean,
  authorizeIndependence?: (db: admin.firestore.Firestore, tx: admin.firestore.Transaction) => Promise<void>,
  independentProof?: IndependentProviderRecordingError,
  alternateEventId?: string,
  retainedDuplicateEventID?: string,
): Promise<ReturnType<typeof prepareActivitySourceBindings> | null> {
  const eventId = alternateEventId ?? event.getID();

  if (!eventId) throw new Error('Import requires an event identity.');
  const parent = await transaction.get(db.doc(`users/${uid}/events/${eventId}`));

  if (retainedDuplicateEventID) {
    const retainedStart = z.number().safeParse(parent.data()?.startDate).data;

    if (!parent.exists || eventId !== retainedDuplicateEventID || retainedStart === undefined
      || Math.floor(retainedStart / EVENT_DUPLICATE_THRESHOLD_MS) !== Math.floor(+event.startDate / EVENT_DUPLICATE_THRESHOLD_MS))
      throw new ProviderImportInProgressError();
  }

  const metadata = await transaction.get(db.doc(`users/${uid}/events/${eventId}/metaData/trainingLoad`));

  const snapshot = await transaction.get(db.collection(`users/${uid}/activities`).where('eventID', '==', eventId)
    .select('startDate', 'endDate', 'type', 'sourceActivityKey', 'sourceIdentity', 'stats.Duration', 'stats.Distance', 'ascentCorrection', 'descentCorrection').limit(101));

  if (snapshot.size > 100) throw new Error('Import supports at most 100 stored activities per event.');
  const documents = snapshot.docs;
  assertLegacyPendingSources(metadata.data() as TrainingLoadMetadata | undefined, documents);
  const firstImport = !parent.exists || metadata.data()?.sourceFirstImport === true;
  const service = providerMetadata && providerRecordingService(providerMetadata);

  // Private provenance commits with the parent, even if a sibling activity write was interrupted.
  const provider = service && (documents.length || (service === ServiceNames.GoogleHealthAPI && parent.exists))
    ? await transaction.get(db.doc(`users/${uid}/events/${eventId}/metaData/${service}`)) : null;

  const verifiedProvider = !!providerMetadata && isSameProviderRecording(provider?.data(), providerMetadata);
  const originals = retainedSourceReferences(parent.data() ?? {});
  const original = originals.length === 1 ? originals[0] : null;

  const canCheckCopy = !firstImport && !metadata.data()?.sourceWritePending && !parent.data()?.benchmarkSourceWritePending
    && !provider?.exists && documents.length === 1 && event.getActivities().length === 1
    && typeof original?.path === 'string' && original.path.startsWith(`users/${uid}/events/${eventId}/`)
    && /\.fit$/i.test(original.path);

  // Reuse any provenance read made by the older exact-copy rule.
  const provenance = new Map<string, admin.firestore.DocumentSnapshot>();

  const readProvenance = async (name: string) => {
    if (!provenance.has(name)) provenance.set(name,
      await transaction.get(db.doc(`users/${uid}/events/${eventId}/metaData/${name}`)));

    return provenance.get(name)!;
  };

  const privateSource = isPrivateWorkout(parent.data() ?? {});
  const google = service === ServiceNames.GoogleHealthAPI;

  // Before any exact/approximate copy shortcut or activity binding, verify a possible
  // Garmin/Suunto collision from the pinned original. Known native reimports never enter here.
  const opposite = service === ServiceNames.GarminAPI ? ServiceNames.SuuntoApp
    : service === ServiceNames.SuuntoApp ? ServiceNames.GarminAPI : null;

  if (lookupCrossProviderCopies && opposite && parent.exists && !alternateEventId && !verifiedProvider) {
    if (provider?.exists) throw new ActivityIdentityConflictError();

    if ((metadata.data()?.sourceWritePending || parent.data()?.benchmarkSourceWritePending)
      && (await readProvenance(opposite)).exists) throw new ProviderImportInProgressError();
  }

  let differentProviderRecording = false;

  if (lookupCrossProviderCopies && opposite && parent.exists && !provider?.exists && !privateSource
    && conflictSource?.format === 'fit' && providerMetadata
    && (service !== ServiceNames.GarminAPI || `${providerMetadata.serviceActivityFileType || ''}`.toLowerCase() === 'fit')
    && isSameProviderRecording(providerMetadata, providerMetadata)) {
    const retainedProvider = await readProvenance(opposite);
    const source = retainedProvider.data();
    differentProviderRecording = retainedProvider.exists;

    const verifiedRetainedProvider = isSameProviderRecording(source, { ...source, serviceName: opposite })
      && (opposite !== ServiceNames.GarminAPI || `${source?.serviceActivityFileType || ''}`.toLowerCase() === 'fit');

    const parentVersion = parent.updateTime?.valueOf(), providerVersion = retainedProvider.updateTime?.valueOf();

    if (canCheckCopy && original?.generation && !parent.data()?.isMerge && verifiedRetainedProvider && parentVersion && providerVersion) {
      const savedStart = getActivitySourceWindow(savedActivityIdentity(documents[0]))?.startMs;

      if (savedStart !== undefined) {
        const sameProof = independentProof?.eventID === eventId && independentProof.retainedEventVersion === parentVersion
          && independentProof.retainedProviderVersion === providerVersion && independentProof.retainedService === opposite
          && independentProof.loadVersion === metadata.updateTime?.valueOf();

        const bytes = sameProof ? null : await readPinnedRecordingFIT(`users/${uid}/events/${eventId}/`, original, conflictSource.bytes);

        const evidence = sameProof ? 'independent'
          : bytes && await compareRecordingFITs(bytes, conflictSource.bytes, savedStart, +event.getActivities()[0].startDate);

        if (evidence === 'ambiguous') throw new AmbiguousProviderRecordingError();

        if (evidence === 'independent') {
          const otherProvenance = await Promise.all([ServiceNames.COROSAPI, ServiceNames.WahooAPI, ServiceNames.GoogleHealthAPI].map(readProvenance));

          if (otherProvenance.some(snapshot => snapshot.exists)) throw new AmbiguousProviderRecordingError();

          if (alternateEventId) {
            if (!authorizeIndependence) throw new ActivityIdentityConflictError();
            await authorizeIndependence(db, transaction);

            return null;
          }

          throw new IndependentProviderRecordingError(eventId, parentVersion, opposite, providerVersion, metadata.updateTime?.valueOf());
        }
      }
    }
  }

  if (lookupCrossProviderCopies && !alternateEventId && !parent.exists && service && event.getActivities().length === 1) {
    const floor = Math.floor(+event.startDate / EVENT_DUPLICATE_THRESHOLD_MS) * EVENT_DUPLICATE_THRESHOLD_MS;

    const bucket = await transaction.get(db.collection(`users/${uid}/events`)
      .where('startDate', '>=', floor).where('startDate', '<', floor + EVENT_DUPLICATE_THRESHOLD_MS)
      .select('startDate').limit(4));

    if (bucket.size === 4) throw new ActivityIdentityConflictError();
    const copies: ProviderImportDuplicateError[] = [];

    for (const candidate of bucket.docs) {
      if (candidate.id === eventId) continue;

      try {
        await prepareImportedActivityIdentities(uid, event, db, transaction, providerMetadata, conflictSource,
          googleExactCopySport, true, authorizeIndependence, independentProof, candidate.id);
      } catch (error) {
        if (!(error instanceof ProviderImportDuplicateError)) throw error;
        copies.push(error);
      }
    }

    if (copies.length > 1) throw new ActivityIdentityConflictError();

    if (copies.length) throw copies[0];
  }

  // A candidate at another event ID may only lead to a verified skip or an identity conflict.
  if (alternateEventId) {
    if (parent.exists && (metadata.data()?.sourceWritePending || parent.data()?.benchmarkSourceWritePending)) {
      throw new ProviderImportInProgressError();
    }

    if (!parent.exists || !service || provider?.exists || documents.length !== 1 || event.getActivities().length !== 1) {
      if (differentProviderRecording) throw new ActivityIdentityConflictError();

      return null;
    }

    const saved = savedActivityIdentity(documents[0]);
    // SAFETY: the matcher accepts a missing stat from the Sports Lib activity.
    const incoming = event.getActivities()[0] as ActivityIdentityLike;
    const storedWindow = getActivitySourceWindow(saved), incomingWindow = getActivitySourceWindow(incoming);
    const importedType = readActivitySourceIdentity(saved.sourceIdentity, saved.getID?.())?.importedType ?? saved.type;

    if (!storedWindow || !incomingWindow || storedWindow.startMs !== incomingWindow.startMs || storedWindow.endMs !== incomingWindow.endMs
      || (!privateSource && importedType !== incoming.type && importedType !== googleExactCopySport)) {
      if (differentProviderRecording) throw new ActivityIdentityConflictError();

      return null;
    }

    const otherProviders = [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI, ServiceNames.GoogleHealthAPI]
      .filter(name => name !== service);

    if (!(await Promise.all(otherProviders.map(readProvenance))).some(doc => doc.exists)) return null;
  }

  if (parent.exists && (google || privateSource)) {
    if (google && privateSource && verifiedProvider) {
      // Do not replace a previously richer export after scope changes.
      const incoming = sampleCounts.safeParse(providerMetadata?.samples);
      const saved = sampleCounts.safeParse(provider?.data()?.samples ?? {});

      if (!incoming.success || !saved.success || Object.entries(saved.data).some(([channel, count]) =>
        (incoming.data[channel] ?? 0) < count)) throw new ActivityIdentityConflictError();
    } else {
      const privatePrefix = privateWorkoutPrefix(uid, eventId);
      const legacyOriginalPath = parent.data()?.originalFile?.path;

      const privateOriginal = privateSource && original?.path?.startsWith(privatePrefix) && original.path.endsWith('.tcx')
        && (legacyOriginalPath === undefined || legacyOriginalPath === original.path)
        ? original : null;

      // SAFETY: Sports Lib uses void for a missing stat. The copy matcher treats absent values as inconclusive.
      const candidate = event.getActivities()[0] as ActivityIdentityLike;

      if (google !== privateSource && providerMetadata && isSameProviderRecording(providerMetadata, providerMetadata)
        && !firstImport && !provider?.exists && !metadata.data()?.sourceWritePending && !parent.data()?.benchmarkSourceWritePending
        && !parent.data()?.isMerge && (google ? canCheckCopy : privateOriginal)
        && documents.length === 1 && event.getActivities().length === 1) {
        const saved = savedActivityIdentity(documents[0]);

        const candidates = privateOriginal ? [ServiceNames.GoogleHealthAPI]
          : [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI];

        if (privateOriginal || isExactRecordingCopy(saved, candidate, googleExactCopySport)) {
          const retained = (await Promise.all(candidates.map(async name => ({ name, doc: await readProvenance(name) }))))
            .filter(source => source.doc.exists);

          const source = retained[0];
          const data = source?.doc.data();

          if (retained.length === 1 && isSameProviderRecording(data, { ...data, serviceName: source.name })
            && (source.name !== ServiceNames.GarminAPI || String(data?.serviceActivityFileType).toLowerCase() === 'fit')
            && (!privateOriginal || await isRetainedGoogleCopy(privatePrefix, privateOriginal, saved, candidate))) {
            throw new ProviderImportDuplicateError(eventId, parent.updateTime?.valueOf());
          }
        }
      }

      throw new ActivityIdentityConflictError();
    }
  }

  // SAFETY: the copy matcher handles absent Sports Lib statistics as inconclusive.
  if (lookupCrossProviderCopies && canCheckCopy && service && conflictSource?.format === 'fit' && providerMetadata
    && isSameProviderRecording(providerMetadata, providerMetadata)
    && !parent.data()?.isMerge && isExactRecordingCopy(savedActivityIdentity(documents[0]), event.getActivities()[0] as ActivityIdentityLike)) {
    const otherProviders = [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI, ServiceNames.GoogleHealthAPI]
      .filter(name => name !== service);

    const retained = (await Promise.all(otherProviders.map(async name => ({ name, doc: await readProvenance(name) }))))
      .filter(source => source.doc.exists);

    const source = retained[0], data = source?.doc.data();

    if (retained.length === 1 && source.name !== ServiceNames.GoogleHealthAPI && isSameProviderRecording(data, { ...data, serviceName: source.name })
      && (source.name !== ServiceNames.GarminAPI || String(data?.serviceActivityFileType).toLowerCase() === 'fit')) {
      throw new ProviderImportDuplicateError(eventId, parent.updateTime?.valueOf());
    }
  }

  if (alternateEventId) throw new ActivityIdentityConflictError();

  if (canCheckCopy && service === ServiceNames.SuuntoApp
    && isGarminActivityCopy(savedActivityIdentity(documents[0]), event.getActivities()[0] as ActivityIdentityLike)) {
    // Only likely duplicates incur this one extra, owner-scoped provenance read.
    const garmin = (await readProvenance(ServiceNames.GarminAPI)).data();

    if (`${garmin?.serviceActivityFileType || ''}`.toLowerCase() === 'fit'
      && isSameProviderRecording(garmin, { ...garmin, serviceName: ServiceNames.GarminAPI }))
      throw new ProviderImportDuplicateError(eventId, parent.updateTime?.valueOf());
  }

  let plan: ActivityBindingPlan;

  try {
    if (differentProviderRecording) throw new ActivityIdentityConflictError();
    plan = prepareActivitySourceBindings(event, documents, { allowSourceWindowMatch: verifiedProvider,
      allowNewActivities: firstImport || !documents.length });
  } catch (error) {
    if (!isActivityIdentityConflict(error) || !service || !providerMetadata
      || !isSameProviderRecording(providerMetadata, providerMetadata)) throw error;

    if (canCheckCopy
      && (service !== ServiceNames.GarminAPI || `${providerMetadata.serviceActivityFileType || ''}`.toLowerCase() === 'fit')
      && isCrossProviderRunCopy(savedActivityIdentity(documents[0]), event.getActivities()[0] as ActivityIdentityLike)) {
      const sources = await Promise.all([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI]
        .filter(name => name !== service).map(async name => ({ name, snapshot: await readProvenance(name) })));

      const retained = sources.filter(source => source.snapshot.exists);
      const source = retained.length === 1 ? retained[0] : null;
      const data = source?.snapshot.data();

      if (source && isSameProviderRecording(data, { ...data, serviceName: source.name })
        && (source.name !== ServiceNames.GarminAPI || `${data?.serviceActivityFileType || ''}`.toLowerCase() === 'fit'))
        throw new ProviderImportDuplicateError(eventId, parent.updateTime?.valueOf());
    }

    if (conflictSource && !firstImport && !metadata.data()?.sourceWritePending && !parent.data()?.benchmarkSourceWritePending
      && !parent.data()?.isMerge && typeof original?.path === 'string' && original.path.startsWith(`users/${uid}/events/${eventId}/`)
      && documents.length === 1 && event.getActivities().length === 1) {
      const saved = savedActivityIdentity(documents[0]);

      const start = saved.sourceIdentity === undefined ? getActivitySourceWindow(saved)?.startMs
        : readActivitySourceIdentity(saved.sourceIdentity, documents[0].id)?.startMs;

      if (start !== undefined && start === +event.getActivities()[0].startDate && start === readProviderSummaryStart(conflictSource))
        throw new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY);
    }

    throw error;
  }

  const applyAscent = prepareAscentCarryover(event, documents, plan, verifiedProvider);

  return { ...plan, apply: () => { plan.apply(); applyAscent(); } };
}
