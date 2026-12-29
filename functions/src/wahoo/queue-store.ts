import { randomUUID } from 'node:crypto';
import { isActivityIdentityConflict } from '../shared/activity-identity-conflict';
import { isReimportableCompletedActivity, replacesSupersededHistoryWork } from '../connection-history/queue-replacement';
import { assertHistoryWrite, currentHistoryExecution } from '../connection-history/context';
import { HistoryLifecycleChangedError } from '../connection-history/execution';
import * as admin from 'firebase-admin';
import { recordImportCommit, recordImportCompletion } from '../queue/import-monitoring';
import type { ProviderConflictReview } from '../queue/provider-conflict-capture';
import * as logger from 'firebase-functions/logger';
import {
  enqueueWorkoutTaskWithDispatchRecovery,
  markWorkoutTaskDispatchedWithRetry,
} from '../shared/cloud-tasks';
import { getExpireAtTimestamp, TTL_CONFIG } from '../shared/ttl-config';
import { PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { getUserDeletionGuardStateInTransaction, UserDeletionGuardReadError } from '../shared/user-deletion-guard';
import {
  markQueueItemDeletedForUserCleanup,
  QUEUE_CLEANUP_TOMBSTONE_REASONS,
} from '../queue/cleanup-tombstone';
import { updateQueueItemIfUserActive, QueueItemUserGuardedUpdateResult } from '../queue/dispatch-marker';
import { WahooAPIWorkoutQueueItemInterface, type QueueItemError } from '../queue/queue-item.interface';
import { QueueResult } from '../queue-utils';
import {
  clearRevisionProcessingLeaseUpdate,
  getActiveRevisionProcessingLease,
} from '../queue/revision-processing-lease';
import {
  SERVICE_NAME,
  WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME,
} from './constants';

export type WahooQueueDispatchMode = 'immediate' | 'deferred';

export type WahooQueueClaimResult =
  | { status: 'claimed'; retryCount: number; lastError?: QueueItemError }
  | { status: 'superseded' }
  | { status: 'busy' };

const PROCESSING_LEASE_MS = 10 * 60 * 1000;

function revisionTime(value: unknown): number {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;

  return Number.isFinite(parsed) ? parsed : 0;
}

function hasSameRevision(
  current: Partial<WahooAPIWorkoutQueueItemInterface>,
  queueItem: Pick<WahooAPIWorkoutQueueItemInterface, 'workoutSummaryID' | 'summaryUpdatedAt' | 'connectionHistoryRunId' | 'queueRevision'>,
): boolean {
  return current.workoutSummaryID === queueItem.workoutSummaryID
    && current.summaryUpdatedAt === queueItem.summaryUpdatedAt
    && current.connectionHistoryRunId === queueItem.connectionHistoryRunId
    && current.queueRevision === queueItem.queueRevision;
}

function isNewerRevision(
  existing: Partial<WahooAPIWorkoutQueueItemInterface>,
  incoming: Pick<WahooAPIWorkoutQueueItemInterface, 'workoutSummaryID' | 'summaryUpdatedAt'>,
): boolean {
  const incomingRevision = revisionTime(incoming.summaryUpdatedAt);
  const existingRevision = revisionTime(existing.summaryUpdatedAt);
  const existingSummaryID = `${existing.workoutSummaryID || ''}`.trim();
  const incomingSummaryID = `${incoming.workoutSummaryID || ''}`.trim();

  return incomingRevision > existingRevision
    || (incomingRevision === existingRevision
      && existingSummaryID.length > 0
      && incomingSummaryID.length > 0
      && existingSummaryID !== incomingSummaryID);
}

function wahooDispatchRecoveryGeneration(
  queueItem: Pick<WahooAPIWorkoutQueueItemInterface, 'dispatchRecoveryGeneration'>,
): number {
  return typeof queueItem.dispatchRecoveryGeneration === 'number' && Number.isFinite(queueItem.dispatchRecoveryGeneration)
    ? Math.max(0, Math.floor(queueItem.dispatchRecoveryGeneration))
    : 0;
}

async function deleteWahooWorkoutQueueItemBeforeDispatch(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItemID: string,
): Promise<void> {
  try {
    const tombstoneWritten = await markQueueItemDeletedForUserCleanup(
      WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME,
      queueItemID,
      QUEUE_CLEANUP_TOMBSTONE_REASONS.UserDeletionGuard,
    );

    if (!tombstoneWritten) {
      logger.error(`Failed to write cleanup tombstone for Wahoo queue item ${queueItemID}; leaving item in place to avoid missing-doc Cloud Task retries.`);

      return;
    }

    await admin.firestore().recursiveDelete(queueItemDocument);
    logger.info(`Deleted Wahoo queue item ${queueItemID} before dispatch recovery because the owning user is missing or deletion is in progress.`);
  } catch (error) {
    logger.error(`Failed to delete Wahoo queue item ${queueItemID} before dispatch recovery after the user deletion guard tripped.`, error);
  }
}

async function advanceWahooWorkoutQueueDispatchRecoveryGeneration(
  queueItemDocument: admin.firestore.DocumentReference,
  queueItem: WahooAPIWorkoutQueueItemInterface,
): Promise<WahooAPIWorkoutQueueItemInterface | null> {
  const db = admin.firestore();
  const attemptedGeneration = wahooDispatchRecoveryGeneration(queueItem);

  const result = await db.runTransaction(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, queueItem.firebaseUserID!);
    } catch (error) {
      throw new UserDeletionGuardReadError(queueItem.firebaseUserID!, 'wahoo_queue_dispatch_recovery_generation', error);
    }

    if (deletionGuard.shouldSkip) return { status: 'skipped_deleted_user' as const };

    const snapshot = await transaction.get(queueItemDocument);

    if (!snapshot.exists) return { status: 'not_current' as const };
    const current = snapshot.data() as Partial<WahooAPIWorkoutQueueItemInterface>;

    if (!hasSameRevision(current, queueItem)
      || (current as { processed?: boolean }).processed === true
      || current.dispatchedToCloudTask !== null && current.dispatchedToCloudTask !== undefined) {
      return { status: 'not_current' as const };
    }

    const currentGeneration = wahooDispatchRecoveryGeneration(current as WahooAPIWorkoutQueueItemInterface);

    if (currentGeneration > attemptedGeneration) {
      return {
        status: 'advanced' as const,
        queueItem: Object.assign({}, queueItem, current, { id: queueItem.id, ref: queueItemDocument }) as WahooAPIWorkoutQueueItemInterface,
      };
    }

    const nextGeneration = Math.max(currentGeneration, attemptedGeneration) + 1;
    transaction.update(queueItemDocument, { dispatchRecoveryGeneration: nextGeneration });

    return {
      status: 'advanced' as const,
      queueItem: Object.assign({}, queueItem, current, {
        id: queueItem.id,
        ref: queueItemDocument,
        dispatchRecoveryGeneration: nextGeneration,
      }) as WahooAPIWorkoutQueueItemInterface,
    };
  });

  if (result.status === 'skipped_deleted_user') {
    await deleteWahooWorkoutQueueItemBeforeDispatch(queueItemDocument, queueItem.id);

    return null;
  }

  if (result.status === 'not_current') return null;

  return result.queueItem;
}

export async function upsertWahooWorkoutQueueItem(
  input: Omit<WahooAPIWorkoutQueueItemInterface, 'id' | 'dateCreated' | 'processed' | 'retryCount' | 'dispatchedToCloudTask'> & { id: string },
  dispatchMode: WahooQueueDispatchMode,
  assertWriteAuthorizationInTransaction?: (transaction: admin.firestore.Transaction) => Promise<void>,
  /** Server-owned legacy import lease; reused as the existing queue revision, never a coordinator run ID. */
  legacyHistoryLeaseOwner?: string,
): Promise<{ ref: admin.firestore.DocumentReference; queued: boolean }> {
  const db = admin.firestore();
  const ref = db.collection(WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME).doc(input.id);
  const now = Date.now();

  const legacyHistoryRevision = input.fromHistory === true && !input.connectionHistoryRunId && !currentHistoryExecution()
    ? legacyHistoryLeaseOwner : undefined;

  const historyRevision = legacyHistoryRevision ? { queueRevision: legacyHistoryRevision }
    : input.connectionHistoryRunId ? { queueRevision: input.queueRevision || randomUUID() } : {};

  const result = await db.runTransaction(async (transaction) => {
    let deletionGuard;

    try {
      deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, input.firebaseUserID!);
    } catch (error) {
      throw new UserDeletionGuardReadError(input.firebaseUserID!, 'wahoo_queue_upsert', error);
    }

    if (deletionGuard.shouldSkip) return { queued: false, dateCreated: now };

    if (assertWriteAuthorizationInTransaction) {
      await assertWriteAuthorizationInTransaction(transaction);
    }

    const existingSnapshot = await transaction.get(ref);
    const existingData = existingSnapshot.exists ? existingSnapshot.data() : undefined;
    // SAFETY: this is the canonical Wahoo queue document; the fields used below are guarded against absence and revision changes.
    const existing = existingData ? existingData as Partial<WahooAPIWorkoutQueueItemInterface> & { skippedReason?: string } : null;

    if (existing?.firebaseUserID && existing.firebaseUserID !== input.firebaseUserID) {
      throw new Error('Wahoo queue ownership is still changing. Retry after connection cleanup.');
    }

    // A cached history page must not downgrade a newer summary or its download URL.
    if (existing && revisionTime(input.summaryUpdatedAt) < revisionTime(existing.summaryUpdatedAt)) {
      return { queued: false, dateCreated: Number(existing.dateCreated || now) };
    }

    const reimportLegacy = existing && legacyHistoryRevision && input.firebaseUserID
      && existing.firebaseUserID === input.firebaseUserID && existing.queueRevision !== legacyHistoryRevision
      && isReimportableCompletedActivity(existing);

    const recordingAvailableAgain = existingData?.processed === true && existing?.resultStatus === 'skipped' && existing.skippedReason === 'wahoo_recording_unavailable'
      && (existing.FITFileURI !== input.FITFileURI
        || (input.connectionHistoryRunId && existing.connectionHistoryRunId !== input.connectionHistoryRunId)
        || (legacyHistoryRevision && existing.queueRevision !== legacyHistoryRevision));

    if (existing && !isNewerRevision(existing, input) && !reimportLegacy && !recordingAvailableAgain && !replacesSupersededHistoryWork(existing, {
      ...input, reimportCompletedActivities: currentHistoryExecution()?.reimportCompletedActivities,
    })) {
      if ((existing as Record<string, unknown>).processed !== true) {
        const refreshed: Partial<WahooAPIWorkoutQueueItemInterface> = {};

        if (existing.FITFileURI !== input.FITFileURI) refreshed.FITFileURI = input.FITFileURI;

        if (input.workoutToken && existing.workoutToken !== input.workoutToken) refreshed.workoutToken = input.workoutToken;

        if (input.planID && existing.planID !== input.planID) refreshed.planID = input.planID;

        if (Object.keys(refreshed).length) transaction.update(ref, refreshed);
      }

      return { queued: false, dateCreated: Number(existing.dateCreated || now) };
    }

    // Keep an active worker lease while recording the latest revision. The
    // worker runtime is capped below the lease duration, so the older revision
    // can finish one internally consistent event write before the latest
    // revision becomes dispatchable.
    transaction.set(ref, {
      ...input,
      // Later provider revisions must not turn an imported history workout into an automatic send.
      ...(existing?.fromHistory === true ? { fromHistory: true } : {}),
      ...historyRevision,
      dateCreated: now,
      processed: false,
      retryCount: 0,
      totalRetryCount: 0,
      dispatchedToCloudTask: null,
      expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
      ...(existing ? getActiveRevisionProcessingLease(existing, now) || {} : {}),
    });

    return { queued: true, dateCreated: now };
  });

  if (!result.queued || dispatchMode === 'deferred') return { ref, queued: result.queued };

  const queueItemForDispatch = {
    ...input,
    ...historyRevision,
    ref,
    dateCreated: result.dateCreated,
    processed: false,
    retryCount: 0,
    totalRetryCount: 0,
    dispatchedToCloudTask: null,
  } as WahooAPIWorkoutQueueItemInterface;

  const taskCreated = await enqueueWorkoutTaskWithDispatchRecovery({
    serviceName: SERVICE_NAME,
    queueItem: queueItemForDispatch,
    advanceDispatchRecoveryGeneration: (queueItem) => advanceWahooWorkoutQueueDispatchRecoveryGeneration(ref, queueItem),
  });

  if (!taskCreated) {
    logger.warn('Wahoo queue item remains available for scheduled dispatch', { queueItemId: input.id });

    return { ref, queued: true };
  }

  const markerWritten = await markWorkoutTaskDispatchedWithRetry({
    serviceName: SERVICE_NAME,
    queueItemId: input.id,
    markDispatched: async () => (await updateQueueItemIfUserActive({
      queueItemDocument: ref,
      queueItemId: input.id,
      userID: input.firebaseUserID!,
      phase: 'wahoo_queue_dispatch_marker',
      updateData: { dispatchedToCloudTask: Date.now() },
      logPrefix: 'WahooQueue',
      actionDescription: 'Cloud Task dispatch marker',
      isCurrent: (current) => current.processed !== true
        && current.dispatchedToCloudTask === null
        && hasSameRevision(current as Partial<WahooAPIWorkoutQueueItemInterface>, queueItemForDispatch),
    })) === QueueItemUserGuardedUpdateResult.Updated,
  });

  return { ref, queued: markerWritten };
}

export async function claimWahooWorkoutQueueRevision(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
): Promise<WahooQueueClaimResult> {
  if (!queueItem.ref) throw new Error(`No document reference supplied for Wahoo queue item ${queueItem.id}`);
  const now = Date.now();

  return admin.firestore().runTransaction(async (transaction) => {
    const deletionGuard = await getUserDeletionGuardStateInTransaction(
      admin.firestore(),
      transaction,
      queueItem.firebaseUserID!,
      now,
    );

    if (deletionGuard.shouldSkip) return { status: 'superseded' };
    const snapshot = await transaction.get(queueItem.ref!);
    const currentData = snapshot.data();

    if (!snapshot.exists || !currentData || currentData.processed === true || !hasSameRevision(currentData, queueItem)) {
      return { status: 'superseded' };
    }

    // SAFETY: this canonical row is the current unprocessed revision established above.
    const current = currentData as Partial<WahooAPIWorkoutQueueItemInterface>;
    const activeOwner = `${current.processingOwner || ''}`.trim();
    const leaseExpiresAt = Number(current.processingLeaseExpiresAt || 0);

    if (activeOwner && activeOwner !== processingOwner && leaseExpiresAt > now) {
      return { status: 'busy' };
    }

    transaction.update(queueItem.ref!, {
      processingOwner,
      processingRevision: queueItem.summaryUpdatedAt,
      processingLeaseExpiresAt: now + PROCESSING_LEASE_MS,
    });

    return { status: 'claimed', retryCount: Number(current.retryCount || 0),
      lastError: Array.isArray(current.errors) ? current.errors.slice(-1)[0] : undefined };
  });
}

export async function isClaimedWahooWorkoutQueueRevisionCurrent(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
): Promise<boolean> {
  if (!queueItem.ref) return false;
  const snapshot = await queueItem.ref.get();

  if (!snapshot.exists) return false;
  const current = snapshot.data() as Partial<WahooAPIWorkoutQueueItemInterface>;

  return current.processingOwner === processingOwner
    && current.processingRevision === queueItem.summaryUpdatedAt
    && Number(current.processingLeaseExpiresAt || 0) > Date.now();
}

/** Fence metadata recovery against a newer webhook, history run or worker. */
export async function assertClaimedWahooWorkoutDownloadCurrentInTransaction(
  transaction: admin.firestore.Transaction,
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
): Promise<void> {
  await assertHistoryWrite(transaction);

  if (!queueItem.ref) throw new Error('Wahoo workout download recovery requires a queue reference.');

  const snapshot = await transaction.get(queueItem.ref);
  const current = snapshot.data();

  if (!current || current.processed !== false || !hasSameRevision(current, queueItem)
    || current.firebaseUserID !== queueItem.firebaseUserID || current.wahooUserID !== queueItem.wahooUserID
    || current.workoutID !== queueItem.workoutID || current.FITFileURI !== queueItem.FITFileURI
    || current.processingOwner !== processingOwner || current.processingRevision !== queueItem.summaryUpdatedAt
    || !(Number(current.processingLeaseExpiresAt) > Date.now())) {
    throw new Error('Wahoo workout download changed during recovery.');
  }
}

export async function completeWahooWorkoutQueueRevision(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
  additionalData: Record<string, unknown> = {},
  importPersisted = false,
  beforeDuplicateCompletion?: (transaction: admin.firestore.Transaction) => Promise<void>,
): Promise<QueueResult.Processed> {
  if (!queueItem.ref) throw new Error(`No document reference supplied for Wahoo queue item ${queueItem.id}`);
  const now = Date.now();

  const completed = await admin.firestore().runTransaction(async (transaction) => {
    const deletionGuard = await getUserDeletionGuardStateInTransaction(
      admin.firestore(),
      transaction,
      queueItem.firebaseUserID!,
      now,
    );

    if (deletionGuard.shouldSkip) return false;
    const snapshot = await transaction.get(queueItem.ref!);

    if (!snapshot.exists) return false;
    const current = snapshot.data() as Partial<WahooAPIWorkoutQueueItemInterface>;

    if (current.processingOwner !== processingOwner) return false;

    if (hasSameRevision(current, queueItem)) {
      if (beforeDuplicateCompletion) {
        const lease = getActiveRevisionProcessingLease(current);

        if (current.firebaseUserID !== queueItem.firebaseUserID || current.wahooUserID !== queueItem.wahooUserID
          || current.workoutID !== queueItem.workoutID || lease?.processingOwner !== processingOwner
          || lease.processingRevision !== queueItem.summaryUpdatedAt) return false;
        await assertHistoryWrite(transaction);
        await beforeDuplicateCompletion(transaction);
      }

      transaction.update(queueItem.ref!, {
        processed: true,
        processedAt: now,
        ...additionalData,
        ...clearRevisionProcessingLeaseUpdate(),
      });

      return true;
    }

    // A newer summary arrived while this worker held the lease. Release it and
    // make that revision dispatchable; the older worker must not complete it.
    transaction.update(queueItem.ref!, {
      processed: false,
      dispatchedToCloudTask: null,
      ...clearRevisionProcessingLeaseUpdate(),
    });

    return false;
  });

  // This helper also releases pre-persistence stale/expired claims. A committed
  // processed flag alone is not proof that an event was imported.
  if (completed === true && (importPersisted || additionalData.resultStatus === 'skipped')) {
    recordImportCompletion(queueItem.ref.parent?.id, additionalData);
  }

  return QueueResult.Processed;
}

export async function failWahooWorkoutQueueRevision(
  queueItem: WahooAPIWorkoutQueueItemInterface,
  processingOwner: string,
  error: Error,
  review?: ProviderConflictReview,
  retryMode: 'increment' | 'record_confirmation' | 'defer_confirmation' = 'increment',
): Promise<QueueResult.Processed | QueueResult.RetryIncremented | QueueResult.MovedToDLQ | QueueResult.Deferred | QueueResult.Failed> {
  await currentHistoryExecution()?.beforeRequest();

  if (!queueItem.ref) throw new Error(`No document reference supplied for Wahoo queue item ${queueItem.id}`);

  try {
    const result = await admin.firestore().runTransaction(async (transaction) => {
      await assertHistoryWrite(transaction);

      const deletionGuard = await getUserDeletionGuardStateInTransaction(
        admin.firestore(),
        transaction,
        queueItem.firebaseUserID!,
      );

      if (deletionGuard.shouldSkip) return QueueResult.Processed;
      const snapshot = await transaction.get(queueItem.ref!);

      if (!snapshot.exists) return QueueResult.Processed;
      const current = snapshot.data() as WahooAPIWorkoutQueueItemInterface;

      if (current.processingOwner !== processingOwner) return QueueResult.Processed;

      if (!hasSameRevision(current, queueItem)) {
        transaction.update(queueItem.ref!, {
          processed: false,
          dispatchedToCloudTask: null,
          ...clearRevisionProcessingLeaseUpdate(),
        });

        return QueueResult.Processed;
      }

      if (review && (current.firebaseUserID !== review.uid || current.processed !== false
        || current.wahooUserID !== queueItem.wahooUserID || current.workoutID !== queueItem.workoutID
        || current.dateCreated !== queueItem.dateCreated || current.processingRevision !== queueItem.summaryUpdatedAt
        || wahooDispatchRecoveryGeneration(current) !== wahooDispatchRecoveryGeneration(queueItem)
        || getActiveRevisionProcessingLease(current)?.processingOwner !== processingOwner)) return QueueResult.Processed;

      if (current.FITFileURI !== queueItem.FITFileURI) {
        // A webhook or recovery can refresh the URL without changing the summary revision.
        // Retry the current payload without charging it for a failure against an older URL.
        transaction.update(queueItem.ref!, { dispatchedToCloudTask: null, ...clearRevisionProcessingLeaseUpdate() });

        return QueueResult.Failed;
      }

      if (retryMode === 'defer_confirmation') {
        // A dispatcher can redeliver before the normal minimum backoff. Preserve
        // the first absence observation and let the next scheduled run confirm it.
        transaction.update(queueItem.ref!, { dispatchedToCloudTask: null, ...clearRevisionProcessingLeaseUpdate() });

        return QueueResult.Deferred;
      }

      const retryCount = Number(current.retryCount || 0) + 1;
      const totalRetryCount = Number(current.totalRetryCount || 0) + 1;

      const errors = [...(Array.isArray(current.errors) ? current.errors : []), {
        error: error.message,
        atRetryCount: totalRetryCount,
        date: Date.now(),
      }];

      // A first missing-summary response needs one spaced confirmation even on
      // the final retry. Record this actual attempt while keeping that last slot
      // available; a subsequent ordinary failure still exhausts the budget.
      const reserveConfirmation = retryMode === 'record_confirmation' && retryCount === PROVIDER_MAX_RETRY_COUNT;

      if (isActivityIdentityConflict(error) || (retryCount >= PROVIDER_MAX_RETRY_COUNT && !reserveConfirmation)) {
        const failedItem: Record<string, unknown> = {
          ...current,
          error: error.message,
          errors,
          failedAt: Date.now(),
          originalCollection: WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME,
          context: isActivityIdentityConflict(error) ? error.code : 'MAX_RETRY_REACHED',
          expireAt: getExpireAtTimestamp(TTL_CONFIG.FAILED_JOBS_IN_DAYS),
        };

        delete failedItem.processingOwner;
        delete failedItem.processingRevision;
        delete failedItem.processingLeaseExpiresAt;
        Object.assign(failedItem, review?.fields);
        transaction.set(admin.firestore().collection('failed_jobs').doc(queueItem.id), failedItem);
        transaction.delete(queueItem.ref!);

        return QueueResult.MovedToDLQ;
      }

      transaction.update(queueItem.ref!, {
        retryCount: reserveConfirmation ? retryCount - 1 : retryCount,
        totalRetryCount,
        errors,
        dispatchedToCloudTask: null,
        ...clearRevisionProcessingLeaseUpdate(),
      });

      return reserveConfirmation ? QueueResult.Deferred : QueueResult.RetryIncremented;
    });

    if (result === QueueResult.MovedToDLQ) {
      recordImportCommit(queueItem.ref.parent?.id, 'dead_lettered');

      if (review) await review.capture(queueItem.ref, admin.firestore().collection('failed_jobs').doc(queueItem.id));
    }

    return result;
  } catch (transactionError) {
    if (transactionError instanceof HistoryLifecycleChangedError) throw transactionError;
    logger.error(`Could not update Wahoo retry state for ${queueItem.id}`, transactionError);

    return QueueResult.Failed;
  }
}
