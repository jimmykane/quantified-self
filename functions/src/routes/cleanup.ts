import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import {
  getUserDeletionGuardStateInTransaction,
  UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';

const REGION = FUNCTIONS_REGION;
const ROUTE_CLEANUP_TIMEOUT_SECONDS = 540;
const ROUTE_CLEANUP_LEASE_MS = (ROUTE_CLEANUP_TIMEOUT_SECONDS + 60) * 1000;

type RouteCleanupFailurePhase = 'quota' | 'metadata' | 'storage' | 'receipt';

interface RouteCleanupFailure {
  phase: RouteCleanupFailurePhase;
  error: unknown;
}

class RouteCleanupError extends Error {
  constructor(public readonly failures: RouteCleanupFailure[]) {
    super(`Route cleanup failed: ${failures.map(failure => failure.phase).join(', ')}.`);
    this.name = 'RouteCleanupError';
  }
}

function readRouteCountCounter(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }

  return Math.floor(value);
}

function normalizeRouteCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.floor(value));
}

function getDeleteMarkerID(userId: string, routeId: string, eventId?: string, eventTime?: string, version?: admin.firestore.Timestamp): string {
  // Use the deleted document revision even if two triggers assign different event IDs.
  const identity = version ? `${userId}:${routeId}:${version.seconds}:${version.nanoseconds}`
    : eventId || `${userId}:${routeId}:${eventTime || 'unknown-delete-event'}`;

  return createHash('sha256')
    .update(identity)
    .digest('hex');
}

async function getRouteCountForUser(userId: string): Promise<number> {
  const countSnapshot = await admin.firestore()
    .collection(`users/${userId}/routes`)
    .count()
    .get();

  return normalizeRouteCount(countSnapshot.data().count);
}

type CleanupClaim = { state: 'owned'; id: string } | { state: 'complete' | 'account-cleanup' };

async function claimRouteCleanup(db: admin.firestore.Firestore, marker: admin.firestore.DocumentReference, userId: string): Promise<CleanupClaim> {
  const id = randomUUID();

  return db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, userId);

    if (guard.shouldSkip) return { state: 'account-cleanup' };

    const data = (await tx.get(marker)).data();

    if (data?.fileCleanupComplete === true) return { state: 'complete' };
    const now = Date.now();

    if (data?.fileCleanupLeaseUntilMs > now) throw new Error('Route file cleanup is already in progress.');

    tx.set(marker, { fileCleanupLeaseId: id, fileCleanupLeaseUntilMs: now + ROUTE_CLEANUP_LEASE_MS }, { merge: true });

    return { state: 'owned', id };
  });
}

async function settleRouteCleanup(db: admin.firestore.Firestore, marker: admin.firestore.DocumentReference, userId: string, id: string, complete: boolean): Promise<void> {
  await db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, userId);

    if (guard.shouldSkip) return;

    const data = (await tx.get(marker)).data();

    if (data?.fileCleanupLeaseId !== id) return;
    tx.set(marker, { fileCleanupComplete: complete, fileCleanupLeaseUntilMs: 0 }, { merge: true });
  });
}

async function reconcileRouteQuotaCounterAfterDelete(
  deleteMarkerRef: admin.firestore.DocumentReference,
  userId: string,
  routeId: string,
  eventId?: string,
  eventTime?: string,
): Promise<{ skippedForDeletedUser: boolean }> {
  const db = admin.firestore();
  const counterRef = db.doc(`users/${userId}/metaData/routeQuota`);

  return db.runTransaction(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, userId);
    } catch (error) {
      throw new UserDeletionGuardReadError(userId, 'route_delete_quota_reconcile', error);
    }

    if (deletionGuard.shouldSkip) {
      const log = deletionGuard.deletionInProgress ? logger.info : logger.warn;
      log('Skipping route quota reconciliation because user is missing or deletion is in progress', {
        userId,
        routeId,
        eventId,
        userExists: deletionGuard.userExists,
        deletionInProgress: deletionGuard.deletionInProgress,
      });

      return { skippedForDeletedUser: true };
    }

    const [counterSnapshot, deleteMarkerSnapshot] = await Promise.all([
      transaction.get(counterRef),
      transaction.get(deleteMarkerRef),
    ]);

    if (deleteMarkerSnapshot.data()?.processedAt) {
      return { skippedForDeletedUser: false };
    }

    const authoritativeRouteCount = await getRouteCountForUser(userId);
    const serverTimestamp = FieldValue.serverTimestamp();

    const currentRouteCount = counterSnapshot.exists
      ? readRouteCountCounter(counterSnapshot.data()?.routeCount)
      : null;

    const counterPayload: Record<string, unknown> = {
      routeCount: authoritativeRouteCount,
      updatedAt: serverTimestamp,
      lastDeletedRouteId: routeId,
      reconciledAfterDeleteAt: serverTimestamp,
    };

    if (!counterSnapshot.exists) {
      counterPayload.initializedAt = serverTimestamp;
    }

    if (counterSnapshot.exists && currentRouteCount === null) {
      counterPayload.repairedAt = serverTimestamp;
    }

    transaction.set(counterRef, counterPayload, { merge: true });
    transaction.set(deleteMarkerRef, {
      routeId,
      eventId: eventId || null,
      eventTime: eventTime || null,
      processedAt: serverTimestamp,
    }, { merge: true });

    return { skippedForDeletedUser: false };
  });
}

export const cleanupRouteFiles = onDocumentDeleted({
  document: 'users/{userId}/routes/{routeId}',
  region: REGION,
  timeoutSeconds: ROUTE_CLEANUP_TIMEOUT_SECONDS,
  memory: '1GiB',
  maxInstances: 10,
  concurrency: 5,
  retry: true,
}, async (event) => {
  const { userId, routeId } = event.params;

  if (!userId || !routeId) {
    logger.warn('cleanupRouteFiles missing route delete params', { userId, routeId });

    return;
  }

  if (!event.data) {
    logger.warn('cleanupRouteFiles invoked without snapshot data', { userId, routeId });

    return;
  }

  // Demo removal uses generation checks. Never run prefix cleanup or recreate quota state for that deletion.
  if (event.data.data?.()?.syntheticDemo === true) return;

  const db = admin.firestore();
  const storagePrefix = `users/${userId}/routes/${routeId}/`;
  const eventId = typeof event.id === 'string' ? event.id : undefined;
  const eventTime = typeof event.time === 'string' ? event.time : undefined;
  const markerId = getDeleteMarkerID(userId, routeId, eventId, eventTime, event.data.updateTime);
  const marker = db.doc(`users/${userId}/metaData/routeQuota/deletions/${markerId}`);
  const claim = await claimRouteCleanup(db, marker, userId);
  const cleanupFailures: RouteCleanupFailure[] = [];
  let skipFirestoreCleanup = claim.state === 'account-cleanup';

  try {
    const reconciliationResult = await reconcileRouteQuotaCounterAfterDelete(marker, userId, routeId, eventId, eventTime);
    skipFirestoreCleanup = reconciliationResult.skippedForDeletedUser;

    if (skipFirestoreCleanup) {
      logger.info('Route quota counter reconciliation skipped because account deletion owns Firestore cleanup', { userId, routeId, eventId });
    } else {
      logger.info('Route quota counter reconciled after delete', { userId, routeId, eventId });
    }
  } catch (error) {
    cleanupFailures.push({ phase: 'quota', error });
    logger.error('Failed to reconcile route quota counter after delete', { userId, routeId, eventId, error });
  }

  if (claim.state === 'complete') {
    if (cleanupFailures.length > 0) throw new RouteCleanupError(cleanupFailures);

    return;
  }

  const routeRef = db.doc(`users/${userId}/routes/${routeId}`);
  const routeRecreated = (await routeRef.get()).exists;

  if (!routeRecreated && !skipFirestoreCleanup) {
    try {
      const results = await Promise.allSettled([
        db.recursiveDelete(db.collection(`users/${userId}/routes/${routeId}/metaData`)),
        db.recursiveDelete(db.collection(`users/${userId}/routes/${routeId}/deliveryLocks`)),
      ]);

      const failed = results.find(result => result.status === 'rejected');

      if (failed?.status === 'rejected') throw failed.reason;
      logger.info('Route metadata cleaned up', { userId, routeId });
    } catch (error) {
      cleanupFailures.push({ phase: 'metadata', error });
      logger.error('Failed to clean up route metadata', { userId, routeId, error });
    }
  } else if (skipFirestoreCleanup) {
    logger.info('Route metadata cleanup skipped because account deletion owns Firestore cleanup', { userId, routeId });
  }

  if (!routeRecreated) {
    try {
      await admin.storage().bucket().deleteFiles({ prefix: storagePrefix, force: true });
      logger.info('Route original files cleaned up', { userId, routeId, storagePrefix });
    } catch (error) {
      cleanupFailures.push({ phase: 'storage', error });
      logger.error('Failed to clean up route original files', { userId, routeId, storagePrefix, error });
    }
  }

  if (claim.state === 'owned') {
    try {
      const filesComplete = !cleanupFailures.some(failure => failure.phase === 'metadata' || failure.phase === 'storage');
      await settleRouteCleanup(db, marker, userId, claim.id, filesComplete);
    } catch (error) {
      cleanupFailures.push({ phase: 'receipt', error });
    }
  }

  logger.info('Route cleanup finished', { userId, routeId, storagePrefix });

  if (cleanupFailures.length > 0) {
    throw new RouteCleanupError(cleanupFailures);
  }
});
