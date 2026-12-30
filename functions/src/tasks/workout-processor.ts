import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { parseWorkoutQueueItemForServiceName } from '../queue';
import { getServiceWorkoutQueueName } from '../shared/queue-names';
import { PROVIDER_CLOUD_TASK_RETRY_CONFIG } from '../shared/queue-config';
import { markQueueItemSkipped, QUEUE_SKIPPED_REASONS, QueueResult } from '../queue-utils';
import { isQueueItemDeletedForUserCleanup } from '../queue/cleanup-tombstone';
import {
    hasMatchingQueueRevision,
    normalizeQueueRevision,
} from '../queue/revision-identity';
import { FUNCTION_SECRET_BINDINGS } from '../secrets';
import { recordImportAttempt, type ImportAttemptOutcome } from '../queue/import-monitoring';

function normalizeDispatchRecoveryGeneration(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : null;
}

/**
 * Task worker that processes a single workout queue item.
 * This is triggered via a Cloud Task.
 * Force update: 2025-12-25 21:12
 */
export const processWorkoutTask = onTaskDispatched({
    retryConfig: PROVIDER_CLOUD_TASK_RETRY_CONFIG,
    secrets: FUNCTION_SECRET_BINDINGS.processWorkoutTask,
    memory: '1GiB',
    timeoutSeconds: 540,
    region: FUNCTIONS_REGION,
}, async (request) => {
    const startedAt = Date.now();
    let outcome: ImportAttemptOutcome = 'failed';

    try {
        const {
            queueItemId,
            serviceName,
            queueRevision,
            queueDateCreated,
            dispatchRecoveryGeneration,
        } = request.data as {
            queueItemId: string;
            serviceName: ServiceNames;
            queueRevision?: string;
            queueDateCreated?: number;
            dispatchRecoveryGeneration?: number;
        };

        const collectionName = getServiceWorkoutQueueName(serviceName);
        logger.info(`[TaskWorker] Starting task for ${serviceName} item: ${queueItemId} in collection ${collectionName}`);

        const queueRef = admin.firestore().collection(collectionName).doc(queueItemId);
        const queueDoc = await queueRef.get();

        if (!queueDoc.exists) {
            // Check if the item is in the Dead Letter Queue (failed_jobs)
            // This handles cases where the task retry loop continues even after the item was securely moved to DLQ
            const failedJobDoc = await admin.firestore().collection('failed_jobs').doc(queueItemId).get();

            if (failedJobDoc.exists) {
                outcome = 'already_dead_lettered';
                logger.warn(`[TaskWorker] Queue item ${queueItemId} not found in ${collectionName} but exists in failed_jobs. Stopping retry.`);

                return;
            }

            if (await isQueueItemDeletedForUserCleanup(collectionName, queueItemId)) {
                outcome = 'cleanup_removed';
                logger.info(`[TaskWorker] Queue item ${queueItemId} in ${collectionName} was deleted during account cleanup. Stopping retry.`);

                return;
            }

            // Throw error so Cloud Tasks retries with exponential backoff.
            // This handles race conditions where the task executes before Firestore write propagates.
            throw new Error(`[TaskWorker] Queue item ${queueItemId} not found in ${collectionName}`);
        }

        const queueItem = queueDoc.data();
        const currentQueueRevision = normalizeQueueRevision(queueItem?.queueRevision);
        const expectedQueueRevision = normalizeQueueRevision(queueRevision);
        const expectedQueueDateCreated = Number(queueDateCreated);

        const expectedDispatchRecoveryGeneration = normalizeDispatchRecoveryGeneration(
            dispatchRecoveryGeneration,
        );

        const currentDispatchRecoveryGeneration = normalizeDispatchRecoveryGeneration(
            queueItem?.dispatchRecoveryGeneration,
        ) ?? 0;

        const shouldCheckQueueRevision = expectedQueueRevision !== null
            || ((serviceName === ServiceNames.COROSAPI || serviceName === ServiceNames.GarminAPI || serviceName === ServiceNames.GoogleHealthAPI) && currentQueueRevision !== null)
            || Number.isFinite(expectedQueueDateCreated);

        if (shouldCheckQueueRevision && !hasMatchingQueueRevision({
            currentQueueItem: queueItem || {},
            attemptedQueueItem: { queueRevision: expectedQueueRevision },
            legacyIdentityMatches: Number.isFinite(expectedQueueDateCreated)
                && queueItem?.dateCreated === expectedQueueDateCreated,
        })) {
            outcome = 'stale';
            logger.info(`[TaskWorker] Skipping stale ${serviceName} task for item ${queueItemId}; the queue revision has advanced.`);

            return;
        }

        if (expectedDispatchRecoveryGeneration !== null
            && expectedDispatchRecoveryGeneration < currentDispatchRecoveryGeneration) {
            outcome = 'stale';
            logger.info(`[TaskWorker] Skipping stale ${serviceName} task for item ${queueItemId}; the dispatch recovery generation has advanced.`);

            return;
        }

        if (queueItem?.processed === true) {
            outcome = 'already_processed';
            logger.info(`[TaskWorker] Item ${queueItemId} already processed, skipping.`);

            return;
        }

        try {
            // Process the individual item reusing the core logic
            // We pass null for caches/pendingWrites as this worker focuses on a single item
            // and Cloud Tasks handles the concurrency at the queue level.
            const queueItemForProcessing = Object.assign({
                id: queueItemId,
                ref: queueRef,
            }, queueItem) as any;

            const result = expectedDispatchRecoveryGeneration !== null
                ? await parseWorkoutQueueItemForServiceName(
                    serviceName,
                    queueItemForProcessing,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    expectedDispatchRecoveryGeneration,
                )
                : await parseWorkoutQueueItemForServiceName(serviceName, queueItemForProcessing);

            switch (result) {
                case QueueResult.Processed:
                    outcome = 'acknowledged';
                    logger.info(`[TaskWorker] Successfully processed ${serviceName} item: ${queueItemId}`);
                    break;
                case QueueResult.Skipped:
                    if ((await markQueueItemSkipped(queueItemForProcessing, undefined, QUEUE_SKIPPED_REASONS.WorkerReturnedSkipped)) === QueueResult.Failed) {
                        throw new Error(`Fatal failure updating skipped state for ${serviceName} item: ${queueItemId}`);
                    }

                    logger.warn(`[TaskWorker] Skipped ${serviceName} item ${queueItemId} because the owning user is missing or deletion is in progress.`);
                    outcome = 'acknowledged';
                    break;
                case QueueResult.Deferred:
                    outcome = 'deferred';
                    logger.warn(`[TaskWorker] Deferred ${serviceName} item ${queueItemId}; it remains queued for a future dispatcher run.`);
                    break;
                case QueueResult.TokenRefreshDeferred:
                    outcome = 'token_refresh_deferred';
                    logger.info(`[TaskWorker] Deferred ${serviceName} item ${queueItemId} while another worker refreshes its token.`);
                    break;
                case QueueResult.MovedToDLQ:
                    outcome = 'dead_lettered';
                    logger.warn(`[TaskWorker] Item ${queueItemId} for ${serviceName} was moved to DLQ (failed_jobs).`);
                    break;
                case QueueResult.RetryIncremented:
                    outcome = 'retry';
                    throw new Error(`Item ${queueItemId} failed and was scheduled for retry.`);
                case QueueResult.Failed:
                    throw new Error(`Fatal failure updating state for ${serviceName} item: ${queueItemId}`);

                default:
                    throw new Error(`Unexpected result for ${queueItemId}: ${result}`);
            }

        } catch (error) {
            // Cleanup can remove a row while the worker is still processing it.
            // A marker may outlive that row, so verify that the queue ID is still absent.
            if (await isQueueItemDeletedForUserCleanup(collectionName, queueItemId)
                && (await queueRef.get().catch(() => undefined))?.exists === false) {
                outcome = 'cleanup_removed';
                logger.info(`[TaskWorker] Queue item ${queueItemId} in ${collectionName} was deleted during processing. Stopping retry.`);

                return;
            }

            if (outcome === 'retry') {
                logger.warn(`[TaskWorker] Item ${queueItemId} for ${serviceName} failed and retry count was incremented.`);
            }

            logger.error(`[TaskWorker] Error processing ${serviceName} item ${queueItemId}:`, error);
            // Throwing an error here triggers the Cloud Task retry with exponential backoff
            throw error;
        }
    } finally {
        recordImportAttempt(request.data?.serviceName, outcome, Date.now() - startedAt);
    }
});
