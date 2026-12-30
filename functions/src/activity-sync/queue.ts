import * as admin from 'firebase-admin';
import { isSendWindowOpen } from '../activity-send/policy';
import * as logger from 'firebase-functions/logger';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivityDeliveryRouteId, ActivityDeliverySource } from '../../../shared/activity-sync-routes';
import { getActivitySyncMetadataDocId } from './metadata';
import { enqueueActivitySyncTask, generateIDFromParts } from '../utils';
import { ACTIVITY_SYNC_QUEUE_COLLECTION_NAME } from './constants';
import { ActivitySyncOriginalFileMetadata, ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';
import { getExpireAtTimestamp, TTL_CONFIG } from '../shared/ttl-config';
import {
    getUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError,
} from '../shared/user-deletion-guard';
import {
    markQueueItemDispatchedIfUserActive,
    QueueDispatchMarkerResult,
} from '../queue/dispatch-marker';
import {
    markQueueItemDeletedForUserCleanup,
    QUEUE_CLEANUP_TOMBSTONE_REASONS,
} from '../queue/cleanup-tombstone';
import { canPromotePendingActivitySyncQueueItem } from './queue-promotion';

export interface EnqueueActivitySyncQueueItemParams {
    routeId: ActivityDeliveryRouteId;
    sourceServiceName: ActivityDeliverySource;
    destinationServiceName: ServiceNames;
    userID: string;
    eventID: string;
    sourceActivityID?: string;
    originalFile: ActivitySyncOriginalFileMetadata;
    manual: boolean;
    deliveryMode?: 'automatic' | 'historical' | 'direct';
    sendBatchID?: string;
    sendRowID?: string;
    destinationPinnedProviderUserID?: string;
}

export interface EnqueueActivitySyncQueueItemResult {
    enqueued: boolean;
    queueItemId: string;
    reason?: 'already_pending' | 'already_processed' | 'user_deleted_or_deleting';
    redispatched?: boolean;
}

interface QueueInsertDecision {
    enqueued: boolean;
    queueItemId: string;
    reason?: 'already_pending' | 'already_processed' | 'user_deleted_or_deleting';
    dateCreated?: number;
    shouldDispatchExisting?: boolean;
    recoveryGeneration?: number;
    retryCount?: number;
    totalRetryCount?: number;
}

async function deleteQueueDocAfterDeletionGuard(
    db: admin.firestore.Firestore,
    queueDocRef: admin.firestore.DocumentReference,
    queueItemId: string,
    userID: string,
): Promise<void> {
    try {
        const tombstoneWritten = await markQueueItemDeletedForUserCleanup(
            ACTIVITY_SYNC_QUEUE_COLLECTION_NAME,
            queueItemId,
            QUEUE_CLEANUP_TOMBSTONE_REASONS.UserDeletionGuard,
        );

        if (!tombstoneWritten) {
            logger.error(`[ActivitySync] Failed to write cleanup tombstone for queue item ${queueItemId}; leaving item in place to avoid missing-doc Cloud Task retries.`);

            return;
        }

        await db.recursiveDelete(queueDocRef);
        logger.info(`[ActivitySync] Deleted queue item ${queueItemId} for deleting user ${userID} before Cloud Task dispatch.`);
    } catch (error) {
        logger.error(`[ActivitySync] Failed to delete queue item ${queueItemId} after deletion guard tripped for user ${userID}`, error);
    }
}

async function canDispatchActivitySyncQueueItem(
    db: admin.firestore.Firestore,
    queueDocRef: admin.firestore.DocumentReference,
    queueItemId: string,
    userID: string,
    phase: string,
): Promise<boolean> {
    let deletionGuard;

    try {
        deletionGuard = await getUserDeletionGuardState(db, userID);
    } catch (error) {
        throw new UserDeletionGuardReadError(userID, phase, error);
    }

    if (!deletionGuard.shouldSkip) {
        return true;
    }

    await deleteQueueDocAfterDeletionGuard(db, queueDocRef, queueItemId, userID);

    return false;
}

async function markActivitySyncQueueItemDispatchedIfUserActive(
    queueDocRef: admin.firestore.DocumentReference,
    queueItemId: string,
    userID: string,
    phase: string,
    decision: QueueInsertDecision,
): Promise<QueueDispatchMarkerResult> {
    return markQueueItemDispatchedIfUserActive({
        queueItemDocument: queueDocRef,
        queueItemId,
        userID,
        phase,
        dispatchedAtMs: Math.max(Date.now(), decision.dateCreated || 0),
        logPrefix: 'ActivitySync',
        isCurrent: currentQueueItem => currentQueueItem.processed !== true
            && Number(currentQueueItem.dateCreated) === decision.dateCreated
            && (currentQueueItem.dispatchRecoveryGeneration ?? 0) === (decision.recoveryGeneration ?? 0)
            && Number(currentQueueItem.retryCount ?? 0) === (decision.retryCount ?? 0)
            && Number(currentQueueItem.totalRetryCount ?? 0) === (decision.totalRetryCount ?? 0)
            && currentQueueItem.activitySyncActiveTaskTimestamp == null
            && (currentQueueItem.dispatchedToCloudTask === null
                || currentQueueItem.dispatchedToCloudTask === undefined),
    });
}

export async function buildActivitySyncQueueItemId(
    routeId: ActivityDeliveryRouteId,
    userID: string,
    eventID: string,
): Promise<string> {
    return generateIDFromParts(['activitySync', routeId, userID, eventID]);
}

export async function enqueueActivitySyncQueueItem(
    params: EnqueueActivitySyncQueueItemParams,
): Promise<EnqueueActivitySyncQueueItemResult> {
    const queueItemId = await buildActivitySyncQueueItemId(params.routeId, params.userID, params.eventID);
    const db = admin.firestore();
    const queueDocRef = db.collection(ACTIVITY_SYNC_QUEUE_COLLECTION_NAME).doc(queueItemId);
    const metadataRef = db.doc(`users/${params.userID}/events/${params.eventID}/metaData/${getActivitySyncMetadataDocId(params.routeId)}`);

    const decision = await db.runTransaction(async (transaction): Promise<QueueInsertDecision> => {
        const existingSnapshot = await transaction.get(queueDocRef);
        const metadataSnapshot = params.deliveryMode === 'direct' ? null : await transaction.get(metadataRef);
        let sendRowRef: admin.firestore.DocumentReference | undefined;

        if (params.sendBatchID) {
            const send = await transaction.get(db.doc(`users/${params.userID}/activitySendOperations/${params.sendBatchID}`));

            if (!isSendWindowOpen(send.data())) return { enqueued: false, queueItemId, reason: 'already_processed' };

            if (!params.sendRowID) throw new Error('Activity send row is required.');
            sendRowRef = send.ref.collection('rows').doc(params.sendRowID);
            const source = await transaction.get(sendRowRef);

            if (!source.exists || source.data()?.admitted || source.data()?.removed || source.data()?.excluded) return { enqueued: false, queueItemId, reason: 'already_processed' };
        }

        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, params.userID);
        } catch (error) {
            throw new UserDeletionGuardReadError(params.userID, 'activity_sync_queue_transaction', error);
        }

        if (deletionGuard.shouldSkip) {
            return {
                enqueued: false,
                queueItemId,
                reason: 'user_deleted_or_deleting',
            };
        }

        if (metadataSnapshot?.data()?.status === 'success') {
            return { enqueued: false, queueItemId, reason: 'already_processed' };
        }

        if (existingSnapshot.exists) {
            const existingData = existingSnapshot.data() as Partial<ActivitySyncQueueItemInterface>;

            if (params.sendBatchID && (existingData.destinationUploadID || existingData.providerOperationStartedAt)) return { enqueued: false, queueItemId, reason: 'already_processed' };

            if (!existingData.processed) {
                if (!(params.manual === true && params.deliveryMode === 'historical'
                    && !existingData.sendBatchID && canPromotePendingActivitySyncQueueItem(existingData)
                    && existingData.routeId === params.routeId
                    && existingData.userID === params.userID
                    && existingData.eventID === params.eventID
                    && existingData.sourceServiceName === params.sourceServiceName
                    && existingData.destinationServiceName === params.destinationServiceName)) {
                    return {
                        enqueued: false,
                        queueItemId,
                        reason: 'already_pending',
                        dateCreated: Number(existingData.dateCreated) || Date.now(),
                        shouldDispatchExisting: existingData.dispatchedToCloudTask == null && existingData.activitySyncActiveTaskTimestamp == null,
                        recoveryGeneration: existingData.dispatchRecoveryGeneration,
                        retryCount: Number(existingData.retryCount ?? 0),
                        totalRetryCount: Number(existingData.totalRetryCount ?? 0),
                    };
                }
            }

            if (existingData.resultStatus === 'manual_reconciliation_required'
                || existingData.resultStatus === 'success') {
                return {
                    enqueued: false,
                    queueItemId,
                    reason: 'already_processed',
                };
            }

            if (params.manual !== true) {
                return {
                    enqueued: false,
                    queueItemId,
                    reason: 'already_processed',
                };
            }
        }

        // Replacing an unaccepted automatic row creates a new task generation.
        // In-flight workers from the previous generation then fail their guarded writes.
        const previousDateCreated = existingSnapshot.exists
            ? Number(existingSnapshot.data()?.dateCreated)
            : NaN;

        const dateCreated = Number.isFinite(previousDateCreated)
            ? Math.max(Date.now(), previousDateCreated + 1)
            : Date.now();

        // Bind all new incarnations, including recreation after the previous row was removed.
        const recoveryGeneration = (Number(existingSnapshot.exists ? existingSnapshot.data()?.dispatchRecoveryGeneration : 0) || 0) + 1;

        const queueItem: ActivitySyncQueueItemInterface = {
            id: queueItemId,
            dateCreated,
            processed: false,
            retryCount: 0,
            totalRetryCount: 0,
            errors: [],
            dispatchedToCloudTask: null,
            dispatchRecoveryGeneration: recoveryGeneration,
            expireAt: getExpireAtTimestamp(params.sendBatchID ? TTL_CONFIG.ACTIVITY_SEND_QUEUE_IN_DAYS : TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
            routeId: params.routeId,
            sourceServiceName: params.sourceServiceName,
            destinationServiceName: params.destinationServiceName,
            userID: params.userID,
            eventID: params.eventID,
            sourceActivityID: params.sourceActivityID || '',
            originalFile: params.originalFile,
            manual: params.manual === true,
            ...(params.deliveryMode ? { deliveryMode: params.deliveryMode } : {}),
            outboundFingerprintID: null,
            ...(params.sendBatchID ? { sendBatchID: params.sendBatchID, sendRowID: params.sendRowID, destinationPinnedProviderUserID: params.destinationPinnedProviderUserID } : {}),
        };

        transaction.set(queueDocRef, queueItem);

        // Publish the ownership link before any task can run or Stop can inspect it.
        // Concurrent admission then observes the committed row rather than replacing it.
        if (sendRowRef) transaction.update(sendRowRef, { admitted: true, queueId: queueItemId });

        return {
            enqueued: true,
            queueItemId,
            dateCreated,
            recoveryGeneration,
        };
    });

    const dispatchTask = () => {
        const dateCreated = decision.dateCreated || Date.now();

        const recovery = decision.recoveryGeneration
            ? { queueDateCreated: dateCreated, dispatchRecoveryGeneration: decision.recoveryGeneration }
            : null;

        return recovery ? enqueueActivitySyncTask(queueItemId, dateCreated, undefined, recovery) : enqueueActivitySyncTask(queueItemId, dateCreated);
    };

    if (decision.enqueued) {
        if (!(await canDispatchActivitySyncQueueItem(db, queueDocRef, queueItemId, params.userID, 'activity_sync_queue_dispatch_new'))) {
            return {
                enqueued: false,
                queueItemId,
                reason: 'user_deleted_or_deleting',
            };
        }

        const wasTaskEnqueued = await dispatchTask();

        if (wasTaskEnqueued) {
            const markerResult = await markActivitySyncQueueItemDispatchedIfUserActive(
                queueDocRef,
                queueItemId,
                params.userID,
                'activity_sync_queue_mark_new_dispatched',
                decision,
            );

            if (markerResult === QueueDispatchMarkerResult.SkippedDeletedUser) {
                return {
                    enqueued: false,
                    queueItemId,
                    reason: 'user_deleted_or_deleting',
                };
            }
        }

        return {
            enqueued: true,
            queueItemId,
        };
    }

    let redispatched = false;

    if (decision.shouldDispatchExisting) {
        if (!(await canDispatchActivitySyncQueueItem(db, queueDocRef, queueItemId, params.userID, 'activity_sync_queue_redispatch_existing'))) {
            return {
                enqueued: false,
                queueItemId,
                reason: 'user_deleted_or_deleting',
            };
        }

        const wasTaskEnqueued = await dispatchTask();

        if (wasTaskEnqueued) {
            const markerResult = await markActivitySyncQueueItemDispatchedIfUserActive(
                queueDocRef,
                queueItemId,
                params.userID,
                'activity_sync_queue_mark_existing_dispatched',
                decision,
            );

            if (markerResult === QueueDispatchMarkerResult.SkippedDeletedUser) {
                return {
                    enqueued: false,
                    queueItemId,
                    reason: 'user_deleted_or_deleting',
                };
            }

            redispatched = true;
        }
    }

    return {
        enqueued: false,
        queueItemId,
        reason: decision.reason,
        redispatched: redispatched ? true : undefined,
    };
}
