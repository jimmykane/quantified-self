import { isPrivateWorkout } from '../../../shared/private-workout';
import { TrainingLoadSourceWrite } from '../training-load/training-load-source-write';
import { ACTIVITY_ELEVATION_METRICS, activityElevationMetric, applyActivityAscentCorrection, type AscentCorrectedActivity } from '../../../shared/activity-ascent';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import {
  ActivityJSONInterface,
  EventImporterJSON,
  EventJSONInterface,
  EventInterface,
} from '@sports-alliance/sports-lib';

import {
  ALLOWED_CORS_ORIGINS,
  assertEventWriteUserActive,
  enforceAppCheck,
  hasProAccess,
  setEventDocumentIfUserActive,
} from '../utils';
import { EventWriter, FirestoreAdapter, OriginalFile, StorageAdapter } from '../shared/event-writer';
import { getContentAddressedOriginalPath, saveChecksummedStorageFile } from '../shared/storage-file-save';
import { FirestoreEventJSON, OriginalFileMetaData } from '../../../shared/app-event.interface';
import { EVENT_PROCESSING_ENTITY, ProcessingMetaData } from '../shared/processing-metadata.interface';
import { SPORTS_LIB_VERSION } from '../shared/sports-lib-version.node';
import { sportsLibVersionToCode } from '../reparse/sports-lib-reparse.service';
import { USAGE_LIMITS } from '../../../shared/limits';
import {
  sanitizeEventFirestoreWritePayload,
  stripStreamsRecursivelyInPlace,
} from '../../../shared/firestore-write-sanitizer';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { normalizePersistedEventMetricSemantics } from '../../../shared/sports-lib-metric-semantics';
import { ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS } from '../shared/activity-processing-config';
import {
  buildMergeRequestFingerprint,
  claimMergeOperation,
  completeMergeOperation,
  isSafeMergeDocumentId,
  markMergeOperationRetryable,
  MergeEventResponse,
  MergeOperationClaim,
  MergeType,
} from './merge-operation';

import { mergeRecordedEvents } from './merge-recorded-events';
import { prepareMergedTrainingLoad, type MergeTrainingLoadSource } from './merge-training-load';

interface MergeEventRequest {
  eventIds?: unknown;
  mergeType?: unknown;
}

interface MergeEventHandlerRequest {
  auth?: { uid: string } | null;
  app?: { appId: string } | null;
  data?: MergeEventRequest | null;
}

interface SourceFileMeta {
  path: string;
  bucket?: string;
  startDate?: Date;
  originalFilename?: string;
}

interface SourceEventLoadResult {
  event: EventInterface;
  sourceFiles: SourceFileMeta[];
  trainingLoadSource: MergeTrainingLoadSource;
}

type SourceEventDocumentData = FirestoreEventJSON | Record<string, unknown>;

const MAX_SOURCE_EVENTS = 10;
const GENERATED_MERGE_DESCRIPTION_PREFIX = 'a merge of 2 or more activit';
const PRIMARY_BUCKET = 'quantified-self-io';
const DUPLICATE_SOURCE_FILES_MESSAGE = 'Selected events include identical source files. Deselect duplicates and try again.';
const MAX_DECOMPRESSED_HASH_BYTES = 150 * 1024 * 1024;

function toDateOrUndefined(value: unknown): Date | undefined {
  if (!value) {
    return undefined;
  }

  if (value instanceof Date) {
    return value;
  }

  if (typeof (value as { toDate?: unknown }).toDate === 'function') {
    return ((value as { toDate: () => Date }).toDate());
  }

  if (typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return new Date((value as { toMillis: () => number }).toMillis());
  }

  if (typeof value === 'object' && value !== null && 'seconds' in (value as Record<string, unknown>)) {
    const seconds = Number((value as Record<string, unknown>).seconds);
    const nanos = Number((value as Record<string, unknown>).nanoseconds || 0);

    return new Date((seconds * 1000) + Math.floor(nanos / 1000000));
  }

  if (typeof value === 'number' || typeof value === 'string') {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  return undefined;
}

function normalizeEventIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpsError('invalid-argument', 'eventIds must be an array of event IDs.');
  }

  if (value.some(id => typeof id !== 'string')) {
    throw new HttpsError('invalid-argument', 'eventIds must contain only event ID strings.');
  }

  const normalized = (value as string[]).map(id => id.trim());

  if (normalized.some(id => !isSafeMergeDocumentId(id))) {
    throw new HttpsError('invalid-argument', 'eventIds contains an invalid event ID.');
  }

  if (normalized.length < 2) {
    throw new HttpsError('invalid-argument', 'At least 2 event IDs are required to merge.');
  }

  if (normalized.length > MAX_SOURCE_EVENTS) {
    throw new HttpsError('invalid-argument', `You can merge up to ${MAX_SOURCE_EVENTS} events at once.`);
  }

  if (new Set(normalized).size !== normalized.length) {
    throw new HttpsError('invalid-argument', 'eventIds must be unique.');
  }

  return normalized;
}

function normalizeMergeType(value: unknown): MergeType {
  const normalized = `${value || ''}`.trim();

  if (normalized !== 'benchmark' && normalized !== 'multi') {
    throw new HttpsError('invalid-argument', 'mergeType must be either "benchmark" or "multi".');
  }

  return normalized;
}

function normalizeBucketName(bucketName?: string): string | null {
  if (!bucketName) {
    return null;
  }

  const normalized = bucketName.trim();

  return normalized.length > 0 ? normalized : null;
}

function pushBucketCandidate(candidates: string[], bucketName?: string | null): void {
  const normalized = normalizeBucketName(bucketName || undefined);

  if (!normalized) {
    return;
  }

  if (!candidates.includes(normalized)) {
    candidates.push(normalized);
  }
}

function resolveBucketCandidates(metadataBucket?: string): string[] {
  const candidates: string[] = [];
  pushBucketCandidate(candidates, metadataBucket);
  pushBucketCandidate(candidates, PRIMARY_BUCKET);

  try {
    const defaultBucketName = admin.storage().bucket().name;
    pushBucketCandidate(candidates, defaultBucketName);
  } catch (_error) {
    // Ignore and continue with explicit candidates.
  }

  return candidates;
}

function isObjectNotFoundError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;

  if (typeof code === 'number' && code === 404) {
    return true;
  }

  if (typeof code === 'string') {
    const normalizedCode = code.toLowerCase();

    if (
      normalizedCode === '404'
      || normalizedCode === 'not_found'
      || normalizedCode === 'storage/object-not-found'
    ) {
      return true;
    }
  }

  const message = ((error as { message?: unknown })?.message || '').toString().toLowerCase();

  return message.includes('no such object') || message.includes('not found');
}

async function downloadSourceBytesWithBucketFallback(sourceFile: SourceFileMeta): Promise<Buffer> {
  const bucketCandidates = resolveBucketCandidates(sourceFile.bucket);
  let lastNotFoundReason = '';

  for (const bucketName of bucketCandidates) {
    try {
      const [rawBytes] = await admin.storage().bucket(bucketName).file(sourceFile.path).download();

      return rawBytes;
    } catch (error) {
      if (isObjectNotFoundError(error)) {
        lastNotFoundReason = (error as Error)?.message || `${error}`;
        continue;
      }

      throw error;
    }
  }

  throw new Error(
    `No such object in any candidate bucket (${bucketCandidates.join(', ')}) for ${sourceFile.path}. `
    + `Last error: ${lastNotFoundReason || 'No such object'}`,
  );
}

function resolveStoredExtensionFromPath(path: string): string {
  const lower = path.toLowerCase();
  const withoutGz = lower.endsWith('.gz') ? lower.slice(0, -3) : lower;
  const parts = withoutGz.split('.').filter(Boolean);
  const extension = parts.pop();

  if (!extension) {
    throw new Error(`Could not resolve file extension for source file path: ${path}`);
  }

  return lower.endsWith('.gz') ? `${extension}.gz` : extension;
}

function normalizeSourceFilePath(path: string): string {
  return path.trim();
}

function toSourceFileReferenceKey(path: string): string {
  return normalizeSourceFilePath(path);
}

function buildDuplicateSourceFilesMessage(firstPath: string, secondPath: string): string {
  return `${DUPLICATE_SOURCE_FILES_MESSAGE} Conflicting files: ${firstPath} and ${secondPath}.`;
}

function shouldNormalizeGzipForHashing(path: string): boolean {
  return path.toLowerCase().endsWith('.gz');
}

function getNormalizedBytesForDuplicateHashing(path: string, bytes: Buffer): Buffer {
  if (!shouldNormalizeGzipForHashing(path)) {
    return bytes;
  }

  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_DECOMPRESSED_HASH_BYTES });
  } catch (error) {
    logger.warn('[mergeEvents] Failed to normalize gzip payload for duplicate hash; falling back to raw bytes', {
      path,
      error,
    });

    return bytes;
  }
}

function extractSourceFiles(eventDoc: FirestoreEventJSON | Record<string, unknown>): SourceFileMeta[] {
  const eventAny = eventDoc as Record<string, unknown>;
  const eventStartDate = toDateOrUndefined(eventAny.startDate);

  const files: OriginalFileMetaData[] = Array.isArray(eventAny.originalFiles) && eventAny.originalFiles.length > 0
    ? eventAny.originalFiles as OriginalFileMetaData[]
    : eventAny.originalFile
      ? [eventAny.originalFile as OriginalFileMetaData]
      : [];

  return files
    .filter(file => !!file?.path)
    .map(file => ({
      path: file.path,
      bucket: file.bucket,
      startDate: toDateOrUndefined(file.startDate) || eventStartDate,
      originalFilename: file.originalFilename,
    }));
}

function assertNoDuplicateSourceFileReferences(sourceFiles: SourceFileMeta[]): void {
  const seenPathByReferenceKey = new Map<string, string>();

  for (const sourceFile of sourceFiles) {
    const normalizedPath = normalizeSourceFilePath(sourceFile.path);
    const referenceKey = toSourceFileReferenceKey(normalizedPath);
    const existingPath = seenPathByReferenceKey.get(referenceKey);

    if (existingPath) {
      throw new HttpsError(
        'already-exists',
        buildDuplicateSourceFilesMessage(existingPath, sourceFile.path),
      );
    }

    seenPathByReferenceKey.set(referenceKey, sourceFile.path);
  }
}

function sortActivityDocs(
  docs: Array<Pick<admin.firestore.QueryDocumentSnapshot, 'id' | 'data'>>,
): Array<Pick<admin.firestore.QueryDocumentSnapshot, 'id' | 'data'>> {
  return [...docs].sort((a, b) => {
    const aStart = toDateOrUndefined(a.data()?.startDate)?.getTime();
    const bStart = toDateOrUndefined(b.data()?.startDate)?.getTime();
    const aHasStart = typeof aStart === 'number';
    const bHasStart = typeof bStart === 'number';

    if (aHasStart && bHasStart) {
      if (aStart !== bStart) {
        return (aStart as number) - (bStart as number);
      }

      return a.id.localeCompare(b.id);
    }

    if (aHasStart) {
      return -1;
    }

    if (bHasStart) {
      return 1;
    }

    return a.id.localeCompare(b.id);
  });
}

function ensureArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function ensureObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function toActivityJSON(snapshot: Pick<admin.firestore.QueryDocumentSnapshot, 'data'>): ActivityJSONInterface {
  const activityJSON = { ...(snapshot.data() as Record<string, unknown>) };
  // Mandatory shared write policy: sanitize reconstructed activity payloads before parse defaults.
  stripStreamsRecursivelyInPlace(activityJSON);
  delete activityJSON.eventID;
  delete activityJSON.userID;
  delete activityJSON.eventStartDate;

  // Activity docs are persisted without streams; sports-lib JSON import expects these fields.
  activityJSON.stats = ensureObject(activityJSON.stats);
  activityJSON.laps = ensureArray(activityJSON.laps);
  // Merge path is intentionally stream-less; never hydrate streams here.
  activityJSON.streams = [];
  activityJSON.intensityZones = ensureArray(activityJSON.intensityZones);
  activityJSON.events = ensureArray(activityJSON.events);

  return activityJSON as unknown as ActivityJSONInterface;
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }

  return { value: `${error}` };
}

function clearGeneratedMergeDescription(event: EventInterface): void {
  const eventAny = event as { description?: unknown; setDescription?: (description: string) => unknown };
  const description = eventAny.description;

  if (typeof description !== 'string') {
    return;
  }

  const normalized = description.trim().toLowerCase();

  if (!normalized.startsWith(GENERATED_MERGE_DESCRIPTION_PREFIX)) {
    return;
  }

  if (typeof eventAny.setDescription === 'function') {
    eventAny.setDescription('');

    return;
  }

  eventAny.description = '';
}

function getFirestoreAdapter(userID: string, sourceWrite: TrainingLoadSourceWrite,
  rememberTrainingLoadError: (error: unknown) => void): FirestoreAdapter {
  const retainFailure = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) { rememberTrainingLoadError(error); throw error; }
  };

  return {
    prepareTrainingLoad: async event => {
      const finish = await retainFailure(() => sourceWrite.prepareTrainingLoad(event));

      return () => retainFailure(finish);
    },
    setDoc: async (path: string[], data: unknown) => {
      const documentPath = path.join('/');
      await setEventDocumentIfUserActive(
        userID,
        `merge_event_writer:${documentPath}`,
        admin.firestore().doc(documentPath),
        data,
        undefined,
        undefined,
        sourceWrite.assertCurrent,
      );
    },
    createBlob: (data: Uint8Array) => Buffer.from(data),
    generateID: () => admin.firestore().collection('tmp').doc().id,
  };
}

function getStorageAdapter(userID: string): StorageAdapter {
  return {
    uploadFile: async (path: string, data: unknown) => {
      await assertEventWriteUserActive(userID, `merge_event_original_file_upload:${path}`);
      const targetPath = getContentAddressedOriginalPath(path, data as Buffer);
      const file = admin.storage().bucket().file(targetPath);
      await saveChecksummedStorageFile(file, data as Buffer);
      const [metadata] = await file.getMetadata();

      return { path: targetPath, generation: metadata.generation };
    },
    getBucketName: () => admin.storage().bucket().name,
  };
}

async function persistProcessingMetadata(userID: string, eventID: string, sourceWrite: TrainingLoadSourceWrite): Promise<void> {
  const processingPayload: ProcessingMetaData = {
    processingEntity: EVENT_PROCESSING_ENTITY,
    sportsLibVersion: SPORTS_LIB_VERSION,
    sportsLibVersionCode: sportsLibVersionToCode(SPORTS_LIB_VERSION),
    processedAt: FieldValue.serverTimestamp(),
  };

  await setEventDocumentIfUserActive(
    userID,
    'merge_event_processing_metadata',
    admin.firestore().doc(`users/${userID}/events/${eventID}/metaData/processing`),
    processingPayload,
    { merge: true },
    undefined,
    sourceWrite.assertCurrent,
  );
}

async function finalizeMergedEventMetadata(userID: string, eventID: string, mergeType: MergeType, sourceWrite: TrainingLoadSourceWrite): Promise<void> {
  const mergeMetadataPayload = sanitizeEventFirestoreWritePayload({
    isMerge: mergeType === 'benchmark',
    mergeType,
  });

  const results = await Promise.allSettled([
    setEventDocumentIfUserActive(
      userID,
      'merge_event_metadata',
      admin.firestore().doc(`users/${userID}/events/${eventID}`),
      mergeMetadataPayload,
      { merge: true },
      undefined,
      sourceWrite.assertCurrent,
    ),
    persistProcessingMetadata(userID, eventID, sourceWrite),
  ]);

  const failures = results
    .map((result, index) => ({ result, index }))
    .filter((entry): entry is { result: PromiseRejectedResult; index: number } => entry.result.status === 'rejected');

  if (!failures.length) {
    return;
  }

  logger.error('[mergeEvents] Merged event was written but metadata finalization failed; returning failure.', {
    userID,
    eventID,
    mergeType,
    failures: failures.map(({ result, index }) => ({
      write: index === 0 ? 'mergeMetadata' : 'processingMetadata',
      error: serializeError(result.reason),
    })),
  });

  throw new HttpsError('internal', 'Could not merge events.');
}

async function resolveUploadLimitForUser(userID: string): Promise<number | null> {
  if (await hasProAccess(userID)) {
    return null;
  }

  return USAGE_LIMITS.free;
}

async function getEventCountForUser(userID: string): Promise<number> {
  const countSnapshot = await admin.firestore()
    .collection('users')
    .doc(userID)
    .collection('events')
    .count()
    .get();

  return countSnapshot.data().count;
}

async function loadSourceEventDocuments(
  userID: string,
  eventIDs: string[],
): Promise<Map<string, SourceEventDocumentData>> {
  const eventSnapshots = await Promise.all(eventIDs.map(eventID => (
    admin.firestore().doc(`users/${userID}/events/${eventID}`).get()
  )));

  const eventDocuments = new Map<string, SourceEventDocumentData>();

  eventSnapshots.forEach((eventSnapshot, index) => {
    const eventID = eventIDs[index];

    if (!eventSnapshot.exists) {
      throw new HttpsError('not-found', `Event ${eventID} was not found for this user.`);
    }

    eventDocuments.set(eventID, eventSnapshot.data() as SourceEventDocumentData);
  });

  return eventDocuments;
}

async function loadSourceEvent(
  userID: string,
  eventID: string,
  eventData: SourceEventDocumentData,
): Promise<SourceEventLoadResult> {
  const activitiesSnapshot = await admin.firestore()
    .collection(`users/${userID}/activities`)
    .where('eventID', '==', eventID)
    .get();

  const sortedActivityDocs = sortActivityDocs(activitiesSnapshot.docs);

  let event: EventInterface;

  try {
    event = normalizePersistedEventMetricSemantics(
      EventImporterJSON.getEventFromJSON(eventData as unknown as EventJSONInterface)
        .setID(eventID),
    );
  } catch (error) {
    throw new HttpsError('internal', `Could not parse event ${eventID}.`);
  }

  const activities = sortedActivityDocs.map((docSnapshot) => {
    const activity = EventImporterJSON
      .getActivityFromJSON(toActivityJSON(docSnapshot))
      .setID(docSnapshot.id);

    for (const metric of ACTIVITY_ELEVATION_METRICS) {
      const { field } = activityElevationMetric(metric);
      applyActivityAscentCorrection(activity as AscentCorrectedActivity, docSnapshot.data()?.[field], false, metric);
    }

    const creatorName = `${docSnapshot.data()?.creator?.name ?? ''}`.trim();

    if (creatorName && (activity as any).creator) {
      (activity as any).creator.name = creatorName;
    }

    return activity;
  });

  if (typeof (event as { clearActivities?: () => void }).clearActivities === 'function') {
    (event as { clearActivities: () => void }).clearActivities();
  }

  if (typeof (event as { addActivities?: (activities: unknown[]) => void }).addActivities === 'function') {
    (event as { addActivities: (activities: unknown[]) => void }).addActivities(activities);
  } else {
    (event as { activities?: unknown[] }).activities = activities;
  }

  const sourceFiles = extractSourceFiles(eventData);

  if (sourceFiles.length === 0) {
    throw new HttpsError('failed-precondition', `Event ${eventID} has no original source files.`);
  }

  return { event, sourceFiles, trainingLoadSource: { eventId: eventID, parent: eventData as Record<string, unknown>,
    activities: sortedActivityDocs.map(document => ({ id: document.id, data: document.data() })) } };
}

async function downloadOriginalFilesForMerge(sourceFiles: SourceFileMeta[]): Promise<OriginalFile[]> {
  const originalFiles: OriginalFile[] = [];
  const seenHashesByPath = new Map<string, string>();

  for (const sourceFile of sourceFiles) {
    try {
      const bytes = await downloadSourceBytesWithBucketFallback(sourceFile);
      const normalizedBytes = getNormalizedBytesForDuplicateHashing(sourceFile.path, bytes);
      const fileHash = createHash('sha256').update(normalizedBytes).digest('hex');
      const duplicatePath = seenHashesByPath.get(fileHash);

      if (duplicatePath) {
        throw new HttpsError(
          'already-exists',
          buildDuplicateSourceFilesMessage(duplicatePath, sourceFile.path),
        );
      }

      seenHashesByPath.set(fileHash, sourceFile.path);

      originalFiles.push({
        data: bytes,
        extension: resolveStoredExtensionFromPath(sourceFile.path),
        startDate: sourceFile.startDate || new Date(),
        originalFilename: sourceFile.originalFilename,
      });
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error;
      }

      logger.warn('[mergeEvents] Failed to load source file for merge', {
        path: sourceFile.path,
        bucket: sourceFile.bucket,
        error,
      });
      throw new HttpsError('failed-precondition', `Could not access source file: ${sourceFile.path}`);
    }
  }

  return originalFiles;
}

export async function handleMergeEvents(request: MergeEventHandlerRequest): Promise<MergeEventResponse> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'The function must be called while authenticated.');
  }

  enforceAppCheck(request);

  const userID = request.auth.uid;
  const payload = request.data;
  const eventIDs = normalizeEventIds(payload?.eventIds);
  const mergeType = normalizeMergeType(payload?.mergeType);
  const requestFingerprint = buildMergeRequestFingerprint(eventIDs, mergeType);
  let executionClaim: Extract<MergeOperationClaim, { kind: 'execute' }> | null = null;

  const sourceEventPreparation: {
    documents: Map<string, SourceEventDocumentData> | null;
  } = { documents: null };

  try {
    await assertEventWriteUserActive(userID, 'merge_event_start');

    const operationClaim = await claimMergeOperation({
      userID,
      eventIDs,
      mergeType,
      requestFingerprint,
      prepareForExecution: async () => {
        sourceEventPreparation.documents = await loadSourceEventDocuments(userID, eventIDs);
      },
    });

    if (operationClaim.kind === 'completed') {
      return operationClaim.response;
    }

    if (operationClaim.kind === 'in-progress') {
      throw new HttpsError('aborted', 'This merge is already in progress. Retry the same selection shortly.');
    }

    executionClaim = operationClaim;

    const resultEventSnapshot = await admin.firestore()
      .doc(`users/${userID}/events/${executionClaim.resultEventId}`)
      .get();

    const currentCount = await getEventCountForUser(userID);

    const currentCountWithoutClaimedResult = resultEventSnapshot.exists
      ? Math.max(0, currentCount - 1)
      : currentCount;

    const uploadLimit = await resolveUploadLimitForUser(userID);

    if (uploadLimit !== null && currentCountWithoutClaimedResult >= uploadLimit) {
      throw new HttpsError(
        'resource-exhausted',
        `Upload limit reached for your tier. You have ${currentCountWithoutClaimedResult} events. Limit is ${uploadLimit}.`,
      );
    }

    const sourceEventDocuments = sourceEventPreparation.documents;

    if (!sourceEventDocuments) {
      throw new HttpsError('internal', 'Source events were not prepared for merge execution.');
    }

    const sourceLoadResults: SourceEventLoadResult[] = [];

    for (const eventID of eventIDs) {
      const eventData = sourceEventDocuments.get(eventID);

      if (!eventData) {
        throw new HttpsError('internal', `Prepared source event ${eventID} is unavailable.`);
      }

      if (isPrivateWorkout(eventData)) throw new HttpsError('failed-precondition', 'Google Health workouts cannot be merged.');
      sourceLoadResults.push(await loadSourceEvent(userID, eventID, eventData));
    }

    const sourceEvents = sourceLoadResults.map(result => result.event);
    const sourceFiles = sourceLoadResults.flatMap(result => result.sourceFiles);
    assertNoDuplicateSourceFileReferences(sourceFiles);
    const originalFiles = await downloadOriginalFilesForMerge(sourceFiles);

    const mergedEventID = executionClaim.resultEventId;
    const mergedEvent = mergeRecordedEvents(sourceEvents, mergedEventID);
    mergedEvent.setID(mergedEventID);
    (mergedEvent as { isMerge?: boolean; mergeType?: MergeType }).isMerge = mergeType === 'benchmark';
    (mergedEvent as { isMerge?: boolean; mergeType?: MergeType }).mergeType = mergeType;
    clearGeneratedMergeDescription(mergedEvent);

    let trainingLoadError: unknown;

    const sourceWrite = new TrainingLoadSourceWrite(userID, event =>
      prepareMergedTrainingLoad(userID, event, sourceLoadResults.map(result => result.trainingLoadSource)));

    const writer = new EventWriter(getFirestoreAdapter(userID, sourceWrite,
      error => { trainingLoadError = error; }), getStorageAdapter(userID));

    try {
      await writer.writeAllEventData(userID, mergedEvent as any, originalFiles);
    } catch (error) {
      // EventWriter wraps ordinary failures. Keep this merge's actionable source/review error without
      // changing other writers or exposing storage/internal errors as callable preconditions.
      throw trainingLoadError instanceof HttpsError ? trainingLoadError : error;
    }

    await finalizeMergedEventMetadata(userID, mergedEventID, mergeType, sourceWrite);

    const response: MergeEventResponse = {
      eventId: mergedEventID,
      mergeType,
      sourceEventsCount: eventIDs.length,
      sourceFilesCount: originalFiles.length,
      activitiesCount: mergedEvent.getActivities().length,
      uploadLimit,
      uploadCountAfterWrite: currentCountWithoutClaimedResult + 1,
    };

    return await completeMergeOperation({
      userID,
      claim: executionClaim,
      response,
    });
  } catch (error) {
    if (executionClaim) {
      try {
        await markMergeOperationRetryable({
          userID,
          claim: executionClaim,
          mergeType,
          sourceEventsCount: eventIDs.length,
          error,
        });
      } catch (operationError) {
        logger.error('[mergeEvents] Failed to mark merge operation retryable', {
          userID,
          requestFingerprint,
          error: serializeError(operationError),
        });
      }
    }

    if (error instanceof HttpsError) {
      throw error;
    }

    logger.error('[mergeEvents] Failed to merge events', {
      userID,
      requestFingerprint,
      sourceEventsCount: eventIDs.length,
      mergeType,
      error: serializeError(error),
    });
    throw new HttpsError('internal', 'Could not merge events.');
  }
}

export const mergeEvents = onCall({
  region: FUNCTIONS_MANIFEST.mergeEvents.region,
  ...ACTIVITY_PROCESSING_HTTPS_RUNTIME_OPTIONS,
  memory: '2GiB',
  cors: ALLOWED_CORS_ORIGINS,
}, handleMergeEvents);
