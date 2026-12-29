export interface GetQueueStatsRequest {
    includeAnalysis?: boolean;
}

export interface QueueRetryHistogram {
    '0-3': number;
    '4-7': number;
    '8-9': number;
    /** Optional for compatibility with older deployed queue-stat responses. */
    '10-19'?: number;
}

export interface QueueTopError {
    error: string;
    count: number;
}

export interface QueueAdvancedStats {
    throughput: number;
    maxLagMs: number;
    retryHistogram: QueueRetryHistogram;
    topErrors: QueueTopError[];
}

export interface DLQStats {
    total: number;
    byContext: { context: string; count: number }[];
    byProvider: { provider: string; count: number }[];
}

export interface CloudTaskQueueStats {
    queueId: string;
    pending: number;
    state?: 'RUNNING' | 'PAUSED' | 'DISABLED' | 'UNKNOWN';
    enabled?: boolean | null;
}

export interface CloudTaskQueueBreakdown {
    workout: CloudTaskQueueStats;
    trainingDelivery: CloudTaskQueueStats;
    activitySync: CloudTaskQueueStats;
    routeDeliverySync: CloudTaskQueueStats;
    routeSync: CloudTaskQueueStats;
    sportsLibReparse: CloudTaskQueueStats;
    sportsLibReparseHeavy: CloudTaskQueueStats;
    sportsLibRouteReparse: CloudTaskQueueStats;
    derivedMetricsIngress: CloudTaskQueueStats;
    derivedMetrics: CloudTaskQueueStats;
    sleepSync: CloudTaskQueueStats;
    garminHealthBackfill: CloudTaskQueueStats;
    connectionHistory?: CloudTaskQueueStats;
}

export interface ReparseCheckpointBaseStats {
    lastScanAt: unknown;
    lastPassStartedAt: unknown;
    lastPassCompletedAt: unknown;
    lastScanCount: number;
    lastEnqueuedCount: number;
    overrideUsersInProgress: number;
}

export interface EventReparseCheckpointStats extends ReparseCheckpointBaseStats {
    cursorEventPath: string | null;
}

export interface RouteReparseCheckpointStats extends ReparseCheckpointBaseStats {
    cursorProcessingDocPath: string | null;
    cursorProcessingVersionCode: number | null;
}

export interface ReparseJobsStats {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
}

export interface EventReparseJobsStats extends ReparseJobsStats {
    currentTargetFailed?: number;
    historicalFailed?: number;
    superseded?: number;
}

export interface RouteReparseJobsStats extends ReparseJobsStats {
    skipped: number;
}

export interface EventReparseFailurePreview {
    jobId: string;
    uid: string;
    eventId: string;
    attemptCount: number;
    lastError: string;
    updatedAt: unknown;
    targetSportsLibVersion: string;
    outcome?: 'active_failure' | 'historical_failure' | 'superseded';
    supersededBySportsLibVersion?: string;
    processingTier?: string;
    heavyReason?: string;
    failureReason?: string;
    eventDurationMs?: number | null;
}

export interface RouteReparseFailurePreview {
    jobId: string;
    uid: string;
    routeId: string;
    attemptCount: number;
    lastError: string;
    updatedAt: unknown;
    targetSportsLibVersion: string;
}

export interface SportsLibReparseRuntimeSettings {
    enabled: boolean;
    targetUid: string | null;
    source: 'firestore' | 'defaults';
    configurationValid: boolean;
    updatedAt: unknown;
    updatedBy: string | null;
}

export type SportsLibReparseTargetUidValidation =
    | { valid: true; targetUid: string | null }
    | { valid: false; targetUid: null; reason: string };

export function validateSportsLibReparseTargetUid(value: unknown): SportsLibReparseTargetUidValidation {
    if (value === undefined || value === null) {
        return { valid: true, targetUid: null };
    }

    if (typeof value !== 'string') {
        return { valid: false, targetUid: null, reason: 'Target user ID must be a string or null.' };
    }

    const targetUid = value.trim();

    if (!targetUid) {
        return { valid: true, targetUid: null };
    }

    if (targetUid.length > 128) {
        return { valid: false, targetUid: null, reason: 'Target user ID must be at most 128 characters.' };
    }

    for (let index = 0; index < targetUid.length; index += 1) {
        const characterCode = targetUid.charCodeAt(index);

        if (targetUid[index] === '/' || characterCode <= 31 || characterCode === 127) {
            return { valid: false, targetUid: null, reason: 'Target user ID contains unsupported characters.' };
        }
    }

    return { valid: true, targetUid };
}

export interface SetSportsLibReparseSettingsRequest {
    enabled: boolean;
    targetUid?: string | null;
    confirmGlobal?: boolean;
}

export interface SetSportsLibReparseSettingsResponse {
    success: true;
    settings: SportsLibReparseRuntimeSettings;
}

export interface ReparseQueueStats<
    TCheckpoint extends ReparseCheckpointBaseStats,
    TFailure,
    TJobs extends ReparseJobsStats = ReparseJobsStats
> {
    /** Whether the automatic scanner may discover and enqueue new work; distinct from Cloud Tasks queue state. */
    automaticScanEnabled?: boolean;
    queuePending: number;
    targetSportsLibVersion: string;
    jobs: TJobs;
    checkpoint: TCheckpoint;
    recentFailures: TFailure[];
}

export type EventReparseStats = ReparseQueueStats<
    EventReparseCheckpointStats,
    EventReparseFailurePreview,
    EventReparseJobsStats
> & {
    runtimeSettings?: SportsLibReparseRuntimeSettings;
};

export type RouteReparseStats = ReparseQueueStats<RouteReparseCheckpointStats, RouteReparseFailurePreview, RouteReparseJobsStats>;

export interface DerivedMetricsCoordinatorStats {
    idle: number;
    queued: number;
    processing: number;
    staleQueued: number;
    staleProcessing: number;
    failed: number;
    total: number;
}

export interface DerivedMetricsFailurePreview {
    uid: string;
    generation: number;
    dirtyMetricKinds: string[];
    lastError: string;
    updatedAtMs: number;
}

export interface DerivedMetricsStats {
    coordinators: DerivedMetricsCoordinatorStats;
    recentFailures: DerivedMetricsFailurePreview[];
}

export interface SyncPipelineQueueStats {
    pending: number;
    succeeded: number;
    stuck: number;
    dead: number;
    /** Provider accepted or may have accepted the operation, so an operator must reconcile it before replay. */
    manualReconciliationRequired?: number;
    dlqByContext: { context: string; count: number }[];
    advanced: QueueAdvancedStats;
}

export interface ActivitySyncBreakdownStats {
    pending: number | null;
    succeeded: number | null;
    stuck: number | null;
    manualReconciliationRequired: number | null;
    dead: number | null;
}

export interface ActivitySyncQueueStats extends SyncPipelineQueueStats {
    /** Manual uploads are a subset of historical sends; counts reflect retained queue/DLQ rows. */
    breakdowns?: {
        historical: ActivitySyncBreakdownStats;
        manualUploads: ActivitySyncBreakdownStats;
        directFiles?: ActivitySyncBreakdownStats;
    };
}

export interface RouteDeliverySyncQueueStats extends SyncPipelineQueueStats {
    skipped: number;
}

export interface RouteSyncQueueStats extends SyncPipelineQueueStats {
    skipped: number;
}

export interface SleepSyncProviderQueueStats {
    provider: string;
    pending: number;
    succeeded: number;
    providerDisabled: number;
    stuck: number;
    dead: number;
}

export interface SleepSyncQueueStats extends SyncPipelineQueueStats {
    providerDisabled: number;
    disabledProviders: string[];
    providers: SleepSyncProviderQueueStats[];
}

/** Jobs are transient work; outcomes count per-delivery projections, including retained older identities. */
export interface TrainingDeliveryQueueStats {
    jobsAvailable: boolean;
    jobs: {
        total: number;
        due: number;
        reconcile: number;
        delivery: number;
        verification: number;
        oldestDueLagMs: number;
    };
    statusCountsAvailable: boolean;
    outcomes: {
        delivered: number;
        retrying: number;
        failed: number;
        needsAttention: number;
    };
    providers: {
        provider: string;
        queued: number;
        delivered: number;
        retrying: number;
        failed: number;
        needsAttention: number;
    }[];
}

export interface AdminQueueProviderStats {
    name: string;
    pending: number;
    succeeded: number;
    stuck: number;
    dead: number;
}

export interface AdminQueueStatsResponse {
    /** Finished includes failed/skipped/request-only runs, not confirmed ingestion. Older backends omit it. */
    connectionHistory?: { pending: number; finished?: number; failed: number; maxLagMs: number | null } | null;
    pending: number;
    succeeded: number;
    stuck: number;
    cloudTasks: {
        pending: number;
        queues: CloudTaskQueueBreakdown;
    };
    providers: AdminQueueProviderStats[];
    dlq: DLQStats | undefined;
    reparse: EventReparseStats;
    routeReparse: RouteReparseStats;
    derivedMetrics: DerivedMetricsStats;
    advanced: QueueAdvancedStats;
    activitySync: ActivitySyncQueueStats;
    trainingDelivery: TrainingDeliveryQueueStats;
    routeDeliverySync: RouteDeliverySyncQueueStats;
    routeSync: RouteSyncQueueStats;
    sleepSync: SleepSyncQueueStats;
}

export type AdminQueueStatsSnapshot = Omit<
    AdminQueueStatsResponse,
    'cloudTasks' | 'dlq' | 'reparse' | 'routeReparse' | 'derivedMetrics' | 'advanced' | 'activitySync' | 'sleepSync' | 'trainingDelivery'
> & {
    cloudTasks?: {
        pending: number;
        queues?: Partial<CloudTaskQueueBreakdown>;
    };
    dlq?: DLQStats;
    reparse?: EventReparseStats;
    routeReparse?: RouteReparseStats;
    derivedMetrics?: DerivedMetricsStats;
    advanced?: QueueAdvancedStats;
    activitySync?: ActivitySyncQueueStats;
    trainingDelivery?: TrainingDeliveryQueueStats;
    routeDeliverySync?: RouteDeliverySyncQueueStats;
    routeSync?: RouteSyncQueueStats;
    sleepSync?: SleepSyncQueueStats;
};
