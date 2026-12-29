import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { FieldValue } from 'firebase-admin/firestore';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { z } from 'zod';
import { ActivityIdentityConflictError } from '../shared/activity-identity-conflict';
import { IndependentProviderRecordingError, ProviderImportDuplicateError, ProviderImportInProgressError } from '../shared/provider-import-duplicate';
import { isSameProviderRecording } from '../shared/provider-recording-identity';
import { assertHistoryWrite } from '../connection-history/context';
import {
  EventWriteSkippedForDeletedUserError,
  generateEventID,
  generateIDFromParts,
} from '../utils';
import {
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';

export const PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION = 'providerImportEventIDReservations';

export interface ProviderImportEventIDRequest {
  userID: string;
  startDate: Date;
  serviceName: ServiceNames;
  providerEventID: string | number;
  providerEventIDField: string;
  /** Current Garmin/Suunto account, bound without changing the existing event ID/key. */
  providerAccountID?: string;
  providerEventSecondaryID?: string | number | null;
  providerEventSecondaryIDField?: string;
  legacyProviderEventSecondaryIdentities?: Array<{
    field: string;
    value: string | number | null;
  }>;
  /**
   * Migration-only escape hatch for an ephemeral legacy secondary value.
   * The primary provider identity must still match, and only a non-empty
   * declared legacy field is accepted.
   */
  allowLegacySecondaryFieldPresenceMatch?: boolean;
  preferProviderIdentityEventID?: boolean;
  /** Serialize new imports at a shared start-time bucket across provider reservations. */
  coordinateCrossProviderCopies?: boolean;
  /** Opaque owner/account/workout key for cleanup when private recording upload never completed. */
  privateImportKey?: string;
  assertWriteAuthorizationInTransaction?: (
    db: admin.firestore.Firestore,
    transaction: admin.firestore.Transaction,
  ) => Promise<void>;
}

interface ProviderImportEventIDReservation {
  eventID?: unknown;
  settledDuplicateEventID?: unknown;
  providerEventIDField?: unknown;
  providerEventID?: unknown;
  providerEventSecondaryIDField?: unknown;
  providerEventSecondaryID?: unknown;
  providerAccountKey?: unknown;
}

function normalizeProviderIdentityPart(value: unknown): string {
  return `${value ?? ''}`.trim();
}

function hasNonEmptyPrimitiveProviderIdentityPart(value: unknown): boolean {
  return (typeof value === 'string' || typeof value === 'number')
    && normalizeProviderIdentityPart(value).length > 0;
}

function metadataMatchesProviderIdentity(
  metadata: admin.firestore.DocumentData | undefined,
  request: ProviderImportEventIDRequest,
): boolean {
  if (!metadata) {
    return false;
  }

  if (normalizeProviderIdentityPart(metadata[request.providerEventIDField]) !== normalizeProviderIdentityPart(request.providerEventID)) {
    return false;
  }

  if (!request.providerEventSecondaryIDField) {
    return true;
  }

  if (normalizeProviderIdentityPart(metadata[request.providerEventSecondaryIDField])
    === normalizeProviderIdentityPart(request.providerEventSecondaryID)) {
    return true;
  }

  const legacyIdentities = request.legacyProviderEventSecondaryIdentities || [];

  if (legacyIdentities.some(identity => {
    const legacyValue = normalizeProviderIdentityPart(identity.value);

    return legacyValue.length > 0
      && normalizeProviderIdentityPart(metadata[identity.field]) === legacyValue;
  })) {
    return true;
  }

  return request.allowLegacySecondaryFieldPresenceMatch === true
    && legacyIdentities.some(identity =>
      hasNonEmptyPrimitiveProviderIdentityPart(metadata[identity.field]));
}

async function generateProviderIdentityEventID(
  request: ProviderImportEventIDRequest,
  secondaryIdentity: { field?: string; value?: string | number | null } = {},
): Promise<string> {
  return generateIDFromParts([
    request.userID,
    request.serviceName,
    request.providerEventIDField,
    normalizeProviderIdentityPart(request.providerEventID),
    secondaryIdentity.field ?? request.providerEventSecondaryIDField ?? '',
    normalizeProviderIdentityPart(secondaryIdentity.field === undefined
      ? request.providerEventSecondaryID
      : secondaryIdentity.value),
  ]);
}

async function recordingAccountKey(request: ProviderImportEventIDRequest): Promise<string | undefined> {
  const account = normalizeProviderIdentityPart(request.providerAccountID);

  return account ? generateIDFromParts([request.userID, request.serviceName, account]) : undefined;
}

export async function providerImportReservationRef(
  db: admin.firestore.Firestore,
  request: Pick<ProviderImportEventIDRequest, 'userID' | 'serviceName'>,
  primaryEventID: string,
) {
  const reservationID = await generateIDFromParts([
    request.userID,
    request.serviceName,
    primaryEventID,
  ]);

  return db.collection('users').doc(request.userID)
    .collection(PROVIDER_IMPORT_EVENT_ID_RESERVATIONS_COLLECTION).doc(reservationID);
}

function asReservationMap(value: unknown): Record<string, ProviderImportEventIDReservation> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, ProviderImportEventIDReservation>;
}

function hasReservedProviderIdentity(reservations: Record<string, ProviderImportEventIDReservation>): boolean {
  return Object.values(reservations).some((reservation) => typeof reservation?.eventID === 'string' && reservation.eventID.length > 0);
}

function findUnambiguousLegacyReservationByFieldPresence(
  reservations: Record<string, ProviderImportEventIDReservation>,
  request: ProviderImportEventIDRequest,
): ProviderImportEventIDReservation | undefined {
  if (request.allowLegacySecondaryFieldPresenceMatch !== true) {
    return undefined;
  }

  const legacyFields = new Set(
    (request.legacyProviderEventSecondaryIdentities || []).map(identity => identity.field),
  );

  const matches = Object.values(reservations).filter(reservation => (
    normalizeProviderIdentityPart(reservation.providerEventIDField) === request.providerEventIDField
    && normalizeProviderIdentityPart(reservation.providerEventID)
      === normalizeProviderIdentityPart(request.providerEventID)
    && legacyFields.has(normalizeProviderIdentityPart(reservation.providerEventSecondaryIDField))
    && hasNonEmptyPrimitiveProviderIdentityPart(reservation.providerEventSecondaryID)
    && typeof reservation.eventID === 'string'
    && reservation.eventID.length > 0
  ));

  return matches.length === 1 ? matches[0] : undefined;
}

function reservationPayload(
  request: ProviderImportEventIDRequest,
  primaryEventID: string,
  identityKey: string,
  eventID: string,
  accountKey?: string,
): admin.firestore.DocumentData {
  return {
    serviceName: request.serviceName,
    primaryEventID,
    ...(request.privateImportKey && { privateImportKey: request.privateImportKey }),
    startDateMs: request.startDate.getTime(),
    updatedAtMs: Date.now(),
    providerIdentities: {
      [identityKey]: {
        eventID,
        ...(accountKey && { providerAccountKey: accountKey }),
        providerEventIDField: request.providerEventIDField,
        providerEventID: normalizeProviderIdentityPart(request.providerEventID),
        providerEventSecondaryIDField: request.providerEventSecondaryIDField || null,
        providerEventSecondaryID: request.providerEventSecondaryIDField
          ? normalizeProviderIdentityPart(request.providerEventSecondaryID)
          : null,
      },
    },
  };
}

function logCollision(
  request: ProviderImportEventIDRequest,
  primaryEventID: string,
  collisionSafeEventID: string,
): void {
  logger.warn('[Queue] Provider import event ID collision detected; using provider identity event ID.', {
    userID: request.userID,
    serviceName: request.serviceName,
    startDate: request.startDate.toISOString(),
    primaryEventID,
    collisionSafeEventID,
    providerEventIDField: request.providerEventIDField,
    providerEventIDPresent: normalizeProviderIdentityPart(request.providerEventID).length > 0,
    providerEventSecondaryIDField: request.providerEventSecondaryIDField || null,
    providerEventSecondaryIDPresent: request.providerEventSecondaryIDField
      ? normalizeProviderIdentityPart(request.providerEventSecondaryID).length > 0
      : false,
  });
}

const COPY_RESERVATION_WINDOW_MS = 15 * 60 * 1000;

const recordingServices = [ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI,
  ServiceNames.WahooAPI, ServiceNames.GoogleHealthAPI];

/** Read competing reservations in the same transaction that admits this provider's reservation. */
async function waitForCrossProviderReservation(
  db: admin.firestore.Firestore, tx: admin.firestore.Transaction, request: ProviderImportEventIDRequest,
  primaryEventID: string,
): Promise<void> {
  const refs = await Promise.all(recordingServices.flatMap(serviceName => serviceName === request.serviceName ? []
    : [providerImportReservationRef(db, { userID: request.userID, serviceName }, primaryEventID)]));

  const reservations = await tx.getAll(...refs);
  const cutoff = Date.now() - COPY_RESERVATION_WINDOW_MS;
  const targets = new Set<string>();

  for (const reservation of reservations) {
    if (!reservation.exists || !(Number(reservation.get('updatedAtMs')) > cutoff)) continue;

    for (const identity of Object.values(asReservationMap(reservation.get('providerIdentities')))) {
      // A settled duplicate has no source write in flight, even if its native event ID was never created.
      if (z.string().regex(/^[a-f0-9]{64}$/).safeParse(identity.settledDuplicateEventID).success) continue;

      const eventID = z.string().regex(/^[a-f0-9]{64}$/).safeParse(identity.eventID).data;

      if (eventID) targets.add(eventID);
    }
  }

  if (targets.size > 4) throw new ActivityIdentityConflictError();

  for (const target of targets) {
    const event = db.doc(`users/${request.userID}/events/${target}`);
    const [parent, load] = await tx.getAll(event, event.collection('metaData').doc('trainingLoad'));

    if (!parent.exists || load.get('sourceWritePending') === true || parent.get('benchmarkSourceWritePending') === true) {
      throw new ProviderImportInProgressError();
    }
  }
}

/** Revalidate the retained source inside the transaction that acknowledges a verified duplicate. */
export async function assertProviderImportDuplicateCurrentInTransaction(
  db: admin.firestore.Firestore, tx: admin.firestore.Transaction, userID: string,
  primaryEventID: string, duplicate: ProviderImportDuplicateError,
): Promise<void> {
  const retained = db.doc(`users/${userID}/events/${duplicate.eventID}`);
  const [parent, load] = await tx.getAll(retained, retained.collection('metaData').doc('trainingLoad'));
  const start = z.number().safeParse(parent.get('startDate')).data;

  if (!parent.exists || start === undefined
    || (duplicate.retainedEventVersion && parent.updateTime?.valueOf() !== duplicate.retainedEventVersion)
    || await generateEventID(userID, new Date(start)) !== primaryEventID
    || load.get('sourceWritePending') === true || parent.get('benchmarkSourceWritePending') === true) {
    throw new ProviderImportInProgressError();
  }
}

/** Called within the current queue revision's completion transaction after a verified copy skip. */
export async function settleProviderImportDuplicateInTransaction(
  db: admin.firestore.Firestore, tx: admin.firestore.Transaction, request: ProviderImportEventIDRequest,
  reservedEventID: string, duplicate: ProviderImportDuplicateError,
): Promise<void> {
  const retainedEventID = duplicate.eventID;

  const primaryEventID = await generateEventID(request.userID, request.startDate);
  const key = await generateProviderIdentityEventID(request);
  const accountKey = await recordingAccountKey(request);
  const ref = await providerImportReservationRef(db, request, primaryEventID);
  const reservation = await tx.get(ref);
  const identity = asReservationMap(reservation.get('providerIdentities'))[key];

  if (reservation.get('serviceName') !== request.serviceName || reservation.get('primaryEventID') !== primaryEventID
    || identity?.eventID !== reservedEventID || (identity.providerAccountKey !== undefined
      && identity.providerAccountKey !== accountKey)) throw new ProviderImportInProgressError();

  // A concurrent completion must not redirect an already settled Garmin/Suunto alias.
  // Re-admission clears the marker only after its retained recording is gone.
  if ((request.serviceName === ServiceNames.GarminAPI || request.serviceName === ServiceNames.SuuntoApp)
    && identity.settledDuplicateEventID !== undefined && identity.settledDuplicateEventID !== retainedEventID)
    throw new ProviderImportInProgressError();

  await assertProviderImportDuplicateCurrentInTransaction(db, tx, request.userID, primaryEventID, duplicate);

  // Keep the native identity-to-event reservation for replay. Only its contention state is settled.
  tx.set(ref, { providerIdentities: { [key]: { settledDuplicateEventID: retainedEventID,
    ...(accountKey && { providerAccountKey: accountKey }) } } }, { merge: true });
}

/** Move only the exact, unsuccessful primary reservation after proving the primary is another recording. */
export async function recoverIndependentProviderEventID(request: ProviderImportEventIDRequest,
  conflict: IndependentProviderRecordingError): Promise<string> {
  const db = admin.firestore();
  const primary = await generateEventID(request.userID, request.startDate);
  const key = await generateProviderIdentityEventID(request);
  const accountKey = await recordingAccountKey(request);
  const authorize = request.assertWriteAuthorizationInTransaction;

  const opposite = request.serviceName === ServiceNames.GarminAPI ? ServiceNames.SuuntoApp
    : request.serviceName === ServiceNames.SuuntoApp ? ServiceNames.GarminAPI : null;

  if (!authorize || !accountKey || !opposite || conflict.retainedService !== opposite || conflict.eventID !== primary || key === primary)
    throw new ActivityIdentityConflictError();
  const reservation = await providerImportReservationRef(db, request, primary);
  const parent = db.doc(`users/${request.userID}/events/${primary}`);
  const fallback = db.doc(`users/${request.userID}/events/${key}`);
  await db.runTransaction(async tx => {
    const deletion = await getUserDeletionGuardStateInTransaction(db, tx, request.userID);

    if (deletion.shouldSkip) throw new EventWriteSkippedForDeletedUserError(request.userID, 'independent_provider_recording');
    await assertHistoryWrite(tx);
    await authorize(db, tx);

    const [reserved, retained, load, native, other, destination, destinationLoad, destinationNative, ...additionalProvenance] = await tx.getAll(
      reservation, parent, parent.collection('metaData').doc('trainingLoad'),
      parent.collection('metaData').doc(request.serviceName), parent.collection('metaData').doc(opposite),
      fallback, fallback.collection('metaData').doc('trainingLoad'), fallback.collection('metaData').doc(request.serviceName),
      ...[ServiceNames.COROSAPI, ServiceNames.WahooAPI, ServiceNames.GoogleHealthAPI].map(service => parent.collection('metaData').doc(service)));

    const identities = asReservationMap(reserved.get('providerIdentities'));
    const identity = identities[key];

    if (reserved.get('serviceName') !== request.serviceName || reserved.get('primaryEventID') !== primary
      || identity?.eventID !== primary || identity.settledDuplicateEventID !== undefined
      || (identity.providerAccountKey !== undefined && identity.providerAccountKey !== accountKey)
      || identity.providerEventIDField !== request.providerEventIDField
      || normalizeProviderIdentityPart(identity.providerEventID) !== normalizeProviderIdentityPart(request.providerEventID)
      || normalizeProviderIdentityPart(identity.providerEventSecondaryIDField) !== normalizeProviderIdentityPart(request.providerEventSecondaryIDField)
      || normalizeProviderIdentityPart(identity.providerEventSecondaryID) !== normalizeProviderIdentityPart(request.providerEventSecondaryID)
      || Object.entries(identities).some(([id, value]) => id !== key && value.eventID === primary)
      || native.exists || destination.exists || destinationLoad.exists || destinationNative.exists || additionalProvenance.some(source => source.exists)
      || !retained.exists || retained.updateTime?.valueOf() !== conflict.retainedEventVersion
      || load.updateTime?.valueOf() !== conflict.loadVersion || load.get('sourceFirstImport') === true
      || load.get('sourceWritePending') === true || retained.get('benchmarkSourceWritePending') === true
      || other.updateTime?.valueOf() !== conflict.retainedProviderVersion
      || !isSameProviderRecording(other.data(), { ...other.data(), serviceName: opposite }))
      throw new ProviderImportInProgressError();

    tx.set(reservation, { updatedAtMs: Date.now(), providerIdentities: { [key]: { eventID: key, providerAccountKey: accountKey } } }, { merge: true });
  });
  logCollision(request, primary, key);

  return key;
}

/** An independent source write must still own its exact reservation at the selected ID. */
export async function assertIndependentProviderReservationCurrent(db: admin.firestore.Firestore, tx: admin.firestore.Transaction,
  request: ProviderImportEventIDRequest, eventID: string): Promise<void> {
  const primary = await generateEventID(request.userID, request.startDate);
  const key = await generateProviderIdentityEventID(request);
  const accountKey = await recordingAccountKey(request);
  const reserved = await tx.get(await providerImportReservationRef(db, request, primary));
  const identity = asReservationMap(reserved.get('providerIdentities'))[key];

  if (reserved.get('serviceName') !== request.serviceName || reserved.get('primaryEventID') !== primary
    || identity?.eventID !== eventID || !accountKey || identity.providerAccountKey !== accountKey || identity.settledDuplicateEventID !== undefined
    || eventID !== key) throw new ProviderImportInProgressError();
}

export async function resolveProviderImportEventID(request: ProviderImportEventIDRequest,
  onRetainedDuplicate?: (eventID: string) => void): Promise<string> {
  const target = await resolveProviderImportTarget(request);

  if (target.retainedDuplicateEventID) onRetainedDuplicate?.(target.retainedDuplicateEventID);

  return target.eventID;
}

interface ProviderImportTarget {
  eventID: string;
  matchedMetadata?: admin.firestore.DocumentData;
  retainedDuplicateEventID?: string;
}

/** Reuse the reservation read only when both the selected event and provider identity match. */
export async function resolveProviderImportTarget(request: ProviderImportEventIDRequest): Promise<ProviderImportTarget> {
  const db = admin.firestore();
  const primaryEventID = await generateEventID(request.userID, request.startDate);
  const providerIdentityEventID = await generateProviderIdentityEventID(request);
  const accountKey = await recordingAccountKey(request);

  const legacyProviderIdentityKeys = Array.from(new Set(await Promise.all(
    (request.legacyProviderEventSecondaryIdentities || [])
      .filter(identity => normalizeProviderIdentityPart(identity.value).length > 0)
      .map(identity =>
      generateProviderIdentityEventID(request, identity)),
  ))).filter(identityKey => identityKey !== providerIdentityEventID);

  const reservationRef = await providerImportReservationRef(db, request, primaryEventID);
  const providerIdentityKey = providerIdentityEventID;

  const eventRef = db
    .collection('users')
    .doc(request.userID)
    .collection('events')
    .doc(primaryEventID);

  const metadataRef = eventRef.collection('metaData').doc(request.serviceName);

  const target = await db.runTransaction<ProviderImportTarget>(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, request.userID);
    } catch (error) {
      throw new UserDeletionGuardReadError(request.userID, `provider_import_event_id:${request.serviceName}`, error);
    }

    if (deletionGuard.shouldSkip) {
      logger.warn(
        `[Queue] Skipping provider event ID reservation for ${request.serviceName} user ${request.userID} because the user is missing or deletion is in progress.`,
      );
      throw new EventWriteSkippedForDeletedUserError(request.userID, `provider_import_event_id:${request.serviceName}`);
    }

    if (request.assertWriteAuthorizationInTransaction) {
      await request.assertWriteAuthorizationInTransaction(db, transaction);
    }

    const [metadataSnapshot, reservationSnapshot] = await Promise.all([
      transaction.get(metadataRef),
      transaction.get(reservationRef),
    ]);

    const providerIdentities = asReservationMap(reservationSnapshot.data()?.providerIdentities);
    const existingReservation = providerIdentities[providerIdentityKey];
    const metadata = metadataSnapshot.exists ? metadataSnapshot.data() : undefined;
    const nativeMatch = metadataMatchesProviderIdentity(metadata, request);
    const accountField = request.serviceName === ServiceNames.GarminAPI ? 'serviceUserID' : 'serviceUserName';

    const matchedMetadata = nativeMatch && (!accountKey || normalizeProviderIdentityPart(metadata?.[accountField])
      === normalizeProviderIdentityPart(request.providerAccountID)) ? metadata : undefined;

    if (existingReservation?.providerAccountKey !== undefined && existingReservation.providerAccountKey !== accountKey) {
      // The persisted successful primary link still owns its existing event ID.
      if (matchedMetadata) return { eventID: primaryEventID, matchedMetadata };
      throw new ActivityIdentityConflictError();
    }

    if (nativeMatch && accountKey && !matchedMetadata && !existingReservation) throw new ActivityIdentityConflictError();
    const reservedID = z.string().min(1).safeParse(existingReservation?.eventID).data;
    let retainedDuplicateEventID: string | undefined;

    if (request.coordinateCrossProviderCopies) {
      // A retry for an already-saved event keeps its existing identity. Unfinished reservations
      // re-enter coordination so a stale failed attempt cannot race a fresh import.
      const existing = reservedID || (request.preferProviderIdentityEventID ? providerIdentityEventID : undefined);

      const settledEventID = z.string().regex(/^[a-f0-9]{64}$/).safeParse(existingReservation?.settledDuplicateEventID).data;
      const settled = settledEventID !== undefined;

      if (settled || !existing || !(await transaction.get(db.doc(`users/${request.userID}/events/${existing}`))).exists) {
        await waitForCrossProviderReservation(db, transaction, request, primaryEventID);

        if (reservedID) {
          const update: admin.firestore.DocumentData = { updatedAtMs: Date.now() };

          // A Garmin/Suunto copy may have settled at either native ID. Protect the alias
          // as long as its retained recording still exists, even if its native event was never written.
          const preserveSettledAlias = settledEventID
            && (request.serviceName === ServiceNames.GarminAPI || request.serviceName === ServiceNames.SuuntoApp)
            && (await transaction.get(db.doc(`users/${request.userID}/events/${settledEventID}`))).exists;

          if (preserveSettledAlias) retainedDuplicateEventID = settledEventID;

          if (settled && !preserveSettledAlias) update.providerIdentities = { [providerIdentityKey]: { settledDuplicateEventID: FieldValue.delete() } };

          if (!settled && reservedID === providerIdentityEventID && accountKey && existingReservation?.providerAccountKey === undefined)
            update.providerIdentities = { [providerIdentityKey]: { providerAccountKey: accountKey } };
          transaction.set(reservationRef, update, { merge: true });
        }
      }
    }

    if (typeof existingReservation?.eventID === 'string' && existingReservation.eventID.length > 0) {
      const eventID = existingReservation.eventID;
      const target = eventID === primaryEventID ? { eventID, matchedMetadata } : { eventID };

      return retainedDuplicateEventID ? { ...target, retainedDuplicateEventID } : target;
    }

    if (matchedMetadata && !request.preferProviderIdentityEventID) {
      transaction.set(
        reservationRef,
        reservationPayload(request, primaryEventID, providerIdentityKey, primaryEventID, accountKey),
        { merge: true },
      );

      return { eventID: primaryEventID, matchedMetadata };
    }

    const exactLegacyReservation = legacyProviderIdentityKeys
      .map(identityKey => providerIdentities[identityKey])
      .find(reservation => typeof reservation?.eventID === 'string' && reservation.eventID.length > 0);

    const legacyReservation = exactLegacyReservation
      || findUnambiguousLegacyReservationByFieldPresence(providerIdentities, request);

    if (typeof legacyReservation?.eventID === 'string' && legacyReservation.eventID.length > 0) {
      transaction.set(
        reservationRef,
        reservationPayload(request, primaryEventID, providerIdentityKey, legacyReservation.eventID, accountKey),
        { merge: true },
      );

      return { eventID: legacyReservation.eventID };
    }

    // Google lists all recording sources. A second ID at the same start can be another
    // copy of the same workout. Keep the existing reservation even during concurrent imports.
    if (request.serviceName === ServiceNames.GoogleHealthAPI
      && (metadataSnapshot.exists || hasReservedProviderIdentity(providerIdentities))) {
      throw new ActivityIdentityConflictError();
    }

    if (metadataSnapshot.exists) {
      transaction.set(
        reservationRef,
        reservationPayload(request, primaryEventID, providerIdentityKey, providerIdentityEventID, accountKey),
        { merge: true },
      );

      return { eventID: providerIdentityEventID };
    }

    const eventID = request.preferProviderIdentityEventID || hasReservedProviderIdentity(providerIdentities)
      ? providerIdentityEventID
      : primaryEventID;

    transaction.set(
      reservationRef,
      reservationPayload(request, primaryEventID, providerIdentityKey, eventID, accountKey),
      { merge: true },
    );

    return { eventID };
  });

  if (target.eventID !== primaryEventID && !request.preferProviderIdentityEventID) {
    logCollision(request, primaryEventID, target.eventID);
  }

  return target;
}
