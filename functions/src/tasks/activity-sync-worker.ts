import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import {
    ACTIVITY_SYNC_TASK_RATE_LIMITS,
    PROVIDER_CLOUD_TASK_RETRY_CONFIG,
    getCloudTaskRetryBackoffSeconds,
} from '../shared/queue-config';
import { enqueueActivitySyncTask, getActivitySyncTaskId, type ActivitySyncTaskRecovery } from '../shared/cloud-tasks';
import { QueueResult } from '../queue-utils';
import { ACTIVITY_SYNC_QUEUE_COLLECTION_NAME, isPendingCOROSGenericActivityUpload } from '../activity-sync/constants';
import { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';
import { processActivitySyncQueueItem } from '../activity-sync/process-queue-item';
import { isQueueItemDeletedForUserCleanup } from '../queue/cleanup-tombstone';
import { shouldSkipQueueWorkForDeletedUser } from '../queue/user-deletion-skip';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { activityDeliveryFailureOutcome, recordActivityDeliveryAttempt, type ActivityDeliveryAttempt } from '../activity-sync/monitoring';
import { WAHOO_RATE_LIMIT_MAX_RESET_SECONDS } from '../wahoo/rate-limit';

interface ActivitySyncTaskPayload extends Partial<ActivitySyncTaskRecovery> {
    queueItemId: string;
}

const MAX_RETRY_REASON_LENGTH = 300;
const PENDING_STATUS_POLL_SCHEDULING_GRACE_MS = 5 * 1000;

interface PendingProviderStatusPollOptions {
    currentTaskId?: string;
    reschedulingExistingPoll?: boolean;
    scheduledAtMs?: number;
    rateLimited?: boolean;
}

function hasExpectedProviderStatusPollResumeState(
    queueItem: ActivitySyncQueueItemInterface,
): boolean {
    if (!queueItem.destinationUploadID) {
        return false;
    }

    if (queueItem.destinationServiceName === ServiceNames.WahooAPI) {
        return true;
    }

    return queueItem.destinationServiceName === ServiceNames.COROSAPI
        && !!queueItem.destinationProviderUserID;
}

function getPendingProviderLabel(destinationServiceName: ServiceNames): string {
    switch (destinationServiceName) {
        case ServiceNames.COROSAPI:
            return 'COROS';
        case ServiceNames.WahooAPI:
            return 'Wahoo';
        default:
            return `${destinationServiceName}`;
    }
}

function getScheduledProviderStatusPollAtMs(
    queueItem: ActivitySyncQueueItemInterface,
    nowMs = Date.now(),
): number | null {
    // The retry transition records the planned poll time in the dispatch marker
    // before this worker acknowledges. Use that durable due time so a delayed
    // task does not drift from the cadence protected by the dispatcher.
    const scheduledAtMs = Number(queueItem.dispatchedToCloudTask);
    const remainingDelayMs = scheduledAtMs - nowMs;

    return (
        Number.isFinite(scheduledAtMs)
        && remainingDelayMs > 0
        && remainingDelayMs <= (queueItem.destinationServiceName === ServiceNames.WahooAPI
            ? WAHOO_RATE_LIMIT_MAX_RESET_SECONDS + 60
            : PROVIDER_CLOUD_TASK_RETRY_CONFIG.maxBackoffSeconds) * 1000
    ) ? Math.floor(scheduledAtMs) : null;
}

function getScheduledExpectedProviderStatusPollAtMs(
    queueItem: ActivitySyncQueueItemInterface,
    nowMs = Date.now(),
    currentTaskId?: string,
): number | null {
    const genericRestart = isPendingCOROSGenericActivityUpload(queueItem);

    if (!hasExpectedProviderStatusPollResumeState(queueItem) && queueItem.destinationServiceName !== ServiceNames.WahooAPI && !genericRestart) {
        return null;
    }

    const scheduledAtMs = getScheduledProviderStatusPollAtMs(queueItem, nowMs);

    if (scheduledAtMs !== null && currentTaskId && (queueItem.destinationServiceName === ServiceNames.WahooAPI || genericRestart)) {
        // A different delivery can safely restore even a near-due quota task.
        // The scheduled task itself must process, never deduplicate against
        // its own active name and acknowledge away its only remaining work.
        return currentTaskId === getActivitySyncTaskId(queueItem.id, scheduledAtMs, queueItem.dispatchRecoveryGeneration) ? null : scheduledAtMs;
    }

    // A Cloud Task that is at (or very close to) its due time must perform the
    // poll. Re-enqueueing its own deterministic task name would be deduped
    // while the current task is still running.
    return scheduledAtMs !== null
        && (scheduledAtMs - nowMs) > PENDING_STATUS_POLL_SCHEDULING_GRACE_MS
        ? scheduledAtMs
        : null;
}

function getProviderStatusPollDelaySeconds(
    queueItem: ActivitySyncQueueItemInterface,
    nowMs = Date.now(),
): number {
    const scheduledAtMs = getScheduledProviderStatusPollAtMs(queueItem, nowMs);

    if (scheduledAtMs !== null) {
        return Math.max(1, Math.ceil((scheduledAtMs - nowMs) / 1000));
    }

    return getCloudTaskRetryBackoffSeconds(queueItem.retryCount);
}

async function enqueuePendingProviderStatusPoll(
    queueItem: ActivitySyncQueueItemInterface,
    queueItemId: string,
    options: PendingProviderStatusPollOptions = {},
): Promise<void> {
    const providerLabel = getPendingProviderLabel(queueItem.destinationServiceName);

    if (await shouldSkipQueueWorkForDeletedUser(
        queueItem.userID,
        queueItem.destinationServiceName,
        queueItemId,
        'before_activity_sync_pending_status_poll_enqueue',
    )) {
        logger.info(`[ActivitySyncTaskWorker] Skipping pending ${providerLabel} status poll for item ${queueItemId} because the account is deleted or deleting.`);

        return;
    }

    const nowMs = Date.now();
    // Keep the due time captured before the deletion guard. If that guard
    // spans the due time, falling back to the regular retry delay would defer
    // an already-due status poll by another full backoff period.
    const explicitScheduledAtMs = Number(options.scheduledAtMs);

    const scheduledAtMs = Number.isFinite(explicitScheduledAtMs) && explicitScheduledAtMs > 0
        ? Math.floor(explicitScheduledAtMs)
        : getScheduledProviderStatusPollAtMs(queueItem, nowMs);

    const pollDelaySeconds = scheduledAtMs !== null
        ? Math.max(1, Math.ceil((scheduledAtMs - nowMs) / 1000))
        : getProviderStatusPollDelaySeconds(queueItem, nowMs);

    const genericRestart = isPendingCOROSGenericActivityUpload(queueItem);

    if ((queueItem.destinationServiceName === ServiceNames.WahooAPI || genericRestart)
        && options.currentTaskId === getActivitySyncTaskId(queueItemId, scheduledAtMs ?? nowMs, queueItem.dispatchRecoveryGeneration)) {
        // A duplicate of this active task is not a durable follow-up. Retain
        // transport recovery, including when expiry clamps the next deadline.
        throw new Error(`${providerLabel} activity handoff cannot acknowledge its own active task.`);
    }

    const recovery = queueItem.dispatchRecoveryGeneration
        ? { queueDateCreated: queueItem.dateCreated, dispatchRecoveryGeneration: queueItem.dispatchRecoveryGeneration }
        : null;

    const taskEnqueued = await enqueueActivitySyncTask(
        queueItemId,
        scheduledAtMs ?? nowMs,
        pollDelaySeconds,
        ...(recovery ? [recovery] as const : []),
    );

    if (genericRestart) {
        return;
    }

    logger.info(queueItem.destinationServiceName === ServiceNames.WahooAPI
        ? '[ActivitySyncTaskWorker] Wahoo activity work is deferred; retry is scheduled.'
        : `[ActivitySyncTaskWorker] ${providerLabel} activity upload is still processing; status poll is scheduled.`, {
        queueItemId,
        destinationServiceName: queueItem.destinationServiceName,
        providerState: 'pending',
        ...(queueItem.destinationServiceName === ServiceNames.COROSAPI ? { providerStatus: 1 } : {}),
        pollDelaySeconds,
        retryCount: queueItem.retryCount,
        taskEnqueued,
        ...(options.rateLimited ? { retryReason: 'rate_limit' } : {}),
        ...(options.reschedulingExistingPoll ? { reschedulingExistingPoll: true } : {}),
    });
}

function getActivitySyncWorkerTaskTimestamp(queueItem: ActivitySyncQueueItemInterface, taskId?: string): number | undefined {
    const match = taskId?.match(/-(\d+)(?:-recovery-\d+)?$/);
    const timestamp = Number(match?.[1]);

    return Number.isSafeInteger(timestamp) && timestamp >= 0
        && getActivitySyncTaskId(queueItem.id, timestamp, queueItem.dispatchRecoveryGeneration) === taskId ? timestamp : undefined;
}

function getSafeRetryReason(queueItem: ActivitySyncQueueItemInterface): string | undefined {
    const errors = Array.isArray(queueItem.errors) ? queueItem.errors : [];
    const latestError = errors[errors.length - 1];
    const message = `${latestError?.error || ''}`.trim();

    if (!message) {
        return undefined;
    }

    return message
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
        .replace(/\b(access_token|refresh_token|id_token|client_secret|authorization|token|api[_-]?key|x-sig|signature|sig)=([^&\s]+)/gi, '$1=[redacted]')
        .replace(/\b(access_token|refresh_token|id_token|client_secret|authorization|token|api[_-]?key|x-sig|signature|sig)["']?\s*:\s*["'][^"']+["']/gi, '$1: "[redacted]"')
        .replace(/https?:\/\/[^\s]+/gi, '[url]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_RETRY_REASON_LENGTH);
}

export const processActivitySyncTask = onTaskDispatched<ActivitySyncTaskPayload>({
    retryConfig: PROVIDER_CLOUD_TASK_RETRY_CONFIG,
    rateLimits: ACTIVITY_SYNC_TASK_RATE_LIMITS,
    secrets: FUNCTION_SECRET_BINDINGS.processActivitySyncTask,
    memory: '1GiB',
    timeoutSeconds: 540,
    region: FUNCTIONS_REGION,
}, async (request) => {
    const startedAt = Date.now();
    let observedItem: unknown;
    let outcome: ActivityDeliveryAttempt = 'failed';
    let committedRetry = false;

    try {
        const { queueItemId, queueDateCreated, dispatchRecoveryGeneration } = request.data;
        logger.info(`[ActivitySyncTaskWorker] Starting task for queue item ${queueItemId}`);

        const queueRef = admin.firestore().collection(ACTIVITY_SYNC_QUEUE_COLLECTION_NAME).doc(queueItemId);
        const queueDoc = await queueRef.get();

        if (!queueDoc.exists) {
            const failedJobDoc = await admin.firestore().collection('failed_jobs').doc(queueItemId).get();

            if (failedJobDoc.exists) {
                outcome = 'already_failed';
                logger.warn(`[ActivitySyncTaskWorker] Queue item ${queueItemId} not found in ${ACTIVITY_SYNC_QUEUE_COLLECTION_NAME} but exists in failed_jobs. Stopping retry.`);

                return;
            }

            if (await isQueueItemDeletedForUserCleanup(ACTIVITY_SYNC_QUEUE_COLLECTION_NAME, queueItemId)) {
                outcome = 'cleanup_removed';
                logger.warn(`[ActivitySyncTaskWorker] Queue item ${queueItemId} was deleted during queue cleanup. Stopping retry.`);

                return;
            }

            throw new Error(`[ActivitySyncTaskWorker] Queue item ${queueItemId} not found in ${ACTIVITY_SYNC_QUEUE_COLLECTION_NAME}`);
        }

        const queueItem = queueDoc.data() as ActivitySyncQueueItemInterface | undefined;
        observedItem = queueItem;

        if (!queueItem) {
            throw new Error(`[ActivitySyncTaskWorker] Queue item ${queueItemId} has no data.`);
        }

        if (queueItem.processed) {
            outcome = 'already_processed';
            logger.info(`[ActivitySyncTaskWorker] Item ${queueItemId} already processed, skipping.`);

            return;
        }

        if ((dispatchRecoveryGeneration ?? 0) !== (queueItem.dispatchRecoveryGeneration ?? 0)
            || ((dispatchRecoveryGeneration || queueDateCreated !== undefined) && queueDateCreated !== queueItem.dateCreated)) {
            outcome = 'stale';
            logger.info(`[ActivitySyncTaskWorker] Acknowledged superseded dispatch for item ${queueItemId}.`);

            return;
        }

        try {
            const processingQueueItem = Object.assign({
                id: queueDoc.id,
                ref: queueDoc.ref,
            }, queueItem) as ActivitySyncQueueItemInterface;

            const taskTimestamp = getActivitySyncWorkerTaskTimestamp(processingQueueItem, request.id);

            // Older legacy tasks may lack the creation timestamp in their payload.
            // A canonical task name from before this row existed cannot own it.
            if (taskTimestamp !== undefined && taskTimestamp < processingQueueItem.dateCreated) {
                outcome = 'stale';
                logger.info(`[ActivitySyncTaskWorker] Acknowledged task from an older queue incarnation for item ${queueItemId}.`);

                return;
            }

            const scheduledProviderStatusPollAtMs = getScheduledExpectedProviderStatusPollAtMs(processingQueueItem, Date.now(), request.id);

            if (scheduledProviderStatusPollAtMs !== null) {
                // The prior worker committed the retry transition but its response
                // may have been retried before the planned poll is due. Re-enqueue
                // the same deterministic delayed task rather than polling the provider
                // early and consuming another polling budget entry.
                await enqueuePendingProviderStatusPoll(processingQueueItem, queueItemId, {
                    currentTaskId: request.id,
                    scheduledAtMs: scheduledProviderStatusPollAtMs,
                    reschedulingExistingPoll: true,
                });
                outcome = hasExpectedProviderStatusPollResumeState(processingQueueItem) ? 'provider_pending' : 'deferred';

                return;
            }

            const activeTaskTimestamp = processingQueueItem.activitySyncActiveTaskTimestamp;

            // Older same-generation deliveries must not bypass the transport backoff
            // of a delayed task. The next scheduled poll is still allowed to take over.
            if (activeTaskTimestamp != null && processingQueueItem.dispatchedToCloudTask == null
                && taskTimestamp !== activeTaskTimestamp) {
                outcome = 'stale';
                logger.info(`[ActivitySyncTaskWorker] Acknowledged superseded active task for item ${queueItemId}.`);

                return;
            }

            const result = taskTimestamp !== undefined && taskTimestamp !== processingQueueItem.dateCreated
                ? await processActivitySyncQueueItem(processingQueueItem, undefined, taskTimestamp)
                : await processActivitySyncQueueItem(processingQueueItem);

            switch (result) {
                case QueueResult.Processed:
                    outcome = 'acknowledged';
                    logger.info(`[ActivitySyncTaskWorker] Successfully processed item ${queueItemId}`);
                    break;
                case QueueResult.AcknowledgedStale:
                    outcome = 'stale';
                    logger.info(`[ActivitySyncTaskWorker] Acknowledged stale delivery for item ${queueItemId}; this worker did not mark it processed.`);
                    break;
                case QueueResult.Skipped:
                    outcome = 'manual_reconciliation';
                    logger.error(`[ActivitySyncTaskWorker] Item ${queueItemId} requires manual reconciliation; stopping automatic retries.`);
                    break;
                case QueueResult.Deferred:
                    outcome = 'deferred';
                    logger.warn(`[ActivitySyncTaskWorker] Deferred item ${queueItemId}; it remains queued for a future dispatcher run.`);
                    break;
                case QueueResult.ProviderStatusPending: {
                    await enqueuePendingProviderStatusPoll(processingQueueItem, queueItemId, { currentTaskId: request.id });
                    outcome = 'provider_pending';
                    break;
                }

                case QueueResult.ProviderQuotaDeferred: {
                    const scheduledAtMs = processingQueueItem.dispatchedToCloudTask;

                    if (typeof scheduledAtMs !== 'number' || !Number.isSafeInteger(scheduledAtMs)
                        || scheduledAtMs <= 0 || scheduledAtMs > Date.now() + (WAHOO_RATE_LIMIT_MAX_RESET_SECONDS + 60) * 1000
                        || processingQueueItem.destinationServiceName !== ServiceNames.WahooAPI) {
                        throw new Error('Wahoo cooldown deferral is missing a valid delayed-task deadline.');
                    }

                    await enqueuePendingProviderStatusPoll(processingQueueItem, queueItemId, { currentTaskId: request.id, scheduledAtMs, rateLimited: true });
                    outcome = 'deferred';
                    break;
                }

                case QueueResult.MovedToDLQ:
                    outcome = 'dead_lettered';
                    logger.warn(`[ActivitySyncTaskWorker] Item ${queueItemId} was moved to DLQ.`);
                    break;
                case QueueResult.RetryIncremented: {
                    // A quota rejection committed a future dispatch marker. Ack
                    // only after its delayed task is present; transport retries
                    // will reuse that marker and deterministic task name.
                    const genericRestart = isPendingCOROSGenericActivityUpload(processingQueueItem);

                    const scheduledAtMs = processingQueueItem.destinationServiceName === ServiceNames.WahooAPI || genericRestart
                        ? getScheduledProviderStatusPollAtMs(processingQueueItem) : null;

                    if (scheduledAtMs !== null) {
                        await enqueuePendingProviderStatusPoll(processingQueueItem, queueItemId, { currentTaskId: request.id, scheduledAtMs, rateLimited: !genericRestart });
                        outcome = genericRestart ? 'retry' : 'deferred';
                        break;
                    }

                    outcome = 'retry';
                    committedRetry = true;
                    const retryReason = getSafeRetryReason(processingQueueItem);
                    logger.warn(`[ActivitySyncTaskWorker] Item ${queueItemId} failed and retry count was incremented.`, {
                        ...(retryReason ? { retryReason } : {}),
                    });
                    throw new Error(`Item ${queueItemId} failed and was scheduled for retry${retryReason ? `: ${retryReason}` : '.'}`);
                }

                case QueueResult.Failed:
                    logger.error(`[ActivitySyncTaskWorker] Fatal failure updating state for item ${queueItemId}`);
                    throw new Error(`Fatal failure updating state for activity sync item ${queueItemId}`);
                default:
                    logger.error(`[ActivitySyncTaskWorker] Unexpected result for item ${queueItemId}: ${result}`);
                    throw new Error(`Unexpected result for activity sync item ${queueItemId}: ${result}`);
            }
        } catch (error) {
            logger.error(`[ActivitySyncTaskWorker] Error processing item ${queueItemId}:`, error);
            throw error;
        }
    } catch (error) {
        if (!committedRetry) outcome = activityDeliveryFailureOutcome(error);
        throw error;
    } finally {
        recordActivityDeliveryAttempt(observedItem, outcome, Date.now() - startedAt);
    }
});
