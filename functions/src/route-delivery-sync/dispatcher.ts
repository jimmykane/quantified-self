import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { hasComplimentaryPro } from '../../../shared/complimentary-pro';
import { readComplimentaryProStatus } from '../stripe/complimentary-pro';
import * as functions from 'firebase-functions/v1';
import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { MAX_PENDING_TASKS, QUEUE_SCHEDULE } from '../shared/queue-config';
import { RouteDeliverySyncQueueItemInterface } from '../queue/queue-item.interface';
import { ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME } from './constants';
import { config } from '../config';
import { enqueueRouteDeliverySyncTask, getCloudTaskQueueDepthForQueue } from '../utils';
import { getUserDeletionGuardState } from '../shared/user-deletion-guard';
import { PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER } from '../queue-utils';
import {
    markQueueItemDispatchedIfUserActive,
    QueueDispatchMarkerResult,
} from '../queue/dispatch-marker';
import {
    markQueueItemDeletedForUserCleanup,
    QUEUE_CLEANUP_TOMBSTONE_REASONS,
} from '../queue/cleanup-tombstone';
import { recordRouteDispatchFailure, recordRouteQueueDispatch } from '../routes/monitoring';
import { observeRouteQueues, recordRouteQueuesUnavailable } from '../routes/monitoring-probe';

const ROUTE_DELIVERY_SYNC_REDISPATCH_STALE_MS = 2 * 60 * 60 * 1000;
const MAX_ROUTE_DELIVERY_SYNC_QUEUE_SCAN = 500;
const ROUTE_DELIVERY_SYNC_RECONCILIATION_PAGE_SIZE = 100;

function toDispatchTimestamp(value: unknown): number | null {
    const timestamp = Number(value);

    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

function toDateCreatedTimestamp(value: unknown): number {
    const timestamp = Number(value);

    return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : 0;
}

function toUserID(value: unknown): string | null {
    const userID = `${value || ''}`.trim();

    return userID.length > 0 ? userID : null;
}

async function deleteRouteDeliverySyncCandidateBeforeDispatch(
    doc: admin.firestore.QueryDocumentSnapshot,
    reason: string,
): Promise<void> {
    try {
        const tombstoneWritten = await markQueueItemDeletedForUserCleanup(
            ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME,
            doc.id,
            QUEUE_CLEANUP_TOMBSTONE_REASONS.DispatcherCleanup,
        );

        if (!tombstoneWritten) {
            recordRouteDispatchFailure('delivery', doc.data(), 'reconciliation', 'cleanup');
            logger.error(`[RouteDeliverySyncDispatcher] Failed to write cleanup tombstone for ${doc.id}; leaving queue item in place to avoid missing-doc Cloud Task retries.`);

            return;
        }

        await admin.firestore().recursiveDelete(doc.ref);
        logger.info(`[RouteDeliverySyncDispatcher] Deleted queue item ${doc.id} instead of dispatching: ${reason}.`);
    } catch (error) {
        recordRouteDispatchFailure('delivery', doc.data(), 'reconciliation', 'cleanup');
        logger.error(`[RouteDeliverySyncDispatcher] Failed to delete queue item ${doc.id} before dispatch after ${reason}`, error);
    }
}

async function shouldDispatchRouteDeliverySyncCandidate(
    doc: admin.firestore.QueryDocumentSnapshot,
    userID: string | null,
): Promise<boolean> {
    if (!userID) {
        await deleteRouteDeliverySyncCandidateBeforeDispatch(doc, 'missing userID');

        return false;
    }

    try {
        const deletionGuard = await getUserDeletionGuardState(admin.firestore(), userID);

        if (!deletionGuard.shouldSkip) {
            return true;
        }

        await deleteRouteDeliverySyncCandidateBeforeDispatch(doc, `user ${userID} is missing or deletion is in progress`);

        return false;
    } catch (error) {
        recordRouteDispatchFailure('delivery', doc.data(), 'reconciliation', 'guard');
        logger.error(`[RouteDeliverySyncDispatcher] Failed to check deletion guard for queue item ${doc.id} and user ${userID}; leaving item undispatched for a future run.`, error);

        return false;
    }
}

export async function reconcileRouteDeliverySyncQueueDispatches(nowMs = Date.now()): Promise<{
    inspected: number;
    dispatched: number;
    skippedRecent: number;
}> {
    const cloudTaskQueueId = config.cloudtasks.routeDeliverySyncQueue;
    const pendingCloudTasks = await getCloudTaskQueueDepthForQueue(cloudTaskQueueId, true);

    if (pendingCloudTasks >= MAX_PENDING_TASKS) {
        logger.info(`[RouteDeliverySyncDispatcher] Queue busy (${pendingCloudTasks} pending tasks), skipping dispatch reconciliation.`);

        return {
            inspected: 0,
            dispatched: 0,
            skippedRecent: 0,
        };
    }

    const availableSlots = Math.max(0, MAX_PENDING_TASKS - pendingCloudTasks);

    if (availableSlots === 0) {
        return {
            inspected: 0,
            dispatched: 0,
            skippedRecent: 0,
        };
    }

    const scanLimit = MAX_ROUTE_DELIVERY_SYNC_QUEUE_SCAN;
    const pageSize = Math.min(ROUTE_DELIVERY_SYNC_RECONCILIATION_PAGE_SIZE, MAX_ROUTE_DELIVERY_SYNC_QUEUE_SCAN, MAX_PENDING_TASKS);
    const scannedDocs: admin.firestore.QueryDocumentSnapshot[] = [];
    let pageCursor: admin.firestore.QueryDocumentSnapshot | undefined;

    while (scannedDocs.length < scanLimit) {
        const remainingScanCapacity = scanLimit - scannedDocs.length;
        const currentPageSize = Math.min(pageSize, remainingScanCapacity);

        let query = admin.firestore()
            .collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME)
            .where('processed', '==', false)
            .orderBy('dateCreated', 'asc')
            .limit(currentPageSize);

        if (pageCursor) {
            query = query.startAfter(pageCursor);
        }

        const pageSnapshot = await query.get();

        if (pageSnapshot.empty) {
            break;
        }

        scannedDocs.push(...pageSnapshot.docs);

        if (pageSnapshot.docs.length < currentPageSize) {
            break;
        }

        pageCursor = pageSnapshot.docs[pageSnapshot.docs.length - 1];
    }

    if (!scannedDocs.length) {
        return {
            inspected: 0,
            dispatched: 0,
            skippedRecent: 0,
        };
    }

    const candidates = scannedDocs
        .map((doc) => {
            const data = doc.data() as Partial<RouteDeliverySyncQueueItemInterface>;
            const dispatchedToCloudTask = toDispatchTimestamp(data.dispatchedToCloudTask);
            const isUndispatched = dispatchedToCloudTask === null;
            const isProviderOperationClaim = dispatchedToCloudTask === PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER;
            const providerOperationStartedAt = toDispatchTimestamp(data.providerOperationStartedAt);

            const dispatchAgeTimestamp = isProviderOperationClaim
                ? providerOperationStartedAt
                : dispatchedToCloudTask;

            const isStale = !isUndispatched && (
                dispatchAgeTimestamp === null
                || (nowMs - dispatchAgeTimestamp) >= ROUTE_DELIVERY_SYNC_REDISPATCH_STALE_MS
            );

            return {
                doc,
                isUndispatched,
                isStale,
                isProviderOperationClaim,
                dispatchedToCloudTask,
                dispatchAgeTimestamp,
                dateCreated: toDateCreatedTimestamp(data.dateCreated),
                userID: toUserID(data.userID),
            };
        })
        .sort((left, right) => {
            const leftPriority = left.isUndispatched ? 0 : (left.isStale ? 1 : 2);
            const rightPriority = right.isUndispatched ? 0 : (right.isStale ? 1 : 2);

            if (leftPriority !== rightPriority) {
                return leftPriority - rightPriority;
            }

            return (left.dispatchAgeTimestamp || 0) - (right.dispatchAgeTimestamp || 0);
        });

    let dispatched = 0;
    let skippedRecent = 0;
    const dispatchLimit = Math.min(availableSlots, candidates.length);

    for (const candidate of candidates) {
        if (dispatched >= dispatchLimit) {
            break;
        }

        if (!candidate.isUndispatched && !candidate.isStale) {
            skippedRecent += 1;
            continue;
        }

        let phase: 'enqueue' | 'marker' = 'enqueue';

        try {
            if (!(await shouldDispatchRouteDeliverySyncCandidate(candidate.doc, candidate.userID))) {
                continue;
            }

            const wasTaskEnqueued = await enqueueRouteDeliverySyncTask(candidate.doc.id, candidate.dateCreated);

            if (!wasTaskEnqueued) {
                logger.info(`[RouteDeliverySyncDispatcher] Task not enqueued for ${candidate.doc.id}; leaving dispatch marker unchanged.`);
                continue;
            }

            if (!candidate.userID) {
                continue;
            }

            if (candidate.isProviderOperationClaim) {
                // Preserve the claim so the worker resumes persisted provider
                // state or fails closed; replacing it with a dispatch timestamp
                // would allow the provider create/upload to run again.
                dispatched += 1;
                continue;
            }

            phase = 'marker';

            const markerResult = await markQueueItemDispatchedIfUserActive({
                queueItemDocument: candidate.doc.ref,
                queueItemId: candidate.doc.id,
                userID: candidate.userID,
                phase: 'route_delivery_sync_dispatch_marker',
                dispatchedAtMs: nowMs,
                logPrefix: 'RouteDeliverySyncDispatcher',
                isCurrent: currentQueueItem => currentQueueItem.processed !== true
                    && toDateCreatedTimestamp(currentQueueItem.dateCreated) === candidate.dateCreated
                    && toDispatchTimestamp(currentQueueItem.dispatchedToCloudTask) === candidate.dispatchedToCloudTask,
            });

            if (markerResult !== QueueDispatchMarkerResult.Marked) {
                continue;
            }

            dispatched += 1;
        } catch (error) {
            recordRouteDispatchFailure('delivery', candidate.doc.data(), 'reconciliation', phase);
            logger.error(`[RouteDeliverySyncDispatcher] Failed to dispatch queue item ${candidate.doc.id}`, error);
        }
    }

    return {
        inspected: candidates.length,
        dispatched,
        skippedRecent,
    };
}

export const dispatchRouteDeliverySyncQueue = functions.region(FUNCTIONS_REGION).runWith({
    timeoutSeconds: 300,
    memory: '256MB',
    maxInstances: 1,
}).pubsub.schedule(QUEUE_SCHEDULE).onRun(async () => {
    try {
        const result = await reconcileRouteDeliverySyncQueueDispatches();
        recordRouteQueueDispatch('delivery', 'completed');
        logger.info('[RouteDeliverySyncDispatcher] Reconciliation completed', result);
    } catch (error) {
        recordRouteQueueDispatch('delivery', 'failed');
        throw error;
    } finally {
        try {
            await observeRouteQueues(admin.firestore(), async uid => {
                try {
                    const claims = (await admin.auth().getUser(uid)).customClaims;

                    return claims?.stripeRole === 'pro' || typeof claims?.gracePeriodUntil === 'number' && claims.gracePeriodUntil > Date.now()
                        || hasComplimentaryPro(await readComplimentaryProStatus(admin.firestore(), uid));
                } catch (error) {
                    if ((error as { code?: string }).code === 'auth/user-not-found') return false;
                    throw error;
                }
            });
        } catch { recordRouteQueuesUnavailable(); }
    }
});
