import { CONNECTION_HISTORY_COLLECTION } from '../../connection-history/model';
import { HttpsError } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { onAdminCall } from '../../shared/auth';
import { PROVIDER_MAX_RETRY_COUNT } from '../../shared/queue-config';
import { getCloudTaskQueueStatsForQueue } from '../../utils';
import { GARMIN_API_WORKOUT_QUEUE_COLLECTION_NAME } from '../../garmin/constants';
import { SUUNTOAPP_WORKOUT_QUEUE_COLLECTION_NAME } from '../../suunto/constants';
import { COROSAPI_WORKOUT_QUEUE_COLLECTION_NAME } from '../../coros/constants';
import { GOOGLE_HEALTH_WORKOUT_QUEUE } from '../../google-health/constants';
import { WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME } from '../../wahoo/constants';
import { FUNCTIONS_MANIFEST } from '../../../../shared/functions-manifest';
import { config } from '../../config';
import {
    SPORTS_LIB_REPARSE_HEAVY_REASONS,
    SPORTS_LIB_REPARSE_PROCESSING_TIERS,
    SPORTS_LIB_REPARSE_CHECKPOINT_PATH,
    SPORTS_LIB_ROUTE_REPARSE_RUNTIME_DEFAULTS,
    SPORTS_LIB_REPARSE_TARGET_VERSION,
    resolveSportsLibReparseRuntimeSettings,
} from '../../reparse/sports-lib-reparse.config';
import {
    DERIVED_METRICS_COLLECTION_ID,
    DERIVED_METRICS_ENTRY_TYPES,
    normalizeDerivedMetricKindsStrict,
} from '../../../../shared/derived-metrics';
import { normalizeError } from '../shared/error.utils';
import { toEpochMillis, toSafeNumber } from '../shared/date.utils';
import {
    DerivedMetricsCoordinatorDocData,
    DerivedMetricsCoordinatorStats,
    DerivedMetricsFailurePreview,
    EventReparseFailurePreview,
    GetQueueStatsRequest,
    CloudTaskQueueStats,
    QueueStatsResponse,
    RetrySportsLibReparseHeavyJobRequest,
    RetrySportsLibReparseHeavyJobResponse,
    SportsLibReparseJobDocData,
    SportsLibRouteReparseJobDocData,
} from '../shared/types';
import { ACTIVITY_SYNC_QUEUE_COLLECTION_NAME } from '../../activity-sync/constants';
import { ActivitySyncBreakdownStats } from '../../../../shared/admin-queue-stats';
import { ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME } from '../../route-delivery-sync/constants';
import { ROUTE_SYNC_QUEUE_COLLECTION_NAME } from '../../routes/route-sync.constants';
import { SLEEP_SYNC_QUEUE_COLLECTION_NAME } from '../../sleep/constants';
import { getDisabledSleepProviders } from '../../sleep/provider-flags';
import { SLEEP_PROVIDERS, SleepProvider } from '../../../../shared/sleep';
import { enqueueSportsLibReparseHeavyTask } from '../../shared/cloud-tasks';
import { getUserDeletionGuardState, getUserDeletionGuardStateInTransaction } from '../../shared/user-deletion-guard';
import { getTrainingDeliveryQueueStats } from './training-delivery-queue.stats';

const SPORTS_LIB_REPARSE_JOBS_COLLECTION = 'sportsLibReparseJobs';
const SPORTS_LIB_ROUTE_REPARSE_JOBS_COLLECTION = 'sportsLibRouteReparseJobs';
const SPORTS_LIB_ROUTE_REPARSE_CHECKPOINT_DOC_PATH = 'systemJobs/sportsLibRouteReparse';
const SPORTS_LIB_REPARSE_FAILURE_PREVIEW_LIMIT = 10;
const DERIVED_METRICS_FAILURE_PREVIEW_LIMIT = 10;
const DERIVED_METRICS_STALE_QUEUED_THRESHOLD_MS = 10 * 60 * 1000;
const DERIVED_METRICS_STALE_PROCESSING_THRESHOLD_MS = 15 * 60 * 1000;
const INGESTION_DLQ_PREVIEW_LIMIT = 50;
const ACTIVITY_SYNC_DLQ_PREVIEW_LIMIT = 50;
const ROUTE_DELIVERY_SYNC_DLQ_PREVIEW_LIMIT = 50;
const ROUTE_SYNC_DLQ_PREVIEW_LIMIT = 50;
const SLEEP_SYNC_DLQ_PREVIEW_LIMIT = 50;

const SLEEP_PROVIDER_LABELS: Record<SleepProvider, string> = {
    [SLEEP_PROVIDERS.GarminAPI]: 'Garmin',
    [SLEEP_PROVIDERS.SuuntoApp]: 'Suunto',
    [SLEEP_PROVIDERS.COROSAPI]: 'COROS',
};

const SPORTS_LIB_REPARSE_MANUAL_HEAVY_RETRY_TASK_SUFFIX_PREFIX = 'manual';
const SPORTS_LIB_REPARSE_STALE_PENDING_HEAVY_RETRY_THRESHOLD_MS = 30 * 60 * 1000;

const DERIVED_METRICS_COORDINATOR_STATUSES = ['idle', 'queued', 'processing', 'failed'] as const;

type DerivedMetricsCoordinatorStatus = typeof DERIVED_METRICS_COORDINATOR_STATUSES[number];

function isDerivedMetricsCoordinatorStatus(value: unknown): value is DerivedMetricsCoordinatorStatus {
    return DERIVED_METRICS_COORDINATOR_STATUSES.includes(`${value}` as DerivedMetricsCoordinatorStatus);
}

function toFiniteEpochMs(value: unknown): number | null {
    const epochMs = toEpochMillis(value);

    if (epochMs !== null && Number.isFinite(epochMs)) {
        return epochMs;
    }

    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        return null;
    }

    return numericValue;
}

function toFiniteNumberOrNull(value: unknown): number | null {
    const numericValue = Number(value);

    return Number.isFinite(numericValue) ? numericValue : null;
}

function mapEventReparseOutcome(
    doc: admin.firestore.QueryDocumentSnapshot,
): EventReparseFailurePreview {
    const data = doc.data() as SportsLibReparseJobDocData;
    const targetSportsLibVersion = `${data.targetSportsLibVersion || ''}`;
    const status = `${data.status || ''}`;

    const outcome = status === 'superseded'
        ? 'superseded'
        : (targetSportsLibVersion && targetSportsLibVersion !== SPORTS_LIB_REPARSE_TARGET_VERSION
            ? 'historical_failure'
            : 'active_failure');

    return {
        jobId: doc.id,
        uid: `${data.uid || ''}`,
        eventId: `${data.eventId || ''}`,
        attemptCount: toSafeNumber(data.attemptCount),
        lastError: `${data.lastError || ''}`,
        updatedAt: data.updatedAt || null,
        targetSportsLibVersion,
        outcome,
        supersededBySportsLibVersion: `${data.supersededBySportsLibVersion || ''}` || undefined,
        processingTier: `${data.processingTier || ''}`,
        heavyReason: `${data.heavyReason || ''}`,
        failureReason: `${data.failureReason || ''}`,
        eventDurationMs: toFiniteNumberOrNull(data.eventDurationMs),
    };
}

async function getAdminCloudTaskQueueStats(queueId: string): Promise<CloudTaskQueueStats> {
    try {
        return {
            queueId,
            ...(await getCloudTaskQueueStatsForQueue(queueId)),
        };
    } catch (e) {
        logger.error(`Error getting Cloud Task stats for queue ${queueId}:`, e);

        return {
            queueId,
            pending: 0,
            state: 'UNKNOWN',
            enabled: null,
        };
    }
}

async function getActivitySyncBreakdownStats(
    db: admin.firestore.Firestore,
    field: 'deliveryMode' | 'sourceServiceName',
    value: 'historical' | 'direct' | 'manualUpload',
): Promise<ActivitySyncBreakdownStats> {
    const queue = db.collection(ACTIVITY_SYNC_QUEUE_COLLECTION_NAME).where(field, '==', value);

    const failed = db.collection('failed_jobs')
        .where('originalCollection', '==', ACTIVITY_SYNC_QUEUE_COLLECTION_NAME)
        .where(field, '==', value);

    const count = async (query: admin.firestore.Query, metric: keyof ActivitySyncBreakdownStats): Promise<number | null> => {
        try {
            return (await query.count().get()).data().count;
        } catch (error) {
            logger.error(`[admin/getQueueStats] Failed to count activity sync ${value} ${metric}:`, error);

            return null;
        }
    };

    const [pending, succeeded, stuck, manualReconciliationRequired, dead] = await Promise.all([
        count(queue.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT), 'pending'),
        count(queue.where('resultStatus', '==', 'success'), 'succeeded'),
        count(queue.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT), 'stuck'),
        count(queue.where('resultStatus', '==', 'manual_reconciliation_required'), 'manualReconciliationRequired'),
        count(failed, 'dead'),
    ]);

    return { pending, succeeded, stuck, manualReconciliationRequired, dead };
}

/**
 * Gets aggregated statistics for all workout queues.
 * Uses efficient Firestore count() queries.
 */
export const getQueueStats = onAdminCall<GetQueueStatsRequest, QueueStatsResponse>({
    region: FUNCTIONS_MANIFEST.getQueueStats.region,
    memory: '512MiB',
}, async (request) => {
    const includeAnalysis = request.data?.includeAnalysis ?? false;

    const PROVIDER_QUEUES = {
        'Suunto': [SUUNTOAPP_WORKOUT_QUEUE_COLLECTION_NAME],
        'COROS': [COROSAPI_WORKOUT_QUEUE_COLLECTION_NAME],
        'Garmin': [GARMIN_API_WORKOUT_QUEUE_COLLECTION_NAME],
        'Google Health': [GOOGLE_HEALTH_WORKOUT_QUEUE],
        'Wahoo': [WAHOO_API_WORKOUT_QUEUE_COLLECTION_NAME]
    };

    try {
        const db = admin.firestore();

        const {
            workoutQueue,
            trainingDeliveryQueue,
            activitySyncQueue,
            routeDeliverySyncQueue,
            routeSyncQueue,
            sleepSyncQueue,
            garminHealthBackfillQueue,
            connectionHistoryQueue,
            sportsLibReparseQueue,
            sportsLibReparseHeavyQueue,
            sportsLibRouteReparseQueue,
            derivedMetricsIngressQueue,
            derivedMetricsQueue,
        } = config.cloudtasks;

        const [
            workoutCloudTaskStats,
            trainingDeliveryCloudTaskStats,
            activitySyncCloudTaskStats,
            routeDeliverySyncCloudTaskStats,
            routeSyncCloudTaskStats,
            sleepSyncCloudTaskStats,
            garminHealthBackfillCloudTaskStats,
            connectionHistoryCloudTaskStats,
            sportsLibReparseCloudTaskStats,
            sportsLibReparseHeavyCloudTaskStats,
            sportsLibRouteReparseCloudTaskStats,
            derivedMetricsIngressCloudTaskStats,
            derivedMetricsCloudTaskStats,
        ] = await Promise.all([
            getAdminCloudTaskQueueStats(workoutQueue),
            getAdminCloudTaskQueueStats(trainingDeliveryQueue),
            getAdminCloudTaskQueueStats(activitySyncQueue),
            getAdminCloudTaskQueueStats(routeDeliverySyncQueue),
            getAdminCloudTaskQueueStats(routeSyncQueue),
            getAdminCloudTaskQueueStats(sleepSyncQueue),
            getAdminCloudTaskQueueStats(garminHealthBackfillQueue),
            getAdminCloudTaskQueueStats(connectionHistoryQueue),
            getAdminCloudTaskQueueStats(sportsLibReparseQueue),
            getAdminCloudTaskQueueStats(sportsLibReparseHeavyQueue),
            getAdminCloudTaskQueueStats(sportsLibRouteReparseQueue),
            getAdminCloudTaskQueueStats(derivedMetricsIngressQueue),
            getAdminCloudTaskQueueStats(derivedMetricsQueue),
        ]);

        const reparseCloudTaskDepth = sportsLibReparseCloudTaskStats.pending + sportsLibReparseHeavyCloudTaskStats.pending;

        const totalCloudTaskDepth = workoutCloudTaskStats.pending
            + trainingDeliveryCloudTaskStats.pending
            + activitySyncCloudTaskStats.pending
            + routeDeliverySyncCloudTaskStats.pending
            + routeSyncCloudTaskStats.pending
            + sleepSyncCloudTaskStats.pending
            + garminHealthBackfillCloudTaskStats.pending
            + connectionHistoryCloudTaskStats.pending
            + reparseCloudTaskDepth
            + sportsLibRouteReparseCloudTaskStats.pending
            + derivedMetricsIngressCloudTaskStats.pending
            + derivedMetricsCloudTaskStats.pending;

        const reparseJobsCollection = db.collection(SPORTS_LIB_REPARSE_JOBS_COLLECTION);
        const trainingDeliveryStats = getTrainingDeliveryQueueStats(db, Date.now());
        const routeReparseJobsCollection = db.collection(SPORTS_LIB_ROUTE_REPARSE_JOBS_COLLECTION);

        const [
            reparseTotalJobs,
            reparsePendingJobs,
            reparseProcessingJobs,
            reparseCompletedJobs,
            reparseFailedJobs,
            reparseCurrentTargetFailedJobs,
            reparseSupersededJobs,
            routeReparseTotalJobs,
            routeReparsePendingJobs,
            routeReparseProcessingJobs,
            routeReparseCompletedJobs,
            routeReparseSkippedJobs,
            routeReparseFailedJobs,
        ] = await Promise.all([
            reparseJobsCollection.count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count total reparse jobs:`, e);

                return null;
            }),
            reparseJobsCollection.where('status', '==', 'pending').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count pending reparse jobs:`, e);

                return null;
            }),
            reparseJobsCollection.where('status', '==', 'processing').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count processing reparse jobs:`, e);

                return null;
            }),
            reparseJobsCollection.where('status', '==', 'completed').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count completed reparse jobs:`, e);

                return null;
            }),
            reparseJobsCollection.where('status', '==', 'failed').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count failed reparse jobs:`, e);

                return null;
            }),
            reparseJobsCollection
                .where('status', '==', 'failed')
                .where('targetSportsLibVersion', '==', SPORTS_LIB_REPARSE_TARGET_VERSION)
                .count()
                .get()
                .catch(e => {
                    logger.error(`[admin/getQueueStats] Failed to count current-target failed reparse jobs:`, e);

                    return null;
                }),
            reparseJobsCollection.where('status', '==', 'superseded').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count superseded reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count total route reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.where('status', '==', 'pending').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count pending route reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.where('status', '==', 'processing').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count processing route reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.where('status', '==', 'completed').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count completed route reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.where('status', '==', 'skipped').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count skipped route reparse jobs:`, e);

                return null;
            }),
            routeReparseJobsCollection.where('status', '==', 'failed').count().get().catch(e => {
                logger.error(`[admin/getQueueStats] Failed to count failed route reparse jobs:`, e);

                return null;
            }),
        ]);

        const derivedMetricsCoordinatorSnapshot = await db.collectionGroup(DERIVED_METRICS_COLLECTION_ID)
            .where('entryType', '==', DERIVED_METRICS_ENTRY_TYPES.Coordinator)
            .get()
            .catch(e => {
                // Keep queue observability available even if coordinator aggregation fails (e.g. missing index/transient read issue).
                logger.error('[admin/getQueueStats] Failed to query derived metrics coordinators:', e);

                return null;
            });

        const derivedCoordinatorCounts: DerivedMetricsCoordinatorStats = {
            idle: 0,
            queued: 0,
            processing: 0,
            staleQueued: 0,
            staleProcessing: 0,
            failed: 0,
            total: 0,
        };

        const derivedFailures: DerivedMetricsFailurePreview[] = [];
        const nowMs = Date.now();

        (derivedMetricsCoordinatorSnapshot?.docs || []).forEach((doc) => {
            const rawData = doc.data() as DerivedMetricsCoordinatorDocData;
            const rawStatus = `${rawData.status || ''}`.trim();
            const status = isDerivedMetricsCoordinatorStatus(rawStatus) ? rawStatus : null;
            const generation = Math.max(0, Math.floor(toSafeNumber(rawData.generation)));
            const requestedAtMs = toFiniteEpochMs(rawData.requestedAtMs);
            const startedAtMs = toFiniteEpochMs(rawData.startedAtMs);
            const updatedAtMs = Math.max(0, toFiniteEpochMs(rawData.updatedAtMs) ?? 0);

            const dirtyMetricKinds = normalizeDerivedMetricKindsStrict(
                Array.isArray(rawData.dirtyMetricKinds) ? rawData.dirtyMetricKinds : [],
            );

            const lastError = `${rawData.lastError || ''}`.trim();
            const uid = `${doc.ref.parent?.parent?.id || ''}`.trim();
            derivedCoordinatorCounts.total += 1;

            const queuedSinceMs = requestedAtMs ?? updatedAtMs;
            const processingSinceMs = startedAtMs ?? updatedAtMs;

            const isStaleQueued = status === 'queued'
                && Number.isFinite(queuedSinceMs)
                && (nowMs - queuedSinceMs) >= DERIVED_METRICS_STALE_QUEUED_THRESHOLD_MS;

            const isStaleProcessing = status === 'processing'
                && Number.isFinite(processingSinceMs)
                && (nowMs - processingSinceMs) >= DERIVED_METRICS_STALE_PROCESSING_THRESHOLD_MS;

            // Exclude stale in-flight docs from active queued/processing counts.
            // They remain recoverable via ensure/event-write paths without inflating
            // queue-health dashboards with permanently dormant coordinator docs.
            if (isStaleQueued || isStaleProcessing) {
                if (isStaleQueued) {
                    derivedCoordinatorCounts.staleQueued += 1;
                }

                if (isStaleProcessing) {
                    derivedCoordinatorCounts.staleProcessing += 1;
                }

                return;
            }

            if (status) {
                derivedCoordinatorCounts[status] += 1;
            }

            if (status === 'failed') {
                derivedFailures.push({
                    uid,
                    generation,
                    dirtyMetricKinds,
                    lastError,
                    updatedAtMs,
                });
            }
        });

        if (derivedCoordinatorCounts.staleQueued > 0 || derivedCoordinatorCounts.staleProcessing > 0) {
            logger.warn('[admin/getQueueStats] Classified stale derived-metrics coordinators in queue stats.', {
                staleQueuedCount: derivedCoordinatorCounts.staleQueued,
                staleProcessingCount: derivedCoordinatorCounts.staleProcessing,
            });
        }

        derivedFailures.sort((left, right) => right.updatedAtMs - left.updatedAtMs);

        const checkpointSnapshot = await admin.firestore().doc(SPORTS_LIB_REPARSE_CHECKPOINT_PATH).get().catch(e => {
            logger.error('[admin/getQueueStats] Failed to read sports-lib reparse checkpoint:', e);

            return null;
        });

        const checkpointData = checkpointSnapshot?.data() as Record<string, unknown> | undefined;

        // Do not turn a failed checkpoint read into apparently valid code defaults. The admin UI
        // must be able to distinguish "no persisted setting" from "current setting unavailable"
        // before it offers a write control.
        const effectiveReparseSettings = checkpointSnapshot
            ? resolveSportsLibReparseRuntimeSettings(checkpointData)
            : null;

        const checkpointOverrideCursors = checkpointData?.overrideCursorByUid;

        const overrideCursorByUid = (checkpointOverrideCursors
            && typeof checkpointOverrideCursors === 'object'
            && !Array.isArray(checkpointOverrideCursors))
            ? (checkpointOverrideCursors as Record<string, unknown>)
            : {};

        const overrideUsersInProgress = effectiveReparseSettings?.uidAllowlist
            ? Array.from(effectiveReparseSettings.uidAllowlist)
                .filter(uid => typeof overrideCursorByUid[uid] === 'string' && !!overrideCursorByUid[uid])
                .length
            : 0;

        const routeCheckpointSnapshot = await admin.firestore().doc(SPORTS_LIB_ROUTE_REPARSE_CHECKPOINT_DOC_PATH).get().catch(e => {
            logger.error('[admin/getQueueStats] Failed to read sports-lib route reparse checkpoint:', e);

            return null;
        });

        const routeCheckpointData = routeCheckpointSnapshot?.data() as Record<string, unknown> | undefined;
        const routeCheckpointOverrideCursors = routeCheckpointData?.overrideCursorByUid;

        const routeOverrideCursorByUid = (routeCheckpointOverrideCursors && typeof routeCheckpointOverrideCursors === 'object')
            ? (routeCheckpointOverrideCursors as Record<string, string | null>)
            : {};

        const routeOverrideUsersInProgress = Object.values(routeOverrideCursorByUid).filter(cursor => !!cursor).length;

        const [currentTargetReparseFailuresSnapshot, recentReparseJobsSnapshot] = await Promise.all([
            reparseJobsCollection
                .where('status', '==', 'failed')
                .where('targetSportsLibVersion', '==', SPORTS_LIB_REPARSE_TARGET_VERSION)
                .limit(SPORTS_LIB_REPARSE_FAILURE_PREVIEW_LIMIT)
                .get()
                .catch(e => {
                    logger.error('[admin/getQueueStats] Failed to load current-target reparse failures:', e);

                    return null;
                }),
            reparseJobsCollection
                .where('status', 'in', ['failed', 'superseded'])
                .orderBy('updatedAt', 'desc')
                .limit(SPORTS_LIB_REPARSE_FAILURE_PREVIEW_LIMIT)
                .get()
                .catch(e => {
                    logger.error('[admin/getQueueStats] Failed to load recent reparse jobs:', e);

                    return null;
                }),
        ]);

        const recentReparseFailures: EventReparseFailurePreview[] = [];
        const includedReparseJobIds = new Set<string>();

        for (const doc of [
            ...(currentTargetReparseFailuresSnapshot?.docs || []),
            ...(recentReparseJobsSnapshot?.docs || []),
        ]) {
            if (includedReparseJobIds.has(doc.id)) {
                continue;
            }

            includedReparseJobIds.add(doc.id);
            recentReparseFailures.push(mapEventReparseOutcome(doc));
        }

        const recentRouteReparseJobsSnapshot = await routeReparseJobsCollection
            .where('status', '==', 'failed')
            .orderBy('updatedAt', 'desc')
            .limit(SPORTS_LIB_REPARSE_FAILURE_PREVIEW_LIMIT)
            .get()
            .catch(e => {
                logger.error('[admin/getQueueStats] Failed to load recent route reparse jobs:', e);

                return null;
            });

        const recentRouteReparseFailures = (recentRouteReparseJobsSnapshot?.docs || [])
            .map(doc => ({
                data: doc.data() as SportsLibRouteReparseJobDocData,
                jobId: doc.id,
            }))
            .map(entry => ({
                jobId: entry.jobId,
                uid: `${entry.data.uid || ''}`,
                routeId: `${entry.data.routeId || ''}`,
                attemptCount: toSafeNumber(entry.data.attemptCount),
                lastError: `${entry.data.lastError || ''}`,
                updatedAt: entry.data.updatedAt || null,
                targetSportsLibVersion: `${entry.data.targetSportsLibVersion || ''}`,
            }));

        let totalPending = 0;
        let totalSucceeded = 0;
        let totalStuck = 0;
        // Advanced stats
        let totalThroughput = 0;
        let maxLagMs = 0;
        const retryHistogram = { '0-3': 0, '4-7': 0, '8-9': 0, '10-19': 0 };

        const ONE_HOUR_AGO = Date.now() - (60 * 60 * 1000);
        const activitySyncCollection = db.collection(ACTIVITY_SYNC_QUEUE_COLLECTION_NAME);

        const [
            activitySyncPendingSnap,
            activitySyncSucceededSnap,
            activitySyncManualReconciliationSnap,
            activitySyncStuckSnap,
            activitySyncRetry0to3Snap,
            activitySyncRetry4to7Snap,
            activitySyncRetry8to9Snap,
            activitySyncRetry10to19Snap,
            activitySyncThroughputSnap,
            activitySyncOldestPendingSnap,
            activitySyncDeadSnap,
        ] = await Promise.all([
            activitySyncCollection.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync pending jobs:', e);

                return null;
            }),
            activitySyncCollection.where('resultStatus', '==', 'success').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync succeeded jobs:', e);

                return null;
            }),
            activitySyncCollection.where('resultStatus', '==', 'manual_reconciliation_required').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync jobs requiring manual reconciliation:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync stuck jobs:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).where('retryCount', '<', 4).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync retry bucket 0-3:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).where('retryCount', '>=', 4).where('retryCount', '<', 8).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync retry bucket 4-7:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).where('retryCount', '>=', 8).where('retryCount', '<', 10).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync retry bucket 8-9:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).where('retryCount', '>=', 10).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync retry bucket 10-19:', e);

                return null;
            }),
            activitySyncCollection.where('successProcessedAt', '>', ONE_HOUR_AGO).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync throughput:', e);

                return null;
            }),
            activitySyncCollection.where('processed', '==', false).orderBy('dateCreated', 'asc').limit(1).get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to query oldest activity sync pending job:', e);

                return null;
            }),
            db.collection('failed_jobs').where('originalCollection', '==', ACTIVITY_SYNC_QUEUE_COLLECTION_NAME).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count activity sync dead-letter jobs:', e);

                return null;
            }),
        ]);

        const activitySyncPending = activitySyncPendingSnap?.data().count || 0;
        const activitySyncSucceeded = activitySyncSucceededSnap?.data().count || 0;
        const activitySyncManualReconciliationRequired = activitySyncManualReconciliationSnap?.data().count || 0;
        const activitySyncStuck = activitySyncStuckSnap?.data().count || 0;
        const activitySyncDead = activitySyncDeadSnap?.data().count || 0;

        const activitySyncRetryHistogram = {
            '0-3': activitySyncRetry0to3Snap?.data().count || 0,
            '4-7': activitySyncRetry4to7Snap?.data().count || 0,
            '8-9': activitySyncRetry8to9Snap?.data().count || 0,
            '10-19': activitySyncRetry10to19Snap?.data().count || 0,
        };

        const activitySyncThroughput = activitySyncThroughputSnap?.data().count || 0;

        const [historicalActivitySync, manualUploadActivitySync, directActivitySync] = await Promise.all([
            getActivitySyncBreakdownStats(db, 'deliveryMode', 'historical'),
            getActivitySyncBreakdownStats(db, 'sourceServiceName', 'manualUpload'),
            getActivitySyncBreakdownStats(db, 'deliveryMode', 'direct'),
        ]);

        let activitySyncMaxLagMs = 0;

        const activitySyncOldestPendingDate = activitySyncOldestPendingSnap?.empty === false
            ? activitySyncOldestPendingSnap.docs[0]?.data()?.dateCreated
            : null;

        if (activitySyncOldestPendingDate) {
            activitySyncMaxLagMs = Math.max(0, Date.now() - activitySyncOldestPendingDate);
        }

        const routeDeliverySyncCollection = db.collection(ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME);

        const [
            routeDeliverySyncPendingSnap,
            routeDeliverySyncSucceededSnap,
            routeDeliverySyncSkippedSnap,
            routeDeliverySyncManualReconciliationSnap,
            routeDeliverySyncStuckSnap,
            routeDeliverySyncRetry0to3Snap,
            routeDeliverySyncRetry4to7Snap,
            routeDeliverySyncRetry8to9Snap,
            routeDeliverySyncRetry10to19Snap,
            routeDeliverySyncThroughputSnap,
            routeDeliverySyncOldestPendingSnap,
            routeDeliverySyncDeadSnap,
        ] = await Promise.all([
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync pending jobs:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('resultStatus', '==', 'success').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync succeeded jobs:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('resultStatus', '==', 'skipped').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync skipped jobs:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('resultStatus', '==', 'manual_reconciliation_required').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync jobs requiring manual reconciliation:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync stuck jobs:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '<', 4).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync retry bucket 0-3:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '>=', 4).where('retryCount', '<', 8).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync retry bucket 4-7:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '>=', 8).where('retryCount', '<', 10).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync retry bucket 8-9:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).where('retryCount', '>=', 10).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync retry bucket 10-19:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('successProcessedAt', '>', ONE_HOUR_AGO).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync throughput:', e);

                return null;
            }),
            routeDeliverySyncCollection.where('processed', '==', false).orderBy('dateCreated', 'asc').limit(1).get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to query oldest route delivery sync pending job:', e);

                return null;
            }),
            db.collection('failed_jobs').where('originalCollection', '==', ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route delivery sync dead-letter jobs:', e);

                return null;
            }),
        ]);

        const routeDeliverySyncPending = routeDeliverySyncPendingSnap?.data().count || 0;
        const routeDeliverySyncSucceeded = routeDeliverySyncSucceededSnap?.data().count || 0;
        const routeDeliverySyncSkipped = routeDeliverySyncSkippedSnap?.data().count || 0;
        const routeDeliverySyncManualReconciliationRequired = routeDeliverySyncManualReconciliationSnap?.data().count || 0;
        const routeDeliverySyncStuck = routeDeliverySyncStuckSnap?.data().count || 0;
        const routeDeliverySyncDead = routeDeliverySyncDeadSnap?.data().count || 0;

        const routeDeliverySyncRetryHistogram = {
            '0-3': routeDeliverySyncRetry0to3Snap?.data().count || 0,
            '4-7': routeDeliverySyncRetry4to7Snap?.data().count || 0,
            '8-9': routeDeliverySyncRetry8to9Snap?.data().count || 0,
            '10-19': routeDeliverySyncRetry10to19Snap?.data().count || 0,
        };

        const routeDeliverySyncThroughput = routeDeliverySyncThroughputSnap?.data().count || 0;
        let routeDeliverySyncMaxLagMs = 0;

        const routeDeliverySyncOldestPendingDate = routeDeliverySyncOldestPendingSnap?.empty === false
            ? routeDeliverySyncOldestPendingSnap.docs[0]?.data()?.dateCreated
            : null;

        if (routeDeliverySyncOldestPendingDate) {
            routeDeliverySyncMaxLagMs = Math.max(0, Date.now() - routeDeliverySyncOldestPendingDate);
        }

        const routeSyncCollection = db.collection(ROUTE_SYNC_QUEUE_COLLECTION_NAME);

        const [
            routeSyncPendingSnap,
            routeSyncSucceededSnap,
            routeSyncSkippedSnap,
            routeSyncStuckSnap,
            routeSyncRetry0to3Snap,
            routeSyncRetry4to7Snap,
            routeSyncRetry8to9Snap,
            routeSyncRetry10to19Snap,
            routeSyncThroughputSnap,
            routeSyncOldestPendingSnap,
            routeSyncDeadSnap,
        ] = await Promise.all([
            routeSyncCollection.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync pending jobs:', e);

                return null;
            }),
            routeSyncCollection.where('resultStatus', '==', 'success').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync succeeded jobs:', e);

                return null;
            }),
            routeSyncCollection.where('resultStatus', '==', 'skipped').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync skipped jobs:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync stuck jobs:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).where('retryCount', '<', 4).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync retry bucket 0-3:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).where('retryCount', '>=', 4).where('retryCount', '<', 8).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync retry bucket 4-7:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).where('retryCount', '>=', 8).where('retryCount', '<', 10).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync retry bucket 8-9:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).where('retryCount', '>=', 10).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync retry bucket 10-19:', e);

                return null;
            }),
            routeSyncCollection.where('processedAt', '>', ONE_HOUR_AGO).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync throughput:', e);

                return null;
            }),
            routeSyncCollection.where('processed', '==', false).orderBy('dateCreated', 'asc').limit(1).get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to query oldest route sync pending job:', e);

                return null;
            }),
            db.collection('failed_jobs').where('originalCollection', '==', ROUTE_SYNC_QUEUE_COLLECTION_NAME).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count route sync dead-letter jobs:', e);

                return null;
            }),
        ]);

        const routeSyncPending = routeSyncPendingSnap?.data().count || 0;
        const routeSyncSucceeded = routeSyncSucceededSnap?.data().count || 0;
        const routeSyncSkipped = routeSyncSkippedSnap?.data().count || 0;
        const routeSyncStuck = routeSyncStuckSnap?.data().count || 0;
        const routeSyncDead = routeSyncDeadSnap?.data().count || 0;

        const routeSyncRetryHistogram = {
            '0-3': routeSyncRetry0to3Snap?.data().count || 0,
            '4-7': routeSyncRetry4to7Snap?.data().count || 0,
            '8-9': routeSyncRetry8to9Snap?.data().count || 0,
            '10-19': routeSyncRetry10to19Snap?.data().count || 0,
        };

        const routeSyncThroughput = routeSyncThroughputSnap?.data().count || 0;
        let routeSyncMaxLagMs = 0;

        const routeSyncOldestPendingDate = routeSyncOldestPendingSnap?.empty === false
            ? routeSyncOldestPendingSnap.docs[0]?.data()?.dateCreated
            : null;

        if (routeSyncOldestPendingDate) {
            routeSyncMaxLagMs = Math.max(0, Date.now() - routeSyncOldestPendingDate);
        }

        const sleepSyncCollection = db.collection(SLEEP_SYNC_QUEUE_COLLECTION_NAME);

        const [
            sleepSyncPendingSnap,
            sleepSyncSucceededSnap,
            sleepSyncProviderDisabledSnap,
            sleepSyncStuckSnap,
            sleepSyncRetry0to3Snap,
            sleepSyncRetry4to7Snap,
            sleepSyncRetry8to9Snap,
            sleepSyncRetry10to19Snap,
            sleepSyncThroughputSnap,
            sleepSyncOldestPendingSnap,
            sleepSyncDeadSnap,
        ] = await Promise.all([
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync pending jobs:', e);

                return null;
            }),
            sleepSyncCollection.where('resultStatus', '==', 'success').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync succeeded jobs:', e);

                return null;
            }),
            sleepSyncCollection.where('resultStatus', '==', 'provider_disabled').count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync provider-disabled jobs:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync stuck jobs:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '<', 4).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync retry bucket 0-3:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '>=', 4).where('retryCount', '<', 8).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync retry bucket 4-7:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '>=', 8).where('retryCount', '<', 10).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync retry bucket 8-9:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).where('retryCount', '>=', 10).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync retry bucket 10-19:', e);

                return null;
            }),
            sleepSyncCollection.where('processedAt', '>', ONE_HOUR_AGO).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync throughput:', e);

                return null;
            }),
            sleepSyncCollection.where('processed', '==', false).orderBy('dateCreated', 'asc').limit(1).get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to query oldest sleep sync pending job:', e);

                return null;
            }),
            db.collection('failed_jobs').where('originalCollection', '==', SLEEP_SYNC_QUEUE_COLLECTION_NAME).count().get().catch(e => {
                logger.error('[admin/getQueueStats] Failed to count sleep sync dead-letter jobs:', e);

                return null;
            }),
        ]);

        const sleepSyncPending = sleepSyncPendingSnap?.data().count || 0;
        const sleepSyncSucceeded = sleepSyncSucceededSnap?.data().count || 0;
        const sleepSyncProviderDisabled = sleepSyncProviderDisabledSnap?.data().count || 0;
        const sleepSyncStuck = sleepSyncStuckSnap?.data().count || 0;
        const sleepSyncDead = sleepSyncDeadSnap?.data().count || 0;

        const sleepSyncRetryHistogram = {
            '0-3': sleepSyncRetry0to3Snap?.data().count || 0,
            '4-7': sleepSyncRetry4to7Snap?.data().count || 0,
            '8-9': sleepSyncRetry8to9Snap?.data().count || 0,
            '10-19': sleepSyncRetry10to19Snap?.data().count || 0,
        };

        const sleepSyncThroughput = sleepSyncThroughputSnap?.data().count || 0;
        let sleepSyncMaxLagMs = 0;

        const sleepSyncOldestPendingDate = sleepSyncOldestPendingSnap?.empty === false
            ? sleepSyncOldestPendingSnap.docs[0]?.data()?.dateCreated
            : null;

        if (sleepSyncOldestPendingDate) {
            sleepSyncMaxLagMs = Math.max(0, Date.now() - sleepSyncOldestPendingDate);
        }

        const sleepProviderStats = await Promise.all(Object.values(SLEEP_PROVIDERS).map(async (provider) => {
            const providerQuery = sleepSyncCollection.where('provider', '==', provider);

            const [
                providerPendingSnap,
                providerSucceededSnap,
                providerDisabledSnap,
                providerStuckSnap,
                providerDeadSnap,
            ] = await Promise.all([
                providerQuery.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                    logger.error(`[admin/getQueueStats] Failed to count sleep sync pending jobs for ${provider}:`, e);

                    return null;
                }),
                providerQuery.where('resultStatus', '==', 'success').count().get().catch(e => {
                    logger.error(`[admin/getQueueStats] Failed to count sleep sync succeeded jobs for ${provider}:`, e);

                    return null;
                }),
                providerQuery.where('resultStatus', '==', 'provider_disabled').count().get().catch(e => {
                    logger.error(`[admin/getQueueStats] Failed to count sleep sync provider-disabled jobs for ${provider}:`, e);

                    return null;
                }),
                providerQuery.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get().catch(e => {
                    logger.error(`[admin/getQueueStats] Failed to count sleep sync stuck jobs for ${provider}:`, e);

                    return null;
                }),
                db.collection('failed_jobs')
                    .where('originalCollection', '==', SLEEP_SYNC_QUEUE_COLLECTION_NAME)
                    .where('provider', '==', provider)
                    .count()
                    .get()
                    .catch(e => {
                        logger.error(`[admin/getQueueStats] Failed to count sleep sync dead-letter jobs for ${provider}:`, e);

                        return null;
                    }),
            ]);

            return {
                provider: SLEEP_PROVIDER_LABELS[provider],
                pending: providerPendingSnap?.data().count || 0,
                succeeded: providerSucceededSnap?.data().count || 0,
                providerDisabled: providerDisabledSnap?.data().count || 0,
                stuck: providerStuckSnap?.data().count || 0,
                dead: providerDeadSnap?.data().count || 0,
            };
        }));

        const providers: { name: string; pending: number; succeeded: number; stuck: number; dead: number }[] = [];

        // Map over providers to get individual and total stats
        for (const [providerName, collections] of Object.entries(PROVIDER_QUEUES)) {
            let providerPending = 0;
            let providerSucceeded = 0;
            let providerStuck = 0;

            await Promise.all(collections.map(async (collectionName) => {
                const col = db.collection(collectionName);

                // Base stats + Retry Histogram + Throughput
                const [
                    p, s, f,
                    retry0to3, retry4to7, retry8to9, retry10to19,
                    throughput
                ] = await Promise.all([
                    // Standard stats
                    col.where('processed', '==', false).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get(),
                    col.where('processed', '==', true).count().get(),
                    col.where('processed', '==', false).where('retryCount', '>=', PROVIDER_MAX_RETRY_COUNT).count().get(),

                    // Retry Histogram
                    col.where('processed', '==', false).where('retryCount', '<', 4).count().get(),
                    col.where('processed', '==', false).where('retryCount', '>=', 4).where('retryCount', '<', 8).count().get(),
                    col.where('processed', '==', false).where('retryCount', '>=', 8).where('retryCount', '<', 10).count().get(),
                    col.where('processed', '==', false).where('retryCount', '>=', 10).where('retryCount', '<', PROVIDER_MAX_RETRY_COUNT).count().get(),

                    // Throughput (Processed in last hour)
                    col.where('processed', '==', true).where('processedAt', '>', ONE_HOUR_AGO).count().get()
                ]);

                // Max Lag (Oldest pending item)
                const oldestPendingSnap = await col.where('processed', '==', false).orderBy('dateCreated', 'asc').limit(1).get();

                if (!oldestPendingSnap.empty) {
                    const oldestDate = oldestPendingSnap.docs[0].data().dateCreated;

                    if (oldestDate) {
                        const lag = Date.now() - oldestDate;

                        if (lag > maxLagMs) maxLagMs = lag;
                    }
                }

                providerPending += p.data().count;
                providerSucceeded += s.data().count;
                providerStuck += f.data().count;

                retryHistogram['0-3'] += retry0to3.data().count;
                retryHistogram['4-7'] += retry4to7.data().count;
                retryHistogram['8-9'] += retry8to9.data().count;
                retryHistogram['10-19'] += retry10to19.data().count;

                totalThroughput += throughput.data().count;
            }));

            // Get Dead/Failed count for this provider (efficient count query)
            const deadSnap = await db.collection('failed_jobs')
                .where('originalCollection', 'in', collections)
                .count()
                .get();

            const providerDead = deadSnap.data().count;

            totalPending += providerPending;
            totalSucceeded += providerSucceeded;
            totalStuck += providerStuck;

            providers.push({
                name: providerName,
                pending: providerPending,
                succeeded: providerSucceeded,
                stuck: providerStuck,
                dead: providerDead
            });
        }

        // Dead Letter Queue stats & Error Clustering (Expensive)
        let dlq: QueueStatsResponse['dlq'] = undefined;
        let topErrors: { error: string; count: number }[] = [];
        let activitySyncTopErrors: { error: string; count: number }[] = [];
        let activitySyncByContext: { context: string; count: number }[] = [];
        let routeDeliverySyncTopErrors: { error: string; count: number }[] = [];
        let routeDeliverySyncByContext: { context: string; count: number }[] = [];
        let routeSyncTopErrors: { error: string; count: number }[] = [];
        let routeSyncByContext: { context: string; count: number }[] = [];
        let sleepSyncTopErrors: { error: string; count: number }[] = [];
        let sleepSyncByContext: { context: string; count: number }[] = [];

        if (includeAnalysis) {
            const dlqCol = db.collection('failed_jobs');
            const ingestionDlqCollections = Array.from(new Set(Object.values(PROVIDER_QUEUES).flat()));
            const ingestionDlqQuery = dlqCol.where('originalCollection', 'in', ingestionDlqCollections);

            // Use filtered + limited queries for ingestion clustering to save reads and avoid mixing activity-sync entries.
            const [dlqCountSnap, dlqRecentSnap] = await Promise.all([
                ingestionDlqQuery.count().get(),
                ingestionDlqQuery
                    .orderBy('failedAt', 'desc')
                    .limit(INGESTION_DLQ_PREVIEW_LIMIT)
                    .get()
                    .catch(async (e) => {
                        logger.error('[admin/getQueueStats] Failed to load ordered ingestion DLQ preview:', e);

                        return ingestionDlqQuery
                            .limit(INGESTION_DLQ_PREVIEW_LIMIT)
                            .get()
                            .catch(fallbackError => {
                                logger.error('[admin/getQueueStats] Failed to load fallback ingestion DLQ preview:', fallbackError);

                                return null;
                            });
                    })
            ]);

            const dlqByContext: Record<string, number> = {};
            const dlqByProvider: Record<string, number> = {};
            const errorCounts: Record<string, number> = {};

            (dlqRecentSnap?.docs || []).forEach(doc => {
                const data = doc.data();
                const context = data.context || 'UNKNOWN';
                const originalCollection = data.originalCollection || 'unknown';
                const errorMsg = normalizeError(data.error || 'Unknown Error');

                dlqByContext[context] = (dlqByContext[context] || 0) + 1;
                dlqByProvider[originalCollection] = (dlqByProvider[originalCollection] || 0) + 1;
                errorCounts[errorMsg] = (errorCounts[errorMsg] || 0) + 1;
            });

            dlq = {
                total: dlqCountSnap.data().count,
                byContext: Object.entries(dlqByContext).map(([context, count]) => ({ context, count })),
                byProvider: Object.entries(dlqByProvider).map(([provider, count]) => ({ provider, count }))
            };

            topErrors = Object.entries(errorCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([error, count]) => ({ error, count }));

            const activitySyncDlqQuery = dlqCol.where('originalCollection', '==', ACTIVITY_SYNC_QUEUE_COLLECTION_NAME);

            const activitySyncRecentDlqSnap = await activitySyncDlqQuery
                .orderBy('failedAt', 'desc')
                .limit(ACTIVITY_SYNC_DLQ_PREVIEW_LIMIT)
                .get()
                .catch(async (e) => {
                    logger.error('[admin/getQueueStats] Failed to load ordered activity sync DLQ preview:', e);

                    return activitySyncDlqQuery
                        .limit(ACTIVITY_SYNC_DLQ_PREVIEW_LIMIT)
                        .get()
                        .catch(fallbackError => {
                            logger.error('[admin/getQueueStats] Failed to load fallback activity sync DLQ preview:', fallbackError);

                            return null;
                        });
                });

            const activitySyncContextCounts: Record<string, number> = {};
            const activitySyncErrorCounts: Record<string, number> = {};

            for (const doc of (activitySyncRecentDlqSnap?.docs || [])) {
                const data = doc.data();
                const context = `${data.context || 'UNKNOWN'}`;
                const errorMsg = normalizeError(data.error || 'Unknown Error');
                activitySyncContextCounts[context] = (activitySyncContextCounts[context] || 0) + 1;
                activitySyncErrorCounts[errorMsg] = (activitySyncErrorCounts[errorMsg] || 0) + 1;
            }

            activitySyncByContext = Object.entries(activitySyncContextCounts)
                .map(([context, count]) => ({ context, count }))
                .sort((a, b) => b.count - a.count);
            activitySyncTopErrors = Object.entries(activitySyncErrorCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([error, count]) => ({ error, count }));

            const routeDeliverySyncDlqQuery = dlqCol.where('originalCollection', '==', ROUTE_DELIVERY_SYNC_QUEUE_COLLECTION_NAME);

            const routeDeliverySyncRecentDlqSnap = await routeDeliverySyncDlqQuery
                .orderBy('failedAt', 'desc')
                .limit(ROUTE_DELIVERY_SYNC_DLQ_PREVIEW_LIMIT)
                .get()
                .catch(async (e) => {
                    logger.error('[admin/getQueueStats] Failed to load ordered route delivery sync DLQ preview:', e);

                    return routeDeliverySyncDlqQuery
                        .limit(ROUTE_DELIVERY_SYNC_DLQ_PREVIEW_LIMIT)
                        .get()
                        .catch(fallbackError => {
                            logger.error('[admin/getQueueStats] Failed to load fallback route delivery sync DLQ preview:', fallbackError);

                            return null;
                        });
                });

            const routeDeliverySyncContextCounts: Record<string, number> = {};
            const routeDeliverySyncErrorCounts: Record<string, number> = {};

            for (const doc of (routeDeliverySyncRecentDlqSnap?.docs || [])) {
                const data = doc.data();
                const context = `${data.context || 'UNKNOWN'}`;
                const errorMsg = normalizeError(data.error || 'Unknown Error');
                routeDeliverySyncContextCounts[context] = (routeDeliverySyncContextCounts[context] || 0) + 1;
                routeDeliverySyncErrorCounts[errorMsg] = (routeDeliverySyncErrorCounts[errorMsg] || 0) + 1;
            }

            routeDeliverySyncByContext = Object.entries(routeDeliverySyncContextCounts)
                .map(([context, count]) => ({ context, count }))
                .sort((a, b) => b.count - a.count);
            routeDeliverySyncTopErrors = Object.entries(routeDeliverySyncErrorCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([error, count]) => ({ error, count }));

            const routeSyncDlqQuery = dlqCol.where('originalCollection', '==', ROUTE_SYNC_QUEUE_COLLECTION_NAME);

            const routeSyncRecentDlqSnap = await routeSyncDlqQuery
                .orderBy('failedAt', 'desc')
                .limit(ROUTE_SYNC_DLQ_PREVIEW_LIMIT)
                .get()
                .catch(async (e) => {
                    logger.error('[admin/getQueueStats] Failed to load ordered route sync DLQ preview:', e);

                    return routeSyncDlqQuery
                        .limit(ROUTE_SYNC_DLQ_PREVIEW_LIMIT)
                        .get()
                        .catch(fallbackError => {
                            logger.error('[admin/getQueueStats] Failed to load fallback route sync DLQ preview:', fallbackError);

                            return null;
                        });
                });

            const routeSyncContextCounts: Record<string, number> = {};
            const routeSyncErrorCounts: Record<string, number> = {};

            for (const doc of (routeSyncRecentDlqSnap?.docs || [])) {
                const data = doc.data();
                const context = `${data.context || 'UNKNOWN'}`;
                const errorMsg = normalizeError(data.error || 'Unknown Error');
                routeSyncContextCounts[context] = (routeSyncContextCounts[context] || 0) + 1;
                routeSyncErrorCounts[errorMsg] = (routeSyncErrorCounts[errorMsg] || 0) + 1;
            }

            routeSyncByContext = Object.entries(routeSyncContextCounts)
                .map(([context, count]) => ({ context, count }))
                .sort((a, b) => b.count - a.count);
            routeSyncTopErrors = Object.entries(routeSyncErrorCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([error, count]) => ({ error, count }));

            const sleepSyncDlqQuery = dlqCol.where('originalCollection', '==', SLEEP_SYNC_QUEUE_COLLECTION_NAME);

            const sleepSyncRecentDlqSnap = await sleepSyncDlqQuery
                .orderBy('failedAt', 'desc')
                .limit(SLEEP_SYNC_DLQ_PREVIEW_LIMIT)
                .get()
                .catch(async (e) => {
                    logger.error('[admin/getQueueStats] Failed to load ordered sleep sync DLQ preview:', e);

                    return sleepSyncDlqQuery
                        .limit(SLEEP_SYNC_DLQ_PREVIEW_LIMIT)
                        .get()
                        .catch(fallbackError => {
                            logger.error('[admin/getQueueStats] Failed to load fallback sleep sync DLQ preview:', fallbackError);

                            return null;
                        });
                });

            const sleepSyncContextCounts: Record<string, number> = {};
            const sleepSyncErrorCounts: Record<string, number> = {};

            for (const doc of (sleepSyncRecentDlqSnap?.docs || [])) {
                const data = doc.data();
                const context = `${data.context || 'UNKNOWN'}`;
                const errorMsg = normalizeError(data.error || 'Unknown Error');
                sleepSyncContextCounts[context] = (sleepSyncContextCounts[context] || 0) + 1;
                sleepSyncErrorCounts[errorMsg] = (sleepSyncErrorCounts[errorMsg] || 0) + 1;
            }

            sleepSyncByContext = Object.entries(sleepSyncContextCounts)
                .map(([context, count]) => ({ context, count }))
                .sort((a, b) => b.count - a.count);
            sleepSyncTopErrors = Object.entries(sleepSyncErrorCounts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 5)
                .map(([error, count]) => ({ error, count }));
        }

        const reparseFailedCount = reparseFailedJobs?.data().count || 0;
        const reparseCurrentTargetFailedCount = reparseCurrentTargetFailedJobs?.data().count;
        const reparseSupersededCount = reparseSupersededJobs?.data().count;

        return {
            connectionHistory: await getConnectionHistoryMonitoring(db),
            pending: totalPending,
            succeeded: totalSucceeded,
            stuck: totalStuck,
            cloudTasks: {
                pending: totalCloudTaskDepth,
                queues: {
                    workout: workoutCloudTaskStats,
                    trainingDelivery: trainingDeliveryCloudTaskStats,
                    activitySync: activitySyncCloudTaskStats,
                    routeDeliverySync: routeDeliverySyncCloudTaskStats,
                    routeSync: routeSyncCloudTaskStats,
                    sleepSync: sleepSyncCloudTaskStats,
                    garminHealthBackfill: garminHealthBackfillCloudTaskStats,
                    connectionHistory: connectionHistoryCloudTaskStats,
                    sportsLibReparse: sportsLibReparseCloudTaskStats,
                    sportsLibReparseHeavy: sportsLibReparseHeavyCloudTaskStats,
                    sportsLibRouteReparse: sportsLibRouteReparseCloudTaskStats,
                    derivedMetricsIngress: derivedMetricsIngressCloudTaskStats,
                    derivedMetrics: derivedMetricsCloudTaskStats,
                },
            },
            reparse: {
                ...(effectiveReparseSettings ? {
                    automaticScanEnabled: effectiveReparseSettings.enabled,
                    runtimeSettings: {
                        enabled: effectiveReparseSettings.enabled,
                        targetUid: effectiveReparseSettings.targetUid,
                        source: effectiveReparseSettings.source,
                        configurationValid: effectiveReparseSettings.configurationValid,
                        updatedAt: effectiveReparseSettings.updatedAt,
                        updatedBy: effectiveReparseSettings.updatedBy,
                    },
                } : {}),
                queuePending: reparseCloudTaskDepth,
                targetSportsLibVersion: SPORTS_LIB_REPARSE_TARGET_VERSION,
                jobs: {
                    total: reparseTotalJobs?.data().count || 0,
                    pending: reparsePendingJobs?.data().count || 0,
                    processing: reparseProcessingJobs?.data().count || 0,
                    completed: reparseCompletedJobs?.data().count || 0,
                    failed: reparseFailedCount,
                    ...(typeof reparseCurrentTargetFailedCount === 'number' ? {
                        currentTargetFailed: reparseCurrentTargetFailedCount,
                    } : {}),
                    ...(reparseFailedJobs && typeof reparseCurrentTargetFailedCount === 'number' ? {
                        historicalFailed: Math.max(0, reparseFailedCount - reparseCurrentTargetFailedCount),
                    } : {}),
                    ...(typeof reparseSupersededCount === 'number' ? {
                        superseded: reparseSupersededCount,
                    } : {}),
                },
                checkpoint: {
                    cursorEventPath: (checkpointData?.cursorEventPath as string | null) || null,
                    lastScanAt: checkpointData?.lastScanAt || null,
                    lastPassStartedAt: checkpointData?.lastPassStartedAt || null,
                    lastPassCompletedAt: checkpointData?.lastPassCompletedAt || null,
                    lastScanCount: toSafeNumber(checkpointData?.lastScanCount),
                    lastEnqueuedCount: toSafeNumber(checkpointData?.lastEnqueuedCount),
                    overrideUsersInProgress,
                },
                recentFailures: recentReparseFailures,
            },
            routeReparse: {
                automaticScanEnabled: SPORTS_LIB_ROUTE_REPARSE_RUNTIME_DEFAULTS.enabled,
                queuePending: sportsLibRouteReparseCloudTaskStats.pending,
                targetSportsLibVersion: `${routeCheckpointData?.targetSportsLibVersion || SPORTS_LIB_REPARSE_TARGET_VERSION}`,
                jobs: {
                    total: routeReparseTotalJobs?.data().count || 0,
                    pending: routeReparsePendingJobs?.data().count || 0,
                    processing: routeReparseProcessingJobs?.data().count || 0,
                    completed: routeReparseCompletedJobs?.data().count || 0,
                    skipped: routeReparseSkippedJobs?.data().count || 0,
                    failed: routeReparseFailedJobs?.data().count || 0,
                },
                checkpoint: {
                    cursorProcessingDocPath: (routeCheckpointData?.cursorProcessingDocPath as string | null) || null,
                    cursorProcessingVersionCode: toFiniteNumberOrNull(routeCheckpointData?.cursorProcessingVersionCode),
                    lastScanAt: routeCheckpointData?.lastScanAt || null,
                    lastPassStartedAt: routeCheckpointData?.lastPassStartedAt || null,
                    lastPassCompletedAt: routeCheckpointData?.lastPassCompletedAt || null,
                    lastScanCount: toSafeNumber(routeCheckpointData?.lastScanCount),
                    lastEnqueuedCount: toSafeNumber(routeCheckpointData?.lastEnqueuedCount),
                    overrideUsersInProgress: routeOverrideUsersInProgress,
                },
                recentFailures: recentRouteReparseFailures,
            },
            derivedMetrics: {
                coordinators: derivedCoordinatorCounts,
                recentFailures: derivedFailures.slice(0, DERIVED_METRICS_FAILURE_PREVIEW_LIMIT),
            },
            providers,
            dlq,
            advanced: {
                throughput: totalThroughput,
                maxLagMs,
                retryHistogram,
                topErrors
            },
            activitySync: {
                pending: activitySyncPending,
                succeeded: activitySyncSucceeded,
                manualReconciliationRequired: activitySyncManualReconciliationRequired,
                stuck: activitySyncStuck,
                dead: activitySyncDead,
                breakdowns: {
                    historical: historicalActivitySync,
                    manualUploads: manualUploadActivitySync,
                    directFiles: directActivitySync,
                },
                dlqByContext: activitySyncByContext,
                advanced: {
                    throughput: activitySyncThroughput,
                    maxLagMs: activitySyncMaxLagMs,
                    retryHistogram: activitySyncRetryHistogram,
                    topErrors: activitySyncTopErrors,
                },
            },
            trainingDelivery: await trainingDeliveryStats,
            routeDeliverySync: {
                pending: routeDeliverySyncPending,
                succeeded: routeDeliverySyncSucceeded,
                skipped: routeDeliverySyncSkipped,
                manualReconciliationRequired: routeDeliverySyncManualReconciliationRequired,
                stuck: routeDeliverySyncStuck,
                dead: routeDeliverySyncDead,
                dlqByContext: routeDeliverySyncByContext,
                advanced: {
                    throughput: routeDeliverySyncThroughput,
                    maxLagMs: routeDeliverySyncMaxLagMs,
                    retryHistogram: routeDeliverySyncRetryHistogram,
                    topErrors: routeDeliverySyncTopErrors,
                },
            },
            routeSync: {
                pending: routeSyncPending,
                succeeded: routeSyncSucceeded,
                skipped: routeSyncSkipped,
                stuck: routeSyncStuck,
                dead: routeSyncDead,
                dlqByContext: routeSyncByContext,
                advanced: {
                    throughput: routeSyncThroughput,
                    maxLagMs: routeSyncMaxLagMs,
                    retryHistogram: routeSyncRetryHistogram,
                    topErrors: routeSyncTopErrors,
                },
            },
            sleepSync: {
                pending: sleepSyncPending,
                succeeded: sleepSyncSucceeded,
                providerDisabled: sleepSyncProviderDisabled,
                stuck: sleepSyncStuck,
                dead: sleepSyncDead,
                disabledProviders: getDisabledSleepProviders().map((provider) => SLEEP_PROVIDER_LABELS[provider] || provider),
                providers: sleepProviderStats,
                dlqByContext: sleepSyncByContext,
                advanced: {
                    throughput: sleepSyncThroughput,
                    maxLagMs: sleepSyncMaxLagMs,
                    retryHistogram: sleepSyncRetryHistogram,
                    topErrors: sleepSyncTopErrors,
                },
            },
        };
    } catch (error: unknown) {
        logger.error('Error getting queue stats:', error);
        const errorMessage = error instanceof Error ? error.message : 'Failed to get queue statistics';
        throw new HttpsError('internal', errorMessage);
    }
});

export const retrySportsLibReparseHeavyJob = onAdminCall<
    RetrySportsLibReparseHeavyJobRequest,
    RetrySportsLibReparseHeavyJobResponse
>({
    region: FUNCTIONS_MANIFEST.retrySportsLibReparseHeavyJob.region,
    memory: '256MiB',
}, async (request) => {
    const jobId = `${request.data?.jobId || ''}`.trim();

    if (!jobId) {
        throw new HttpsError('invalid-argument', 'jobId is required.');
    }

    const db = admin.firestore();
    const jobRef = db.collection(SPORTS_LIB_REPARSE_JOBS_COLLECTION).doc(jobId);
    const allowPendingStale = request.data?.allowPendingStale === true;
    const nowMs = Date.now();

    const claimedRetry = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(jobRef);

        if (!snapshot.exists) {
            throw new HttpsError('not-found', `Reparse job ${jobId} was not found.`);
        }

        const jobData = snapshot.data() as SportsLibReparseJobDocData;
        const status = `${jobData.status || ''}`;
        const enqueuedAtMs = toFiniteEpochMs(jobData.enqueuedAt);

        const isStalePendingHeavy = allowPendingStale
            && status === 'pending'
            && jobData.processingTier === SPORTS_LIB_REPARSE_PROCESSING_TIERS.Heavy
            && enqueuedAtMs !== null
            && nowMs - enqueuedAtMs >= SPORTS_LIB_REPARSE_STALE_PENDING_HEAVY_RETRY_THRESHOLD_MS;

        if (status !== 'failed' && !isStalePendingHeavy) {
            throw new HttpsError(
                'failed-precondition',
                `Reparse job ${jobId} must be failed before heavy retry, or stale pending heavy with allowPendingStale=true.`,
            );
        }

        const targetSportsLibVersion = `${jobData.targetSportsLibVersion || ''}`.trim();

        if (targetSportsLibVersion && targetSportsLibVersion !== SPORTS_LIB_REPARSE_TARGET_VERSION) {
            throw new HttpsError(
                'failed-precondition',
                `Reparse job ${jobId} targets historical sports-lib version ${targetSportsLibVersion}; `
                + `the current target is ${SPORTS_LIB_REPARSE_TARGET_VERSION}.`,
            );
        }

        const uid = `${jobData.uid || ''}`.trim();

        if (!uid) {
            throw new HttpsError('failed-precondition', `Reparse job ${jobId} is missing uid.`);
        }

        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardStateInTransaction(db, transaction, uid);
        } catch (error) {
            logger.error('[admin/retrySportsLibReparseHeavyJob] Failed to read user deletion guard.', {
                jobId,
                uid,
                error: error instanceof Error ? error.message : `${error}`,
            });
            throw new HttpsError('unavailable', `Could not verify user deletion state for ${uid}.`);
        }

        if (deletionGuard.shouldSkip) {
            logger.info('[admin/retrySportsLibReparseHeavyJob] Skipping heavy retry because user is missing or deletion is in progress.', {
                jobId,
                uid,
                userExists: deletionGuard.userExists,
                deletionInProgress: deletionGuard.deletionInProgress,
            });
            throw new HttpsError('failed-precondition', `User ${uid} is missing or deletion is in progress.`);
        }

        transaction.set(jobRef, {
            status: 'pending',
            processingTier: SPORTS_LIB_REPARSE_PROCESSING_TIERS.Heavy,
            heavyReason: SPORTS_LIB_REPARSE_HEAVY_REASONS.ManualAdmin,
            updatedAt: FieldValue.serverTimestamp(),
            enqueuedAt: FieldValue.serverTimestamp(),
            processedAt: FieldValue.delete(),
            lastError: FieldValue.delete(),
            failureReason: FieldValue.delete(),
            terminalFailure: FieldValue.delete(),
            terminalFailureAt: FieldValue.delete(),
        }, { merge: true });

        return {
            uid,
            failureReason: `${jobData.failureReason || ''}` || undefined,
            terminalFailure: jobData.terminalFailure === true,
            terminalFailureAt: jobData.terminalFailureAt,
            recoveredStalePending: isStalePendingHeavy,
        };
    });

    const restoreFailedRetryClaim = async (errorMessage: string): Promise<void> => {
        await jobRef.set({
            status: 'failed',
            updatedAt: FieldValue.serverTimestamp(),
            lastError: errorMessage,
            enqueuedAt: FieldValue.delete(),
            failureReason: claimedRetry.failureReason || FieldValue.delete(),
            terminalFailure: claimedRetry.terminalFailure ? true : FieldValue.delete(),
            terminalFailureAt: claimedRetry.terminalFailure
                ? (claimedRetry.terminalFailureAt || FieldValue.serverTimestamp())
                : FieldValue.delete(),
        }, { merge: true });
    };

    let deletionGuardBeforeEnqueue;

    try {
        deletionGuardBeforeEnqueue = await getUserDeletionGuardState(db, claimedRetry.uid);
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : `${error}`;
        logger.error('[admin/retrySportsLibReparseHeavyJob] Failed to read user deletion guard before enqueue.', {
            jobId,
            uid: claimedRetry.uid,
            error: errorMessage,
        });
        await restoreFailedRetryClaim(`Could not verify user deletion state before enqueue: ${errorMessage}`);
        throw new HttpsError('unavailable', `Could not verify user deletion state for ${claimedRetry.uid}.`);
    }

    if (deletionGuardBeforeEnqueue.shouldSkip) {
        logger.info('[admin/retrySportsLibReparseHeavyJob] Skipping heavy retry enqueue because user is missing or deletion is in progress.', {
            jobId,
            uid: claimedRetry.uid,
            userExists: deletionGuardBeforeEnqueue.userExists,
            deletionInProgress: deletionGuardBeforeEnqueue.deletionInProgress,
        });
        await db.recursiveDelete(jobRef);
        throw new HttpsError('failed-precondition', `User ${claimedRetry.uid} is missing or deletion is in progress.`);
    }

    try {
        const taskCreated = await enqueueSportsLibReparseHeavyTask(jobId, {
            taskNameSuffix: `${SPORTS_LIB_REPARSE_MANUAL_HEAVY_RETRY_TASK_SUFFIX_PREFIX}-${Date.now()}-${randomUUID()}`,
        });

        if (!taskCreated) {
            throw new Error(`Manual heavy reparse retry task already exists for job ${jobId}.`);
        }

        logger.info('[admin/retrySportsLibReparseHeavyJob] Enqueued heavy reparse retry.', {
            jobId,
            taskCreated,
            recoveredStalePending: claimedRetry.recoveredStalePending,
        });

        return {
            success: true,
            jobId,
            taskCreated,
        };
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : `${error}`;
        let deletionGuard;

        try {
            deletionGuard = await getUserDeletionGuardState(db, claimedRetry.uid);
        } catch (guardError) {
            const guardErrorMessage = guardError instanceof Error ? guardError.message : `${guardError}`;
            logger.error('[admin/retrySportsLibReparseHeavyJob] Failed to read user deletion guard before restoring failed status.', {
                jobId,
                uid: claimedRetry.uid,
                error: guardErrorMessage,
            });
            await restoreFailedRetryClaim(`Could not verify user deletion state before restoring failed status: ${guardErrorMessage}`);
            throw new HttpsError('unavailable', `Could not verify user deletion state for ${claimedRetry.uid}.`);
        }

        if (deletionGuard.shouldSkip) {
            logger.info('[admin/retrySportsLibReparseHeavyJob] Skipping failed-status restore because user is missing or deletion is in progress.', {
                jobId,
                uid: claimedRetry.uid,
                userExists: deletionGuard.userExists,
                deletionInProgress: deletionGuard.deletionInProgress,
            });
            await db.recursiveDelete(jobRef);
            throw new HttpsError('failed-precondition', `User ${claimedRetry.uid} is missing or deletion is in progress.`);
        }

        await restoreFailedRetryClaim(errorMessage);
        logger.error('[admin/retrySportsLibReparseHeavyJob] Failed to enqueue heavy retry.', {
            jobId,
            error: errorMessage,
        });
        throw new HttpsError('internal', errorMessage);
    }
});

async function getConnectionHistoryMonitoring(db: admin.firestore.Firestore): Promise<{ pending: number; finished: number; failed: number; maxLagMs: number } | null> {
    try {
        const queue = db.collection(CONNECTION_HISTORY_COLLECTION);

        const [pending, finished, failed, oldest] = await Promise.all([
            queue.where('processed', '==', false).count().get(),
            queue.where('processed', '==', true).count().get(),
            queue.where('failed', '==', true).count().get(),
            queue.where('processed', '==', false).orderBy('dateCreated').limit(1).get(),
        ]);

        return { pending: pending.data().count, finished: finished.data().count, failed: failed.data().count,
            maxLagMs: oldest.empty ? 0 : Math.max(0, Date.now() - Number(oldest.docs[0].data().dateCreated)) };
    } catch {
        logger.warn('[ConnectionHistory]', { event: 'monitoring_unavailable' });

        return null;
    }
}
