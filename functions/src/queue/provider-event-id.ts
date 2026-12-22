import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivityIdentityConflictError } from '../shared/activity-identity-conflict';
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
  /** Opaque owner/account/workout key for cleanup when private recording upload never completed. */
  privateImportKey?: string;
  assertWriteAuthorizationInTransaction?: (
    db: admin.firestore.Firestore,
    transaction: admin.firestore.Transaction,
  ) => Promise<void>;
}

interface ProviderImportEventIDReservation {
  eventID?: unknown;
  providerEventIDField?: unknown;
  providerEventID?: unknown;
  providerEventSecondaryIDField?: unknown;
  providerEventSecondaryID?: unknown;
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

export async function resolveProviderImportEventID(request: ProviderImportEventIDRequest): Promise<string> {
  return (await resolveProviderImportTarget(request)).eventID;
}

interface ProviderImportTarget {
  eventID: string;
  matchedMetadata?: admin.firestore.DocumentData;
}

/** Reuse the reservation read only when both the selected event and provider identity match. */
export async function resolveProviderImportTarget(request: ProviderImportEventIDRequest): Promise<ProviderImportTarget> {
  const db = admin.firestore();
  const primaryEventID = await generateEventID(request.userID, request.startDate);
  const providerIdentityEventID = await generateProviderIdentityEventID(request);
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
    const matchedMetadata = metadataMatchesProviderIdentity(metadata, request) ? metadata : undefined;

    if (typeof existingReservation?.eventID === 'string' && existingReservation.eventID.length > 0) {
      const eventID = existingReservation.eventID;

      return eventID === primaryEventID ? { eventID, matchedMetadata } : { eventID };
    }

    if (matchedMetadata && !request.preferProviderIdentityEventID) {
      transaction.set(
        reservationRef,
        reservationPayload(request, primaryEventID, providerIdentityKey, primaryEventID),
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
        reservationPayload(request, primaryEventID, providerIdentityKey, legacyReservation.eventID),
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
        reservationPayload(request, primaryEventID, providerIdentityKey, providerIdentityEventID),
        { merge: true },
      );

      return { eventID: providerIdentityEventID };
    }

    const eventID = request.preferProviderIdentityEventID || hasReservedProviderIdentity(providerIdentities)
      ? providerIdentityEventID
      : primaryEventID;
    transaction.set(
      reservationRef,
      reservationPayload(request, primaryEventID, providerIdentityKey, eventID),
      { merge: true },
    );

    return { eventID };
  });

  if (target.eventID !== primaryEventID && !request.preferProviderIdentityEventID) {
    logCollision(request, primaryEventID, target.eventID);
  }

  return target;
}
