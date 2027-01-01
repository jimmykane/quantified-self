import { attachEventTrainingLoads, attachActivityTrainingLoad } from '../training-load/training-load-reader';
import { attachedEffectiveTrainingLoad, recordedTrainingStressScore } from '../../../shared/training-load-policy';
import { groupRecordedIntensityZones, INTENSITY_POLICY_VERSION } from '../../../shared/intensity-zones';
import { readinessHrvObservations } from '../../../shared/readiness';
import { buildReadinessSignals as buildLegacyReadinessSignals } from '../../../shared/readiness-legacy';
import { supplementNightlyHrvSleepDocuments, supplementNightlyHealthSleepDocuments } from '../sleep/nightly-hrv';
import { calculatedHeartRateSourceKeys } from '../../../shared/nightly-heart-rate';
import { aggregateNightlyHrvEvidence, isIdentifiedSleepEvidenceSourceKey, isSleepAverageHrvSourceKey,
    sleepEvidenceSourceKey, sleepHrvSourceKey } from '../../../shared/nightly-hrv';
import * as admin from 'firebase-admin';
import { FieldPath } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import {
    ActivityTypes,
    ActivityTypesHelper,
    DataDurabilityEvidence,
    DataDuration,
    DataDistance,
    DataFTP,
    DataHeartRateAvg,
    DataHeartRateZoneFiveDuration,
    DataHeartRateZoneFourDuration,
    DataHeartRateZoneOneDuration,
    DataHeartRateZoneSevenDuration,
    DataHeartRateZoneSixDuration,
    DataHeartRateZoneThreeDuration,
    DataHeartRateZoneTwoDuration,
    DataPowerAvg,
    DataPowerZoneFiveDuration,
    DataPowerZoneFourDuration,
    DataPowerZoneOneDuration,
    DataPowerZoneSevenDuration,
    DataPowerZoneSixDuration,
    DataPowerZoneThreeDuration,
    DataPowerZoneTwoDuration,
    DataRecoveryTime,
    DataSwimDistance,
    DataSwimPaceAvg,
    DataVO2Max,
    DataWeight,
    fitThreeDimensionalCapacityModel,
    normalizeDurabilityEvidenceValue,
    THREE_DIMENSIONAL_CAPACITY_CRITICAL_POWER_ANCHORS_SECONDS,
    THREE_DIMENSIONAL_CAPACITY_MAXIMUM_POWER_ANCHORS_SECONDS,
    type DatedActivityPowerCurve,
    type ThreeDimensionalCapacityFit,
} from '@sports-alliance/sports-lib';
import {
    buildPowerCurveEnvelope,
    filterPowerCurvePointsByMaxDuration,
    normalizePowerCurvePoints,
    POWER_CURVE_STAT_TYPE,
    type PowerCurvePoint,
} from '../../../shared/power-curve';
import {
    buildDerivedFormDailyLoads,
    DERIVED_FORM_PAYLOAD_VERSION,
    DERIVED_METRIC_KINDS,
    DERIVED_METRIC_SCHEMA_VERSION,
    DERIVED_METRICS_COLLECTION_ID,
    DERIVED_METRICS_COORDINATOR_DOC_ID,
    DERIVED_TRAINING_BUILD_COMPARISON_RECOVERY_VERSION,
    DERIVED_TRAINING_POWER_SYSTEMS_HISTORY_DAYS,
    DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION,
    DERIVED_TRAINING_POWER_SYSTEMS_LEGACY_POLICY1_ACTIVITY_TYPES,
    DERIVED_TRAINING_POWER_SYSTEMS_LEGACY_POLICY1_MAX_BYTES,
    DERIVED_TRAINING_POWER_SYSTEMS_MAX_SNAPSHOT_BYTES,
    DERIVED_TRAINING_POWER_SYSTEMS_WINDOW_DAYS,
    DERIVED_METRICS_ENTRY_TYPES,
    DERIVED_RECOVERY_LOOKBACK_WINDOW_SECONDS,
    DERIVED_RECOVERY_MAX_SUPPORTED_SECONDS,
    DEFAULT_DERIVED_METRIC_KINDS,
    DERIVED_TRAINING_RECOVERY_MAX_VALID_SLEEP_SECONDS,
    DERIVED_TRAINING_RECOVERY_MIN_HRV_NIGHTS,
    DERIVED_TRAINING_RECOVERY_MIN_REGULARITY_NIGHTS,
    DERIVED_TRAINING_RECOVERY_MIN_SLEEP_NIGHTS,
    DERIVED_TRAINING_RECOVERY_MIN_VALID_SLEEP_SECONDS,
    isDerivedTrainingPowerSystemsStatusReasonPair,
    hasMatchingDerivedFormSourceEventCount,
    normalizeDerivedFormDailyLoadsWithActivityCounts,
    resolveDerivedFormMetricPayload,
    PROJECTION_SENSITIVE_DERIVED_METRIC_KINDS,
    type DerivedAcwrMetricPayload,
    type DerivedBodyWeightTrendMetricPayload,
    type DerivedBodyWeightTrendSeries,
    type DerivedFormDailyLoadEntryWithActivityCount,
    type DerivedEasyPercentMetricPayload,
    type DerivedEfficiencyDelta4wMetricPayload,
    type DerivedEfficiencyTrendMetricPayload,
    type DerivedFreshnessForecastMetricPayload,
    type DerivedIntensityDistributionMetricPayload,
    type DerivedFormMetricPayload,
    type DerivedFormNowMetricPayload,
    type DerivedFormPlus7dMetricPayload,
    type DerivedHardPercentMetricPayload,
    type DerivedKpiTrendPoint,
    type DerivedMetricKind,
    type DerivedMetricsCoordinator,
    type DerivedMonotonyStrainMetricPayload,
    type DerivedPowerCurveMetricPayload,
    type DerivedPowerCurvePointSeries,
    type DerivedPowerCurveRange,
    type DerivedPowerCurveRangeSnapshot,
    type DerivedPowerCurveScope,
    type DerivedRampRateMetricPayload,
    type DerivedRecoveryNowMetricPayload,
    type DerivedTrainingCapacityImportedMetric,
    type DerivedTrainingCapacityImportedMetricKind,
    type DerivedTrainingCapacityMetricPayload,
    type DerivedTrainingCapacityReferenceVo2Max,
    type DerivedTrainingPowerSystemsActivityType,
    type DerivedTrainingPowerSystemsComponent,
    type DerivedTrainingPowerSystemsHistoryPoint,
    type DerivedTrainingPowerSystemsMetricPayload,
    type DerivedTrainingPowerSystemsLegacyPolicy1Sidecar,
    type DerivedTrainingPowerSystemsSnapshot,
    type DerivedTrainingBuildDurabilityComparison,
    type DerivedTrainingContextSummary,
    type DerivedTrainingDiscipline,
    type DerivedTrainingDisciplineSummary,
    type DerivedTrainingBuildBenchmarkReference,
    type DerivedTrainingBuildComparisonDiscipline,
    type DerivedTrainingBuildEventSuggestion,
    type DerivedTrainingBuildComparisonMetricPayload,
    type DerivedTrainingReadinessMetricPayload,
    type DerivedTrainingBuildRaceSuggestion,
    type DerivedTrainingRecoveryComparison,
    type DerivedTrainingRecoveryCoverage,
    type DerivedTrainingRecoveryWindow,
    type DerivedTrainingBuildWindow,
    type DerivedTrainingDurabilityContext,
    type DerivedTrainingDurabilityContextSummary,
    type DerivedTrainingDurabilityMetricPayload,
    type DerivedTrainingDurabilityScope,
    type DerivedTrainingDurabilityWindow,
    type DerivedTrainingDurabilityWindowMetrics,
    type DerivedTrainingExplanationContributor,
    type DerivedTrainingExplanationLoadCoverage,
    type DerivedTrainingExplanationMetricPayload,
    type DerivedTrainingExplanationRhythm,
    type DerivedTrainingExplanationSportBucket,
    type DerivedTrainingExplanationSportLoad,
    type DerivedTrainingExplanationWindow,
    type DerivedTrainingExplanationWindowMetrics,
    type DerivedTrainingSwimEnvironment,
    type DerivedTrainingSwimPerformanceMetricPayload,
    type DerivedTrainingSummaryMetricPayload,
    type TrainingBuildBenchmarkSelection,
    type TrainingBuildDurationWeeks,
    TRAINING_BUILD_DURATION_WEEKS,
    getDerivedMetricDocId,
    getDerivedTrainingRecoveryMinimumComparableNights,
    getTrainingBuildBenchmarkSelectionKey,
    normalizeTrainingBuildEventId,
    normalizeTrainingBuildPeriodEndDayMs,
    normalizeDerivedMetricKinds,
    normalizeDerivedMetricKindsStrict,
    type EnsureDerivedMetricsResponse,
} from '../../../shared/derived-metrics';
import { resolveCompatibleActivityType } from '../../../shared/activity-type-compatibility';
import {
    buildReadinessSignals,
    READINESS_FORMULA_VERSION,
    READINESS_EVIDENCE_VERSION,
    READINESS_SLEEP_LOOKBACK_MS,
    type ReadinessSleepEvidencePoint,
} from '../../../shared/readiness';
import {
    buildTrainingLoadPoints,
    resolveTrainingMonotonyStrain,
    TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS,
    TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS,
    type TrainingLoadPoint,
} from '../../../shared/training-load';
import {
    groupCanonicalSleepNightFragments,
    normalizeSleepProvider,
    resolveSleepDisplayDate,
    resolveSleepEffectiveStartTimeMs,
    resolveSleepTimezoneOffsetSeconds,
    SLEEP_PROVIDERS,
    SLEEP_SESSIONS_COLLECTION_ID,
    type SleepProvider,
    type SleepSession,
} from '../../../shared/sleep';
import {
    decodeHealthMetricSportsLibData,
    decodeSleepSessionSportsLibData,
    SportsLibDataValidationError,
} from '../../../shared/sports-lib-health-data';
import {
    HEALTH_METRIC_IDS,
    HEALTH_PROVIDERS,
    HEALTH_RECORDING_METHODS,
    HEALTH_SOURCE_RECORD_KINDS,
    HEALTH_SOURCE_RECORDS_COLLECTION_ID,
    HEALTH_VALUE_ORIGINS,
    type HealthMetricId,
    type HealthProvider,
    type HealthSourceRecord,
} from '../../../shared/health';
import {
    MANUAL_HEALTH_AGGREGATION,
    MANUAL_HEALTH_SOURCE_RECORD_TYPE,
    MANUAL_VO2_CONTEXTS,
    MANUAL_VO2_METHODS,
    manualVo2SemanticVariant,
} from '../../../shared/manual-health';
import {
    createTrainingSportRecord,
    getTrainingProfileMetricDefinition,
    getTrainingSportDefinition,
    hasTrainingSportCapability,
    POWER_CAPACITY_DISCIPLINES,
    TRAINING_DISCIPLINES,
    TRAINING_SPORT_CONTEXT_IDS,
    resolveTrainingDisciplineFromActivityType,
    resolveTrainingSportContextFromActivityType,
    resolveTrainingPowerSystemsModelActivityType,
    type ResolvedTrainingSportContext,
    type TrainingProfileMetricId,
} from '../../../shared/training-disciplines';
import { isBenchmarkEventForTrainingMetrics } from '../../../shared/event-classification';
import { getEventTags } from '../../../shared/event-tags';
import { getActivityTypeGroupLabel } from '../../../shared/activity-type-group.metadata';
import { enqueueDerivedMetricsTask } from '../shared/cloud-tasks';
import { recordDerivedMetricCommit } from './monitoring';
import { derivedImportBuildIntervalMs, IMPORT_BUILD_INTERVAL_MS, isDerivedImportService } from './import-batching';
import { CONNECTION_HISTORY_COLLECTION, isConnectionHistoryRunId } from '../connection-history/model';
import {
    getUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction,
} from '../shared/user-deletion-guard';
import { getDerivedMetricsUidAllowlist, isDerivedMetricsUidAllowed } from './derived-metrics-uid-gate';

import {
    DERIVED_METRICS_EVENT_FIELDS,
    DERIVED_METRICS_ACTIVITY_FIELDS,
    DERIVED_METRICS_TRAINING_SLEEP_FIELDS,
    DERIVED_METRICS_TRAINING_READINESS_SLEEP_FIELDS,
} from './derived-metrics-source-fields';
import {
    createTrainingBuildWorkoutSeedMetadata, resolveTrainingBuildWorkoutSeed, trainingBuildSettingsKey,
    type TrainingBuildWorkoutSeed, type TrainingBuildWorkoutSeedContext,
} from './training-build-workout-seed';

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_TREND_WEEKS = 8;
const FORECAST_DAYS = 7;
const TRAINING_SUMMARY_CURRENT_WINDOW_DAYS = 28;
const TRAINING_SUMMARY_BASELINE_WINDOW_DAYS = 84;
const TRAINING_EXPLANATION_WINDOW_DAYS = 28 as const;
const TRAINING_EXPLANATION_BASELINE_BLOCK_COUNT = 3 as const;
const TRAINING_DURABILITY_WINDOW_DAYS = 28 as const;
const TRAINING_DURABILITY_BASELINE_BLOCK_COUNT = 3 as const;
const TRAINING_DURABILITY_WEEKLY_POINT_COUNT = 12 as const;
const TRAINING_RECOVERY_CURRENT_WINDOW_DAYS = 28;
const TRAINING_RECOVERY_REFERENCE_WINDOW_DAYS = 84;
const TRAINING_READINESS_HISTORY_DAYS = 14 as const;
const BODY_WEIGHT_TREND_DAYS = 28 as const;
const BODY_WEIGHT_COMPARISON_WINDOW_DAYS = 7 as const;
const BODY_WEIGHT_MIN_COMPARABLE_DAY_COUNT = 3 as const;
const DERIVED_HEALTH_SOURCE_DOCUMENT_LIMIT = 2_048;
const TRAINING_CAPACITY_VO2_COMPARISON_MAX_GAP_MS = 14 * DAY_MS;
const TRAINING_CAPACITY_SESSION_FTP_FACTOR = 0.95;
const POWER_CURVE_MAX_STORED_POINTS = 128;
const POWER_CURVE_BENCHMARK_DURATIONS_SECONDS = [5, 60, 300, 1200, 3600] as const;

type PowerCurveDurationRange = Exclude<DerivedPowerCurveRange, 'thisWeek' | 'thisMonth' | 'all'>;

const POWER_CURVE_RANGE_DAYS: Record<PowerCurveDurationRange, number> = {
    '14d': 14,
    '30d': 30,
    '90d': 90,
    '1y': 365,
    '2y': 365 * 2,
    '3y': 365 * 3,
    '4y': 365 * 4,
};

const DERIVED_METRICS_STUCK_QUEUED_THRESHOLD_MS = 10 * 60 * 1000;
const DERIVED_METRICS_STUCK_PROCESSING_THRESHOLD_MS = 15 * 60 * 1000;

const POWER_ZONE_STAT_TYPES = [
    DataPowerZoneOneDuration.type,
    DataPowerZoneTwoDuration.type,
    DataPowerZoneThreeDuration.type,
    DataPowerZoneFourDuration.type,
    DataPowerZoneFiveDuration.type,
    DataPowerZoneSixDuration.type,
    DataPowerZoneSevenDuration.type,
] as const;

type AbandonRequeueAttemptState = 'noop' | 'blocked' | 'requeued' | 'cleared-empty';

const HEART_RATE_ZONE_STAT_TYPES = [
    DataHeartRateZoneOneDuration.type,
    DataHeartRateZoneTwoDuration.type,
    DataHeartRateZoneThreeDuration.type,
    DataHeartRateZoneFourDuration.type,
    DataHeartRateZoneFiveDuration.type,
    DataHeartRateZoneSixDuration.type,
    DataHeartRateZoneSevenDuration.type,
] as const;

type FirestoreQueryDocumentSnapshot = Pick<FirebaseFirestore.QueryDocumentSnapshot<FirebaseFirestore.DocumentData>, 'id' | 'data'>;

interface DerivedMetricBuildResult<TPayload> {
    sourceEventCount: number;
    payload: TPayload;
}

type DerivedMetricBuildSourceDependency = 'formDocs'
    | 'recoveryNowDocs'
    | 'trainingActivityDocs'
    | 'trainingBuildBenchmarkSettings'
    | 'trainingBuildSleepDocs'
    | 'trainingReadinessSleepDocs'
    | 'bodyWeightHealthDocs'
    | 'vo2HealthDocs';

export interface DerivedTrainingActivitySource {
    activityId: string;
    eventId: string;
    discipline: DerivedTrainingDiscipline | null;
    activityData: Record<string, unknown>;
    eventData: Record<string, unknown>;
    startMs: number;
    startDayMs: number;
    eventStartMs: number;
    eventStartDayMs: number;
}

interface JoinTrainingActivitySourceOptions {
    includeUnclassified?: boolean;
}

type ClassifiedTrainingActivitySource = DerivedTrainingActivitySource & {
    discipline: DerivedTrainingDiscipline;
};

function isClassifiedTrainingActivitySource(
    activity: DerivedTrainingActivitySource,
): activity is ClassifiedTrainingActivitySource {
    return activity.discipline !== null;
}

type DerivedLoadPoint = TrainingLoadPoint;

export interface StartDerivedMetricsProcessingResult {
    dirtyMetricKinds: DerivedMetricKind[];
    startedAtMs: number;
    eventMutationVersion: number;
    workoutInputsVersion: number;
}

export interface DerivedMetricsProcessingClaim {
    generation: number;
    startedAtMs: number;
}

function matchesProcessingClaim(data: unknown, claim: DerivedMetricsProcessingClaim): boolean {
    const coordinator = parseCoordinator(data);

    return coordinator.status === 'processing' && coordinator.generation === claim.generation
        && coordinator.startedAtMs === claim.startedAtMs;
}

function readWorkoutInputsVersion(data: unknown): number {
    const value = (data as { workoutInputsVersion?: unknown } | undefined)?.workoutInputsVersion;

    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export interface CompleteDerivedMetricsProcessingResult {
    requeued: boolean;
    nextGeneration: number | null;
    dirtyMetricKinds: DerivedMetricKind[];
}

export interface AbandonDerivedMetricsProcessingAfterWriteBlockResult {
    cleaned: boolean;
    requeued: boolean;
    nextGeneration: number | null;
    dirtyMetricKinds: DerivedMetricKind[];
}

interface DerivedMetricBuildExecutionContext {
    nowMs: number;
    formDocs: readonly FirestoreQueryDocumentSnapshot[];
    recoveryNowDocs: readonly FirestoreQueryDocumentSnapshot[];
    trainingBuildSleepDocs: readonly FirestoreQueryDocumentSnapshot[];
    trainingReadinessSleepDocs: readonly FirestoreQueryDocumentSnapshot[];
    trainingActivities: readonly DerivedTrainingActivitySource[];
    bodyWeightHealthDocs: readonly FirestoreQueryDocumentSnapshot[];
    hasAnyBodyWeightHealthRecord: boolean;
    vo2HealthDocs: readonly FirestoreQueryDocumentSnapshot[];
    getDailyLoadContext: () => ReturnType<typeof buildDailyLoadContext>;
    getDerivedLoadPoints: () => DerivedLoadPoint[];
    getKpiDerivedLoadPoints: () => DerivedLoadPoint[];
    getIntensityDistributionBuildResult: () => DerivedMetricBuildResult<DerivedIntensityDistributionMetricPayload>;
    getEfficiencyTrendBuildResult: () => DerivedMetricBuildResult<DerivedEfficiencyTrendMetricPayload>;
    getTrainingSummaryBuildResult: () => DerivedMetricBuildResult<DerivedTrainingSummaryMetricPayload>;
    getTrainingCapacityBuildResult: () => DerivedMetricBuildResult<DerivedTrainingCapacityMetricPayload>;
    getTrainingPowerSystemsBuildResult: () => DerivedMetricBuildResult<DerivedTrainingPowerSystemsMetricPayload>;
    getPowerCurveBuildResult: () => DerivedMetricBuildResult<DerivedPowerCurveMetricPayload>;
    getTrainingExplanationBuildResult: () => DerivedMetricBuildResult<DerivedTrainingExplanationMetricPayload>;
    getTrainingDurabilityBuildResult: () => DerivedMetricBuildResult<DerivedTrainingDurabilityMetricPayload>;
    getTrainingBuildComparisonBuildResult: () => DerivedMetricBuildResult<DerivedTrainingBuildComparisonMetricPayload>;
    getTrainingReadinessBuildResult: () => DerivedMetricBuildResult<DerivedTrainingReadinessMetricPayload>;
    getBodyWeightTrendBuildResult: () => DerivedMetricBuildResult<DerivedBodyWeightTrendMetricPayload>;
    getTrainingSwimPerformanceBuildResult: () => DerivedMetricBuildResult<DerivedTrainingSwimPerformanceMetricPayload>;
}

interface DerivedMetricBuildSourceDocs {
    trainingBuildWorkoutSeed?: TrainingBuildWorkoutSeed | null;
    formDocs?: readonly FirestoreQueryDocumentSnapshot[];
    recoveryNowDocs?: readonly FirestoreQueryDocumentSnapshot[];
    trainingActivityDocs?: readonly FirestoreQueryDocumentSnapshot[];
    trainingActivities?: readonly DerivedTrainingActivitySource[];
    trainingBuildBenchmarkSettings?: unknown;
    trainingBuildSleepDocs?: readonly FirestoreQueryDocumentSnapshot[];
    trainingReadinessSleepDocs?: readonly FirestoreQueryDocumentSnapshot[];
    bodyWeightHealthDocs?: readonly FirestoreQueryDocumentSnapshot[];
    hasAnyBodyWeightHealthRecord?: boolean;
    vo2HealthDocs?: readonly FirestoreQueryDocumentSnapshot[];
}

interface DerivedMetricBuildDefinition {
    sourceDependencies: readonly DerivedMetricBuildSourceDependency[];
    includeTrainingSwimLengths?: boolean;
    build: (context: DerivedMetricBuildExecutionContext) => DerivedMetricBuildResult<unknown>;
}

function toSafeString(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }

    return `${value}`;
}

function toFiniteNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '') {
        return null;
    }

    const numericValue = typeof value === 'number' ? value : Number(value);

    if (!Number.isFinite(numericValue)) {
        return null;
    }

    return numericValue;
}

function toFinitePositiveNumber(value: unknown): number | null {
    const numericValue = toFiniteNumber(value);

    if (numericValue === null || numericValue <= 0) {
        return null;
    }

    return numericValue;
}

function toMillis(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }

    if (value instanceof Date) {
        const time = value.getTime();

        return Number.isFinite(time) ? time : null;
    }

    if (typeof (value as { toMillis?: unknown } | null | undefined)?.toMillis === 'function') {
        const time = Number((value as { toMillis: () => unknown }).toMillis());

        return Number.isFinite(time) ? time : null;
    }

    if (typeof (value as { toDate?: unknown } | null | undefined)?.toDate === 'function') {
        const date = (value as { toDate: () => Date }).toDate();

        return toMillis(date);
    }

    if (typeof value === 'object' && value !== null && 'seconds' in (value as Record<string, unknown>)) {
        const seconds = Number((value as Record<string, unknown>).seconds);
        const nanos = Number((value as Record<string, unknown>).nanoseconds || 0);

        if (!Number.isFinite(seconds) || !Number.isFinite(nanos)) {
            return null;
        }

        return Math.floor((seconds * 1000) + (nanos / 1_000_000));
    }

    if (typeof value === 'string' && value.trim().length > 0) {
        const parsedDate = new Date(value);
        const parsedTime = parsedDate.getTime();

        return Number.isFinite(parsedTime) ? parsedTime : null;
    }

    return null;
}

function resolveUtcDayStartMs(timeMs: number): number {
    const date = new Date(timeMs);

    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function resolveUtcWeekStartMs(timeMs: number): number {
    const date = new Date(timeMs);
    const dayIndexMondayFirst = (date.getUTCDay() + 6) % 7;

    return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() - dayIndexMondayFirst,
    );
}

function isProjectionSensitiveMetricKind(metricKind: DerivedMetricKind): boolean {
    return PROJECTION_SENSITIVE_DERIVED_METRIC_KINDS.includes(metricKind);
}

function toRoundedNumber(value: number, precision = 4): number {
    if (!Number.isFinite(value)) {
        return 0;
    }

    const factor = Math.pow(10, precision);

    return Math.round(value * factor) / factor;
}

function parseCoordinator(data: unknown): DerivedMetricsCoordinator {
    const normalizedData = (data && typeof data === 'object') ? data as Record<string, unknown> : {};
    const status = toSafeString(normalizedData.status) as DerivedMetricsCoordinator['status'];
    const generationRaw = toFiniteNumber(normalizedData.generation);
    const eventMutationVersionRaw = toFiniteNumber(normalizedData.eventMutationVersion);
    const requestedAtMs = toFiniteNumber(normalizedData.requestedAtMs);
    const startedAtMs = toFiniteNumber(normalizedData.startedAtMs);
    const completedAtMs = toFiniteNumber(normalizedData.completedAtMs);
    const updatedAtMs = toFiniteNumber(normalizedData.updatedAtMs);
    const dirtyMetricKinds = normalizeDerivedMetricKindsStrict(normalizedData.dirtyMetricKinds as unknown[]);

    return {
        entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
        status: status === 'queued' || status === 'processing' || status === 'failed' ? status : 'idle',
        generation: generationRaw === null ? 0 : Math.max(0, Math.floor(generationRaw)),
        eventMutationVersion: eventMutationVersionRaw === null
            ? 0
            : Math.max(0, Math.floor(eventMutationVersionRaw)),
        dirtyMetricKinds,
        requestedAtMs,
        startedAtMs,
        completedAtMs,
        updatedAtMs: updatedAtMs === null ? 0 : Math.max(0, Math.floor(updatedAtMs)),
        lastError: toSafeString(normalizedData.lastError) || null,
    };
}

function mergeDerivedMetricKinds(
    existingMetricKinds: readonly DerivedMetricKind[],
    metricKindsToMerge: readonly DerivedMetricKind[],
): DerivedMetricKind[] {
    return Array.from(new Set([...existingMetricKinds, ...metricKindsToMerge]));
}

function hasSameDerivedMetricKinds(
    leftMetricKinds: readonly DerivedMetricKind[],
    rightMetricKinds: readonly DerivedMetricKind[],
): boolean {
    if (leftMetricKinds.length !== rightMetricKinds.length) {
        return false;
    }

    const leftSet = new Set(leftMetricKinds);

    if (leftSet.size !== rightMetricKinds.length) {
        return false;
    }

    return rightMetricKinds.every((metricKind) => leftSet.has(metricKind));
}

function resolveInFlightMetricKinds(
    rawCoordinatorData: unknown,
    dirtyMetricKinds: readonly DerivedMetricKind[],
): DerivedMetricKind[] {
    const normalizedData = (rawCoordinatorData && typeof rawCoordinatorData === 'object')
        ? rawCoordinatorData as Record<string, unknown>
        : {};

    const persistedInFlightMetricKinds = normalizeDerivedMetricKindsStrict(
        normalizedData.processingMetricKinds as unknown[],
    );

    if (persistedInFlightMetricKinds.length) {
        return persistedInFlightMetricKinds;
    }

    const fallbackDirtyMetricKinds = normalizeDerivedMetricKindsStrict(dirtyMetricKinds);

    if (fallbackDirtyMetricKinds.length) {
        return fallbackDirtyMetricKinds;
    }

    // Legacy coordinator docs can still be recovered when a processing worker
    // becomes stuck and persisted processing metric kinds are missing.
    return [...DEFAULT_DERIVED_METRIC_KINDS];
}

function isDerivedMetricsCoordinatorStuck(
    coordinator: DerivedMetricsCoordinator,
    nowMs: number,
): boolean {
    if (coordinator.status === 'queued') {
        const queuedSinceMs = coordinator.requestedAtMs ?? coordinator.updatedAtMs;

        return Number.isFinite(queuedSinceMs)
            && (nowMs - (queuedSinceMs as number)) >= DERIVED_METRICS_STUCK_QUEUED_THRESHOLD_MS;
    }

    if (coordinator.status === 'processing') {
        const processingSinceMs = coordinator.startedAtMs ?? coordinator.updatedAtMs;

        return Number.isFinite(processingSinceMs)
            && (nowMs - (processingSinceMs as number)) >= DERIVED_METRICS_STUCK_PROCESSING_THRESHOLD_MS;
    }

    return false;
}

function isMergedEvent(eventData: Record<string, unknown>): boolean {
    return isBenchmarkEventForTrainingMetrics(eventData);
}

function resolveRawStats(eventData: Record<string, unknown>): Record<string, unknown> {
    const stats = eventData.stats;

    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) {
        return {};
    }

    return stats as Record<string, unknown>;
}

function resolveRawStatValue(
    eventData: Record<string, unknown>,
    statType: string,
): unknown {
    const stats = resolveRawStats(eventData);

    if (!Object.prototype.hasOwnProperty.call(stats, statType)) {
        return null;
    }

    const rawStat = stats[statType];

    if (!rawStat || typeof rawStat !== 'object' || Array.isArray(rawStat)) {
        return rawStat;
    }

    const statObject = rawStat as Record<string, unknown>;

    return statObject.value
        ?? statObject.rawValue
        ?? statObject._value
        ?? rawStat;
}

function resolveRawStatNumericValue(
    eventData: Record<string, unknown>,
    statType: string,
): number | null {
    const rawStat = resolveRawStatValue(eventData, statType);
    const directValue = toFiniteNumber(rawStat);

    if (directValue !== null) {
        return directValue;
    }

    if (!rawStat || typeof rawStat !== 'object' || Array.isArray(rawStat)) {
        return null;
    }

    const statObject = rawStat as Record<string, unknown>;

    return toFiniteNumber(statObject.value)
        ?? toFiniteNumber(statObject.rawValue)
        ?? toFiniteNumber(statObject._value)
        ?? null;
}

function resolveTrainingStressScore(eventData: Record<string, unknown>): number | null {
    const modeled = attachedEffectiveTrainingLoad(eventData);

    if (modeled) return modeled.status === 'excluded' ? null : modeled.score;

    return recordedTrainingStressScore(eventData);
}

function resolveRecoveryEventEndTimeMs(eventData: Record<string, unknown>): number | null {
    const endTimeMs = toMillis(eventData.endDate);

    if (endTimeMs !== null) {
        return endTimeMs;
    }

    const startTimeMs = toMillis(eventData.startDate);

    if (startTimeMs === null) {
        return null;
    }

    const durationSeconds = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataDuration.type));

    if (durationSeconds === null) {
        return null;
    }

    return startTimeMs + (durationSeconds * 1000);
}

function resolveSupportedRecoverySeconds(
    eventData: Record<string, unknown>,
): number | null {
    // Guard against provider/parser outliers (for example malformed multi-day recovery values).
    const recoverySeconds = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataRecoveryTime.type));

    if (recoverySeconds === null || recoverySeconds > DERIVED_RECOVERY_MAX_SUPPORTED_SECONDS) {
        return null;
    }

    return recoverySeconds;
}

function resolveRecoveryEventLookbackStartMs(nowMs = Date.now()): number {
    return nowMs - (DERIVED_RECOVERY_LOOKBACK_WINDOW_SECONDS * 1000);
}

export function getDerivedRecoveryLookbackWindowSeconds(): number {
    return DERIVED_RECOVERY_LOOKBACK_WINDOW_SECONDS;
}

function buildDailyLoadContext(
    docs: readonly FirestoreQueryDocumentSnapshot[],
): {
    dailyLoadsByUtcDay: Map<number, number>;
    activityCountsByUtcDay: Map<number, number>;
    sourceEventCount: number;
} {
    const dailyLoadsByUtcDay = new Map<number, number>();
    const activityCountsByUtcDay = new Map<number, number>();
    let sourceEventCount = 0;

    docs.forEach((doc) => {
        const eventData = (doc.data() || {}) as Record<string, unknown>;

        if (isMergedEvent(eventData)) {
            return;
        }

        const startTimeMs = toMillis(eventData.startDate);

        if (startTimeMs === null) {
            return;
        }

        const stressScore = resolveTrainingStressScore(eventData);

        if (stressScore === null || stressScore < 0) {
            return;
        }

        const dayMs = resolveUtcDayStartMs(startTimeMs);
        dailyLoadsByUtcDay.set(dayMs, (dailyLoadsByUtcDay.get(dayMs) || 0) + stressScore);
        activityCountsByUtcDay.set(dayMs, (activityCountsByUtcDay.get(dayMs) || 0) + 1);
        sourceEventCount += 1;
    });

    return {
        dailyLoadsByUtcDay,
        activityCountsByUtcDay,
        sourceEventCount,
    };
}

function buildDailyLoadContextFromDailyLoads(
    dailyLoads: readonly DerivedFormDailyLoadEntryWithActivityCount[],
    sourceEventCount: number,
): {
    dailyLoadsByUtcDay: Map<number, number>;
    activityCountsByUtcDay: Map<number, number>;
    sourceEventCount: number;
} {
    const dailyLoadsByUtcDay = dailyLoads.reduce((accumulator, dailyLoad) => {
        accumulator.set(dailyLoad.dayMs, (accumulator.get(dailyLoad.dayMs) || 0) + dailyLoad.load);

        return accumulator;
    }, new Map<number, number>());

    const activityCountsByUtcDay = dailyLoads.reduce((accumulator, dailyLoad) => {
        accumulator.set(
            dailyLoad.dayMs,
            (accumulator.get(dailyLoad.dayMs) || 0) + dailyLoad.activityCount,
        );

        return accumulator;
    }, new Map<number, number>());

    return {
        dailyLoadsByUtcDay,
        activityCountsByUtcDay,
        sourceEventCount: Math.max(0, Math.floor(sourceEventCount)),
    };
}

function buildDerivedLoadPoints(
    dailyLoadsByUtcDay: ReadonlyMap<number, number>,
    options?: {
        endDayMs?: number | null;
    },
): DerivedLoadPoint[] {
    return buildTrainingLoadPoints(
        [...dailyLoadsByUtcDay.entries()].map(([dayMs, load]) => ({
            dayMs,
            load,
        })),
        options?.endDayMs,
    );
}

function resolveRollingLoad(points: readonly DerivedLoadPoint[], index: number, days: number): number {
    let sum = 0;
    const startIndex = Math.max(0, index - (days - 1));

    for (let currentIndex = startIndex; currentIndex <= index; currentIndex += 1) {
        sum += points[currentIndex]?.load || 0;
    }

    return sum;
}

function takeLatestTrendWeeks<T extends { weekStartMs: number }>(points: readonly T[]): T[] {
    if (!points.length) {
        return [];
    }

    return points.slice(Math.max(0, points.length - HISTORY_TREND_WEEKS));
}

function buildWeeklyKpiTrendFromDailyPoints(
    points: readonly DerivedLoadPoint[],
    valueSelector: (point: DerivedLoadPoint) => number | null,
): DerivedKpiTrendPoint[] {
    if (!points.length) {
        return [];
    }

    const trendByWeek = new Map<number, DerivedKpiTrendPoint>();
    points.forEach((point) => {
        const rawValue = valueSelector(point);
        trendByWeek.set(resolveUtcWeekStartMs(point.dayMs), {
            weekStartMs: resolveUtcWeekStartMs(point.dayMs),
            value: rawValue === null ? null : toRoundedNumber(rawValue, 4),
        });
    });

    return takeLatestTrendWeeks(
        [...trendByWeek.values()].sort((left, right) => left.weekStartMs - right.weekStartMs),
    );
}

function projectSameDayFormWithZeroLoad(
    ctl: number,
    atl: number,
    projectionDays: number,
): number {
    if (!Number.isFinite(ctl) || !Number.isFinite(atl) || projectionDays <= 0) {
        return ctl - atl;
    }

    let previousCtl = ctl;
    let previousAtl = atl;
    let projectedSameDayForm = previousCtl - previousAtl;

    for (let dayOffset = 1; dayOffset <= projectionDays; dayOffset += 1) {
        const nextCtl = previousCtl
            + ((0 - previousCtl) / TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS);

        const nextAtl = previousAtl
            + ((0 - previousAtl) / TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS);

        projectedSameDayForm = nextCtl - nextAtl;
        previousCtl = nextCtl;
        previousAtl = nextAtl;
    }

    return projectedSameDayForm;
}

function buildFormMetricPayload(
    dailyLoadContext: ReturnType<typeof buildDailyLoadContext>,
): DerivedMetricBuildResult<DerivedFormMetricPayload> {
    // Firestore rejects nested arrays, so we persist day/load objects instead of tuple arrays.
    const sortedDailyLoads = buildDerivedFormDailyLoads(
        dailyLoadContext.dailyLoadsByUtcDay,
        dailyLoadContext.activityCountsByUtcDay,
    );

    return {
        sourceEventCount: dailyLoadContext.sourceEventCount,
        payload: {
            payloadVersion: DERIVED_FORM_PAYLOAD_VERSION,
            dayBoundary: 'UTC',
            rangeStartDayMs: sortedDailyLoads.length ? sortedDailyLoads[0].dayMs : null,
            rangeEndDayMs: sortedDailyLoads.length ? sortedDailyLoads[sortedDailyLoads.length - 1].dayMs : null,
            dailyLoads: sortedDailyLoads,
            excludesMergedEvents: true,
        },
    };
}

function buildAcwrMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedAcwrMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                latestDayMs: null,
                acuteLoad7: 0,
                chronicLoad28: 0,
                ratio: null,
                trend8Weeks: [],
            },
        };
    }

    const trendByWeek = new Map<number, { weekStartMs: number; ratio: number | null }>();

    const acwrByDay = points.map((point, index) => {
        const acuteLoad7 = resolveRollingLoad(points, index, 7);
        const chronicLoad28 = resolveRollingLoad(points, index, 28) / 4;
        const ratio = chronicLoad28 > 0 ? acuteLoad7 / chronicLoad28 : null;
        trendByWeek.set(resolveUtcWeekStartMs(point.dayMs), {
            weekStartMs: resolveUtcWeekStartMs(point.dayMs),
            ratio: ratio === null ? null : toRoundedNumber(ratio, 4),
        });

        return {
            acuteLoad7,
            chronicLoad28,
            ratio,
        };
    });

    const latest = acwrByDay[acwrByDay.length - 1];

    const trend8Weeks = takeLatestTrendWeeks(
        [...trendByWeek.values()].sort((left, right) => left.weekStartMs - right.weekStartMs),
    );

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            latestDayMs: points[points.length - 1]?.dayMs ?? null,
            acuteLoad7: toRoundedNumber(latest?.acuteLoad7 || 0, 2),
            chronicLoad28: toRoundedNumber(latest?.chronicLoad28 || 0, 2),
            ratio: latest?.ratio === null ? null : toRoundedNumber(latest?.ratio || 0, 4),
            trend8Weeks,
        },
    };
}

function buildRampRateMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedRampRateMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                latestDayMs: null,
                ctlToday: null,
                ctl7DaysAgo: null,
                rampRate: null,
                trend8Weeks: [],
            },
        };
    }

    const pointByDay = new Map<number, DerivedLoadPoint>(points.map(point => [point.dayMs, point]));
    const trendByWeek = new Map<number, { weekStartMs: number; rampRate: number | null }>();
    points.forEach((point) => {
        const previous = pointByDay.get(point.dayMs - (7 * DAY_MS));
        const rampRate = previous ? point.ctl - previous.ctl : null;
        trendByWeek.set(resolveUtcWeekStartMs(point.dayMs), {
            weekStartMs: resolveUtcWeekStartMs(point.dayMs),
            rampRate: rampRate === null ? null : toRoundedNumber(rampRate, 4),
        });
    });

    const latestPoint = points[points.length - 1];
    const point7DaysAgo = pointByDay.get(latestPoint.dayMs - (7 * DAY_MS)) || null;
    const rampRate = point7DaysAgo ? (latestPoint.ctl - point7DaysAgo.ctl) : null;

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            latestDayMs: latestPoint.dayMs,
            ctlToday: toRoundedNumber(latestPoint.ctl, 4),
            ctl7DaysAgo: point7DaysAgo ? toRoundedNumber(point7DaysAgo.ctl, 4) : null,
            rampRate: rampRate === null ? null : toRoundedNumber(rampRate, 4),
            trend8Weeks: takeLatestTrendWeeks(
                [...trendByWeek.values()].sort((left, right) => left.weekStartMs - right.weekStartMs),
            ),
        },
    };
}

function resolveMonotonyStrain(
    points: readonly DerivedLoadPoint[],
    index: number,
): { weeklyLoad7: number; monotony: number | null; strain: number | null } {
    return resolveTrainingMonotonyStrain(points, index);
}

function buildMonotonyStrainMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedMonotonyStrainMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                latestDayMs: null,
                weeklyLoad7: 0,
                monotony: null,
                strain: null,
                trend8Weeks: [],
            },
        };
    }

    const trendByWeek = new Map<number, { weekStartMs: number; strain: number | null }>();
    const latestDerived = resolveMonotonyStrain(points, points.length - 1);
    points.forEach((point, index) => {
        const weeklyValue = resolveMonotonyStrain(points, index);
        trendByWeek.set(resolveUtcWeekStartMs(point.dayMs), {
            weekStartMs: resolveUtcWeekStartMs(point.dayMs),
            strain: weeklyValue.strain === null ? null : toRoundedNumber(weeklyValue.strain, 2),
        });
    });

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            latestDayMs: points[points.length - 1].dayMs,
            weeklyLoad7: toRoundedNumber(latestDerived.weeklyLoad7, 2),
            monotony: latestDerived.monotony === null ? null : toRoundedNumber(latestDerived.monotony, 4),
            strain: latestDerived.strain === null ? null : toRoundedNumber(latestDerived.strain, 2),
            trend8Weeks: takeLatestTrendWeeks(
                [...trendByWeek.values()].sort((left, right) => left.weekStartMs - right.weekStartMs),
            ),
        },
    };
}

function buildFormNowMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedFormNowMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                latestDayMs: null,
                value: null,
                trend8Weeks: [],
            },
        };
    }

    const latestPoint = points[points.length - 1];

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            latestDayMs: latestPoint.dayMs,
            value: toRoundedNumber(latestPoint.formSameDay, 4),
            trend8Weeks: buildWeeklyKpiTrendFromDailyPoints(points, (point) => point.formSameDay),
        },
    };
}

function buildFormPlus7dMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedFormPlus7dMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                latestDayMs: null,
                projectedDayMs: null,
                value: null,
                trend8Weeks: [],
            },
        };
    }

    const latestPoint = points[points.length - 1];
    // Form +7d uses the same-day TSB semantics as Form Now, projected 7 days
    // ahead by decaying CTL/ATL with zero load.
    const latestProjection = projectSameDayFormWithZeroLoad(latestPoint.ctl, latestPoint.atl, 7);

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            latestDayMs: latestPoint.dayMs,
            projectedDayMs: latestPoint.dayMs + (7 * DAY_MS),
            value: toRoundedNumber(latestProjection, 4),
            trend8Weeks: buildWeeklyKpiTrendFromDailyPoints(points, (point) => (
                projectSameDayFormWithZeroLoad(point.ctl, point.atl, 7)
            )),
        },
    };
}

function buildFreshnessForecastMetricPayload(
    points: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    asOfDayMs: number | null,
): DerivedMetricBuildResult<DerivedFreshnessForecastMetricPayload> {
    if (!points.length) {
        return {
            sourceEventCount,
            payload: {
                dayBoundary: 'UTC',
                asOfDayMs,
                generatedAtMs: Date.now(),
                points: [],
            },
        };
    }

    const latestPoint = points[points.length - 1];

    const forecastPoints: DerivedFreshnessForecastMetricPayload['points'] = [
        {
            dayMs: latestPoint.dayMs,
            trainingStressScore: latestPoint.load,
            ctl: toRoundedNumber(latestPoint.ctl, 4),
            atl: toRoundedNumber(latestPoint.atl, 4),
            formSameDay: toRoundedNumber(latestPoint.formSameDay, 4),
            formPriorDay: latestPoint.formPriorDay === null ? null : toRoundedNumber(latestPoint.formPriorDay, 4),
            isForecast: false,
        },
    ];

    let previousCtl = latestPoint.ctl;
    let previousAtl = latestPoint.atl;

    for (let dayOffset = 1; dayOffset <= FORECAST_DAYS; dayOffset += 1) {
        const trainingStressScore = 0;

        const ctl = previousCtl
            + ((trainingStressScore - previousCtl) / TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS);

        const atl = previousAtl
            + ((trainingStressScore - previousAtl) / TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS);

        forecastPoints.push({
            dayMs: latestPoint.dayMs + (dayOffset * DAY_MS),
            trainingStressScore,
            ctl: toRoundedNumber(ctl, 4),
            atl: toRoundedNumber(atl, 4),
            formSameDay: toRoundedNumber(ctl - atl, 4),
            formPriorDay: toRoundedNumber(previousCtl - previousAtl, 4),
            isForecast: true,
        });
        previousCtl = ctl;
        previousAtl = atl;
    }

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            generatedAtMs: Date.now(),
            points: forecastPoints,
        },
    };
}

function resolveRecordedIntensity(eventData: Record<string, unknown>) {
    return groupRecordedIntensityZones(
        resolveZoneDurations(eventData, POWER_ZONE_STAT_TYPES),
        resolveZoneDurations(eventData, HEART_RATE_ZONE_STAT_TYPES),
    );
}

function resolveZoneDurations(
    eventData: Record<string, unknown>,
    zoneTypes: readonly string[],
): number[] {
    return zoneTypes.map((zoneType) => {
        const value = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, zoneType));

        return value === null ? 0 : value;
    });
}

interface TrainingCapacityObservation {
    eventId: string;
    sourceKey: string | null;
    timeMs: number;
    value: number;
}

interface TrainingSummaryWindowAccumulator {
    activityCount: number;
    durationSeconds: number;
    easySeconds: number;
    moderateSeconds: number;
    hardSeconds: number;
    contexts: Map<string, TrainingContextAccumulator>;
}

interface TrainingProfileMetricAccumulator {
    total: number;
    weight: number;
    sourceActivityCount: number;
}

interface TrainingContextAccumulator {
    context: ResolvedTrainingSportContext;
    activityCount: number;
    metrics: Map<TrainingProfileMetricId, TrainingProfileMetricAccumulator>;
}

interface TrainingSummaryDisciplineAccumulator {
    current: TrainingSummaryWindowAccumulator;
    baseline: TrainingSummaryWindowAccumulator;
}

function createTrainingSummaryWindowAccumulator(): TrainingSummaryWindowAccumulator {
    return {
        activityCount: 0,
        durationSeconds: 0,
        easySeconds: 0,
        moderateSeconds: 0,
        hardSeconds: 0,
        contexts: new Map<string, TrainingContextAccumulator>(),
    };
}

function createTrainingSummaryDisciplineAccumulator(): TrainingSummaryDisciplineAccumulator {
    return {
        current: createTrainingSummaryWindowAccumulator(),
        baseline: createTrainingSummaryWindowAccumulator(),
    };
}

function resolveTrainingProfileMetricObservation(
    eventData: Record<string, unknown>,
    metric: TrainingProfileMetricId,
): { value: number; weight: number } | null {
    const definition = getTrainingProfileMetricDefinition(metric);

    if (!definition) {
        return null;
    }

    if (definition.aggregation === 'distance-weighted-pace') {
        const distanceMeters = getTrainingProfileMetricDefinition('distance')?.statTypes
            .map(statType => toFinitePositiveNumber(resolveRawStatNumericValue(eventData, statType)))
            .find(value => value !== null)
            ?? null;

        const movingTimeDefinition = getTrainingProfileMetricDefinition('moving-time');

        const durationSeconds = movingTimeDefinition?.statTypes
            .map(statType => toFinitePositiveNumber(resolveRawStatNumericValue(eventData, statType)))
            .find(value => value !== null)
            ?? (() => {
                const startMs = toMillis(eventData.startDate);
                const endMs = toMillis(eventData.endDate);

                return startMs !== null && endMs !== null && endMs > startMs
                    ? (endMs - startMs) / 1000
                    : null;
            })();

        return distanceMeters !== null && durationSeconds !== null
            ? { value: (durationSeconds / distanceMeters) * 500, weight: distanceMeters }
            : null;
    }

    if (metric === 'elapsed-time') {
        const [elapsedTimeType, durationType] = definition.statTypes;

        const elapsedSeconds = elapsedTimeType
            ? toFinitePositiveNumber(resolveRawStatNumericValue(eventData, elapsedTimeType))
            : null;

        if (elapsedSeconds !== null) {
            return { value: elapsedSeconds, weight: 1 };
        }

        const startMs = toMillis(eventData.startDate);
        const endMs = toMillis(eventData.endDate);

        if (startMs !== null && endMs !== null && endMs > startMs) {
            return { value: (endMs - startMs) / 1000, weight: 1 };
        }

        const durationSeconds = durationType
            ? toFinitePositiveNumber(resolveRawStatNumericValue(eventData, durationType))
            : null;

        return durationSeconds === null ? null : { value: durationSeconds, weight: 1 };
    }

    const value = definition.statTypes
        .map(statType => toFiniteNumber(resolveRawStatNumericValue(eventData, statType)))
        .find(candidate => candidate !== null && candidate >= 0);

    return value === undefined || value === null
        ? null
        : { value, weight: 1 };
}

function addTrainingContextMetrics(
    contexts: Map<string, TrainingContextAccumulator>,
    eventData: Record<string, unknown>,
    context: ResolvedTrainingSportContext,
): void {
    const accumulator = contexts.get(context.context) || {
        context,
        activityCount: 0,
        metrics: new Map<TrainingProfileMetricId, TrainingProfileMetricAccumulator>(),
    };

    accumulator.activityCount += 1;
    context.profileMetrics.forEach((metric) => {
        const definition = getTrainingProfileMetricDefinition(metric);
        const observation = resolveTrainingProfileMetricObservation(eventData, metric);

        if (!definition || !observation) {
            return;
        }

        const metricAccumulator = accumulator.metrics.get(metric) || {
            total: 0,
            weight: 0,
            sourceActivityCount: 0,
        };

        if (definition.aggregation === 'maximum') {
            metricAccumulator.total = metricAccumulator.sourceActivityCount === 0
                ? observation.value
                : Math.max(metricAccumulator.total, observation.value);
        } else {
            metricAccumulator.total += definition.aggregation === 'sum'
                ? observation.value
                : observation.value * observation.weight;
        }

        metricAccumulator.weight += observation.weight;
        metricAccumulator.sourceActivityCount += 1;
        accumulator.metrics.set(metric, metricAccumulator);
    });
    contexts.set(context.context, accumulator);
}

function buildTrainingContextSummaries(
    contexts: Map<string, TrainingContextAccumulator>,
    normalizationFactor = 1,
): DerivedTrainingContextSummary[] {
    return [...contexts.values()]
        .sort((left, right) => TRAINING_SPORT_CONTEXT_IDS.indexOf(left.context.context)
            - TRAINING_SPORT_CONTEXT_IDS.indexOf(right.context.context))
        .map((context) => ({
            context: context.context.context,
            profile: context.context.profile,
            activityCount: toRoundedNumber(context.activityCount * normalizationFactor, 2),
            metrics: context.context.profileMetrics.flatMap((metric) => {
                const definition = getTrainingProfileMetricDefinition(metric);
                const accumulator = context.metrics.get(metric);

                if (!definition || !accumulator || accumulator.sourceActivityCount === 0) {
                    return [];
                }

                const value = definition.aggregation === 'sum'
                    ? accumulator.total * normalizationFactor
                    : definition.aggregation === 'maximum'
                        ? accumulator.total
                        : accumulator.total / accumulator.weight;

                return [{
                    metric,
                    value: toRoundedNumber(value, 2),
                    sourceActivityCount: toRoundedNumber(
                        accumulator.sourceActivityCount * normalizationFactor,
                        2,
                    ),
                }];
            }),
        }));
}

export function joinTrainingActivitySources(
    activityDocs: readonly FirestoreQueryDocumentSnapshot[],
    eventDocs: readonly FirestoreQueryDocumentSnapshot[],
    options: JoinTrainingActivitySourceOptions = {},
): DerivedTrainingActivitySource[] {
    const eventById = new Map<string, Record<string, unknown>>();
    eventDocs.forEach((doc) => {
        const eventId = `${doc.id || ''}`.trim();
        const eventData = (doc.data() || {}) as Record<string, unknown>;

        if (eventId && !isMergedEvent(eventData)) {
            eventById.set(eventId, eventData);
        }
    });

    return activityDocs.flatMap((doc): DerivedTrainingActivitySource[] => {
        const activityData = (doc.data() || {}) as Record<string, unknown>;
        const eventId = toSafeString(activityData.eventID).trim();
        const eventData = eventById.get(eventId);

        if (eventData) attachActivityTrainingLoad(doc.id, activityData, eventData);
        const discipline = resolveTrainingDisciplineFromActivityType(activityData.type);

        if (!eventId || !eventData || (!discipline && options.includeUnclassified === false)) {
            return [];
        }

        const startMs = toMillis(activityData.startDate) ?? toMillis(eventData.startDate);
        const eventStartMs = toMillis(eventData.startDate) ?? startMs;

        if (startMs === null || eventStartMs === null) {
            return [];
        }

        return [{
            activityId: `${doc.id || ''}`.trim(),
            eventId,
            discipline,
            activityData,
            eventData,
            startMs,
            startDayMs: resolveUtcDayStartMs(startMs),
            eventStartMs,
            eventStartDayMs: resolveUtcDayStartMs(eventStartMs),
        }];
    });
}

interface ResolvedPowerCurveEvent {
    eventId: string | null;
    startMs: number;
    points: PowerCurvePoint[];
}

function resolvePowerCurveDurationSeconds(eventData: Record<string, unknown>): number | null {
    const statDuration = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataDuration.type));

    if (statDuration !== null) {
        return statDuration;
    }

    const startMs = toMillis(eventData.startDate);
    const endMs = toMillis(eventData.endDate);

    if (startMs === null || endMs === null || endMs <= startMs) {
        return null;
    }

    return (endMs - startMs) / 1000;
}

function resolvePowerCurveEvent(
    activity: DerivedTrainingActivitySource,
): { discipline: DerivedPowerCurveScope; source: ResolvedPowerCurveEvent | null; startMs: number } | null {
    const { discipline, activityData, startMs } = activity;

    if (!POWER_CAPACITY_DISCIPLINES.includes(discipline as DerivedPowerCurveScope)) {
        return null;
    }

    const powerDiscipline = discipline as DerivedPowerCurveScope;

    const points = filterPowerCurvePointsByMaxDuration(
        normalizePowerCurvePoints(resolveRawStatValue(activityData, POWER_CURVE_STAT_TYPE)).points,
        resolvePowerCurveDurationSeconds(activityData),
    );

    if (!points.length) {
        return { discipline: powerDiscipline, source: null, startMs };
    }

    return {
        discipline: powerDiscipline,
        startMs,
        source: {
            eventId: activity.eventId || null,
            startMs,
            points,
        },
    };
}

function isPowerCurveEventInWindow(
    startMs: number,
    window: { startMs: number | null; endMs: number | null },
): boolean {
    return (window.startMs === null || startMs >= window.startMs)
        && (window.endMs === null || startMs <= window.endMs);
}

function resolvePowerCurveRangeWindow(
    range: DerivedPowerCurveRange,
    nowMs: number,
    weekStartDay: number | null = null,
): { startMs: number | null; endMs: number | null } {
    if (range === 'all') {
        return { startMs: null, endMs: null };
    }

    if (range === 'thisMonth') {
        const now = new Date(nowMs);

        return {
            startMs: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
            endMs: nowMs,
        };
    }

    if (range === 'thisWeek') {
        const now = new Date(nowMs);

        const normalizedWeekStartDay = Number.isFinite(weekStartDay)
            ? Math.max(0, Math.min(6, Math.floor(weekStartDay as number)))
            : 1;

        const daysSinceStart = (now.getUTCDay() - normalizedWeekStartDay + 7) % 7;

        return {
            startMs: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceStart),
            endMs: nowMs,
        };
    }

    const days = POWER_CURVE_RANGE_DAYS[range as keyof typeof POWER_CURVE_RANGE_DAYS];

    return {
        startMs: nowMs - (days * DAY_MS),
        endMs: nowMs,
    };
}

function samplePowerCurvePoints(points: readonly PowerCurvePoint[]): PowerCurvePoint[] {
    if (points.length <= POWER_CURVE_MAX_STORED_POINTS) {
        return points.map(point => ({ ...point }));
    }

    const selectedIndexes = new Set<number>([0, points.length - 1]);
    POWER_CURVE_BENCHMARK_DURATIONS_SECONDS.forEach((duration) => {
        const index = points.findIndex(point => point.duration === duration);

        if (index >= 0) {
            selectedIndexes.add(index);
        }
    });

    const firstDuration = points[0].duration;
    const lastDuration = points[points.length - 1].duration;
    const logStart = Math.log(firstDuration);
    const logSpan = Math.log(lastDuration) - logStart;
    const targetCount = POWER_CURVE_MAX_STORED_POINTS;

    for (let slot = 1; selectedIndexes.size < targetCount && slot < targetCount - 1; slot += 1) {
        const targetDuration = Math.exp(logStart + ((logSpan * slot) / (targetCount - 1)));
        let closestIndex = 0;
        let closestDistance = Number.POSITIVE_INFINITY;
        points.forEach((point, index) => {
            const distance = Math.abs(Math.log(point.duration) - Math.log(targetDuration));

            if (distance < closestDistance) {
                closestDistance = distance;
                closestIndex = index;
            }
        });
        selectedIndexes.add(closestIndex);
    }

    for (let index = 0; selectedIndexes.size < targetCount && index < points.length; index += 1) {
        const evenlySpacedIndex = Math.round((index * (points.length - 1)) / (targetCount - 1));
        selectedIndexes.add(evenlySpacedIndex);
    }

    return [...selectedIndexes]
        .sort((left, right) => left - right)
        .slice(0, targetCount)
        .map(index => ({ ...points[index] }));
}

function serializePowerCurvePoints(points: readonly PowerCurvePoint[]): DerivedPowerCurvePointSeries {
    return samplePowerCurvePoints(points).flatMap(point => [
        point.duration,
        point.power,
        point.wattsPerKg ?? 0,
    ]);
}

function comparePowerCurveEvents(left: ResolvedPowerCurveEvent, right: ResolvedPowerCurveEvent): number {
    if (left.startMs !== right.startMs) {
        return left.startMs - right.startMs;
    }

    return `${left.eventId || ''}`.localeCompare(`${right.eventId || ''}`);
}

function buildPowerCurveRangeSnapshot(
    sourceEvents: readonly { startMs: number; source: ResolvedPowerCurveEvent | null }[],
    window: { startMs: number | null; endMs: number | null },
    nowMs: number,
): DerivedPowerCurveRangeSnapshot {
    const rangeSourceEvents = sourceEvents.filter(event => isPowerCurveEventInWindow(event.startMs, window));

    const matchedEvents = rangeSourceEvents
        .map(event => event.source)
        .filter((event): event is ResolvedPowerCurveEvent => event !== null)
        .sort(comparePowerCurveEvents);

    const latestActivity = matchedEvents[matchedEvents.length - 1] || null;
    const bestPoints = buildPowerCurveEnvelope(matchedEvents.map(event => event.points));
    // Preserve the prior dashboard behavior: recent-best comparisons are anchored
    // to the latest usable activity in the selected range, not wall-clock now.
    const comparisonAnchorMs = latestActivity?.startMs ?? nowMs;

    const buildRecentWindow = (days: number): ResolvedPowerCurveEvent[] => matchedEvents.filter(event => (
        event.startMs >= comparisonAnchorMs - (days * DAY_MS)
        && event.startMs <= comparisonAnchorMs
    ));

    const recent30d = buildRecentWindow(30);
    const recent90d = buildRecentWindow(90);

    return {
        sourceEventCount: rangeSourceEvents.length,
        matchedEventCount: matchedEvents.length,
        latestActivity: latestActivity
            ? {
                eventId: latestActivity.eventId,
                startMs: latestActivity.startMs,
                points: serializePowerCurvePoints(latestActivity.points),
            }
            : null,
        bestPoints: serializePowerCurvePoints(bestPoints),
        best30dPoints: serializePowerCurvePoints(buildPowerCurveEnvelope(recent30d.map(event => event.points))),
        best30dEventCount: recent30d.length,
        best90dPoints: serializePowerCurvePoints(buildPowerCurveEnvelope(recent90d.map(event => event.points))),
        best90dEventCount: recent90d.length,
    };
}

export function buildPowerCurveMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedPowerCurveMetricPayload> {
    const eventsByScope: Record<DerivedPowerCurveScope, Array<{ startMs: number; source: ResolvedPowerCurveEvent | null }>> = {
        cycling: [],
        running: [],
    };

    activities.forEach((activity) => {
        if (activity.startMs > nowMs) {
            return;
        }

        const resolved = resolvePowerCurveEvent(activity);

        if (resolved) {
            eventsByScope[resolved.discipline].push({
                startMs: resolved.startMs,
                source: resolved.source,
            });
        }
    });

    const buildScope = (scope: DerivedPowerCurveScope) => {
        const events = eventsByScope[scope];

        const ranges = {
            thisMonth: buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('thisMonth', nowMs), nowMs),
            '14d': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('14d', nowMs), nowMs),
            '30d': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('30d', nowMs), nowMs),
            '90d': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('90d', nowMs), nowMs),
            '1y': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('1y', nowMs), nowMs),
            '2y': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('2y', nowMs), nowMs),
            '3y': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('3y', nowMs), nowMs),
            '4y': buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('4y', nowMs), nowMs),
            all: buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('all', nowMs), nowMs),
        };

        const thisWeekByStartDay = Array.from({ length: 7 }, (_, day) => [
            `${day}`,
            buildPowerCurveRangeSnapshot(events, resolvePowerCurveRangeWindow('thisWeek', nowMs, day), nowMs),
        ] as const).reduce<Record<string, DerivedPowerCurveRangeSnapshot>>((result, [day, snapshot]) => {
            result[day] = snapshot;

            return result;
        }, {});

        return { ranges, thisWeekByStartDay };
    };

    return {
        sourceEventCount: eventsByScope.cycling.length + eventsByScope.running.length,
        payload: {
            asOfDayMs: resolveUtcDayStartMs(nowMs),
            excludesMergedEvents: true,
            pointSamplingVersion: 1,
            scopes: {
                cycling: buildScope('cycling'),
                running: buildScope('running'),
            },
        },
    };
}

function normalizeTrainingCapacityImportedValue(
    kind: DerivedTrainingCapacityImportedMetricKind,
    value: number,
): number {
    return kind === 'ftp-setting'
        ? Math.round(value)
        : toRoundedNumber(value, 1);
}

function buildTrainingCapacityImportedMetric(
    kind: DerivedTrainingCapacityImportedMetricKind,
    observations: readonly TrainingCapacityObservation[],
): DerivedTrainingCapacityImportedMetric | null {
    const sorted = observations
        .map(observation => ({
            ...observation,
            value: normalizeTrainingCapacityImportedValue(kind, observation.value),
        }))
        .sort((left, right) => (
            left.timeMs - right.timeMs
            || left.eventId.localeCompare(right.eventId)
        ));

    if (!sorted.length) {
        return null;
    }

    const latest = sorted[sorted.length - 1];
    let currentRunStartIndex = sorted.length - 1;

    while (currentRunStartIndex > 0) {
        const previous = sorted[currentRunStartIndex - 1];

        if (previous.value !== latest.value || previous.sourceKey !== latest.sourceKey) {
            break;
        }

        currentRunStartIndex -= 1;
    }

    const currentRun = sorted.slice(currentRunStartIndex);
    const previous = currentRunStartIndex > 0 ? sorted[currentRunStartIndex - 1] : null;

    const hasComparablePrevious = previous !== null
        && previous.sourceKey !== null
        && previous.sourceKey === latest.sourceKey
        && previous.value > 0;

    return {
        kind,
        value: latest.value,
        sourceKey: latest.sourceKey,
        provenance: 'imported-activity-stat',
        firstSeenAtMs: currentRun[0].timeMs,
        lastSeenAtMs: latest.timeMs,
        observationCount: currentRun.length,
        previousValue: previous?.value ?? null,
        previousAtMs: previous?.timeMs ?? null,
        previousSourceKey: previous?.sourceKey ?? null,
        changePct: hasComparablePrevious
            ? toRoundedNumber(((latest.value - previous.value) / previous.value) * 100, 2)
            : null,
    };
}

function isTrainingCapacitySessionDerivedFtp(
    eventData: Record<string, unknown>,
    ftp: number,
): boolean {
    const twentyMinutePoint = normalizePowerCurvePoints(
        resolveRawStatValue(eventData, POWER_CURVE_STAT_TYPE),
    ).points.find(point => point.duration === 1_200);

    if (!twentyMinutePoint) {
        return false;
    }

    return Math.round(twentyMinutePoint.power * TRAINING_CAPACITY_SESSION_FTP_FACTOR) === Math.round(ftp);
}

function buildManualTrainingCapacityVo2References(
    docs: readonly FirestoreQueryDocumentSnapshot[],
    imported: Readonly<Record<DerivedPowerCurveScope, readonly TrainingCapacityObservation[]>>,
    nowMs: number,
): Record<DerivedPowerCurveScope, DerivedTrainingCapacityReferenceVo2Max | null> {
    const candidates: Record<DerivedPowerCurveScope, Array<{
        value: number;
        observedAtMs: number;
        method: 'lab-test' | 'field-test';
    }>> = { running: [], cycling: [] };

    docs.forEach((doc) => {
        const record = (doc.data() || {}) as Partial<HealthSourceRecord>;

        if (record.kind !== HEALTH_SOURCE_RECORD_KINDS.PointMeasurement
            || record.source?.provider !== HEALTH_PROVIDERS.QuantifiedSelf
            || record.source.sourceRecordType !== MANUAL_HEALTH_SOURCE_RECORD_TYPE
            || !Array.isArray(record.metrics)) {
            return;
        }

        const observedAtMs = toMillis(record.endTimeMs);

        if (observedAtMs === null || observedAtMs > nowMs) return;
        record.metrics.forEach((storedEntry) => {
            let entry;

            try {
                entry = decodeHealthMetricSportsLibData(storedEntry);
            } catch (error) {
                if (error instanceof SportsLibDataValidationError) return;
                throw error;
            }

            if (entry.kind !== 'value'
                || entry.metricId !== HEALTH_METRIC_IDS.Vo2Max
                || entry.aggregation !== MANUAL_HEALTH_AGGREGATION
                || entry.origin !== HEALTH_VALUE_ORIGINS.Recorded
                || entry.recordingMethod !== HEALTH_RECORDING_METHODS.Manual
                || typeof entry.canonical?.value !== 'number'
                || !Number.isFinite(entry.canonical.value)
                || entry.canonical.value <= 0) {
                return;
            }

            const context = entry.native.qualifiers?.['context'];
            const method = entry.native.qualifiers?.['method'];

            if ((context !== 'running' && context !== 'cycling')
                || !MANUAL_VO2_CONTEXTS.includes(context)
                || (method !== 'lab_test' && method !== 'field_test')
                || !MANUAL_VO2_METHODS.includes(method)
                || entry.semanticVariant !== manualVo2SemanticVariant(context, method)) {
                return;
            }

            candidates[context].push({
                value: toRoundedNumber(entry.canonical.value, 1),
                observedAtMs,
                method: method === 'lab_test' ? 'lab-test' : 'field-test',
            });
        });
    });

    return (['running', 'cycling'] as const).reduce((result, discipline) => {
        const sortedCandidates = candidates[discipline]
            .sort((left, right) => left.observedAtMs - right.observedAtMs);

        const latest = sortedCandidates[sortedCandidates.length - 1];

        if (!latest) {
            result[discipline] = null;

            return result;
        }

        const comparison = imported[discipline]
            .filter(item => Math.abs(item.timeMs - latest.observedAtMs) <= TRAINING_CAPACITY_VO2_COMPARISON_MAX_GAP_MS)
            .sort((left, right) => {
                const leftGap = Math.abs(left.timeMs - latest.observedAtMs);
                const rightGap = Math.abs(right.timeMs - latest.observedAtMs);

                return leftGap - rightGap || right.timeMs - left.timeMs;
            })[0];

        result[discipline] = {
            kind: 'vo2-max',
            value: latest.value,
            context: discipline,
            method: latest.method,
            observedAtMs: latest.observedAtMs,
            provenance: 'manual-health-measurement',
            comparison: comparison ? {
                value: toRoundedNumber(comparison.value, 1),
                observedAtMs: comparison.timeMs,
                delta: toRoundedNumber(latest.value - comparison.value, 1),
                gapDays: toRoundedNumber(
                    Math.abs(latest.observedAtMs - comparison.timeMs) / DAY_MS,
                    2,
                ),
            } : null,
        };

        return result;
    }, { running: null, cycling: null } as Record<
        DerivedPowerCurveScope,
        DerivedTrainingCapacityReferenceVo2Max | null
    >);
}

export function buildTrainingCapacityMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
    manualVo2HealthDocs: readonly FirestoreQueryDocumentSnapshot[] = [],
): DerivedMetricBuildResult<DerivedTrainingCapacityMetricPayload> {
    const observations: Record<DerivedPowerCurveScope, {
        ftpSetting: TrainingCapacityObservation[];
        importedVo2Max: TrainingCapacityObservation[];
    }> = {
        running: { ftpSetting: [], importedVo2Max: [] },
        cycling: { ftpSetting: [], importedVo2Max: [] },
    };

    let sourceEventCount = 0;

    activities.forEach((activity) => {
        const { discipline, activityData: eventData, startMs: timeMs } = activity;

        if (timeMs > nowMs || !POWER_CAPACITY_DISCIPLINES.includes(discipline as DerivedPowerCurveScope)) {
            return;
        }

        const powerDiscipline = discipline as DerivedPowerCurveScope;
        const sourceKey = resolveTrainingSourceKey(eventData, activity.eventData);
        const ftp = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataFTP.type));
        const vo2Max = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataVO2Max.type));
        const eventId = activity.eventId;

        if (ftp !== null && !isTrainingCapacitySessionDerivedFtp(eventData, ftp)) {
            observations[powerDiscipline].ftpSetting.push({ eventId, sourceKey, timeMs, value: ftp });
        }

        if (vo2Max !== null) {
            observations[powerDiscipline].importedVo2Max.push({ eventId, sourceKey, timeMs, value: vo2Max });
        }

        sourceEventCount += 1;
    });

    const references = buildManualTrainingCapacityVo2References(
        manualVo2HealthDocs,
        {
            running: observations.running.importedVo2Max,
            cycling: observations.cycling.importedVo2Max,
        },
        nowMs,
    );

    const disciplines = (['running', 'cycling'] as const).map((discipline) => ({
        discipline,
        ftpSetting: buildTrainingCapacityImportedMetric('ftp-setting', observations[discipline].ftpSetting),
        importedVo2Max: buildTrainingCapacityImportedMetric('vo2-max', observations[discipline].importedVo2Max),
        referenceVo2Max: references[discipline],
    }));

    return {
        sourceEventCount: sourceEventCount + Object.values(references).filter(Boolean).length,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs: resolveUtcDayStartMs(nowMs),
            excludesMergedEvents: true,
            disciplines,
        },
    };
}

interface TrainingPowerSystemsCandidate {
    activityType: ActivityTypes;
    modelActivityType: ActivityTypes;
    sourceId: string;
    eventId: string;
    startDayMs: number;
    datedCurve: DatedActivityPowerCurve | null;
}

type ThreeDimensionalCapacityFitter = typeof fitThreeDimensionalCapacityModel;

function summarizeTrainingPowerSystemsEnvelope(fit: ThreeDimensionalCapacityFit): {
    criticalPowerAnchorCount: number;
    earlyCriticalPowerAnchorCount: number;
    longCriticalPowerAnchorCount: number;
    criticalPowerContributingSourceCount: number;
    maximumPowerAnchorCount: number;
    maximumPowerContributingSourceCount: number;
} {
    const criticalPowerAnchorSeconds = new Set<number>(
        THREE_DIMENSIONAL_CAPACITY_CRITICAL_POWER_ANCHORS_SECONDS,
    );

    const maximumPowerAnchorSeconds = new Set<number>(
        THREE_DIMENSIONAL_CAPACITY_MAXIMUM_POWER_ANCHORS_SECONDS,
    );

    const criticalPowerPoints = fit.envelope.points.filter(
        point => criticalPowerAnchorSeconds.has(point.durationSeconds),
    );

    const maximumPowerPoints = fit.envelope.points.filter(
        point => maximumPowerAnchorSeconds.has(point.durationSeconds),
    );

    return {
        criticalPowerAnchorCount: criticalPowerPoints.length,
        earlyCriticalPowerAnchorCount: criticalPowerPoints.filter(
            point => point.durationSeconds >= 120 && point.durationSeconds <= 300,
        ).length,
        longCriticalPowerAnchorCount: criticalPowerPoints.filter(
            point => point.durationSeconds >= 720 && point.durationSeconds <= 1200,
        ).length,
        criticalPowerContributingSourceCount: new Set(
            criticalPowerPoints.map(point => point.sourceId),
        ).size,
        maximumPowerAnchorCount: maximumPowerPoints.length,
        maximumPowerContributingSourceCount: new Set(
            maximumPowerPoints.map(point => point.sourceId),
        ).size,
    };
}

function summarizeUnstableWPrimeCandidates(fit: ThreeDimensionalCapacityFit): {
    count: number;
    minimumJoules: number | null;
    maximumJoules: number | null;
} | null {
    if (fit.status !== 'partial' || fit.reason !== 'unstable-w-prime-fit') {
        return {
            count: 0,
            minimumJoules: null,
            maximumJoules: null,
        };
    }

    const candidates = Array.isArray(fit.diagnostics?.criticalPowerCandidates)
        ? fit.diagnostics.criticalPowerCandidates
        : [];

    const wPrimeValues = candidates.map((candidate) => candidate?.wPrimeJoules);

    if (
        wPrimeValues.length !== 3 ||
        wPrimeValues.some(
            (value) => !Number.isFinite(value) || (value as number) <= 0,
        )
    ) {
        return null;
    }

    return {
        count: wPrimeValues.length,
        minimumJoules: Math.min(...(wPrimeValues as number[])),
        maximumJoules: Math.max(...(wPrimeValues as number[])),
    };
}

function resolveUtcDateKey(dayMs: number): string {
    return new Date(dayMs).toISOString().slice(0, 10);
}

function resolveUtcDateKeyDayMs(dateKey: string | null): number | null {
    if (!dateKey) {
        return null;
    }

    const parsed = Date.parse(`${dateKey}T00:00:00.000Z`);

    return Number.isFinite(parsed) ? parsed : null;
}

function prepareTrainingPowerSystemsCandidate(
    activity: DerivedTrainingActivitySource,
    poolGenericRoadPairs: boolean,
): TrainingPowerSystemsCandidate | null {
    const activityType = resolveCompatibleActivityType(activity.activityData.type);

    if (!activityType) {
        return null;
    }

    const modelActivityType = poolGenericRoadPairs
        ? resolveTrainingPowerSystemsModelActivityType(activityType) as ActivityTypes
        : activityType;

    const sourceId = `${activity.activityId || ''}`.trim();

    const points = filterPowerCurvePointsByMaxDuration(
        normalizePowerCurvePoints(resolveRawStatValue(activity.activityData, POWER_CURVE_STAT_TYPE)).points,
        resolvePowerCurveDurationSeconds(activity.activityData),
    );

    return {
        activityType,
        modelActivityType,
        sourceId,
        eventId: activity.eventId,
        startDayMs: activity.startDayMs,
        datedCurve: sourceId && points.length
            ? {
                sourceId,
                activityType: modelActivityType,
                date: resolveUtcDateKey(activity.startDayMs),
                powerCurve: points,
            }
            : null,
    };
}

function serializeTrainingPowerSystemsComponent(
    component: ThreeDimensionalCapacityFit['criticalPower'],
): DerivedTrainingPowerSystemsComponent {
    const value = component.status === 'ready'
        && Number.isFinite(component.value)
        && (component.value as number) > 0
        ? component.value
        : null;

    if (
        (component.status === 'ready' && (value === null || component.reason !== null))
        || (
            component.status !== 'ready'
            && (component.reason === null || component.value !== null)
        )
    ) {
        return {
            status: 'invalid-input',
            reason: 'invalid-source',
            value: null,
        };
    }

    return {
        status: component.status,
        reason: component.reason,
        value,
    };
}

function isTrainingPowerSystemsFitContractConsistent(
    fit: ThreeDimensionalCapacityFit,
    activityType: ActivityTypes,
    effectiveDayMs: number,
    criticalPower: DerivedTrainingPowerSystemsComponent,
    wPrime: DerivedTrainingPowerSystemsComponent,
    maximumPower: DerivedTrainingPowerSystemsComponent,
): boolean {
    if (
        fit.effectiveDate !== resolveUtcDateKey(effectiveDayMs)
        || (fit.diagnostics.sourceCount > 0 && fit.activityType !== activityType)
        || !isDerivedTrainingPowerSystemsStatusReasonPair(fit.status, fit.reason)
    ) {
        return false;
    }

    if (fit.status === 'ready') {
        return fit.reason === null
            && criticalPower.status === 'ready'
            && wPrime.status === 'ready'
            && maximumPower.status === 'ready';
    }

    if (fit.status === 'partial') {
        if (fit.reason === 'unstable-w-prime-fit') {
            return criticalPower.status === 'ready'
                && wPrime.status === 'unstable'
                && wPrime.reason === fit.reason
                && maximumPower.status === 'insufficient-evidence'
                && maximumPower.reason === fit.reason;
        }

        const expectedMaximumPowerStatus =
            fit.reason === 'insufficient-maximum-power-range'
                ? 'insufficient-evidence'
                : fit.reason === 'poor-maximum-power-fit'
                    ? 'poor-fit'
                    : fit.reason === 'unstable-maximum-power-fit'
                        ? 'unstable'
                        : null;

        return fit.reason !== null
            && criticalPower.status === 'ready'
            && wPrime.status === 'ready'
            && maximumPower.status === expectedMaximumPowerStatus
            && maximumPower.reason === fit.reason;
    }

    const expectedComponentStatus = fit.status;

    return fit.reason !== null
        && criticalPower.status === expectedComponentStatus
        && wPrime.status === expectedComponentStatus
        && maximumPower.status === expectedComponentStatus
        && criticalPower.reason === fit.reason
        && wPrime.reason === fit.reason
        && maximumPower.reason === fit.reason;
}

function serializeTrainingPowerSystemsFit(
    fit: ThreeDimensionalCapacityFit,
    activityType: ActivityTypes,
    effectiveDayMs: number,
): DerivedTrainingPowerSystemsSnapshot {
    const criticalPower = serializeTrainingPowerSystemsComponent(
        fit.criticalPower,
    );

    const wPrime = serializeTrainingPowerSystemsComponent(fit.wPrime);

    const maximumPower = serializeTrainingPowerSystemsComponent(
        fit.maximumPower,
    );

    const envelopeSummary = summarizeTrainingPowerSystemsEnvelope(fit);
    const wPrimeCandidates = summarizeUnstableWPrimeCandidates(fit);

    const hasInvalidFitContract =
        wPrimeCandidates === null ||
        !isTrainingPowerSystemsFitContractConsistent(
            fit,
            activityType,
            effectiveDayMs,
            criticalPower,
            wPrime,
            maximumPower,
        );

    const invalidComponent: DerivedTrainingPowerSystemsComponent = {
        status: 'invalid-input',
        reason: 'invalid-source',
        value: null,
    };

    return {
        effectiveDayMs,
        status: hasInvalidFitContract ? 'invalid-input' : fit.status,
        reason: hasInvalidFitContract ? 'invalid-source' : fit.reason,
        activityType,
        sourceFingerprint: fit.sourceFingerprint,
        criticalPower: hasInvalidFitContract ? invalidComponent : criticalPower,
        wPrime: hasInvalidFitContract ? { ...invalidComponent } : wPrime,
        maximumPower: hasInvalidFitContract
            ? { ...invalidComponent }
            : maximumPower,
        diagnostics: {
            sourceCount: fit.diagnostics.sourceCount,
            historyStartDayMs: resolveUtcDateKeyDayMs(
                fit.envelope.historyStartDate,
            ),
            historyEndDayMs: resolveUtcDateKeyDayMs(
                fit.envelope.historyEndDate,
            ),
            historySpanDays: fit.diagnostics.historySpanDays,
            rejectedPointCount: fit.envelope.rejectedPointCount,
            rejectedShortPowerSpikePointCount:
                fit.envelope.rejectedShortPowerSpikePointCount,
            ...envelopeSummary,
            criticalPowerNormalizedRmse:
                fit.diagnostics.criticalPowerNormalizedRmse,
            criticalPowerSpreadRatio: fit.diagnostics.criticalPowerSpreadRatio,
            wPrimeSpreadRatio: fit.diagnostics.wPrimeSpreadRatio,
            wPrimeCandidateCount: hasInvalidFitContract
                ? 0
                : wPrimeCandidates.count,
            wPrimeCandidateMinimumJoules: hasInvalidFitContract
                ? null
                : wPrimeCandidates.minimumJoules,
            wPrimeCandidateMaximumJoules: hasInvalidFitContract
                ? null
                : wPrimeCandidates.maximumJoules,
            criticalPowerLeaveOneOutSpreadRatio:
                fit.diagnostics.criticalPowerLeaveOneOutSpreadRatio,
            wPrimeLeaveOneOutSpreadRatio:
                fit.diagnostics.wPrimeLeaveOneOutSpreadRatio,
            criticalPowerSourceRemovalFitCount:
                fit.diagnostics.criticalPowerSourceRemovalFitCount,
            criticalPowerSourceRemovalFailureCount:
                fit.diagnostics.criticalPowerSourceRemovalFailureCount,
            criticalPowerSourceRemovalMaximumChangeRatio:
                fit.diagnostics.criticalPowerSourceRemovalMaximumChangeRatio,
            wPrimeSourceRemovalMaximumChangeRatio:
                fit.diagnostics.wPrimeSourceRemovalMaximumChangeRatio,
            maximumPowerNormalizedRmse: fit.diagnostics.maximumPowerNormalizedRmse,
            maximumPowerLeaveOneOutSpreadRatio: fit.diagnostics.maximumPowerLeaveOneOutSpreadRatio,
        },
    };
}

function serializeTrainingPowerSystemsHistoryPoint(
    snapshot: DerivedTrainingPowerSystemsSnapshot,
): DerivedTrainingPowerSystemsHistoryPoint {
    return {
        effectiveDayMs: snapshot.effectiveDayMs,
        status: snapshot.status,
        reason: snapshot.reason,
        criticalPowerStatus: snapshot.criticalPower.status,
        criticalPowerWatts: snapshot.criticalPower.value,
        wPrimeStatus: snapshot.wPrime.status,
        wPrimeJoules: snapshot.wPrime.value,
        maximumPowerStatus: snapshot.maximumPower.status,
        maximumPowerWatts: snapshot.maximumPower.value,
    };
}

export function buildTrainingPowerSystemsMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
    fitCapacityModel: ThreeDimensionalCapacityFitter = fitThreeDimensionalCapacityModel,
): DerivedMetricBuildResult<DerivedTrainingPowerSystemsMetricPayload> {
    return buildTrainingPowerSystemsMetricPayloadForPolicy(activities, nowMs, fitCapacityModel, DERIVED_TRAINING_POWER_SYSTEMS_POLICY_VERSION);
}

/** Independently fit the affected exact types for the registered policy-1 read. */
export function buildLegacyTrainingPowerSystemsMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
    fitCapacityModel: ThreeDimensionalCapacityFitter = fitThreeDimensionalCapacityModel,
): DerivedMetricBuildResult<DerivedTrainingPowerSystemsLegacyPolicy1Sidecar> {
    const legacyTypes = new Set<string>(DERIVED_TRAINING_POWER_SYSTEMS_LEGACY_POLICY1_ACTIVITY_TYPES);

    const result = buildTrainingPowerSystemsMetricPayloadForPolicy(
        activities.filter(activity => legacyTypes.has(resolveCompatibleActivityType(activity.activityData.type) || '')),
        nowMs,
        fitCapacityModel,
        1,
    );

    const maximumHistoryPoints = DERIVED_TRAINING_POWER_SYSTEMS_HISTORY_DAYS + 1;

    if (
        result.payload.activityTypes.length > legacyTypes.size
        || result.payload.activityTypes.some(entry => entry.history.length > maximumHistoryPoints)
        || Buffer.byteLength(JSON.stringify(result.payload), 'utf8') > DERIVED_TRAINING_POWER_SYSTEMS_LEGACY_POLICY1_MAX_BYTES
    ) {
        throw new Error('Legacy power-system sidecar exceeds its fixed storage bounds.');
    }

    return result;
}

function buildTrainingPowerSystemsMetricPayloadForPolicy<TPolicy extends 1 | 2>(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs: number,
    fitCapacityModel: ThreeDimensionalCapacityFitter,
    policyVersion: TPolicy,
): DerivedMetricBuildResult<Omit<DerivedTrainingPowerSystemsMetricPayload, 'policyVersion'> & { policyVersion: TPolicy }> {
    const resolveModelActivityType = (activityType: ActivityTypes): ActivityTypes => policyVersion === 2
        ? resolveTrainingPowerSystemsModelActivityType(activityType) as ActivityTypes
        : activityType;

    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const historyStartDayMs = asOfDayMs - (DERIVED_TRAINING_POWER_SYSTEMS_HISTORY_DAYS * DAY_MS);
    const earliestInputDayMs = historyStartDayMs - (DERIVED_TRAINING_POWER_SYSTEMS_WINDOW_DAYS * DAY_MS);

    const candidates = activities
        .filter(activity => (
            Number.isFinite(activity.startDayMs)
            && activity.startMs <= nowMs
            && activity.startDayMs >= earliestInputDayMs
            && activity.startDayMs <= asOfDayMs
        ))
        .map(activity => prepareTrainingPowerSystemsCandidate(activity, policyVersion === 2))
        .filter((candidate): candidate is TrainingPowerSystemsCandidate => candidate !== null)
        .sort((left, right) => (
            left.startDayMs - right.startDayMs
            || left.activityType.localeCompare(right.activityType)
            || left.sourceId.localeCompare(right.sourceId)
            || left.eventId.localeCompare(right.eventId)
        ));

    const discoveredActivityTypes = [...new Set(
        candidates
            .filter(candidate => (
                candidate.datedCurve !== null
                && candidate.startDayMs >= historyStartDayMs
                && candidate.startDayMs <= asOfDayMs
            ))
            .map(candidate => candidate.activityType),
    )].sort((left, right) => left.localeCompare(right));

    const fitCache = new Map<string, DerivedTrainingPowerSystemsSnapshot>();

    const fitForActivityTypeAndDay = (
        activityType: ActivityTypes,
        effectiveDayMs: number,
    ): DerivedTrainingPowerSystemsSnapshot => {
        const modelActivityType = resolveModelActivityType(activityType);
        const cacheKey = `${modelActivityType}\u0000${effectiveDayMs}`;
        const cached = fitCache.get(cacheKey);

        if (cached) {
            return { ...cached, activityType };
        }

        const windowStartDayMs = effectiveDayMs - (DERIVED_TRAINING_POWER_SYSTEMS_WINDOW_DAYS * DAY_MS);

        const curves = candidates
            .filter(candidate => (
                candidate.modelActivityType === modelActivityType
                && candidate.datedCurve !== null
                && candidate.startDayMs >= windowStartDayMs
                && candidate.startDayMs < effectiveDayMs
            ))
            .map(candidate => candidate.datedCurve as DatedActivityPowerCurve);

        const snapshot = serializeTrainingPowerSystemsFit(
            fitCapacityModel(curves, { effectiveDate: resolveUtcDateKey(effectiveDayMs) }),
            modelActivityType,
            effectiveDayMs,
        );

        fitCache.set(cacheKey, snapshot);

        return { ...snapshot, activityType };
    };

    const activityTypes: DerivedTrainingPowerSystemsActivityType[] = discoveredActivityTypes.map((activityType) => {
        const modelActivityType = resolveModelActivityType(activityType);
        const currentWindowStartDayMs = asOfDayMs - (DERIVED_TRAINING_POWER_SYSTEMS_WINDOW_DAYS * DAY_MS);

        const currentCandidates = candidates.filter(candidate => (
            candidate.modelActivityType === modelActivityType
            && candidate.startDayMs >= currentWindowStartDayMs
            && candidate.startDayMs < asOfDayMs
        ));

        const effectiveDays = [...new Set([
            ...candidates
                .filter(candidate => (
                    candidate.modelActivityType === modelActivityType
                    && candidate.datedCurve !== null
                    && candidate.startDayMs >= historyStartDayMs
                    && candidate.startDayMs <= asOfDayMs
                ))
                .map(candidate => candidate.startDayMs),
            asOfDayMs,
        ])].sort((left, right) => left - right);

        const current = fitForActivityTypeAndDay(activityType, asOfDayMs);

        return {
            activityType,
            current,
            history: effectiveDays.map(effectiveDayMs => (
                serializeTrainingPowerSystemsHistoryPoint(
                    fitForActivityTypeAndDay(activityType, effectiveDayMs),
                )
            )),
            evidenceCounts: {
                candidateActivityCount: currentCandidates.length,
                usableCurveActivityCount: current.diagnostics.sourceCount,
                excludedActivityCount: currentCandidates.length - current.diagnostics.sourceCount,
            },
        };
    });

    const discoveredModelActivityTypes = new Set(discoveredActivityTypes.map(resolveModelActivityType));

    const sourceEventCount = new Set(
        candidates
            .filter(candidate => discoveredModelActivityTypes.has(candidate.modelActivityType))
            .map(candidate => candidate.eventId)
            .filter(Boolean),
    ).size;

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            policyVersion,
            windowDays: DERIVED_TRAINING_POWER_SYSTEMS_WINDOW_DAYS,
            historyDays: DERIVED_TRAINING_POWER_SYSTEMS_HISTORY_DAYS,
            cadence: 'workout-date',
            excludesEffectiveDay: true,
            excludesMergedEvents: true,
            activityTypes,
        },
    };
}

function resolveTrainingSourceKey(
  activityData: Record<string, unknown>,
  parentEventData: Record<string, unknown> = {},
): string | null {
  const creatorValue = activityData.creator || parentEventData.creator;

  const creator = creatorValue && typeof creatorValue === 'object' && !Array.isArray(creatorValue)
    ? creatorValue as Record<string, unknown>
    : {};

  const normalize = (value: unknown): string => toSafeString(value)
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

  const provider = [
    activityData.sourceServiceName || parentEventData.sourceServiceName,
    activityData.serviceName || parentEventData.serviceName,
    creator.serviceName,
    creator.manufacturer,
  ]
    .map(normalize)
    .find(Boolean) || '';

  const device = [creator.name, creator.deviceName, creator.productName]
    .map(normalize)
    .find(Boolean) || '';

  // A provider-only source is still useful provenance for an imported setting.
  // Keep device detail when it exists, without hiding the provider when it does not.
  if (!device) {
    return provider || null;
  }

  if (!provider || device === provider || device.startsWith(`${provider} `)) {
    return device;
  }

  return `${provider} / ${device}`;
}

function buildTrainingSummaryWindow(
    accumulator: TrainingSummaryWindowAccumulator,
    windowStartDayMs: number,
    windowEndDayMs: number,
    normalizationFactor = 1,
): DerivedTrainingSummaryMetricPayload['disciplines'][number]['current28d'] {
    return {
        periodDays: TRAINING_SUMMARY_CURRENT_WINDOW_DAYS,
        windowStartDayMs,
        windowEndDayMs,
        activityCount: toRoundedNumber(accumulator.activityCount * normalizationFactor, 2),
        durationSeconds: toRoundedNumber(accumulator.durationSeconds * normalizationFactor, 2),
        easySeconds: toRoundedNumber(accumulator.easySeconds * normalizationFactor, 2),
        moderateSeconds: toRoundedNumber(accumulator.moderateSeconds * normalizationFactor, 2),
        hardSeconds: toRoundedNumber(accumulator.hardSeconds * normalizationFactor, 2),
        contexts: buildTrainingContextSummaries(accumulator.contexts, normalizationFactor),
    };
}

export function buildTrainingSummaryMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedTrainingSummaryMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const currentStartDayMs = asOfDayMs - ((TRAINING_SUMMARY_CURRENT_WINDOW_DAYS - 1) * DAY_MS);
    const baselineEndDayMs = currentStartDayMs - DAY_MS;
    const baselineStartDayMs = baselineEndDayMs - ((TRAINING_SUMMARY_BASELINE_WINDOW_DAYS - 1) * DAY_MS);
    const accumulators = createTrainingSportRecord(() => createTrainingSummaryDisciplineAccumulator());
    let sourceEventCount = 0;

    activities.forEach((activity) => {
        const eventData = activity.activityData;
        const discipline = activity.discipline;

        if (!discipline) {
            return;
        }

        const eventDayMs = activity.startDayMs;

        if (activity.startMs > nowMs || eventDayMs < baselineStartDayMs || eventDayMs > asOfDayMs) {
            return;
        }

        const accumulator = accumulators[discipline];
        const window = eventDayMs >= currentStartDayMs ? accumulator.current : accumulator.baseline;
        const context = resolveTrainingSportContextFromActivityType(eventData.type);
        const intensity = context?.intensityPolicy === 'zones' ? resolveRecordedIntensity(eventData) : null;
        window.activityCount += 1;
        window.durationSeconds += toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataDuration.type)) || 0;
        window.easySeconds += intensity?.easySeconds || 0;
        window.moderateSeconds += intensity?.moderateSeconds || 0;
        window.hardSeconds += intensity?.hardSeconds || 0;

        if (context) {
            addTrainingContextMetrics(window.contexts, eventData, context);
        }

        sourceEventCount += 1;
    });

    const disciplines: DerivedTrainingDisciplineSummary[] = TRAINING_DISCIPLINES.map((discipline) => {
        const accumulator = accumulators[discipline];

        return {
            discipline,
            current28d: buildTrainingSummaryWindow(accumulator.current, currentStartDayMs, asOfDayMs),
            baseline28d: buildTrainingSummaryWindow(
                accumulator.baseline,
                baselineStartDayMs,
                baselineEndDayMs,
                TRAINING_SUMMARY_CURRENT_WINDOW_DAYS / TRAINING_SUMMARY_BASELINE_WINDOW_DAYS,
            ),
        };
    });

    return {
        sourceEventCount,
        payload: {
            intensityPolicyVersion: INTENSITY_POLICY_VERSION,
            dayBoundary: 'UTC',
            asOfDayMs,
            currentWindowDays: TRAINING_SUMMARY_CURRENT_WINDOW_DAYS,
            baselineWindowDays: TRAINING_SUMMARY_BASELINE_WINDOW_DAYS,
            disciplines,
            excludesMergedEvents: true,
        },
    };
}

interface TrainingExplanationParentEvent {
    eventId: string;
    eventData: Record<string, unknown>;
    startMs: number;
    startDayMs: number;
}

const TRAINING_EXPLANATION_SPORT_BUCKETS: readonly DerivedTrainingExplanationSportBucket[] = [
    ...TRAINING_DISCIPLINES,
    'other',
    'unclassified',
];

function resolveCanonicalActivityType(value: unknown): string | null {
    const raw = toSafeString(value).trim();

    if (!raw) {
        return null;
    }

    return (ActivityTypes as Record<string, string>)[raw] || raw;
}

function resolveTrainingExplanationSportBucket(activityType: unknown): DerivedTrainingExplanationSportBucket {
    const discipline = resolveTrainingDisciplineFromActivityType(activityType);

    if (discipline) {
        return discipline;
    }

    const canonicalType = resolveCanonicalActivityType(activityType);

    if (!canonicalType) {
        return 'unclassified';
    }

    try {
        const group = ActivityTypesHelper.getActivityGroupForActivityType(canonicalType as ActivityTypes);

        // Resolve the metadata here as a defensive validation that the persisted
        // activity belongs to a sports-lib activity group. Curated groups above
        // remain distinct; every other known group is intentionally "Other".
        if (group && getActivityTypeGroupLabel(group)) {
            return 'other';
        }
    } catch {
        // Unknown provider activity strings belong in explicit unclassified coverage.
    }

    if ((Object.values(ActivityTypes) as string[]).includes(canonicalType)) {
        return 'other';
    }

    return 'unclassified';
}

function getTrainingExplanationSportLabel(bucket: DerivedTrainingExplanationSportBucket): string {
    if (bucket === 'other') {
        return 'Other';
    }

    if (bucket === 'unclassified') {
        return 'Unclassified';
    }

    return getTrainingSportDefinition(bucket)?.label || bucket;
}

function buildTrainingExplanationCoverage(
    totalCount: number,
    loadedCount: number,
    classifiedCount: number,
): DerivedTrainingExplanationLoadCoverage {
    return {
        totalCount,
        loadedCount,
        classifiedCount,
        unclassifiedCount: Math.max(0, totalCount - classifiedCount),
        ratio: totalCount > 0 ? toRoundedNumber(loadedCount / totalCount, 4) : 0,
    };
}

function median(values: readonly number[]): number | null {
    const finiteValues = values.filter(Number.isFinite).sort((left, right) => left - right);

    if (!finiteValues.length) {
        return null;
    }

    const middle = Math.floor(finiteValues.length / 2);

    return finiteValues.length % 2 === 0
        ? (finiteValues[middle - 1] + finiteValues[middle]) / 2
        : finiteValues[middle];
}

function medianNullable(values: readonly (number | null)[], precision = 2): number | null {
    const value = median(values.flatMap(item => item === null ? [] : [item]));

    return value === null ? null : toRoundedNumber(value, precision);
}

function resolveTrainingExplanationDurationSeconds(activity: DerivedTrainingActivitySource): number | null {
    const statDuration = toFinitePositiveNumber(resolveRawStatNumericValue(activity.activityData, DataDuration.type));

    if (statDuration !== null) {
        return statDuration;
    }

    const endMs = toMillis(activity.activityData.endDate);

    return endMs !== null && endMs > activity.startMs ? (endMs - activity.startMs) / 1000 : null;
}

function buildTrainingExplanationRhythm(
    activities: readonly DerivedTrainingActivitySource[],
    discipline: DerivedTrainingDiscipline,
    windowStartDayMs: number,
    windowEndDayMs: number,
): DerivedTrainingExplanationRhythm {
    const disciplineActivities = activities.filter(
        activity => resolveTrainingDisciplineFromActivityType(activity.activityData.type) === discipline,
    );

    const activeDays = new Set(disciplineActivities.map(activity => activity.startDayMs));

    const activeWeeks = new Set(disciplineActivities.map(
        activity => Math.floor((activity.startDayMs - windowStartDayMs) / (7 * DAY_MS)),
    ));

    let longestInactivityGapDays = 0;
    let currentGapDays = 0;

    for (let dayMs = windowStartDayMs; dayMs <= windowEndDayMs; dayMs += DAY_MS) {
        if (activeDays.has(dayMs)) {
            currentGapDays = 0;
        } else {
            currentGapDays += 1;
            longestInactivityGapDays = Math.max(longestInactivityGapDays, currentGapDays);
        }
    }

    const durations = disciplineActivities.flatMap((activity) => {
        const durationSeconds = resolveTrainingExplanationDurationSeconds(activity);

        return durationSeconds === null ? [] : [durationSeconds];
    });

    return {
        discipline,
        sessionCount: disciplineActivities.length,
        activeDayCount: activeDays.size,
        activeWeekCount: activeWeeks.size,
        longestInactivityGapDays,
        longestSessionDurationSeconds: durations.length
            ? toRoundedNumber(Math.max(...durations), 2)
            : null,
    };
}

function buildTrainingExplanationSportLoads(
    activities: readonly DerivedTrainingActivitySource[],
): DerivedTrainingExplanationSportLoad[] {
    const accumulators = new Map<DerivedTrainingExplanationSportBucket, {
        activityCount: number;
        loadActivityCount: number;
        trainingStressScore: number;
    }>();

    TRAINING_EXPLANATION_SPORT_BUCKETS.forEach(bucket => accumulators.set(bucket, {
        activityCount: 0,
        loadActivityCount: 0,
        trainingStressScore: 0,
    }));
    activities.forEach((activity) => {
        const bucket = resolveTrainingExplanationSportBucket(activity.activityData.type);
        const accumulator = accumulators.get(bucket)!;
        accumulator.activityCount += 1;
        const load = resolveTrainingExplanationActivityLoad(activity);

        if (load !== null) {
            accumulator.loadActivityCount += 1;
            accumulator.trainingStressScore += load;
        }
    });

    const totalCoveredLoad = [...accumulators.values()].reduce(
        (sum, item) => sum + item.trainingStressScore,
        0,
    );

    return TRAINING_EXPLANATION_SPORT_BUCKETS.map((bucket) => {
        const accumulator = accumulators.get(bucket)!;

        return {
            sport: bucket,
            label: getTrainingExplanationSportLabel(bucket),
            activityCount: accumulator.activityCount,
            loadActivityCount: accumulator.loadActivityCount,
            trainingStressScore: accumulator.loadActivityCount > 0
                ? toRoundedNumber(accumulator.trainingStressScore, 2)
                : null,
            loadSharePercent: accumulator.loadActivityCount > 0 && totalCoveredLoad > 0
                ? toRoundedNumber((accumulator.trainingStressScore / totalCoveredLoad) * 100, 2)
                : null,
        };
    });
}

function resolveTrainingExplanationActivityLoad(
    activity: DerivedTrainingActivitySource,
): number | null {
    return resolveTrainingStressScore(activity.activityData);
}

function buildTrainingExplanationWindow(
    parentEvents: readonly TrainingExplanationParentEvent[],
    activities: readonly DerivedTrainingActivitySource[],
    windowStartDayMs: number,
    windowEndDayMs: number,
): DerivedTrainingExplanationWindow {
    const windowEvents = parentEvents.filter(
        event => event.startDayMs >= windowStartDayMs && event.startDayMs <= windowEndDayMs,
    );

    const windowActivities = activities.filter(
        activity => activity.startDayMs >= windowStartDayMs && activity.startDayMs <= windowEndDayMs,
    );

    const parentLoads = windowEvents.flatMap((event) => {
        const load = resolveTrainingStressScore(event.eventData);

        return load === null ? [] : [load];
    });

    const childLoads = windowActivities.flatMap((activity) => {
        const load = resolveTrainingExplanationActivityLoad(activity);

        return load === null ? [] : [load];
    });

    const classifiedActivityCount = windowActivities.filter(
        activity => resolveTrainingExplanationSportBucket(activity.activityData.type) !== 'unclassified',
    ).length;

    return {
        periodDays: TRAINING_EXPLANATION_WINDOW_DAYS,
        windowStartDayMs,
        windowEndDayMs,
        parentEventCount: windowEvents.length,
        parentLoadEventCount: parentLoads.length,
        parentTrainingStressScore: parentLoads.length
            ? toRoundedNumber(parentLoads.reduce((sum, value) => sum + value, 0), 2)
            : null,
        parentLoadCoverage: buildTrainingExplanationCoverage(windowEvents.length, parentLoads.length, windowEvents.length),
        childActivityCount: windowActivities.length,
        childLoadActivityCount: childLoads.length,
        childTrainingStressScore: childLoads.length
            ? toRoundedNumber(childLoads.reduce((sum, value) => sum + value, 0), 2)
            : null,
        childLoadCoverage: buildTrainingExplanationCoverage(
            windowActivities.length,
            childLoads.length,
            classifiedActivityCount,
        ),
        sportLoads: buildTrainingExplanationSportLoads(windowActivities),
        rhythms: TRAINING_DISCIPLINES.map(discipline => buildTrainingExplanationRhythm(
            windowActivities,
            discipline,
            windowStartDayMs,
            windowEndDayMs,
        )),
    };
}

function buildMedianTrainingExplanationWindowMetrics(
    windows: readonly DerivedTrainingExplanationWindow[],
): DerivedTrainingExplanationWindowMetrics {
    const medianNumber = (selector: (window: DerivedTrainingExplanationWindow) => number): number => (
        toRoundedNumber(median(windows.map(selector)) || 0, 2)
    );

    const buildCoverage = (
        selector: (window: DerivedTrainingExplanationWindow) => DerivedTrainingExplanationLoadCoverage,
    ): DerivedTrainingExplanationLoadCoverage => ({
        totalCount: medianNumber(window => selector(window).totalCount),
        loadedCount: medianNumber(window => selector(window).loadedCount),
        classifiedCount: medianNumber(window => selector(window).classifiedCount),
        unclassifiedCount: medianNumber(window => selector(window).unclassifiedCount),
        ratio: toRoundedNumber(median(windows.map(window => selector(window).ratio)) || 0, 4),
    });

    return {
        parentEventCount: medianNumber(window => window.parentEventCount),
        parentLoadEventCount: medianNumber(window => window.parentLoadEventCount),
        parentTrainingStressScore: medianNullable(windows.map(window => window.parentTrainingStressScore)),
        parentLoadCoverage: buildCoverage(window => window.parentLoadCoverage),
        childActivityCount: medianNumber(window => window.childActivityCount),
        childLoadActivityCount: medianNumber(window => window.childLoadActivityCount),
        childTrainingStressScore: medianNullable(windows.map(window => window.childTrainingStressScore)),
        childLoadCoverage: buildCoverage(window => window.childLoadCoverage),
        sportLoads: TRAINING_EXPLANATION_SPORT_BUCKETS.map((sport, index) => ({
            sport,
            label: getTrainingExplanationSportLabel(sport),
            activityCount: medianNumber(window => window.sportLoads[index].activityCount),
            loadActivityCount: medianNumber(window => window.sportLoads[index].loadActivityCount),
            trainingStressScore: medianNullable(windows.map(window => window.sportLoads[index].trainingStressScore)),
            loadSharePercent: medianNullable(windows.map(window => window.sportLoads[index].loadSharePercent)),
        })),
        rhythms: TRAINING_DISCIPLINES.map((discipline, index) => ({
            discipline,
            sessionCount: medianNumber(window => window.rhythms[index].sessionCount),
            activeDayCount: medianNumber(window => window.rhythms[index].activeDayCount),
            activeWeekCount: medianNumber(window => window.rhythms[index].activeWeekCount),
            longestInactivityGapDays: medianNumber(window => window.rhythms[index].longestInactivityGapDays),
            longestSessionDurationSeconds: medianNullable(
                windows.map(window => window.rhythms[index].longestSessionDurationSeconds),
            ),
        })),
    };
}

function buildTrainingExplanationContributorComposition(
    eventId: string,
    activities: readonly DerivedTrainingActivitySource[],
): DerivedTrainingExplanationSportLoad[] {
    return buildTrainingExplanationSportLoads(activities.filter(activity => activity.eventId === eventId))
        .filter(item => item.activityCount > 0);
}

export function buildTrainingExplanationMetricPayload(
    eventDocs: readonly FirestoreQueryDocumentSnapshot[],
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedTrainingExplanationMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);

    const earliestDayMs = asOfDayMs
        - (((TRAINING_EXPLANATION_BASELINE_BLOCK_COUNT + 1) * TRAINING_EXPLANATION_WINDOW_DAYS - 1) * DAY_MS);

    const parentEvents = eventDocs.flatMap((doc): TrainingExplanationParentEvent[] => {
        const eventData = (doc.data() || {}) as Record<string, unknown>;
        const startMs = toMillis(eventData.startDate);

        if (isMergedEvent(eventData) || startMs === null || startMs > nowMs) {
            return [];
        }

        const startDayMs = resolveUtcDayStartMs(startMs);

        return startDayMs < earliestDayMs || startDayMs > asOfDayMs
            ? []
            : [{ eventId: `${doc.id || ''}`.trim(), eventData, startMs, startDayMs }];
    });

    const eligibleActivities = activities.filter(
        activity => activity.startMs <= nowMs && activity.startDayMs >= earliestDayMs && activity.startDayMs <= asOfDayMs,
    );

    const buildBlock = (blockIndex: number): DerivedTrainingExplanationWindow => {
        const windowEndDayMs = asOfDayMs - (blockIndex * TRAINING_EXPLANATION_WINDOW_DAYS * DAY_MS);
        const windowStartDayMs = windowEndDayMs - ((TRAINING_EXPLANATION_WINDOW_DAYS - 1) * DAY_MS);

        return buildTrainingExplanationWindow(parentEvents, eligibleActivities, windowStartDayMs, windowEndDayMs);
    };

    const current = buildBlock(0);

    const baselineBlocks = Array.from(
        { length: TRAINING_EXPLANATION_BASELINE_BLOCK_COUNT },
        (_, index) => buildBlock(index + 1),
    );

    const currentParentLoad = current.parentTrainingStressScore;

    const currentParentById = parentEvents
        .filter(event => event.startDayMs >= current.windowStartDayMs && event.startDayMs <= current.windowEndDayMs)
        .flatMap((event): DerivedTrainingExplanationContributor[] => {
            const load = resolveTrainingStressScore(event.eventData);

            if (load === null) {
                return [];
            }

            return [{
                eventId: event.eventId,
                label: toSafeString(event.eventData.name).trim() || null,
                startDayMs: event.startDayMs,
                trainingStressScore: toRoundedNumber(load, 2),
                loadSharePercent: currentParentLoad !== null && currentParentLoad > 0
                    ? toRoundedNumber((load / currentParentLoad) * 100, 2)
                    : 0,
                childComposition: buildTrainingExplanationContributorComposition(event.eventId, eligibleActivities),
            }];
        })
        .sort((left, right) => right.trainingStressScore - left.trainingStressScore || right.startDayMs - left.startDayMs)
        .slice(0, 5);

    return {
        sourceEventCount: parentEvents.length,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            currentWindowDays: TRAINING_EXPLANATION_WINDOW_DAYS,
            baselineBlockCount: TRAINING_EXPLANATION_BASELINE_BLOCK_COUNT,
            excludesMergedEvents: true,
            excludesMissingDates: true,
            excludesFutureEvents: true,
            current,
            baselineBlocks,
            baselineMedian: buildMedianTrainingExplanationWindowMetrics(baselineBlocks),
            topContributors: currentParentById,
        },
    };
}

interface ParsedDurabilityEvidence {
    context: DerivedTrainingDurabilityContext;
    durationSeconds: number | null;
    coverageRatio: number | null;
    eligible: boolean;
    exclusionReason: string | null;
    decouplingPercent: number | null;
    outputRetentionPercent: number | null;
    heartRateDriftBpm: number | null;
    paceRetentionPercent: number | null;
    swolfChange: number | null;
}

function resolveTrainingDurabilityScope(
    activity: DerivedTrainingActivitySource,
): DerivedTrainingDurabilityScope | null {
    const durabilityPolicy = resolveTrainingSportContextFromActivityType(activity.activityData.type)?.durabilityPolicy;

    if (!durabilityPolicy || durabilityPolicy === 'omit') {
        return null;
    }

    if (activity.discipline === 'running' || activity.discipline === 'cycling') {
        return activity.discipline;
    }

    if (activity.discipline === 'swimming') {
        return resolveTrainingSwimEnvironment(activity.activityData.type) === 'open-water'
            ? 'open-water-swimming'
            : 'pool-swimming';
    }

    return null;
}

function resolveDurabilityContext(
    raw: Record<string, unknown>,
    evidence: Record<string, unknown>,
    scope: DerivedTrainingDurabilityScope,
): DerivedTrainingDurabilityContext | null {
    const outputSource = toSafeString(raw.outputSource).trim();
    const outputUnit = toSafeString(raw.outputUnit).trim();

    if (!outputSource || !outputUnit) {
        return null;
    }

    const rawContext = raw.context && typeof raw.context === 'object' && !Array.isArray(raw.context)
        ? raw.context as Record<string, unknown>
        : {};

    const poolLengthMeters = toFinitePositiveNumber(evidence.poolLengthMeters)
        ?? toFinitePositiveNumber(rawContext.poolLengthMeters);

    const stroke = toSafeString(evidence.stroke || rawContext.stroke).trim() || null;
    const normalizedPoolLength = scope === 'pool-swimming' ? poolLengthMeters : null;
    const normalizedStroke = scope === 'pool-swimming' ? stroke : null;

    const contextKey = [
        scope,
        outputSource,
        outputUnit,
        normalizedPoolLength === null ? '-' : toRoundedNumber(normalizedPoolLength, 3),
        normalizedStroke || '-',
    ].join('|');

    return {
        contextKey,
        scope,
        outputSource,
        outputUnit,
        poolLengthMeters: normalizedPoolLength,
        stroke: normalizedStroke,
    };
}

function parsePersistedDurabilityEvidence(
    activity: DerivedTrainingActivitySource,
): ParsedDurabilityEvidence | null {
    const rawValue = resolveRawStatValue(activity.activityData, DataDurabilityEvidence.type);
    const raw = normalizeDurabilityEvidenceValue(rawValue);

    if (!raw) {
        return null;
    }

    const sportContext = resolveTrainingSportContextFromActivityType(activity.activityData.type);

    if (
        sportContext?.durabilityPolicy === 'unsupported-context'
        && (raw.eligibility.eligible || raw.eligibility.reason !== 'unsupported-context')
    ) {
        // Sports Lib previously applied the steady cycling adapter to every MTB
        // type. Do not surface that legacy gravity evidence while reparsing.
        return null;
    }

    const evidence = raw.evidence
        ? raw.evidence as unknown as Record<string, unknown>
        : {};

    const scope = resolveTrainingDurabilityScope(activity);

    if (!scope || raw.discipline !== scope) {
        return null;
    }

    const context = resolveDurabilityContext(raw as unknown as Record<string, unknown>, evidence, scope);

    if (!context) {
        return null;
    }

    const kind = raw.evidence?.kind || null;
    const eligible = raw.eligibility.eligible && raw.evidence !== null;

    return {
        context,
        durationSeconds: raw.durationSeconds,
        coverageRatio: raw.coverageRatio,
        eligible,
        exclusionReason: eligible
            ? null
            : raw.eligibility.reason,
        decouplingPercent: kind === 'aerobic-efficiency' ? toFiniteNumber(evidence.decouplingPercent) : null,
        outputRetentionPercent: kind === 'aerobic-efficiency' ? toFiniteNumber(evidence.outputRetentionPercent) : null,
        heartRateDriftBpm: kind === 'aerobic-efficiency' ? toFiniteNumber(evidence.heartRateDriftBpm) : null,
        paceRetentionPercent: kind === 'pool-consistency' ? toFiniteNumber(evidence.paceRetentionPercent) : null,
        swolfChange: kind === 'pool-consistency' ? toFiniteNumber(evidence.swolfChange) : null,
    };
}

function summarizeDurabilityContext(
    context: DerivedTrainingDurabilityContext,
    evidence: readonly ParsedDurabilityEvidence[],
): DerivedTrainingDurabilityContextSummary {
    return {
        context,
        sampleCount: evidence.length,
        medianDurationSeconds: medianNullable(evidence.map(item => item.durationSeconds)),
        medianCoverageRatio: medianNullable(evidence.map(item => item.coverageRatio), 4),
        medianDecouplingPercent: medianNullable(evidence.map(item => item.decouplingPercent)),
        medianOutputRetentionPercent: medianNullable(evidence.map(item => item.outputRetentionPercent)),
        medianHeartRateDriftBpm: medianNullable(evidence.map(item => item.heartRateDriftBpm)),
        medianPaceRetentionPercent: medianNullable(evidence.map(item => item.paceRetentionPercent)),
        medianSwolfChange: medianNullable(evidence.map(item => item.swolfChange)),
    };
}

/**
 * Pure aggregation over already-persisted activity evidence. It deliberately
 * never derives durability from raw streams, average power, pace, or heart rate.
 * The standalone snapshot and Best Build comparison both use this function.
 */
export function aggregatePersistedTrainingDurability(
    activities: readonly DerivedTrainingActivitySource[],
): DerivedTrainingDurabilityWindowMetrics {
    const candidateActivities = activities.filter((activity): activity is ClassifiedTrainingActivitySource => (
        isClassifiedTrainingActivitySource(activity)
        && resolveTrainingDurabilityScope(activity) !== null
    ));

    const parsedByActivity = candidateActivities.map(activity => ({
        activity,
        parsed: parsePersistedDurabilityEvidence(activity),
    }));

    const parsed = parsedByActivity.flatMap(item => item.parsed ? [item.parsed] : []);
    const eligible = parsed.filter(item => item.eligible);
    const exclusions = new Map<string, number>();
    parsed.filter(item => !item.eligible).forEach((item) => {
        const reason = item.exclusionReason || 'ineligible';
        exclusions.set(reason, (exclusions.get(reason) || 0) + 1);
    });
    const evidenceByContext = new Map<string, ParsedDurabilityEvidence[]>();
    eligible.forEach((item) => {
        const rows = evidenceByContext.get(item.context.contextKey) || [];
        rows.push(item);
        evidenceByContext.set(item.context.contextKey, rows);
    });

    return {
        coverage: {
            candidateActivityCount: candidateActivities.length,
            evidenceActivityCount: parsed.length,
            eligibleActivityCount: eligible.length,
            missingEvidenceActivityCount: candidateActivities.length - parsed.length,
            excludedActivityCount: parsed.length - eligible.length,
            eligibilityRatio: candidateActivities.length > 0
                ? toRoundedNumber(eligible.length / candidateActivities.length, 4)
                : null,
            exclusions: [...exclusions.entries()]
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([reason, activityCount]) => ({ reason, activityCount })),
        },
        summaries: [...evidenceByContext.values()]
            .map(rows => summarizeDurabilityContext(rows[0].context, rows))
            .sort((left, right) => left.context.contextKey.localeCompare(right.context.contextKey)),
    };
}

function buildTrainingDurabilityWindow(
    activities: readonly DerivedTrainingActivitySource[],
    periodDays: 28 | 7,
    windowStartDayMs: number,
    windowEndDayMs: number,
    nowMs: number,
): DerivedTrainingDurabilityWindow {
    const windowActivities = activities.filter(activity => (
        activity.startMs <= nowMs
        && activity.startDayMs >= windowStartDayMs
        && activity.startDayMs <= windowEndDayMs
    ));

    return {
        periodDays,
        windowStartDayMs,
        windowEndDayMs,
        ...aggregatePersistedTrainingDurability(windowActivities),
    };
}

function buildMedianTrainingDurabilityMetrics(
    windows: readonly DerivedTrainingDurabilityWindow[],
): DerivedTrainingDurabilityWindowMetrics {
    const medianCount = (selector: (window: DerivedTrainingDurabilityWindow) => number): number => (
        toRoundedNumber(median(windows.map(selector)) || 0, 2)
    );

    const exclusionReasons = new Set(windows.flatMap(window => window.coverage.exclusions.map(item => item.reason)));
    const summariesByKey = new Map<string, DerivedTrainingDurabilityContextSummary[]>();
    windows.forEach(window => window.summaries.forEach((summary) => {
        const rows = summariesByKey.get(summary.context.contextKey) || [];
        rows.push(summary);
        summariesByKey.set(summary.context.contextKey, rows);
    }));

    return {
        coverage: {
            candidateActivityCount: medianCount(window => window.coverage.candidateActivityCount),
            evidenceActivityCount: medianCount(window => window.coverage.evidenceActivityCount),
            eligibleActivityCount: medianCount(window => window.coverage.eligibleActivityCount),
            missingEvidenceActivityCount: medianCount(window => window.coverage.missingEvidenceActivityCount),
            excludedActivityCount: medianCount(window => window.coverage.excludedActivityCount),
            eligibilityRatio: medianNullable(windows.map(window => window.coverage.eligibilityRatio), 4),
            exclusions: [...exclusionReasons].sort().map(reason => ({
                reason,
                activityCount: medianCount(window => (
                    window.coverage.exclusions.find(item => item.reason === reason)?.activityCount || 0
                )),
            })),
        },
        summaries: [...summariesByKey.values()].map((summaries) => {
            const sampleCount = toRoundedNumber(median([
                ...summaries.map(summary => summary.sampleCount),
                ...Array.from({ length: windows.length - summaries.length }, () => 0),
            ]) || 0, 2);

            const hasUsualEvidence = summaries.length >= 2
                && summaries.reduce((sum, summary) => sum + summary.sampleCount, 0) >= 2;

            const usualMedian = (
                selector: (summary: DerivedTrainingDurabilityContextSummary) => number | null,
                precision = 2,
            ): number | null => hasUsualEvidence ? medianNullable(summaries.map(selector), precision) : null;

            return {
                context: summaries[0].context,
                sampleCount,
                medianDurationSeconds: usualMedian(summary => summary.medianDurationSeconds),
                medianCoverageRatio: usualMedian(summary => summary.medianCoverageRatio, 4),
                medianDecouplingPercent: usualMedian(summary => summary.medianDecouplingPercent),
                medianOutputRetentionPercent: usualMedian(summary => summary.medianOutputRetentionPercent),
                medianHeartRateDriftBpm: usualMedian(summary => summary.medianHeartRateDriftBpm),
                medianPaceRetentionPercent: usualMedian(summary => summary.medianPaceRetentionPercent),
                medianSwolfChange: usualMedian(summary => summary.medianSwolfChange),
            };
        }).sort((left, right) => left.context.contextKey.localeCompare(right.context.contextKey)),
    };
}

function buildTrainingDurabilitySupportingEvents(
    activities: readonly DerivedTrainingActivitySource[],
    currentStartDayMs: number,
    nowMs: number,
): DerivedTrainingDurabilityMetricPayload['scopes'][number]['recentSupportingEvents'] {
    return activities
        .filter(activity => activity.startMs <= nowMs && activity.startDayMs >= currentStartDayMs)
        .flatMap((activity) => {
            const evidence = parsePersistedDurabilityEvidence(activity);

            if (!evidence?.eligible) {
                return [];
            }

            return [{
                activityId: activity.activityId,
                eventId: activity.eventId,
                label: toSafeString(activity.eventData.name).trim() || null,
                startDayMs: activity.startDayMs,
                startMs: activity.startMs,
                contextKey: evidence.context.contextKey,
                decouplingPercent: evidence.decouplingPercent,
                outputRetentionPercent: evidence.outputRetentionPercent,
                heartRateDriftBpm: evidence.heartRateDriftBpm,
                paceRetentionPercent: evidence.paceRetentionPercent,
                swolfChange: evidence.swolfChange,
            }];
        })
        .sort((left, right) => right.startMs - left.startMs || left.activityId.localeCompare(right.activityId))
        .slice(0, 5);
}

export function buildTrainingDurabilityMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedTrainingDurabilityMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const currentWeekStartMs = resolveUtcWeekStartMs(asOfDayMs);

    const scopeComparisons = ([
        'running',
        'cycling',
        'pool-swimming',
        'open-water-swimming',
    ] as const).map((scope) => {
        const scopedActivities = activities.filter(activity => resolveTrainingDurabilityScope(activity) === scope);

        const buildBlock = (blockIndex: number): DerivedTrainingDurabilityWindow => {
            const windowEndDayMs = asOfDayMs - (blockIndex * TRAINING_DURABILITY_WINDOW_DAYS * DAY_MS);
            const windowStartDayMs = windowEndDayMs - ((TRAINING_DURABILITY_WINDOW_DAYS - 1) * DAY_MS);

            return buildTrainingDurabilityWindow(
                scopedActivities,
                TRAINING_DURABILITY_WINDOW_DAYS,
                windowStartDayMs,
                windowEndDayMs,
                nowMs,
            );
        };

        const current = buildBlock(0);

        const baselineBlocks = Array.from(
            { length: TRAINING_DURABILITY_BASELINE_BLOCK_COUNT },
            (_, index) => buildBlock(index + 1),
        );

        const weeks = Array.from({ length: TRAINING_DURABILITY_WEEKLY_POINT_COUNT }, (_, index) => {
            const weekStartDayMs = currentWeekStartMs
                - ((TRAINING_DURABILITY_WEEKLY_POINT_COUNT - index - 1) * 7 * DAY_MS);

            return buildTrainingDurabilityWindow(
                scopedActivities,
                7,
                weekStartDayMs,
                Math.min(weekStartDayMs + (6 * DAY_MS), asOfDayMs),
                nowMs,
            );
        });

        return {
            scope,
            current,
            baselineBlocks,
            usual: buildMedianTrainingDurabilityMetrics(baselineBlocks),
            weeks,
            recentSupportingEvents: buildTrainingDurabilitySupportingEvents(
                scopedActivities,
                current.windowStartDayMs,
                nowMs,
            ),
        };
    });

    const earliestBaselineDayMs = asOfDayMs
        - (((TRAINING_DURABILITY_BASELINE_BLOCK_COUNT + 1) * TRAINING_DURABILITY_WINDOW_DAYS - 1) * DAY_MS);

    return {
        sourceEventCount: activities.filter(
            activity => resolveTrainingDurabilityScope(activity) !== null
                && activity.startMs <= nowMs
                && activity.startDayMs >= earliestBaselineDayMs,
        ).length,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            currentWindowDays: TRAINING_DURABILITY_WINDOW_DAYS,
            baselineBlockCount: TRAINING_DURABILITY_BASELINE_BLOCK_COUNT,
            weeklyPointCount: TRAINING_DURABILITY_WEEKLY_POINT_COUNT,
            excludesMergedEvents: true,
            excludesFutureEvents: true,
            evidenceSource: 'persisted-activity-stat',
            scopes: scopeComparisons,
        },
    };
}

interface TrainingBuildWindowAccumulator {
    activityCount: number;
    durationSeconds: number;
    distanceMeters: number;
    distanceEventCount: number;
    trainingStressScore: number;
    trainingStressScoreEventCount: number;
    activeWeekBuckets: Set<number>;
    longestActivityDurationSeconds: number | null;
    easySeconds: number;
    moderateSeconds: number;
    hardSeconds: number;
    intensitySourceEventCount: number;
    poolWeightedPaceSeconds: number;
    poolPaceDistanceMeters: number;
    poolPaceActivityCount: number;
    openWaterWeightedPaceSeconds: number;
    openWaterPaceDistanceMeters: number;
    openWaterPaceActivityCount: number;
    contexts: Map<string, TrainingContextAccumulator>;
}

type ResolvedTrainingBuildEvent = ClassifiedTrainingActivitySource;

const TRAINING_BUILD_RACE_SUGGESTION_LIMIT = 20;
const TRAINING_BUILD_EVENT_SUGGESTION_LIMIT = 100;

function createTrainingBuildWindowAccumulator(): TrainingBuildWindowAccumulator {
    return {
        activityCount: 0,
        durationSeconds: 0,
        distanceMeters: 0,
        distanceEventCount: 0,
        trainingStressScore: 0,
        trainingStressScoreEventCount: 0,
        activeWeekBuckets: new Set<number>(),
        longestActivityDurationSeconds: null,
        easySeconds: 0,
        moderateSeconds: 0,
        hardSeconds: 0,
        intensitySourceEventCount: 0,
        poolWeightedPaceSeconds: 0,
        poolPaceDistanceMeters: 0,
        poolPaceActivityCount: 0,
        openWaterWeightedPaceSeconds: 0,
        openWaterPaceDistanceMeters: 0,
        openWaterPaceActivityCount: 0,
        contexts: new Map<string, TrainingContextAccumulator>(),
    };
}

function isTrainingBuildDurationWeeks(value: unknown): value is TrainingBuildDurationWeeks {
    return TRAINING_BUILD_DURATION_WEEKS.includes(Number(value) as TrainingBuildDurationWeeks);
}

export function normalizeTrainingBuildBenchmarkSelection(value: unknown): TrainingBuildBenchmarkSelection | null {
    if (!value || typeof value !== 'object') {
        return null;
    }

    const raw = value as Partial<TrainingBuildBenchmarkSelection>;
    const durationWeeks = Number(raw.durationWeeks);

    if (!isTrainingBuildDurationWeeks(durationWeeks)) {
        return null;
    }

    if (raw.mode === 'event') {
        const eventId = normalizeTrainingBuildEventId(raw.eventId);

        return eventId
            ? { mode: 'event', durationWeeks, eventId }
            : null;
    }

    if (raw.mode === 'period') {
        const endDayMs = normalizeTrainingBuildPeriodEndDayMs(raw.endDayMs);

        return endDayMs === null
            ? null
            : { mode: 'period', durationWeeks, endDayMs };
    }

    return null;
}

export function resolveTrainingBuildBenchmarkSelections(
    value: unknown,
): Partial<Record<DerivedTrainingDiscipline, TrainingBuildBenchmarkSelection>> {
    const settings = value && typeof value === 'object'
        ? value as Record<string, unknown>
        : {};

    const trainingSettings = settings.trainingSettings && typeof settings.trainingSettings === 'object'
        ? settings.trainingSettings as Record<string, unknown>
        : {};

    const rawBenchmarks = trainingSettings.buildBenchmarks && typeof trainingSettings.buildBenchmarks === 'object'
        ? trainingSettings.buildBenchmarks as Record<string, unknown>
        : {};

    return TRAINING_DISCIPLINES.reduce<Partial<Record<DerivedTrainingDiscipline, TrainingBuildBenchmarkSelection>>>(
        (benchmarks, discipline) => {
            if (!hasTrainingSportCapability(discipline, 'best-build')) {
                return benchmarks;
            }

            const selection = normalizeTrainingBuildBenchmarkSelection(rawBenchmarks[discipline]);

            if (selection) {
                benchmarks[discipline] = selection;
            }

            return benchmarks;
        },
        {},
    );
}

export function isRaceTaggedEvent(eventData: Record<string, unknown>): boolean {
    return getEventTags(eventData).some(tag => tag.toLowerCase() === 'race');
}

function resolveTrainingBuildActivityDurationSeconds(eventData: Record<string, unknown>): number | null {
    const statDuration = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataDuration.type));

    if (statDuration !== null) {
        return statDuration;
    }

    const startMs = toMillis(eventData.startDate);
    const endMs = toMillis(eventData.endDate);

    return startMs !== null && endMs !== null && endMs > startMs
        ? (endMs - startMs) / 1000
        : null;
}

function resolveTrainingSwimEnvironment(activityType: unknown): DerivedTrainingSwimEnvironment {
    const canonicalType = (ActivityTypes as Record<string, string>)[toSafeString(activityType).trim()]
        || toSafeString(activityType).trim();

    return canonicalType === ActivityTypes.OpenWaterSwimming ? 'open-water' : 'pool';
}

function addTrainingBuildEventToWindow(
    accumulator: TrainingBuildWindowAccumulator,
    event: ResolvedTrainingBuildEvent,
    windowStartDayMs: number,
): void {
    const { activityData: eventData, startDayMs } = event;
    const sportContext = resolveTrainingSportContextFromActivityType(eventData.type);
    accumulator.activityCount += 1;
    accumulator.activeWeekBuckets.add(Math.floor((startDayMs - windowStartDayMs) / (7 * DAY_MS)));

    const durationSeconds = resolveTrainingBuildActivityDurationSeconds(eventData);

    if (durationSeconds !== null) {
        accumulator.durationSeconds += durationSeconds;
        accumulator.longestActivityDurationSeconds = Math.max(
            accumulator.longestActivityDurationSeconds || 0,
            durationSeconds,
        );
    }

    const distanceMeters = sportContext?.distancePolicy === 'omit'
        ? null
        : toFiniteNumber(resolveRawStatNumericValue(
            eventData,
            event.discipline === 'swimming' ? DataSwimDistance.type : DataDistance.type,
        )) ?? (event.discipline === 'swimming'
            ? toFiniteNumber(resolveRawStatNumericValue(eventData, DataDistance.type))
            : null);

    if (distanceMeters !== null && distanceMeters >= 0) {
        accumulator.distanceMeters += distanceMeters;
        accumulator.distanceEventCount += 1;
    }

    const trainingStressScore = resolveTrainingStressScore(eventData);

    if (trainingStressScore !== null && trainingStressScore >= 0) {
        accumulator.trainingStressScore += trainingStressScore;
        accumulator.trainingStressScoreEventCount += 1;
    }

    const intensity = sportContext?.intensityPolicy === 'zones' ? resolveRecordedIntensity(eventData) : null;

    if (intensity) {
        accumulator.easySeconds += intensity.easySeconds;
        accumulator.moderateSeconds += intensity.moderateSeconds;
        accumulator.hardSeconds += intensity.hardSeconds;
        accumulator.intensitySourceEventCount += 1;
    }

    if (event.discipline === 'swimming' && distanceMeters !== null && distanceMeters > 0) {
        const paceSecondsPer100m = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataSwimPaceAvg.type));

        if (paceSecondsPer100m !== null) {
            if (resolveTrainingSwimEnvironment(event.activityData.type) === 'open-water') {
                accumulator.openWaterWeightedPaceSeconds += paceSecondsPer100m * distanceMeters;
                accumulator.openWaterPaceDistanceMeters += distanceMeters;
                accumulator.openWaterPaceActivityCount += 1;
            } else {
                accumulator.poolWeightedPaceSeconds += paceSecondsPer100m * distanceMeters;
                accumulator.poolPaceDistanceMeters += distanceMeters;
                accumulator.poolPaceActivityCount += 1;
            }
        }
    }

    if (sportContext) {
        addTrainingContextMetrics(accumulator.contexts, eventData, sportContext);
    }
}

function buildTrainingBuildWindow(
    events: readonly ResolvedTrainingBuildEvent[],
    durationWeeks: TrainingBuildDurationWeeks,
    windowStartDayMs: number,
    windowEndDayMs: number,
    asOfMs: number,
): DerivedTrainingBuildWindow {
    const accumulator = createTrainingBuildWindowAccumulator();

    const windowEvents = events.filter((event) => (
            event.startMs <= asOfMs
            && event.startDayMs >= windowStartDayMs
            && event.startDayMs <= windowEndDayMs
    ));

    windowEvents.forEach(event => addTrainingBuildEventToWindow(accumulator, event, windowStartDayMs));
    const durability = aggregatePersistedTrainingDurability(windowEvents);

    return {
        periodWeeks: durationWeeks,
        windowStartDayMs,
        windowEndDayMs,
        activityCount: accumulator.activityCount,
        durationSeconds: toRoundedNumber(accumulator.durationSeconds, 2),
        distanceMeters: accumulator.distanceEventCount ? toRoundedNumber(accumulator.distanceMeters, 2) : null,
        distanceEventCount: accumulator.distanceEventCount,
        trainingStressScore: accumulator.trainingStressScoreEventCount
            ? toRoundedNumber(accumulator.trainingStressScore, 2)
            : null,
        trainingStressScoreEventCount: accumulator.trainingStressScoreEventCount,
        activeWeekCount: accumulator.activeWeekBuckets.size,
        longestActivityDurationSeconds: accumulator.longestActivityDurationSeconds === null
            ? null
            : toRoundedNumber(accumulator.longestActivityDurationSeconds, 2),
        easySeconds: accumulator.intensitySourceEventCount ? toRoundedNumber(accumulator.easySeconds, 2) : null,
        moderateSeconds: accumulator.intensitySourceEventCount ? toRoundedNumber(accumulator.moderateSeconds, 2) : null,
        hardSeconds: accumulator.intensitySourceEventCount ? toRoundedNumber(accumulator.hardSeconds, 2) : null,
        intensitySourceEventCount: accumulator.intensitySourceEventCount,
        durability: durability.coverage.eligibleActivityCount > 0 ? durability : null,
        poolAveragePaceSecondsPer100m: accumulator.poolPaceDistanceMeters > 0
            ? toRoundedNumber(accumulator.poolWeightedPaceSeconds / accumulator.poolPaceDistanceMeters, 2)
            : null,
        poolPaceActivityCount: accumulator.poolPaceActivityCount,
        openWaterAveragePaceSecondsPer100m: accumulator.openWaterPaceDistanceMeters > 0
            ? toRoundedNumber(accumulator.openWaterWeightedPaceSeconds / accumulator.openWaterPaceDistanceMeters, 2)
            : null,
        openWaterPaceActivityCount: accumulator.openWaterPaceActivityCount,
        contexts: buildTrainingContextSummaries(accumulator.contexts),
    };
}

function resolveTrainingBuildBenchmarkReference(
    selection: TrainingBuildBenchmarkSelection,
    discipline: DerivedTrainingDiscipline,
    events: readonly ResolvedTrainingBuildEvent[],
    currentStartDayMs: number,
): DerivedTrainingBuildBenchmarkReference | null {
    const periodDays = selection.durationWeeks * 7;
    let windowEndDayMs: number;
    let label: string | null = null;

    if (selection.mode === 'event') {
        const selectedEvent = events.find(event => event.eventId === selection.eventId);

        if (!selectedEvent || selectedEvent.discipline !== discipline) {
            return null;
        }

        windowEndDayMs = selectedEvent.eventStartDayMs - DAY_MS;
        label = toSafeString(selectedEvent.eventData.name).trim() || 'Historical event';
    } else {
        windowEndDayMs = resolveUtcDayStartMs(selection.endDayMs);
    }

    if (windowEndDayMs >= currentStartDayMs) {
        return null;
    }

    const selectionKey = getTrainingBuildBenchmarkSelectionKey(selection);

    if (!selectionKey) {
        return null;
    }

    return {
        ...selection,
        selectionKey,
        windowStartDayMs: windowEndDayMs - ((periodDays - 1) * DAY_MS),
        windowEndDayMs,
        label,
    };
}

function buildTrainingBuildEventSuggestion(
    events: readonly ResolvedTrainingBuildEvent[],
): DerivedTrainingBuildEventSuggestion {
    const event = events[0];

    const sumOptional = (values: Array<number | null>): number | null => {
        const available = values.filter((value): value is number => value !== null && value >= 0);

        return available.length ? available.reduce((sum, value) => sum + value, 0) : null;
    };

    const distanceMeters = sumOptional(events.map((item) => {
        const sportContext = resolveTrainingSportContextFromActivityType(item.activityData.type);

        if (sportContext?.distancePolicy === 'omit') {
            return null;
        }

        return toFiniteNumber(resolveRawStatNumericValue(
            item.activityData,
            item.discipline === 'swimming' ? DataSwimDistance.type : DataDistance.type,
        )) ?? (item.discipline === 'swimming'
            ? toFiniteNumber(resolveRawStatNumericValue(item.activityData, DataDistance.type))
            : null);
    }));

    const trainingStressScore = sumOptional(events.map(item => resolveTrainingStressScore(item.activityData)));
    const durationSeconds = sumOptional(events.map(item => resolveTrainingBuildActivityDurationSeconds(item.activityData)));

    return {
        eventId: event.eventId,
        startDayMs: event.eventStartDayMs,
        label: toSafeString(event.eventData.name).trim() || null,
        distanceMeters: distanceMeters !== null && distanceMeters >= 0 ? toRoundedNumber(distanceMeters, 2) : null,
        durationSeconds: durationSeconds === null ? null : toRoundedNumber(durationSeconds, 2),
        trainingStressScore: trainingStressScore !== null && trainingStressScore >= 0
            ? toRoundedNumber(trainingStressScore, 2)
            : null,
    };
}

function groupTrainingBuildActivitiesByEvent(
    events: readonly ResolvedTrainingBuildEvent[],
): ResolvedTrainingBuildEvent[][] {
    const byEventId = new Map<string, ResolvedTrainingBuildEvent[]>();
    events.forEach((event) => {
        const grouped = byEventId.get(event.eventId) || [];
        grouped.push(event);
        byEventId.set(event.eventId, grouped);
    });

    return [...byEventId.values()];
}

function buildTrainingBuildRaceSuggestions(
    events: readonly ResolvedTrainingBuildEvent[],
    currentStartDayMs: number,
    selectedEventId: string | null = null,
): DerivedTrainingBuildRaceSuggestion[] {
    const eligibleGroups = groupTrainingBuildActivitiesByEvent(events)
        .filter(group => (group[0].eventStartDayMs - DAY_MS) < currentStartDayMs && isRaceTaggedEvent(group[0].eventData))
        .sort((left, right) => right[0].eventStartDayMs - left[0].eventStartDayMs || left[0].eventId.localeCompare(right[0].eventId));

    const selectedGroupIndex = selectedEventId
        ? eligibleGroups.findIndex(group => group[0].eventId === selectedEventId)
        : -1;

    if (selectedGroupIndex > 0) {
        const [selectedGroup] = eligibleGroups.splice(selectedGroupIndex, 1);
        eligibleGroups.unshift(selectedGroup);
    }

    return eligibleGroups
        .slice(0, TRAINING_BUILD_RACE_SUGGESTION_LIMIT)
        .map(group => buildTrainingBuildEventSuggestion(group));
}

function buildTrainingBuildEventSuggestions(
    events: readonly ResolvedTrainingBuildEvent[],
    currentStartDayMs: number,
    selectedEventId: string | null = null,
): DerivedTrainingBuildEventSuggestion[] {
    const eligibleGroups = groupTrainingBuildActivitiesByEvent(events)
        .filter(group => (group[0].eventStartDayMs - DAY_MS) < currentStartDayMs && !isRaceTaggedEvent(group[0].eventData))
        .sort((left, right) => right[0].eventStartDayMs - left[0].eventStartDayMs || left[0].eventId.localeCompare(right[0].eventId));

    const selectedGroupIndex = selectedEventId
        ? eligibleGroups.findIndex(group => group[0].eventId === selectedEventId)
        : -1;

    if (selectedGroupIndex > 0) {
        const [selectedGroup] = eligibleGroups.splice(selectedGroupIndex, 1);
        eligibleGroups.unshift(selectedGroup);
    }

    return eligibleGroups
        .slice(0, TRAINING_BUILD_EVENT_SUGGESTION_LIMIT)
        .map(group => buildTrainingBuildEventSuggestion(group));
}

interface ResolvedTrainingSleepNight {
    hrvSourceKey?: string;
    provider: SleepProvider;
    sleepDayMs: number;
    durationSeconds: number;
    localBedtimeMinutes: number | null;
    localWakeTimeMinutes: number | null;
    overnightHrvMs: number | null;
}

interface TrainingSleepNightCandidate {
    id: string;
    sourceKey: string;
    hrvSourceKey?: string;
    hrvSampleCount: number | null;
    provider: SleepProvider;
    providerUserId: string | null;
    sleepDate: string;
    sleepDayMs: number;
    durationSeconds: number;
    startTimeMs: number;
    endTimeMs: number | null;
    timezoneOffsetSeconds: number | null;
    overnightHrvMs: number | null;
}

const TRAINING_SLEEP_PROVIDERS = Object.values(SLEEP_PROVIDERS) as SleepProvider[];

function formatUtcDayKey(dayMs: number): string {
    return new Date(dayMs).toISOString().slice(0, 10);
}

function resolveSleepDateDayMs(value: unknown): number | null {
    const sleepDate = toSafeString(value).trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(sleepDate)) {
        return null;
    }

    const dayMs = Date.parse(`${sleepDate}T00:00:00.000Z`);

    return Number.isFinite(dayMs) && formatUtcDayKey(dayMs) === sleepDate
        ? dayMs
        : null;
}

function resolveLocalClockMinutes(startTimeMs: number, timezoneOffsetSeconds: number): number {
    const startTimeOfDayMs = startTimeMs % DAY_MS;
    const offsetTimeOfDayMs = (timezoneOffsetSeconds * 1000) % DAY_MS;
    const localTimeOfDayMs = ((startTimeOfDayMs + offsetTimeOfDayMs) % DAY_MS + DAY_MS) % DAY_MS;

    return Math.floor(localTimeOfDayMs / (60 * 1000));
}

function hasValidTrainingSleepEndTime(startTimeMs: number, endTimeMs: number | null): endTimeMs is number {
    if (endTimeMs === null || endTimeMs <= startTimeMs) {
        return false;
    }

    const spanSeconds = (endTimeMs - startTimeMs) / 1000;

    return spanSeconds >= DERIVED_TRAINING_RECOVERY_MIN_VALID_SLEEP_SECONDS
        && spanSeconds <= DERIVED_TRAINING_RECOVERY_MAX_VALID_SLEEP_SECONDS;
}

function decodeTrainingSleepDocument(
    doc: FirestoreQueryDocumentSnapshot,
): Record<string, unknown> | null {
    try {
        return decodeSleepSessionSportsLibData(
            (doc.data() || {}) as unknown as SleepSession,
        ) as unknown as Record<string, unknown>;
    } catch (error) {
        if (!(error instanceof SportsLibDataValidationError)) throw error;
        logger.warn('[derived-metrics] Ignored invalid Sports Lib sleep aggregate.', {
            failure: error.code,
        });

        return null;
    }
}

function resolveTrainingSleepNights(
    sleepDocs: readonly FirestoreQueryDocumentSnapshot[],
): ResolvedTrainingSleepNight[] {
    const candidateGroups = new Map<string, TrainingSleepNightCandidate[]>();
    sleepDocs.forEach((doc) => {
        const data = decodeTrainingSleepDocument(doc);

        if (!data) return;

        if (data.isNap !== false) {
            return;
        }

        const source = data.source && typeof data.source === 'object' && !Array.isArray(data.source)
            ? data.source as Record<string, unknown>
            : {};

        const provider = normalizeSleepProvider(source.provider);
        const sleepDate = resolveSleepDisplayDate(data as unknown as SleepSession);
        const sleepDayMs = resolveSleepDateDayMs(sleepDate);
        const storedStartTimeMs = toFiniteNumber(data.startTimeMs);
        const endTimeMs = toFiniteNumber(data.endTimeMs);
        const storedDurationSeconds = toFiniteNumber(data.durationSeconds);

        const durationSeconds = storedDurationSeconds !== null && storedDurationSeconds > 0
            ? storedDurationSeconds
            : (storedStartTimeMs !== null && endTimeMs !== null && endTimeMs > storedStartTimeMs
                ? (endTimeMs - storedStartTimeMs) / 1000
                : null);

        if (
            !provider
            || sleepDayMs === null
            || storedStartTimeMs === null
            || durationSeconds === null
            || durationSeconds <= 0
            || (provider !== SLEEP_PROVIDERS.SuuntoApp
                && durationSeconds < DERIVED_TRAINING_RECOVERY_MIN_VALID_SLEEP_SECONDS)
            || durationSeconds > DERIVED_TRAINING_RECOVERY_MAX_VALID_SLEEP_SECONDS
        ) {
            return;
        }

        const startTimeMs = provider === SLEEP_PROVIDERS.SuuntoApp
            ? resolveSleepEffectiveStartTimeMs(data as unknown as SleepSession)
            : storedStartTimeMs;

        const timezoneOffsetSeconds = resolveSleepTimezoneOffsetSeconds(data as unknown as SleepSession);
        const localStartTimeMs = startTimeMs + ((timezoneOffsetSeconds || 0) * 1000);

        if (
            !Number.isFinite(localStartTimeMs)
            || localStartTimeMs < sleepDayMs - DAY_MS
            || localStartTimeMs >= sleepDayMs + (2 * DAY_MS)
        ) {
            return;
        }

        const vitals = data.vitals && typeof data.vitals === 'object' && !Array.isArray(data.vitals)
            ? data.vitals as Record<string, unknown>
            : {};

        const overnightHrvMs = toFinitePositiveNumber(vitals.averageHrvMs)
            ?? toFinitePositiveNumber(vitals.overnightHrvMs);

        const sourceKey = sleepEvidenceSourceKey(data as unknown as SleepSession);

        const providerUserId = typeof source.providerUserId === 'string'
            ? source.providerUserId.trim() || null
            : null;

        const key = `${provider}:${formatUtcDayKey(sleepDayMs)}`;

        const hasCanonicalNightIdentity = provider !== SLEEP_PROVIDERS.SuuntoApp
            || isIdentifiedSleepEvidenceSourceKey(provider, sourceKey);

        const candidate: TrainingSleepNightCandidate = {
            id: doc.id,
            sourceKey,
            provider,
            providerUserId,
            sleepDate: formatUtcDayKey(sleepDayMs),
            sleepDayMs,
            durationSeconds,
            startTimeMs,
            endTimeMs,
            timezoneOffsetSeconds,
            overnightHrvMs: hasCanonicalNightIdentity ? overnightHrvMs : null,
            hrvSampleCount: hasCanonicalNightIdentity ? toFiniteNumber(vitals.hrvSampleCount) : null,
            hrvSourceKey: hasCanonicalNightIdentity
                ? sleepHrvSourceKey(data as unknown as SleepSession)
                : undefined,
        };

        candidateGroups.set(key, [...(candidateGroups.get(key) || []), candidate]);
    });

    return [...candidateGroups.values()].flatMap((group): ResolvedTrainingSleepNight[] => {
        const canonicalCandidates = group[0]?.provider === SLEEP_PROVIDERS.SuuntoApp
            ? canonicalizeTrainingSuuntoSleepCandidates(group)
            : group;

        const validCandidates = canonicalCandidates.filter(candidate => (
            candidate.durationSeconds >= DERIVED_TRAINING_RECOVERY_MIN_VALID_SLEEP_SECONDS
            && candidate.durationSeconds <= DERIVED_TRAINING_RECOVERY_MAX_VALID_SLEEP_SECONDS
        ));

        if (!validCandidates.length) return [];

        const night = validCandidates.reduce((selected, candidate) => (
            keepExistingTrainingSleepCandidate(selected, candidate) ? selected : candidate
        ));

        const hrv = night.provider === SLEEP_PROVIDERS.SuuntoApp
            ? { averageHrvMs: night.overnightHrvMs, hrvSourceKey: night.hrvSourceKey }
            : aggregateNightlyHrvEvidence(group.filter(candidate => candidate.sourceKey === night.sourceKey).map(candidate => ({
                averageHrvMs: candidate.overnightHrvMs,
                hrvSampleCount: candidate.hrvSampleCount,
                hrvSourceKey: candidate.hrvSourceKey,
            })));

        return [{
            provider: night.provider,
            sleepDayMs: night.sleepDayMs,
            durationSeconds: night.durationSeconds,
            localBedtimeMinutes: night.timezoneOffsetSeconds === null
                ? null
                : resolveLocalClockMinutes(night.startTimeMs, night.timezoneOffsetSeconds),
            localWakeTimeMinutes: night.timezoneOffsetSeconds === null
                || !hasValidTrainingSleepEndTime(night.startTimeMs, night.endTimeMs)
                ? null
                : resolveLocalClockMinutes(night.endTimeMs, night.timezoneOffsetSeconds),
            overnightHrvMs: hrv.averageHrvMs,
            hrvSourceKey: hrv.hrvSourceKey,
        }];
    });
}

function keepExistingTrainingSleepCandidate(
    existing: TrainingSleepNightCandidate,
    candidate: TrainingSleepNightCandidate,
): boolean {
    const existingHasValidEndTime = hasValidTrainingSleepEndTime(existing.startTimeMs, existing.endTimeMs);
    const candidateHasValidEndTime = hasValidTrainingSleepEndTime(candidate.startTimeMs, candidate.endTimeMs);

    return existing.durationSeconds > candidate.durationSeconds
        || (existing.durationSeconds === candidate.durationSeconds
            && existing.overnightHrvMs !== null && candidate.overnightHrvMs === null)
        || (existing.durationSeconds === candidate.durationSeconds
            && (existing.overnightHrvMs !== null) === (candidate.overnightHrvMs !== null)
            && existing.timezoneOffsetSeconds !== null && candidate.timezoneOffsetSeconds === null)
        || (existing.durationSeconds === candidate.durationSeconds
            && (existing.overnightHrvMs !== null) === (candidate.overnightHrvMs !== null)
            && (existing.timezoneOffsetSeconds !== null) === (candidate.timezoneOffsetSeconds !== null)
            && existingHasValidEndTime && !candidateHasValidEndTime)
        || (existing.durationSeconds === candidate.durationSeconds
            && (existing.overnightHrvMs !== null) === (candidate.overnightHrvMs !== null)
            && (existing.timezoneOffsetSeconds !== null) === (candidate.timezoneOffsetSeconds !== null)
            && existingHasValidEndTime === candidateHasValidEndTime
            && (existing.startTimeMs < candidate.startTimeMs
                || (existing.startTimeMs === candidate.startTimeMs && existing.id.localeCompare(candidate.id) <= 0)));
}

function canonicalizeTrainingSuuntoSleepCandidates(
    candidates: readonly TrainingSleepNightCandidate[],
): TrainingSleepNightCandidate[] {
    return groupCanonicalSleepNightFragments(candidates.map(candidate => ({
        candidate,
        provider: candidate.provider,
        providerUserId: candidate.providerUserId,
        sleepDate: candidate.sleepDate,
        isNap: false,
        startTimeMs: candidate.startTimeMs,
        endTimeMs: candidate.endTimeMs,
    }))).map(group => aggregateTrainingSuuntoSleepCandidateGroup(
        group.map(item => item.candidate),
    ));
}

function aggregateTrainingSuuntoSleepCandidateGroup(
    candidates: readonly TrainingSleepNightCandidate[],
): TrainingSleepNightCandidate {
    if (candidates.length === 1) return candidates[0];

    const sorted = [...candidates].sort((left, right) => left.startTimeMs - right.startTimeMs
        || (left.endTimeMs ?? 0) - (right.endTimeMs ?? 0) || left.id.localeCompare(right.id));

    const byRecency = [...sorted].sort((left, right) => (left.endTimeMs ?? 0) - (right.endTimeMs ?? 0)
        || left.startTimeMs - right.startTimeMs || left.id.localeCompare(right.id));

    const latest = byRecency[byRecency.length - 1];
    const endTimes = sorted.flatMap(candidate => candidate.endTimeMs === null ? [] : [candidate.endTimeMs]);
    const timezoneOffsets = new Set(sorted.map(candidate => candidate.timezoneOffsetSeconds));

    const hrv = aggregateNightlyHrvEvidence(sorted.map(candidate => ({
        averageHrvMs: candidate.overnightHrvMs,
        hrvSampleCount: candidate.hrvSampleCount,
        hrvSourceKey: candidate.hrvSourceKey,
    })), { requireEveryPoint: true });

    return {
        ...latest,
        id: sorted.map(candidate => candidate.id).join('|'),
        durationSeconds: sorted.reduce((total, candidate) => total + candidate.durationSeconds, 0),
        startTimeMs: Math.min(...sorted.map(candidate => candidate.startTimeMs)),
        endTimeMs: endTimes.length === sorted.length ? Math.max(...endTimes) : null,
        timezoneOffsetSeconds: timezoneOffsets.size === 1 ? sorted[0].timezoneOffsetSeconds : null,
        overnightHrvMs: hrv.averageHrvMs,
        hrvSampleCount: hrv.hrvSampleCount ?? null,
        hrvSourceKey: hrv.hrvSourceKey,
    };
}

function resolveTrainingReadinessSleepEvidence(
    sleepDocs: readonly FirestoreQueryDocumentSnapshot[],
): ReadinessSleepEvidencePoint[] {
    const groups = new Map<string, Array<{
        point: ReadinessSleepEvidencePoint;
        providerUserId: string | null;
    }>>();

    sleepDocs.forEach((doc) => {
        const data = decodeTrainingSleepDocument(doc);

        if (!data) return;

        if (data.isNap === true) {
            return;
        }

        const source = data.source && typeof data.source === 'object' && !Array.isArray(data.source)
            ? data.source as Record<string, unknown>
            : {};

        const provider = normalizeSleepProvider(source.provider);
        const storedStartTimeMs = toFiniteNumber(data.startTimeMs);
        const endTimeMs = toFiniteNumber(data.endTimeMs);

        const sleepDayMs = endTimeMs === null
            ? null
            : resolveTrainingReadinessSleepDayMs(data, endTimeMs);

        if (!provider || sleepDayMs === null || storedStartTimeMs === null
            || endTimeMs === null
            || !Number.isFinite(new Date(storedStartTimeMs).getTime())
            || !Number.isFinite(new Date(endTimeMs).getTime())
            || endTimeMs <= storedStartTimeMs) {
            return;
        }

        const startTimeMs = provider === SLEEP_PROVIDERS.SuuntoApp
            ? resolveSleepEffectiveStartTimeMs(data as unknown as SleepSession)
            : storedStartTimeMs;

        const storedDurationSeconds = toFiniteNumber(data.durationSeconds);

        const durationSeconds = storedDurationSeconds !== null && storedDurationSeconds > 0
            ? Math.floor(storedDurationSeconds)
            : Math.max(0, Math.round((endTimeMs - startTimeMs) / 1000));

        const score = data.score && typeof data.score === 'object' && !Array.isArray(data.score)
            ? data.score as Record<string, unknown>
            : {};

        const vitals = data.vitals && typeof data.vitals === 'object' && !Array.isArray(data.vitals)
            ? data.vitals as Record<string, unknown>
            : {};

        const sourceKey = sleepEvidenceSourceKey(data as unknown as SleepSession);

        const hasCanonicalNightIdentity = provider !== SLEEP_PROVIDERS.SuuntoApp
            || isIdentifiedSleepEvidenceSourceKey(provider, sourceKey);

        const point: ReadinessSleepEvidencePoint = {
            id: doc.id,
            sleepDate: formatUtcDayKey(sleepDayMs),
            provider,
            sourceKey,
            hrvSourceKey: hasCanonicalNightIdentity
                ? sleepHrvSourceKey(data as unknown as SleepSession)
                : undefined,
            hrvSampleCount: hasCanonicalNightIdentity ? toFiniteNumber(vitals.hrvSampleCount) : null,
            startTimeMs,
            endTimeMs,
            totalSeconds: durationSeconds,
            score: toFiniteNumber(score.value),
            averageHrvMs: hasCanonicalNightIdentity
                ? toFiniteNumber(vitals.averageHrvMs) ?? toFiniteNumber(vitals.overnightHrvMs)
                : null,
            averageHeartRateBpm: toFiniteNumber(vitals.averageHeartRateBpm),
            minimumHeartRateBpm: toFiniteNumber(vitals.minimumHeartRateBpm),
            ...calculatedHeartRateSourceKeys(data as unknown as SleepSession),
        };

        point.hrvObservations = readinessHrvObservations(point);

        const providerUserId = typeof source.providerUserId === 'string'
            ? source.providerUserId.trim() || null
            : null;

        const key = JSON.stringify([
            point.sleepDate,
            point.sourceKey,
            provider === SLEEP_PROVIDERS.SuuntoApp
                && !isIdentifiedSleepEvidenceSourceKey(provider, point.sourceKey)
                ? point.id
                : null,
        ]);

        groups.set(key, [...(groups.get(key) || []), { point, providerUserId }]);
    });

    return [...groups.values()].flatMap(entries => {
        const canonicalGroups = entries[0]?.point.provider === SLEEP_PROVIDERS.SuuntoApp
            ? groupCanonicalSleepNightFragments(entries.map(entry => ({
                ...entry,
                provider: entry.point.provider,
                sleepDate: entry.point.sleepDate,
                isNap: false,
                startTimeMs: entry.point.startTimeMs ?? null,
                endTimeMs: entry.point.endTimeMs ?? null,
            })))
            : [entries];

        return canonicalGroups.map((fragmentEntries): ReadinessSleepEvidencePoint => {
            const fragmentPoints = fragmentEntries.map(entry => entry.point);

            const sortedPoints = [...fragmentPoints].sort((left, right) => (
                (left.endTimeMs || 0) - (right.endTimeMs || 0)
                || (left.startTimeMs || 0) - (right.startTimeMs || 0)
                || left.id.localeCompare(right.id)
            ));

            const latest = sortedPoints[sortedPoints.length - 1];

            const averageHeartRateValues = fragmentPoints
                .filter(point => point.averageHeartRateSourceKey === latest.averageHeartRateSourceKey)
                .map(point => point.averageHeartRateBpm)
                .filter((value): value is number => Number.isFinite(value) && (value as number) > 0);

            const minimumHeartRateValues = fragmentPoints
                .filter(point => point.minimumHeartRateSourceKey === latest.minimumHeartRateSourceKey)
                .map(point => point.minimumHeartRateBpm)
                .filter((value): value is number => Number.isFinite(value) && (value as number) > 0);

            const result: ReadinessSleepEvidencePoint = {
                ...latest,
                id: sortedPoints.map(point => point.id).join('|'),
                startTimeMs: Math.min(...fragmentPoints.map(point => point.startTimeMs as number)),
                endTimeMs: Math.max(...fragmentPoints.map(point => point.endTimeMs as number)),
                totalSeconds: fragmentPoints.reduce(
                    (total, point) => total + Math.max(0, point.totalSeconds || 0),
                    0,
                ),
                ...aggregateNightlyHrvEvidence(fragmentPoints, {
                    requireEveryPoint: latest.provider === SLEEP_PROVIDERS.SuuntoApp
                        && fragmentPoints.some(point => isSleepAverageHrvSourceKey(point.hrvSourceKey)),
                }),
                hrvObservations: undefined,
                averageHeartRateBpm: averageHeartRateValues.length
                    ? averageHeartRateValues.reduce((total, value) => total + value, 0)
                        / averageHeartRateValues.length
                    : null,
                minimumHeartRateBpm: minimumHeartRateValues.length
                    ? Math.min(...minimumHeartRateValues)
                    : null,
            };

            result.hrvObservations = readinessHrvObservations(result);

            return result;
        });
    });
}

function resolveTrainingReadinessSleepDayMs(
    data: Record<string, unknown>,
    endTimeMs: number,
): number | null {
    return resolveSleepDateDayMs(resolveSleepDisplayDate({
        ...(data as unknown as SleepSession),
        endTimeMs,
    }));
}

export function buildTrainingReadinessMetricPayload(
    loadPoints: readonly DerivedLoadPoint[],
    sourceEventCount: number,
    sleepDocs: readonly FirestoreQueryDocumentSnapshot[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedTrainingReadinessMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const firstDayMs = asOfDayMs - ((TRAINING_READINESS_HISTORY_DAYS - 1) * DAY_MS);
    const loadPointsByDay = new Map(loadPoints.map(point => [point.dayMs, point]));
    const sleepPoints = resolveTrainingReadinessSleepEvidence(sleepDocs);
    const points: DerivedTrainingReadinessMetricPayload['points'] = [];
    const legacyPoints: NonNullable<DerivedTrainingReadinessMetricPayload['legacyPoints']> = [];

    for (let dayMs = firstDayMs; dayMs <= asOfDayMs; dayMs += DAY_MS) {
        const loadPoint = loadPointsByDay.get(dayMs) || null;
        const priorLoadPoint = loadPointsByDay.get(dayMs - (7 * DAY_MS)) || null;
        const form = loadPoint ? toRoundedNumber(loadPoint.formSameDay, 4) : null;

        const rampRate = loadPoint && priorLoadPoint
            ? toRoundedNumber(loadPoint.ctl - priorLoadPoint.ctl, 4)
            : null;

        const evaluatedAtMs = dayMs === asOfDayMs
            ? nowMs
            : dayMs + DAY_MS - 1;

        const context = buildReadinessSignals({
            form,
            rampRate,
            sleepPoints,
            nowMs: evaluatedAtMs,
        });

        points.push(context ? {
            dayMs,
            ...context,
        } : {
            dayMs,
            score: null,
            label: null,
            confidence: null,
            availableSignalCount: 0,
            baselineEvidenceCount: 0,
            totalSignalCount: 4,
            form,
            rampRate,
            sleepScore: null,
            latestSleepAtMs: null,
            hrvRatio: null,
            hrvPersonalRange: null,
            averageHeartRateRatio: null,
            minimumHeartRateRatio: null,
            overnightHeartRateRatio: null,
        });
    }

    for (const point of points) {
        const evaluatedAtMs = point.dayMs === asOfDayMs ? nowMs : point.dayMs + DAY_MS - 1;

        // Frozen Sleep-only clients must not inherit a new Health-sample-derived value.
        const legacySleepPoints = sleepPoints.map(sleep => ({ ...sleep,
            averageHeartRateBpm: sleep.averageHeartRateSourceKey ? null : sleep.averageHeartRateBpm,
            minimumHeartRateBpm: sleep.minimumHeartRateSourceKey ? null : sleep.minimumHeartRateBpm }));

        const legacy = buildLegacyReadinessSignals({ form: point.form, rampRate: point.rampRate, sleepPoints: legacySleepPoints, nowMs: evaluatedAtMs });
        legacyPoints.push(legacy ? { dayMs: point.dayMs, ...legacy } : {
            dayMs: point.dayMs, form: point.form, rampRate: point.rampRate, totalSignalCount: 4,
            score: null, label: null, confidence: null, availableSignalCount: 0, baselineEvidenceCount: 0,
            sleepScore: null, latestSleepAtMs: null, hrvRatio: null,
            averageHeartRateRatio: null, minimumHeartRateRatio: null, overnightHeartRateRatio: null });
    }

    return {
        sourceEventCount,
        payload: {
            legacyPoints,
            formulaVersion: READINESS_FORMULA_VERSION,
            evidenceVersion: READINESS_EVIDENCE_VERSION,
            dayBoundary: 'UTC',
            asOfDayMs,
            generatedAtMs: nowMs,
            historyDays: TRAINING_READINESS_HISTORY_DAYS,
            points,
        },
    };
}

function resolveMedian(values: readonly number[]): number | null {
    if (!values.length) {
        return null;
    }

    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);

    return sorted.length % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;
}

interface BodyWeightWindowSummary {
    medianKg: number | null;
    recordedDayCount: number;
}

interface BodyWeightSourceObservations {
    sourceKind: DerivedBodyWeightTrendSeries['sourceKind'];
    provider: HealthProvider | null;
    sourceKey: string;
    values: Array<{ timeMs: number; value: number }>;
}

function buildBodyWeightWindowSummary(
    dailyWeights: ReadonlyMap<number, number>,
    endDayMs: number,
    dayCount: number,
): BodyWeightWindowSummary {
    const weights: number[] = [];

    for (let offset = 0; offset < dayCount; offset += 1) {
        const weight = dailyWeights.get(endDayMs - (offset * DAY_MS));

        if (weight !== undefined) {
            weights.push(weight);
        }
    }

    return {
        medianKg: resolveMedian(weights),
        recordedDayCount: weights.length,
    };
}

function resolveBodyWeightChange(
    current: BodyWeightWindowSummary,
    previous: BodyWeightWindowSummary,
): { changeKg: number | null; changePercent: number | null } {
    if (
        current.recordedDayCount < BODY_WEIGHT_MIN_COMPARABLE_DAY_COUNT
        || previous.recordedDayCount < BODY_WEIGHT_MIN_COMPARABLE_DAY_COUNT
        || current.medianKg === null
        || previous.medianKg === null
        || previous.medianKg <= 0
    ) {
        return { changeKg: null, changePercent: null };
    }

    const changeKg = current.medianKg - previous.medianKg;

    return {
        changeKg: toRoundedNumber(changeKg, 3),
        changePercent: toRoundedNumber((changeKg / previous.medianKg) * 100, 2),
    };
}

export function buildBodyWeightTrendMetricPayload(
    docs: readonly FirestoreQueryDocumentSnapshot[],
    nowMs = Date.now(),
    healthDocs: readonly FirestoreQueryDocumentSnapshot[] = [],
    hasAnyBodyWeightHealthRecord = healthDocs.length > 0,
): DerivedMetricBuildResult<DerivedBodyWeightTrendMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const observationsBySource = new Map<string, BodyWeightSourceObservations>();
    let sourceObservationCount = 0;

    healthDocs.forEach((doc) => {
        const record = (doc.data() || {}) as Partial<HealthSourceRecord>;

        if (record.kind !== HEALTH_SOURCE_RECORD_KINDS.PointMeasurement
            || !record.source
            || typeof record.source.accountKey !== 'string'
            || !Array.isArray(record.metrics)) {
            return;
        }

        const recordedAtMs = toMillis(record.endTimeMs);

        if (recordedAtMs === null || recordedAtMs > nowMs) return;
        record.metrics.forEach((storedEntry) => {
            let entry;

            try {
                entry = decodeHealthMetricSportsLibData(storedEntry);
            } catch (error) {
                if (error instanceof SportsLibDataValidationError) return;
                throw error;
            }

            const weightKg = entry.kind === 'value'
                && entry.metricId === HEALTH_METRIC_IDS.BodyWeight
                && entry.aggregation === MANUAL_HEALTH_AGGREGATION
                && typeof entry.canonical?.value === 'number'
                ? toFinitePositiveNumber(entry.canonical.value)
                : null;

            if (weightKg === null) return;
            const identity = `${record.source!.provider}:${record.source!.accountKey}`;

            const source = observationsBySource.get(identity) || {
                sourceKind: 'health-measurement' as const,
                provider: record.source!.provider,
                sourceKey: record.source!.accountKey,
                values: [],
            };

            source.values.push({ timeMs: recordedAtMs, value: weightKg });
            observationsBySource.set(identity, source);
            sourceObservationCount += 1;
        });
    });

    // Workout profile Weight is a fallback only. If any true Health measurement
    // exists, no workout-derived value enters the Training trend.
    if (!hasAnyBodyWeightHealthRecord && sourceObservationCount === 0) {
        docs.forEach((doc) => {
            const eventData = (doc.data() || {}) as Record<string, unknown>;
            const weightKg = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataWeight.type));
            const recordedAtMs = toMillis(eventData.startDate) ?? toMillis(eventData.endDate);

            if (weightKg === null || recordedAtMs === null || recordedAtMs > nowMs) return;
            const sourceKey = resolveTrainingSourceKey(eventData) || 'workout profile';
            const identity = `workout:${sourceKey}`;

            const source = observationsBySource.get(identity) || {
                sourceKind: 'workout-profile-context' as const,
                provider: null,
                sourceKey,
                values: [],
            };

            source.values.push({ timeMs: recordedAtMs, value: weightKg });
            observationsBySource.set(identity, source);
            sourceObservationCount += 1;
        });
    }

    const buildSeries = (source: BodyWeightSourceObservations): DerivedBodyWeightTrendSeries => {
        const rawWeightsByDay = new Map<number, number[]>();
        source.values.forEach(({ timeMs, value }) => {
            const dayMs = resolveUtcDayStartMs(timeMs);

            if (dayMs > asOfDayMs) return;
            rawWeightsByDay.set(dayMs, [...(rawWeightsByDay.get(dayMs) || []), value]);
        });
        const dailyWeights = new Map<number, number>();
        rawWeightsByDay.forEach((weights, dayMs) => {
            const medianKg = resolveMedian(weights);

            if (medianKg !== null) dailyWeights.set(dayMs, toRoundedNumber(medianKg, 3));
        });
        const current7d = buildBodyWeightWindowSummary(dailyWeights, asOfDayMs, BODY_WEIGHT_COMPARISON_WINDOW_DAYS);

        const previous7d = buildBodyWeightWindowSummary(
            dailyWeights,
            asOfDayMs - (BODY_WEIGHT_COMPARISON_WINDOW_DAYS * DAY_MS),
            BODY_WEIGHT_COMPARISON_WINDOW_DAYS,
        );

        const current28d = buildBodyWeightWindowSummary(dailyWeights, asOfDayMs, BODY_WEIGHT_TREND_DAYS);

        const previous28d = buildBodyWeightWindowSummary(
            dailyWeights,
            asOfDayMs - (BODY_WEIGHT_TREND_DAYS * DAY_MS),
            BODY_WEIGHT_TREND_DAYS,
        );

        const change7d = resolveBodyWeightChange(current7d, previous7d);
        const change28d = resolveBodyWeightChange(current28d, previous28d);
        const latestDay = [...dailyWeights.keys()].filter(dayMs => dayMs <= asOfDayMs).sort((a, b) => b - a)[0];
        const firstTrendDayMs = asOfDayMs - ((BODY_WEIGHT_TREND_DAYS - 1) * DAY_MS);

        const points = Array.from({ length: BODY_WEIGHT_TREND_DAYS }, (_, index) => {
            const dayMs = firstTrendDayMs + index * DAY_MS;

            return { dayMs, weightKg: dailyWeights.get(dayMs) ?? null };
        });

        return {
            sourceKind: source.sourceKind,
            provider: source.provider,
            sourceKey: source.sourceKey,
            latestWeightKg: latestDay === undefined ? null : dailyWeights.get(latestDay) ?? null,
            latestWeightDayMs: latestDay ?? null,
            median7dKg: current7d.medianKg === null ? null : toRoundedNumber(current7d.medianKg, 3),
            median28dKg: current28d.medianKg === null ? null : toRoundedNumber(current28d.medianKg, 3),
            change7dKg: change7d.changeKg,
            change7dPercent: change7d.changePercent,
            change28dKg: change28d.changeKg,
            change28dPercent: change28d.changePercent,
            recordedDayCount7d: current7d.recordedDayCount,
            recordedDayCount28d: current28d.recordedDayCount,
            points,
        };
    };

    const series = [...observationsBySource.values()]
        .map(buildSeries)
        .sort((left, right) => `${left.provider || ''}:${left.sourceKey}`.localeCompare(
            `${right.provider || ''}:${right.sourceKey}`,
        ));

    const legacy = series.length === 1 ? series[0] : null;

    const emptyPoints = Array.from({ length: BODY_WEIGHT_TREND_DAYS }, (_, index) => ({
        dayMs: asOfDayMs - ((BODY_WEIGHT_TREND_DAYS - 1 - index) * DAY_MS),
        weightKg: null,
    }));

    return {
        sourceEventCount: sourceObservationCount,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            trendDays: BODY_WEIGHT_TREND_DAYS,
            comparisonWindowDays: BODY_WEIGHT_COMPARISON_WINDOW_DAYS,
            minimumComparableDayCount: BODY_WEIGHT_MIN_COMPARABLE_DAY_COUNT,
            latestWeightKg: legacy?.latestWeightKg ?? null,
            latestWeightDayMs: legacy?.latestWeightDayMs ?? null,
            median7dKg: legacy?.median7dKg ?? null,
            median28dKg: legacy?.median28dKg ?? null,
            change7dKg: legacy?.change7dKg ?? null,
            change7dPercent: legacy?.change7dPercent ?? null,
            change28dKg: legacy?.change28dKg ?? null,
            change28dPercent: legacy?.change28dPercent ?? null,
            recordedDayCount7d: legacy?.recordedDayCount7d ?? 0,
            recordedDayCount28d: legacy?.recordedDayCount28d ?? 0,
            points: legacy?.points ?? emptyPoints,
            series,
        },
    };
}

function resolveCircularMinuteDistance(left: number, right: number): number {
    const absoluteDistance = Math.abs(left - right) % (24 * 60);

    return Math.min(absoluteDistance, (24 * 60) - absoluteDistance);
}

function resolveCircularCenterMinute(values: readonly number[]): number | null {
    if (!values.length) {
        return null;
    }

    const center = [...new Set(values)]
        .map(value => ({
            value,
            totalDistance: values.reduce(
                (total, candidate) => total + resolveCircularMinuteDistance(value, candidate),
                0,
            ),
        }))
        .sort((left, right) => left.totalDistance - right.totalDistance || left.value - right.value)[0]?.value;

    return center === undefined ? null : center;
}

function resolveBedtimeVariationMinutes(values: readonly number[]): number | null {
    const center = resolveCircularCenterMinute(values);

    if (center === null) {
        return null;
    }

    return resolveMedian(values.map(value => resolveCircularMinuteDistance(value, center)));
}

function resolveTrainingRecoveryCoverage(
    recordedNightCount: number,
    expectedNightCount: number,
): DerivedTrainingRecoveryCoverage {
    if (recordedNightCount <= 0) {
        return 'none';
    }

    const sufficientNightCount = getDerivedTrainingRecoveryMinimumComparableNights(expectedNightCount);

    return recordedNightCount >= sufficientNightCount ? 'sufficient' : 'limited';
}

function buildTrainingRecoveryWindow(
    nights: readonly ResolvedTrainingSleepNight[],
    provider: SleepProvider | null,
    windowStartDayMs: number,
    windowEndDayMs: number,
): DerivedTrainingRecoveryWindow {
    const periodDays = Math.max(1, Math.round((windowEndDayMs - windowStartDayMs) / DAY_MS) + 1);

    const selectedNights = provider
        ? nights.filter(night => night.provider === provider
            && night.sleepDayMs >= windowStartDayMs
            && night.sleepDayMs <= windowEndDayMs)
        : [];

    const hrvSources = new Set(selectedNights.filter(night => night.overnightHrvMs !== null).map(night => night.hrvSourceKey));

    const hrvValues = hrvSources.size > 1 ? []
        : selectedNights.flatMap(night => night.overnightHrvMs === null ? [] : [night.overnightHrvMs]);

    const localBedtimes = selectedNights.flatMap(
        night => night.localBedtimeMinutes === null ? [] : [night.localBedtimeMinutes],
    );

    const localSleepWindows = selectedNights.filter(
        night => night.localBedtimeMinutes !== null && night.localWakeTimeMinutes !== null,
    );

    const bedtimeVariationMinutes = localBedtimes.length >= DERIVED_TRAINING_RECOVERY_MIN_REGULARITY_NIGHTS
        ? resolveBedtimeVariationMinutes(localBedtimes)
        : null;

    return {
        periodDays,
        windowStartDayMs,
        windowEndDayMs,
        provider,
        recordedNightCount: selectedNights.length,
        expectedNightCount: periodDays,
        coverage: resolveTrainingRecoveryCoverage(selectedNights.length, periodDays),
        averageSleepSeconds: selectedNights.length >= DERIVED_TRAINING_RECOVERY_MIN_SLEEP_NIGHTS
            ? Math.round(selectedNights.reduce((sum, night) => sum + night.durationSeconds, 0) / selectedNights.length)
            : null,
        typicalLocalStartMinutes: localSleepWindows.length >= DERIVED_TRAINING_RECOVERY_MIN_REGULARITY_NIGHTS
            ? resolveCircularCenterMinute(localSleepWindows.map(night => night.localBedtimeMinutes as number))
            : null,
        typicalLocalEndMinutes: localSleepWindows.length >= DERIVED_TRAINING_RECOVERY_MIN_REGULARITY_NIGHTS
            ? resolveCircularCenterMinute(localSleepWindows.map(night => night.localWakeTimeMinutes as number))
            : null,
        bedtimeVariationMinutes: bedtimeVariationMinutes === null ? null : Math.round(bedtimeVariationMinutes),
        medianOvernightHrvMs: hrvValues.length >= DERIVED_TRAINING_RECOVERY_MIN_HRV_NIGHTS
            ? Math.round((resolveMedian(hrvValues) || 0) * 10) / 10
            : null,
        overnightHrvNightCount: hrvValues.length,
    };
}

function countTrainingRecoveryNights(
    nights: readonly ResolvedTrainingSleepNight[],
    provider: SleepProvider,
    windowStartDayMs: number,
    windowEndDayMs: number,
): number {
    return nights.filter(night => night.provider === provider
        && night.sleepDayMs >= windowStartDayMs
        && night.sleepDayMs <= windowEndDayMs).length;
}

function resolveDominantTrainingSleepProvider(
    nights: readonly ResolvedTrainingSleepNight[],
    windowStartDayMs: number,
    windowEndDayMs: number,
): SleepProvider | null {
    const candidates = TRAINING_SLEEP_PROVIDERS
        .map(provider => ({
            provider,
            count: countTrainingRecoveryNights(nights, provider, windowStartDayMs, windowEndDayMs),
        }))
        .sort((left, right) => right.count - left.count
            || TRAINING_SLEEP_PROVIDERS.indexOf(left.provider) - TRAINING_SLEEP_PROVIDERS.indexOf(right.provider));

    return candidates[0]?.count ? candidates[0].provider : null;
}

function buildTrainingRecoveryComparison(
    nights: readonly ResolvedTrainingSleepNight[],
    currentStartDayMs: number,
    currentEndDayMs: number,
    referenceStartDayMs: number,
    referenceEndDayMs: number,
): DerivedTrainingRecoveryComparison {
    const currentExpectedNights = Math.round((currentEndDayMs - currentStartDayMs) / DAY_MS) + 1;
    const referenceExpectedNights = Math.round((referenceEndDayMs - referenceStartDayMs) / DAY_MS) + 1;

    const comparableProviders = TRAINING_SLEEP_PROVIDERS.map(provider => {
        const currentCount = countTrainingRecoveryNights(nights, provider, currentStartDayMs, currentEndDayMs);
        const referenceCount = countTrainingRecoveryNights(nights, provider, referenceStartDayMs, referenceEndDayMs);

        return {
            provider,
            currentCount,
            referenceCount,
            sufficient: resolveTrainingRecoveryCoverage(currentCount, currentExpectedNights) === 'sufficient'
                && resolveTrainingRecoveryCoverage(referenceCount, referenceExpectedNights) === 'sufficient',
        };
    }).filter(candidate => candidate.sufficient)
        .sort((left, right) => Math.min(right.currentCount / currentExpectedNights, right.referenceCount / referenceExpectedNights)
            - Math.min(left.currentCount / currentExpectedNights, left.referenceCount / referenceExpectedNights)
            || (right.currentCount + right.referenceCount) - (left.currentCount + left.referenceCount)
            || TRAINING_SLEEP_PROVIDERS.indexOf(left.provider) - TRAINING_SLEEP_PROVIDERS.indexOf(right.provider));

    const sharedProvider = comparableProviders[0]?.provider || null;
    const currentProvider = sharedProvider || resolveDominantTrainingSleepProvider(nights, currentStartDayMs, currentEndDayMs);
    const referenceProvider = sharedProvider || resolveDominantTrainingSleepProvider(nights, referenceStartDayMs, referenceEndDayMs);

    const hrvSources = new Set(nights.filter(night => night.overnightHrvMs !== null && (
        (night.provider === currentProvider && night.sleepDayMs >= currentStartDayMs && night.sleepDayMs <= currentEndDayMs)
        || (night.provider === referenceProvider && night.sleepDayMs >= referenceStartDayMs && night.sleepDayMs <= referenceEndDayMs)
    )).map(night => night.hrvSourceKey));

    const comparableNights = currentProvider === referenceProvider && hrvSources.size > 1 ? nights.map(night => ({ ...night, overnightHrvMs: null })) : nights;
    const current = buildTrainingRecoveryWindow(comparableNights, currentProvider, currentStartDayMs, currentEndDayMs);
    const reference = buildTrainingRecoveryWindow(comparableNights, referenceProvider, referenceStartDayMs, referenceEndDayMs);
    const sameProvider = current.provider !== null && current.provider === reference.provider;

    return {
        current,
        reference,
        sameProvider,
        isComparable: sameProvider && current.coverage === 'sufficient' && reference.coverage === 'sufficient',
    };
}

function groupTrainingBuildActivitiesByDiscipline(
    activities: readonly DerivedTrainingActivitySource[],
): Record<DerivedTrainingDiscipline, ResolvedTrainingBuildEvent[]> {
    const grouped = createTrainingSportRecord<ResolvedTrainingBuildEvent[]>(() => []);
    activities.forEach((activity) => {
        if (isClassifiedTrainingActivitySource(activity)) {
            grouped[activity.discipline].push(activity);
        }
    });

    return grouped;
}

function buildTrainingBuildDurabilityComparisons(
    current: DerivedTrainingBuildWindow,
    benchmark: DerivedTrainingBuildWindow,
): DerivedTrainingBuildDurabilityComparison[] {
    const currentByKey = new Map(
        (current.durability?.summaries || []).map(summary => [summary.context.contextKey, summary]),
    );

    const benchmarkByKey = new Map(
        (benchmark.durability?.summaries || []).map(summary => [summary.context.contextKey, summary]),
    );

    const contextKeys = new Set([...currentByKey.keys(), ...benchmarkByKey.keys()]);

    return [...contextKeys].sort().map((contextKey) => {
        const currentSummary = currentByKey.get(contextKey) || null;
        const benchmarkSummary = benchmarkByKey.get(contextKey) || null;

        return {
            context: (currentSummary || benchmarkSummary)!.context,
            current: currentSummary,
            benchmark: benchmarkSummary,
            isComparable: (currentSummary?.sampleCount || 0) >= 2
                && (benchmarkSummary?.sampleCount || 0) >= 2,
        };
    });
}

export function buildTrainingBuildComparisonMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    benchmarkSettings: unknown,
    nowMs = Date.now(),
    sleepDocs: readonly FirestoreQueryDocumentSnapshot[] = [],
): DerivedMetricBuildResult<DerivedTrainingBuildComparisonMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const eventsByDiscipline = groupTrainingBuildActivitiesByDiscipline(activities);

    const selections = resolveTrainingBuildBenchmarkSelections(benchmarkSettings);

    const disciplines = TRAINING_DISCIPLINES.map((discipline): DerivedTrainingBuildComparisonDiscipline => {
        if (!hasTrainingSportCapability(discipline, 'best-build')) {
            return {
                discipline,
                status: 'not-configured',
                selection: null,
                current: null,
                benchmark: null,
                recovery: null,
                durabilityComparisons: [],
                suggestedRaces: [],
                suggestedEvents: [],
            };
        }

        const selection = selections[discipline] || null;
        const events = eventsByDiscipline[discipline];
        // Keep anchors that can be valid for at least the shortest supported build.
        // The dialog marks candidates unavailable as the athlete switches 8/10/12 weeks.
        // Do not narrow this list to an already saved benchmark duration: a user
        // must be able to change from 12 weeks to a newer, valid 8-week anchor.
        const shortestCurrentStartDayMs = asOfDayMs - ((8 * 7 - 1) * DAY_MS);

        const suggestedRaces = buildTrainingBuildRaceSuggestions(
            events,
            shortestCurrentStartDayMs,
            selection?.mode === 'event' ? selection.eventId : null,
        );

        const suggestedEvents = buildTrainingBuildEventSuggestions(
            events,
            shortestCurrentStartDayMs,
            selection?.mode === 'event' ? selection.eventId : null,
        );

        if (!selection) {
            return {
                discipline,
                status: 'not-configured',
                selection: null,
                current: null,
                benchmark: null,
                recovery: null,
                durabilityComparisons: [],
                suggestedRaces,
                suggestedEvents,
            };
        }

        const currentStartDayMs = asOfDayMs - ((selection.durationWeeks * 7 - 1) * DAY_MS);
        const reference = resolveTrainingBuildBenchmarkReference(selection, discipline, events, currentStartDayMs);

        if (!reference) {
            return {
                discipline,
                status: 'invalid-selection',
                selection: null,
                current: null,
                benchmark: null,
                recovery: null,
                durabilityComparisons: [],
                suggestedRaces,
                suggestedEvents,
            };
        }

        const current = buildTrainingBuildWindow(
            events,
            selection.durationWeeks,
            currentStartDayMs,
            asOfDayMs,
            nowMs,
        );

        const benchmark = buildTrainingBuildWindow(
            events,
            selection.durationWeeks,
            reference.windowStartDayMs,
            reference.windowEndDayMs,
            nowMs,
        );

        return {
            discipline,
            status: 'ready',
            selection: reference,
            current,
            benchmark,
            recovery: null,
            durabilityComparisons: buildTrainingBuildDurabilityComparisons(current, benchmark),
            suggestedRaces,
            suggestedEvents,
        };
    });

    return {
        sourceEventCount: activities.filter(isClassifiedTrainingActivitySource).length,
        payload: refreshTrainingBuildComparisonRecovery({
            intensityPolicyVersion: INTENSITY_POLICY_VERSION,
            dayBoundary: 'UTC',
            asOfDayMs,
            excludesMergedEvents: true,
            disciplines,
        }, sleepDocs),
    };
}

/** Recompute every sleep/HRV field without replaying unchanged workout history. */
export function refreshTrainingBuildComparisonRecovery(
    workout: Omit<DerivedTrainingBuildComparisonMetricPayload, 'recovery' | 'recoveryVersion'>,
    sleepDocs: readonly FirestoreQueryDocumentSnapshot[],
): DerivedTrainingBuildComparisonMetricPayload {
    const sleepNights = resolveTrainingSleepNights(sleepDocs);
    const currentStart = workout.asOfDayMs - ((TRAINING_RECOVERY_CURRENT_WINDOW_DAYS - 1) * DAY_MS);
    const referenceEnd = currentStart - DAY_MS;
    const referenceStart = referenceEnd - ((TRAINING_RECOVERY_REFERENCE_WINDOW_DAYS - 1) * DAY_MS);

    return {
        ...workout,
        recoveryVersion: DERIVED_TRAINING_BUILD_COMPARISON_RECOVERY_VERSION,
        recovery: buildTrainingRecoveryComparison(sleepNights, currentStart, workout.asOfDayMs, referenceStart, referenceEnd),
        disciplines: workout.disciplines.map(discipline => ({
            ...discipline,
            recovery: discipline.status === 'ready' && discipline.current && discipline.benchmark
                ? buildTrainingRecoveryComparison(sleepNights, discipline.current.windowStartDayMs,
                    discipline.current.windowEndDayMs, discipline.benchmark.windowStartDayMs, discipline.benchmark.windowEndDayMs)
                : null,
        })),
    };
}

interface TrainingSwimWeekAccumulator {
    activityCount: number;
    distanceMeters: number;
    weightedPaceSeconds: number;
    paceDistanceMeters: number;
    paceActivityCount: number;
    swolfSum: number;
    swolfLengthCount: number;
}

interface ResolvedTrainingSwolfLength {
    stroke: string;
    poolLengthMeters: number;
    swolf: number;
}

function createTrainingSwimWeekAccumulator(): TrainingSwimWeekAccumulator {
    return {
        activityCount: 0,
        distanceMeters: 0,
        weightedPaceSeconds: 0,
        paceDistanceMeters: 0,
        paceActivityCount: 0,
        swolfSum: 0,
        swolfLengthCount: 0,
    };
}

function resolveStoredNumericValue(value: unknown): number | null {
    const direct = toFiniteNumber(value);

    if (direct !== null) {
        return direct;
    }

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }

    return toFiniteNumber((value as Record<string, unknown>).value);
}

function resolveTrainingSwolfLengths(activityData: Record<string, unknown>): ResolvedTrainingSwolfLength[] {
    const swimLengths = Array.isArray(activityData.swimLengths) ? activityData.swimLengths : [];

    return swimLengths.flatMap((candidate): ResolvedTrainingSwolfLength[] => {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
            return [];
        }

        const row = candidate as Record<string, unknown>;

        if (toSafeString(row.type).trim().toLowerCase() !== 'active') {
            return [];
        }

        const stroke = toSafeString(row.stroke).trim().toLowerCase();
        const poolLengthMeters = resolveStoredNumericValue(row.poolLength);
        const swolf = resolveStoredNumericValue(row.swolf);

        if (!stroke || poolLengthMeters === null || poolLengthMeters <= 0 || swolf === null || swolf <= 0) {
            return [];
        }

        return [{ stroke, poolLengthMeters, swolf }];
    });
}

function getTrainingSwolfContextKey(length: Pick<ResolvedTrainingSwolfLength, 'stroke' | 'poolLengthMeters'>): string {
    return `${length.stroke}|${toRoundedNumber(length.poolLengthMeters, 3)}`;
}

export function buildTrainingSwimPerformanceMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
    nowMs = Date.now(),
): DerivedMetricBuildResult<DerivedTrainingSwimPerformanceMetricPayload> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const currentWeekStartMs = resolveUtcWeekStartMs(asOfDayMs);
    const firstWeekStartMs = currentWeekStartMs - (11 * 7 * DAY_MS);

    const swimmingActivities = activities.filter(activity => (
        activity.discipline === 'swimming'
        && activity.startMs <= nowMs
        && activity.startDayMs >= firstWeekStartMs
    ));

    const swolfContextCounts = new Map<string, { length: ResolvedTrainingSwolfLength; count: number }>();
    swimmingActivities.forEach((activity) => {
        if (resolveTrainingSwimEnvironment(activity.activityData.type) !== 'pool') {
            return;
        }

        resolveTrainingSwolfLengths(activity.activityData).forEach((length) => {
            const key = getTrainingSwolfContextKey(length);
            const existing = swolfContextCounts.get(key);
            swolfContextCounts.set(key, {
                length,
                count: (existing?.count || 0) + 1,
            });
        });
    });

    const dominantSwolfContext = [...swolfContextCounts.entries()]
        .sort((left, right) => right[1].count - left[1].count || left[0].localeCompare(right[0]))[0]?.[1] || null;

    const dominantSwolfContextKey = dominantSwolfContext
        ? getTrainingSwolfContextKey(dominantSwolfContext.length)
        : null;

    const buckets = new Map<string, TrainingSwimWeekAccumulator>();

    const getBucket = (weekStartMs: number, environment: DerivedTrainingSwimEnvironment): TrainingSwimWeekAccumulator => {
        const key = `${weekStartMs}:${environment}`;
        const bucket = buckets.get(key) || createTrainingSwimWeekAccumulator();
        buckets.set(key, bucket);

        return bucket;
    };

    swimmingActivities.forEach((activity) => {
        const environment = resolveTrainingSwimEnvironment(activity.activityData.type);
        const weekStartMs = resolveUtcWeekStartMs(activity.startDayMs);
        const bucket = getBucket(weekStartMs, environment);
        bucket.activityCount += 1;

        const distanceMeters = toFinitePositiveNumber(resolveRawStatNumericValue(activity.activityData, DataSwimDistance.type))
            ?? toFinitePositiveNumber(resolveRawStatNumericValue(activity.activityData, DataDistance.type));

        if (distanceMeters !== null) {
            bucket.distanceMeters += distanceMeters;
            const paceSecondsPer100m = toFinitePositiveNumber(resolveRawStatNumericValue(activity.activityData, DataSwimPaceAvg.type));

            if (paceSecondsPer100m !== null) {
                bucket.weightedPaceSeconds += paceSecondsPer100m * distanceMeters;
                bucket.paceDistanceMeters += distanceMeters;
                bucket.paceActivityCount += 1;
            }
        }

        if (environment === 'pool' && dominantSwolfContextKey) {
            resolveTrainingSwolfLengths(activity.activityData)
                .filter(length => getTrainingSwolfContextKey(length) === dominantSwolfContextKey)
                .forEach((length) => {
                    bucket.swolfSum += length.swolf;
                    bucket.swolfLengthCount += 1;
                });
        }
    });

    const weeks = Array.from({ length: 12 }, (_, index) => firstWeekStartMs + (index * 7 * DAY_MS))
        .flatMap(weekStartMs => (['pool', 'open-water'] as const).map((environment) => {
            const bucket = buckets.get(`${weekStartMs}:${environment}`) || createTrainingSwimWeekAccumulator();

            return {
                weekStartMs,
                environment,
                activityCount: bucket.activityCount,
                distanceMeters: toRoundedNumber(bucket.distanceMeters, 2),
                averagePaceSecondsPer100m: bucket.paceDistanceMeters > 0
                    ? toRoundedNumber(bucket.weightedPaceSeconds / bucket.paceDistanceMeters, 2)
                    : null,
                paceActivityCount: bucket.paceActivityCount,
                swolf: environment === 'pool' && bucket.swolfLengthCount > 0
                    ? toRoundedNumber(bucket.swolfSum / bucket.swolfLengthCount, 2)
                    : null,
                swolfLengthCount: environment === 'pool' ? bucket.swolfLengthCount : 0,
            };
        }));

    return {
        sourceEventCount: swimmingActivities.length,
        payload: {
            dayBoundary: 'UTC',
            asOfDayMs,
            weekCount: 12,
            excludesMergedEvents: true,
            swolfContext: dominantSwolfContext
                ? {
                    stroke: dominantSwolfContext.length.stroke,
                    poolLengthMeters: toRoundedNumber(dominantSwolfContext.length.poolLengthMeters, 3),
                }
                : null,
            weeks,
        },
    };
}

export function buildIntensityDistributionMetricPayload(
    activities: readonly DerivedTrainingActivitySource[],
): DerivedMetricBuildResult<DerivedIntensityDistributionMetricPayload> {
    const weeklyBuckets = new Map<number, {
        easySeconds: number; moderateSeconds: number; hardSeconds: number;
        powerActivityCount: number; heartRateActivityCount: number; excludedActivityCount: number;
        powerZoneSeconds: number; heartRateZoneSeconds: number;
    }>();

    const sourceEventIds = new Set<string>();
    activities.forEach(activity => {
        const weekStartMs = resolveUtcWeekStartMs(activity.startMs);

        const week = weeklyBuckets.get(weekStartMs) || {
            easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
            powerActivityCount: 0, heartRateActivityCount: 0, excludedActivityCount: 0,
            powerZoneSeconds: 0, heartRateZoneSeconds: 0,
        };

        const intensity = resolveRecordedIntensity(activity.activityData);

        if (intensity) {
            week.easySeconds += intensity.easySeconds;
            week.moderateSeconds += intensity.moderateSeconds;
            week.hardSeconds += intensity.hardSeconds;

            if (intensity.source === 'power') {
                week.powerActivityCount += 1;
                week.powerZoneSeconds += intensity.totalSeconds;
            } else {
                week.heartRateActivityCount += 1;
                week.heartRateZoneSeconds += intensity.totalSeconds;
            }

            sourceEventIds.add(activity.eventId);
        } else {
            week.excludedActivityCount += 1;
        }

        weeklyBuckets.set(weekStartMs, week);
    });
    const buckets = [...weeklyBuckets.entries()].sort((left, right) => left[0] - right[0]);

    const weeks: DerivedIntensityDistributionMetricPayload['weeks'] = buckets
        .filter(([, bucket]) => bucket.powerActivityCount + bucket.heartRateActivityCount > 0)
        .map(([weekStartMs, bucket]) => ({
            weekStartMs,
            easySeconds: toRoundedNumber(bucket.easySeconds, 2),
            moderateSeconds: toRoundedNumber(bucket.moderateSeconds, 2),
            hardSeconds: toRoundedNumber(bucket.hardSeconds, 2),
            // Legacy MCP enum denotes the dominant selected source by activity count.
            source: bucket.powerActivityCount >= bucket.heartRateActivityCount ? 'power' : 'heart-rate',
        }));

    const latestWeek = weeks[weeks.length - 1];
    const latestTotal = latestWeek ? latestWeek.easySeconds + latestWeek.moderateSeconds + latestWeek.hardSeconds : 0;

    return {
        sourceEventCount: sourceEventIds.size,
        payload: {
            intensityPolicyVersion: INTENSITY_POLICY_VERSION,
            dayBoundary: 'UTC', weeks,
            coverageWeeks: buckets.map(([weekStartMs, bucket]) => ({
                weekStartMs,
                powerActivityCount: bucket.powerActivityCount,
                heartRateActivityCount: bucket.heartRateActivityCount,
                excludedActivityCount: bucket.excludedActivityCount,
                powerZoneSeconds: toRoundedNumber(bucket.powerZoneSeconds, 2),
                heartRateZoneSeconds: toRoundedNumber(bucket.heartRateZoneSeconds, 2),
            })),
            latestWeekStartMs: latestWeek?.weekStartMs ?? null,
            latestEasyPercent: latestTotal > 0 ? toRoundedNumber((latestWeek!.easySeconds / latestTotal) * 100, 2) : null,
            latestModeratePercent: latestTotal > 0 ? toRoundedNumber((latestWeek!.moderateSeconds / latestTotal) * 100, 2) : null,
            latestHardPercent: latestTotal > 0 ? toRoundedNumber((latestWeek!.hardSeconds / latestTotal) * 100, 2) : null,
        },
    };
}

function buildEasyPercentMetricPayload(
    intensityPayload: DerivedIntensityDistributionMetricPayload,
    sourceEventCount: number,
): DerivedMetricBuildResult<DerivedEasyPercentMetricPayload> {
    const trend8Weeks = takeLatestTrendWeeks(
        intensityPayload.weeks
            .map((week) => {
                const totalSeconds = week.easySeconds + week.moderateSeconds + week.hardSeconds;

                return {
                    weekStartMs: week.weekStartMs,
                    value: totalSeconds > 0 ? toRoundedNumber((week.easySeconds / totalSeconds) * 100, 2) : null,
                };
            })
            .sort((left, right) => left.weekStartMs - right.weekStartMs),
    );

    return {
        sourceEventCount,
        payload: {
            intensityPolicyVersion: INTENSITY_POLICY_VERSION,
            dayBoundary: 'UTC',
            latestWeekStartMs: intensityPayload.latestWeekStartMs,
            value: intensityPayload.latestEasyPercent === null
                ? null
                : toRoundedNumber(intensityPayload.latestEasyPercent, 2),
            trend8Weeks,
        },
    };
}

function buildHardPercentMetricPayload(
    intensityPayload: DerivedIntensityDistributionMetricPayload,
    sourceEventCount: number,
): DerivedMetricBuildResult<DerivedHardPercentMetricPayload> {
    const trend8Weeks = takeLatestTrendWeeks(
        intensityPayload.weeks
            .map((week) => {
                const totalSeconds = week.easySeconds + week.moderateSeconds + week.hardSeconds;

                return {
                    weekStartMs: week.weekStartMs,
                    value: totalSeconds > 0 ? toRoundedNumber((week.hardSeconds / totalSeconds) * 100, 2) : null,
                };
            })
            .sort((left, right) => left.weekStartMs - right.weekStartMs),
    );

    return {
        sourceEventCount,
        payload: {
            intensityPolicyVersion: INTENSITY_POLICY_VERSION,
            dayBoundary: 'UTC',
            latestWeekStartMs: intensityPayload.latestWeekStartMs,
            value: intensityPayload.latestHardPercent === null
                ? null
                : toRoundedNumber(intensityPayload.latestHardPercent, 2),
            trend8Weeks,
        },
    };
}

function buildEfficiencyTrendMetricPayload(
    docs: readonly FirestoreQueryDocumentSnapshot[],
): DerivedMetricBuildResult<DerivedEfficiencyTrendMetricPayload> {
    const weekly = new Map<number, {
        weightedValueSum: number;
        totalDurationSeconds: number;
        sampleCount: number;
    }>();

    let sourceEventCount = 0;

    docs.forEach((doc) => {
        const eventData = (doc.data() || {}) as Record<string, unknown>;

        if (isMergedEvent(eventData)) {
            return;
        }

        const startTimeMs = toMillis(eventData.startDate);

        if (startTimeMs === null) {
            return;
        }

        const avgPower = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataPowerAvg.type));
        const avgHeartRate = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataHeartRateAvg.type));
        const durationSeconds = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataDuration.type));

        if (avgPower === null || avgHeartRate === null || durationSeconds === null) {
            return;
        }

        const ratio = avgPower / avgHeartRate;
        const weekStartMs = resolveUtcWeekStartMs(startTimeMs);

        const bucket = weekly.get(weekStartMs) || {
            weightedValueSum: 0,
            totalDurationSeconds: 0,
            sampleCount: 0,
        };

        bucket.weightedValueSum += ratio * durationSeconds;
        bucket.totalDurationSeconds += durationSeconds;
        bucket.sampleCount += 1;
        weekly.set(weekStartMs, bucket);
        sourceEventCount += 1;
    });

    const points = [...weekly.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([weekStartMs, bucket]) => ({
            weekStartMs,
            value: bucket.totalDurationSeconds > 0 ? toRoundedNumber(bucket.weightedValueSum / bucket.totalDurationSeconds, 4) : 0,
            sampleCount: bucket.sampleCount,
            totalDurationSeconds: toRoundedNumber(bucket.totalDurationSeconds, 2),
        }));

    const latestPoint = points[points.length - 1];

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            points,
            latestWeekStartMs: latestPoint?.weekStartMs ?? null,
            latestValue: latestPoint ? latestPoint.value : null,
        },
    };
}

function buildEfficiencyDelta4wMetricPayload(
    efficiencyPayload: DerivedEfficiencyTrendMetricPayload,
    sourceEventCount: number,
): DerivedMetricBuildResult<DerivedEfficiencyDelta4wMetricPayload> {
    const sortedPoints = [...(efficiencyPayload.points || [])]
        .sort((left, right) => left.weekStartMs - right.weekStartMs);

    const latestPoint = sortedPoints.length ? sortedPoints[sortedPoints.length - 1] : null;

    // Compare the latest weekly efficiency value against up to 4 previous weeks.
    const baselineWindow = latestPoint
        ? sortedPoints.slice(Math.max(0, sortedPoints.length - 5), sortedPoints.length - 1)
        : [];

    const baselineValues = baselineWindow
        .map((point) => toFinitePositiveNumber(point.value))
        .filter((value): value is number => value !== null);

    const baselineValue = baselineValues.length
        ? (baselineValues.reduce((sum, value) => sum + value, 0) / baselineValues.length)
        : null;

    const latestValue = latestPoint?.value ?? null;

    const deltaAbs = baselineValue !== null && latestValue !== null
        ? latestValue - baselineValue
        : null;

    const deltaPct = baselineValue !== null
        && baselineValue > 0
        && deltaAbs !== null
        ? (deltaAbs / baselineValue) * 100
        : null;

    return {
        sourceEventCount,
        payload: {
            dayBoundary: 'UTC',
            latestWeekStartMs: latestPoint?.weekStartMs ?? null,
            latestValue: latestValue === null ? null : toRoundedNumber(latestValue, 4),
            baselineValue: baselineValue === null ? null : toRoundedNumber(baselineValue, 4),
            baselineWeekCount: baselineValues.length,
            deltaAbs: deltaAbs === null ? null : toRoundedNumber(deltaAbs, 4),
            deltaPct: deltaPct === null ? null : toRoundedNumber(deltaPct, 2),
            trend8Weeks: takeLatestTrendWeeks(
                sortedPoints.map((point) => ({
                    weekStartMs: point.weekStartMs,
                    value: toRoundedNumber(point.value, 4),
                })),
            ),
        },
    };
}

function buildRecoveryNowMetricPayload(
    docs: readonly FirestoreQueryDocumentSnapshot[],
): DerivedMetricBuildResult<DerivedRecoveryNowMetricPayload> {
    const segments: Array<{ totalSeconds: number; endTimeMs: number }> = [];
    let latestEndTimeMs = Number.NEGATIVE_INFINITY;
    let latestWorkoutSeconds = Number.NaN;
    let ignoredOutlierCount = 0;
    let maxIgnoredRecoverySeconds = 0;

    docs.forEach((doc) => {
        const eventData = (doc.data() || {}) as Record<string, unknown>;

        if (isMergedEvent(eventData)) {
            return;
        }

        const rawRecoverySeconds = toFinitePositiveNumber(resolveRawStatNumericValue(eventData, DataRecoveryTime.type));

        if (rawRecoverySeconds !== null && rawRecoverySeconds > DERIVED_RECOVERY_MAX_SUPPORTED_SECONDS) {
            ignoredOutlierCount += 1;
            maxIgnoredRecoverySeconds = Math.max(maxIgnoredRecoverySeconds, rawRecoverySeconds);

            return;
        }

        const recoverySeconds = resolveSupportedRecoverySeconds(eventData);

        if (recoverySeconds === null) {
            return;
        }

        const endTimeMs = resolveRecoveryEventEndTimeMs(eventData);

        if (endTimeMs === null) {
            return;
        }

        if (endTimeMs >= latestEndTimeMs) {
            latestEndTimeMs = endTimeMs;
            latestWorkoutSeconds = recoverySeconds;
        }

        segments.push({
            totalSeconds: recoverySeconds,
            endTimeMs,
        });
    });

    if (ignoredOutlierCount > 0) {
        logger.warn('[derived-metrics] Ignored recovery outliers above supported maximum.', {
            ignoredOutlierCount,
            maxIgnoredRecoverySeconds,
            maxSupportedRecoverySeconds: DERIVED_RECOVERY_MAX_SUPPORTED_SECONDS,
        });
    }

    const totalSeconds = segments.reduce((sum, segment) => sum + segment.totalSeconds, 0);

    return {
        sourceEventCount: segments.length,
        payload: {
            totalSeconds,
            endTimeMs: Number.isFinite(latestEndTimeMs) ? latestEndTimeMs : 0,
            segments,
            excludesMergedEvents: true,
            latestWorkoutSeconds: Number.isFinite(latestWorkoutSeconds) ? latestWorkoutSeconds : null,
            latestWorkoutEndTimeMs: Number.isFinite(latestEndTimeMs) ? latestEndTimeMs : null,
            maxSupportedRecoverySeconds: DERIVED_RECOVERY_MAX_SUPPORTED_SECONDS,
            lookbackWindowSeconds: DERIVED_RECOVERY_LOOKBACK_WINDOW_SECONDS,
        },
    };
}

// Metric registry is the single extension point for derived builds:
// add a new kind here with source dependencies and a builder callback.
const DERIVED_METRIC_BUILD_REGISTRY: Record<DerivedMetricKind, DerivedMetricBuildDefinition> = {
    [DERIVED_METRIC_KINDS.Form]: {
        sourceDependencies: ['formDocs'],
        build: (context) => buildFormMetricPayload(context.getDailyLoadContext()),
    },
    [DERIVED_METRIC_KINDS.RecoveryNow]: {
        sourceDependencies: ['recoveryNowDocs'],
        build: (context) => buildRecoveryNowMetricPayload(context.recoveryNowDocs),
    },
    [DERIVED_METRIC_KINDS.Acwr]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            return buildAcwrMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.RampRate]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            return buildRampRateMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.MonotonyStrain]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            return buildMonotonyStrainMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.FormNow]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            return buildFormNowMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.FormPlus7d]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            return buildFormPlus7dMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.EasyPercent]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => {
            const distributionBuildResult = context.getIntensityDistributionBuildResult();

            return buildEasyPercentMetricPayload(distributionBuildResult.payload, distributionBuildResult.sourceEventCount);
        },
    },
    [DERIVED_METRIC_KINDS.HardPercent]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => {
            const distributionBuildResult = context.getIntensityDistributionBuildResult();

            return buildHardPercentMetricPayload(distributionBuildResult.payload, distributionBuildResult.sourceEventCount);
        },
    },
    [DERIVED_METRIC_KINDS.EfficiencyDelta4w]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const efficiencyTrendBuildResult = context.getEfficiencyTrendBuildResult();

            return buildEfficiencyDelta4wMetricPayload(
                efficiencyTrendBuildResult.payload,
                efficiencyTrendBuildResult.sourceEventCount,
            );
        },
    },
    [DERIVED_METRIC_KINDS.FreshnessForecast]: {
        sourceDependencies: ['formDocs'],
        build: (context) => {
            const dailyLoadContext = context.getDailyLoadContext();

            // Align "Now" semantics with Form Now KPI: forecast starts from current-day
            // decayed state (zero-load extension through today), then projects +7d.
            return buildFreshnessForecastMetricPayload(
                context.getKpiDerivedLoadPoints(),
                dailyLoadContext.sourceEventCount,
                resolveUtcDayStartMs(context.nowMs),
            );
        },
    },
    [DERIVED_METRIC_KINDS.IntensityDistribution]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getIntensityDistributionBuildResult(),
    },
    [DERIVED_METRIC_KINDS.EfficiencyTrend]: {
        sourceDependencies: ['formDocs'],
        build: (context) => context.getEfficiencyTrendBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingSummary]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getTrainingSummaryBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingCapacity]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs', 'vo2HealthDocs'],
        build: (context) => context.getTrainingCapacityBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingPowerSystems]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getTrainingPowerSystemsBuildResult(),
    },
    [DERIVED_METRIC_KINDS.PowerCurve]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getPowerCurveBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingExplanation]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getTrainingExplanationBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingDurability]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        build: (context) => context.getTrainingDurabilityBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingBuildComparison]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs', 'trainingBuildBenchmarkSettings', 'trainingBuildSleepDocs'],
        build: (context) => context.getTrainingBuildComparisonBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingReadiness]: {
        sourceDependencies: ['formDocs', 'trainingReadinessSleepDocs'],
        build: (context) => context.getTrainingReadinessBuildResult(),
    },
    [DERIVED_METRIC_KINDS.BodyWeightTrend]: {
        sourceDependencies: ['formDocs', 'bodyWeightHealthDocs'],
        build: (context) => context.getBodyWeightTrendBuildResult(),
    },
    [DERIVED_METRIC_KINDS.TrainingSwimPerformance]: {
        sourceDependencies: ['formDocs', 'trainingActivityDocs'],
        includeTrainingSwimLengths: true,
        build: (context) => context.getTrainingSwimPerformanceBuildResult(),
    },
};

function createDerivedMetricBuildExecutionContext(
    sourceDocs: DerivedMetricBuildSourceDocs,
    nowMs: number,
    options?: {
        dailyLoadContextOverride?: ReturnType<typeof buildDailyLoadContext> | null;
    },
): DerivedMetricBuildExecutionContext {
    const formDocs = sourceDocs.formDocs || [];
    const recoveryNowDocs = sourceDocs.recoveryNowDocs || [];
    const trainingBuildSleepDocs = sourceDocs.trainingBuildSleepDocs || [];
    const trainingReadinessSleepDocs = sourceDocs.trainingReadinessSleepDocs || [];
    const bodyWeightHealthDocs = sourceDocs.bodyWeightHealthDocs || [];
    const hasAnyBodyWeightHealthRecord = sourceDocs.hasAnyBodyWeightHealthRecord ?? bodyWeightHealthDocs.length > 0;
    const vo2HealthDocs = sourceDocs.vo2HealthDocs || [];

    const trainingActivities = sourceDocs.trainingActivities
        ?? joinTrainingActivitySources(sourceDocs.trainingActivityDocs || [], formDocs);

    const trainingBuildBenchmarkSettings = sourceDocs.trainingBuildBenchmarkSettings || {};

    let dailyLoadContextCache: ReturnType<typeof buildDailyLoadContext> | null = null;
    let derivedLoadPointsCache: DerivedLoadPoint[] | null = null;
    let kpiDerivedLoadPointsCache: DerivedLoadPoint[] | null = null;
    let intensityDistributionBuildResultCache: DerivedMetricBuildResult<DerivedIntensityDistributionMetricPayload> | null = null;
    let efficiencyTrendBuildResultCache: DerivedMetricBuildResult<DerivedEfficiencyTrendMetricPayload> | null = null;
    let trainingSummaryBuildResultCache: DerivedMetricBuildResult<DerivedTrainingSummaryMetricPayload> | null = null;
    let trainingCapacityBuildResultCache: DerivedMetricBuildResult<DerivedTrainingCapacityMetricPayload> | null = null;
    let trainingPowerSystemsBuildResultCache: DerivedMetricBuildResult<DerivedTrainingPowerSystemsMetricPayload> | null = null;
    let powerCurveBuildResultCache: DerivedMetricBuildResult<DerivedPowerCurveMetricPayload> | null = null;
    let trainingExplanationBuildResultCache: DerivedMetricBuildResult<DerivedTrainingExplanationMetricPayload> | null = null;
    let trainingDurabilityBuildResultCache: DerivedMetricBuildResult<DerivedTrainingDurabilityMetricPayload> | null = null;
    let trainingBuildComparisonBuildResultCache: DerivedMetricBuildResult<DerivedTrainingBuildComparisonMetricPayload> | null = null;
    let trainingReadinessBuildResultCache: DerivedMetricBuildResult<DerivedTrainingReadinessMetricPayload> | null = null;
    let bodyWeightTrendBuildResultCache: DerivedMetricBuildResult<DerivedBodyWeightTrendMetricPayload> | null = null;
    let trainingSwimPerformanceBuildResultCache: DerivedMetricBuildResult<DerivedTrainingSwimPerformanceMetricPayload> | null = null;

    const getDailyLoadContext = (): ReturnType<typeof buildDailyLoadContext> => {
        if (dailyLoadContextCache) {
            return dailyLoadContextCache;
        }

        if (options?.dailyLoadContextOverride) {
            dailyLoadContextCache = options.dailyLoadContextOverride;

            return dailyLoadContextCache;
        }

        dailyLoadContextCache = buildDailyLoadContext(formDocs);

        return dailyLoadContextCache;
    };

    const getDerivedLoadPoints = (): DerivedLoadPoint[] => {
        if (derivedLoadPointsCache) {
            return derivedLoadPointsCache;
        }

        const dailyLoadContext = getDailyLoadContext();
        derivedLoadPointsCache = buildDerivedLoadPoints(dailyLoadContext.dailyLoadsByUtcDay);

        return derivedLoadPointsCache;
    };

    const getKpiDerivedLoadPoints = (): DerivedLoadPoint[] => {
        if (kpiDerivedLoadPointsCache) {
            return kpiDerivedLoadPointsCache;
        }

        const dailyLoadContext = getDailyLoadContext();
        // KPI metrics should reflect the current training state, so we extend daily load
        // with zero-load days up to "today" while keeping source event counts untouched.
        kpiDerivedLoadPointsCache = buildDerivedLoadPoints(dailyLoadContext.dailyLoadsByUtcDay, {
            endDayMs: resolveUtcDayStartMs(nowMs),
        });

        return kpiDerivedLoadPointsCache;
    };

    const getIntensityDistributionBuildResult = (): DerivedMetricBuildResult<DerivedIntensityDistributionMetricPayload> => {
        if (intensityDistributionBuildResultCache) {
            return intensityDistributionBuildResultCache;
        }

        intensityDistributionBuildResultCache = buildIntensityDistributionMetricPayload(trainingActivities);

        return intensityDistributionBuildResultCache;
    };

    const getEfficiencyTrendBuildResult = (): DerivedMetricBuildResult<DerivedEfficiencyTrendMetricPayload> => {
        if (efficiencyTrendBuildResultCache) {
            return efficiencyTrendBuildResultCache;
        }

        efficiencyTrendBuildResultCache = buildEfficiencyTrendMetricPayload(formDocs);

        return efficiencyTrendBuildResultCache;
    };

    const getTrainingSummaryBuildResult = (): DerivedMetricBuildResult<DerivedTrainingSummaryMetricPayload> => {
        if (trainingSummaryBuildResultCache) {
            return trainingSummaryBuildResultCache;
        }

        trainingSummaryBuildResultCache = buildTrainingSummaryMetricPayload(trainingActivities, nowMs);

        return trainingSummaryBuildResultCache;
    };

    const getPowerCurveBuildResult = (): DerivedMetricBuildResult<DerivedPowerCurveMetricPayload> => {
        if (powerCurveBuildResultCache) {
            return powerCurveBuildResultCache;
        }

        powerCurveBuildResultCache = buildPowerCurveMetricPayload(trainingActivities, nowMs);

        return powerCurveBuildResultCache;
    };

    const getTrainingCapacityBuildResult = (): DerivedMetricBuildResult<DerivedTrainingCapacityMetricPayload> => {
        if (trainingCapacityBuildResultCache) {
            return trainingCapacityBuildResultCache;
        }

        trainingCapacityBuildResultCache = buildTrainingCapacityMetricPayload(
            trainingActivities,
            nowMs,
            vo2HealthDocs,
        );

        return trainingCapacityBuildResultCache;
    };

    const getTrainingPowerSystemsBuildResult = (): DerivedMetricBuildResult<DerivedTrainingPowerSystemsMetricPayload> => {
        if (trainingPowerSystemsBuildResultCache) {
            return trainingPowerSystemsBuildResultCache;
        }

        trainingPowerSystemsBuildResultCache = buildTrainingPowerSystemsMetricPayload(trainingActivities, nowMs);

        return trainingPowerSystemsBuildResultCache;
    };

    const getTrainingExplanationBuildResult = (): DerivedMetricBuildResult<DerivedTrainingExplanationMetricPayload> => {
        if (trainingExplanationBuildResultCache) {
            return trainingExplanationBuildResultCache;
        }

        trainingExplanationBuildResultCache = buildTrainingExplanationMetricPayload(
            formDocs,
            trainingActivities,
            nowMs,
        );

        return trainingExplanationBuildResultCache;
    };

    const getTrainingDurabilityBuildResult = (): DerivedMetricBuildResult<DerivedTrainingDurabilityMetricPayload> => {
        if (trainingDurabilityBuildResultCache) {
            return trainingDurabilityBuildResultCache;
        }

        trainingDurabilityBuildResultCache = buildTrainingDurabilityMetricPayload(trainingActivities, nowMs);

        return trainingDurabilityBuildResultCache;
    };

    const getTrainingBuildComparisonBuildResult = (): DerivedMetricBuildResult<DerivedTrainingBuildComparisonMetricPayload> => {
        if (trainingBuildComparisonBuildResultCache) {
            return trainingBuildComparisonBuildResultCache;
        }

        trainingBuildComparisonBuildResultCache = sourceDocs.trainingBuildWorkoutSeed ? {
            sourceEventCount: sourceDocs.trainingBuildWorkoutSeed.sourceEventCount,
            payload: refreshTrainingBuildComparisonRecovery(sourceDocs.trainingBuildWorkoutSeed.payload, trainingBuildSleepDocs),
        } : buildTrainingBuildComparisonMetricPayload(
            trainingActivities,
            trainingBuildBenchmarkSettings,
            nowMs,
            trainingBuildSleepDocs,
        );

        return trainingBuildComparisonBuildResultCache;
    };

    const getTrainingReadinessBuildResult = (): DerivedMetricBuildResult<DerivedTrainingReadinessMetricPayload> => {
        if (trainingReadinessBuildResultCache) {
            return trainingReadinessBuildResultCache;
        }

        const dailyLoadContext = getDailyLoadContext();
        trainingReadinessBuildResultCache = buildTrainingReadinessMetricPayload(
            getKpiDerivedLoadPoints(),
            dailyLoadContext.sourceEventCount,
            trainingReadinessSleepDocs,
            nowMs,
        );

        return trainingReadinessBuildResultCache;
    };

    const getBodyWeightTrendBuildResult = (): DerivedMetricBuildResult<DerivedBodyWeightTrendMetricPayload> => {
        if (bodyWeightTrendBuildResultCache) {
            return bodyWeightTrendBuildResultCache;
        }

        bodyWeightTrendBuildResultCache = buildBodyWeightTrendMetricPayload(
            formDocs,
            nowMs,
            bodyWeightHealthDocs,
            hasAnyBodyWeightHealthRecord,
        );

        return bodyWeightTrendBuildResultCache;
    };

    const getTrainingSwimPerformanceBuildResult = (): DerivedMetricBuildResult<DerivedTrainingSwimPerformanceMetricPayload> => {
        if (trainingSwimPerformanceBuildResultCache) {
            return trainingSwimPerformanceBuildResultCache;
        }

        trainingSwimPerformanceBuildResultCache = buildTrainingSwimPerformanceMetricPayload(trainingActivities, nowMs);

        return trainingSwimPerformanceBuildResultCache;
    };

    return {
        nowMs,
        formDocs,
        recoveryNowDocs,
        trainingBuildSleepDocs,
        trainingReadinessSleepDocs,
        trainingActivities,
        bodyWeightHealthDocs,
        hasAnyBodyWeightHealthRecord,
        vo2HealthDocs,
        getDailyLoadContext,
        getDerivedLoadPoints,
        getKpiDerivedLoadPoints,
        getIntensityDistributionBuildResult,
        getEfficiencyTrendBuildResult,
        getTrainingSummaryBuildResult,
        getTrainingCapacityBuildResult,
        getTrainingPowerSystemsBuildResult,
        getPowerCurveBuildResult,
        getTrainingExplanationBuildResult,
        getTrainingDurabilityBuildResult,
        getTrainingBuildComparisonBuildResult,
        getTrainingReadinessBuildResult,
        getBodyWeightTrendBuildResult,
        getTrainingSwimPerformanceBuildResult,
    };
}

export function resolveDerivedMetricSourceRequirements(
    metricKinds: readonly DerivedMetricKind[],
): {
    needsFormDocs: boolean;
    needsRecoveryNowDocs: boolean;
    needsTrainingActivityDocs: boolean;
    needsTrainingSwimLengths: boolean;
    needsTrainingBuildBenchmarkSettings: boolean;
    needsTrainingBuildSleepDocs: boolean;
    needsTrainingReadinessSleepDocs: boolean;
    needsBodyWeightHealthDocs: boolean;
    needsVo2HealthDocs: boolean;
} {
    let needsFormDocs = false;
    let needsRecoveryNowDocs = false;
    let needsTrainingActivityDocs = false;
    let needsTrainingSwimLengths = false;
    let needsTrainingBuildBenchmarkSettings = false;
    let needsTrainingBuildSleepDocs = false;
    let needsTrainingReadinessSleepDocs = false;
    let needsBodyWeightHealthDocs = false;
    let needsVo2HealthDocs = false;

    metricKinds.forEach((metricKind) => {
        const definition = DERIVED_METRIC_BUILD_REGISTRY[metricKind];

        if (!definition) {
            return;
        }

        if (definition.sourceDependencies.includes('formDocs')) {
            needsFormDocs = true;
        }

        if (definition.sourceDependencies.includes('recoveryNowDocs')) {
            needsRecoveryNowDocs = true;
        }

        if (definition.sourceDependencies.includes('trainingActivityDocs')) {
            needsTrainingActivityDocs = true;
        }

        if (definition.includeTrainingSwimLengths) {
            needsTrainingSwimLengths = true;
        }

        if (definition.sourceDependencies.includes('trainingBuildBenchmarkSettings')) {
            needsTrainingBuildBenchmarkSettings = true;
        }

        if (definition.sourceDependencies.includes('trainingBuildSleepDocs')) {
            needsTrainingBuildSleepDocs = true;
        }

        if (definition.sourceDependencies.includes('trainingReadinessSleepDocs')) {
            needsTrainingReadinessSleepDocs = true;
        }

        if (definition.sourceDependencies.includes('bodyWeightHealthDocs')) {
            needsBodyWeightHealthDocs = true;
        }

        if (definition.sourceDependencies.includes('vo2HealthDocs')) {
            needsVo2HealthDocs = true;
        }
    });

    return {
        needsFormDocs,
        needsRecoveryNowDocs,
        needsTrainingActivityDocs,
        needsTrainingSwimLengths,
        needsTrainingBuildBenchmarkSettings,
        needsTrainingBuildSleepDocs,
        needsTrainingReadinessSleepDocs,
        needsBodyWeightHealthDocs,
        needsVo2HealthDocs,
    };
}

export function areOnlyProjectionSensitiveMetricKinds(
    metricKinds: readonly DerivedMetricKind[],
): boolean {
    return metricKinds.length > 0
        && metricKinds.every(metricKind => isProjectionSensitiveMetricKind(metricKind));
}

function getCoordinatorDocRef(uid: string): FirebaseFirestore.DocumentReference {
    return admin.firestore().doc(`users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${DERIVED_METRICS_COORDINATOR_DOC_ID}`);
}

function getDerivedMetricsCollectionRef(
    db: admin.firestore.Firestore,
    uid: string,
): FirebaseFirestore.CollectionReference {
    return db
        .collection('users')
        .doc(uid)
        .collection(DERIVED_METRICS_COLLECTION_ID);
}

function getMetricDocRef(uid: string, metricKind: DerivedMetricKind): FirebaseFirestore.DocumentReference {
    return admin.firestore().doc(`users/${uid}/${DERIVED_METRICS_COLLECTION_ID}/${getDerivedMetricDocId(metricKind)}`);
}

// Private coordinator scheduling only; metric schemas and source revisions are unchanged.
const BACKGROUND_BUILD_INTERVAL_MS = 2 * 60_000;

async function backgroundBuildNotBeforeMs(
    transaction: FirebaseFirestore.Transaction, uid: string, startedAtMs: number | null, nowMs: number,
): Promise<number> {
    // Legacy/malformed clocks must never create an unbounded wait.
    if (startedAtMs === null || !Number.isFinite(startedAtMs) || startedAtMs < 0 || startedAtMs > nowMs) return nowMs;

    // Once the longest interval has elapsed, metadata cannot delay this build.
    // Avoid four billed reads and a new read-failure dependency for ordinary work.
    if (startedAtMs + Math.max(BACKGROUND_BUILD_INTERVAL_MS, IMPORT_BUILD_INTERVAL_MS) <= nowMs) return nowMs;
    const intervalMs = await derivedImportBuildIntervalMs(transaction, uid, nowMs, BACKGROUND_BUILD_INTERVAL_MS);

    return Math.max(nowMs, startedAtMs + intervalMs);
}

async function queueDerivedMetricsTask(uid: string, generation: number, notBeforeMs = 0): Promise<boolean> {
    const delaySeconds = Math.max(0, Math.ceil((notBeforeMs - Date.now()) / 1000));

    const queued = delaySeconds > 0
        ? await enqueueDerivedMetricsTask(uid, generation, delaySeconds)
        : await enqueueDerivedMetricsTask(uid, generation);

    if (queued && delaySeconds > 0) {
        logger.info('[derived-metrics] Scheduled batched rebuild.', { generation, scheduledDelaySeconds: delaySeconds });
    }

    return queued;
}

/**
 * Records an enqueue failure only while the generation that attempted the enqueue
 * is still waiting to be claimed. An enqueue can time out after Cloud Tasks has
 * accepted it, or a newer dirty-mark can replace the generation while the failure
 * path is running. In either case, an unconditional failure write would strand
 * the healthy task by changing its coordinator status away from `queued`.
 */
async function markDerivedMetricsEnqueueFailed(
    uid: string,
    generation: number,
    error: unknown,
    logContext: string,
    fallbackError: string,
): Promise<void> {
    const coordinatorRef = getCoordinatorDocRef(uid);

    const committedKinds = await admin.firestore().runTransaction(async (transaction) => {
        const coordinatorSnapshot = await transaction.get(coordinatorRef);

        if (!coordinatorSnapshot.exists) {
            return;
        }

        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, logContext, { generation })) {
            return;
        }

        const coordinator = parseCoordinator(coordinatorSnapshot.data());

        if (coordinator.generation !== generation || coordinator.status !== 'queued') {
            return;
        }

        transaction.set(coordinatorRef, {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
            status: 'failed',
            lastError: toSafeString((error as { message?: unknown } | null)?.message) || fallbackError,
            updatedAtMs: Date.now(),
        }, { merge: true });

        return coordinator.dirtyMetricKinds;
    });

    if (committedKinds) recordDerivedMetricCommit('coordinator_commit', 'enqueue_failed', committedKinds);
}

async function readDerivedMetricsWriteBlocked(
    uid: string,
    logContext: string,
    extraContext: Record<string, unknown> = {},
): Promise<boolean> {
    const deletionGuard = await getUserDeletionGuardState(admin.firestore(), uid);

    if (deletionGuard.shouldSkip) {
        logger.info(`[derived-metrics] Skipping ${logContext} because user deletion is in progress or user root is missing.`, {
            uid,
            userExists: deletionGuard.userExists,
            deletionInProgress: deletionGuard.deletionInProgress,
            ...extraContext,
        });
    }

    return deletionGuard.shouldSkip;
}

async function readDerivedMetricsWriteBlockedInTransaction(
    transaction: admin.firestore.Transaction,
    uid: string,
    logContext: string,
    extraContext: Record<string, unknown> = {},
): Promise<boolean> {
    const deletionGuard = await getUserDeletionGuardStateInTransaction(admin.firestore(), transaction, uid);

    if (deletionGuard.shouldSkip) {
        logger.info(`[derived-metrics] Skipping ${logContext} because user deletion is in progress or user root is missing.`, {
            uid,
            userExists: deletionGuard.userExists,
            deletionInProgress: deletionGuard.deletionInProgress,
            ...extraContext,
        });
    }

    return deletionGuard.shouldSkip;
}

async function cleanupDerivedMetricsAfterWriteBlock(
    db: admin.firestore.Firestore,
    uid: string,
    generation: number,
    metricKinds: readonly DerivedMetricKind[],
    logContext: string,
    deletionGuard: { userExists: boolean; deletionInProgress: boolean },
    message: string,
): Promise<AbandonDerivedMetricsProcessingAfterWriteBlockResult> {
    const normalizedMetricKinds = normalizeDerivedMetricKindsStrict(metricKinds);
    await db.recursiveDelete(getDerivedMetricsCollectionRef(db, uid));
    logger.info(message, {
        uid,
        generation,
        metricKinds: normalizedMetricKinds,
        logContext,
        userExists: deletionGuard.userExists,
        deletionInProgress: deletionGuard.deletionInProgress,
    });

    return {
        cleaned: true,
        requeued: false,
        nextGeneration: null,
        dirtyMetricKinds: normalizedMetricKinds,
    };
}

export async function isDerivedMetricsUserWriteBlocked(
    uid: string,
    logContext: string,
    extraContext: Record<string, unknown> = {},
): Promise<boolean> {
    return readDerivedMetricsWriteBlocked(uid, logContext, extraContext);
}

export async function fetchDerivedMetricsEventDocs(uid: string): Promise<FirestoreQueryDocumentSnapshot[]> {
    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection('events')
        .select(...DERIVED_METRICS_EVENT_FIELDS)
        .get();

    return attachEventTrainingLoads(uid, snapshot.docs);
}

export async function fetchDerivedMetricsActivityDocs(
    uid: string,
    options: { includeSwimLengths?: boolean } = {},
): Promise<FirestoreQueryDocumentSnapshot[]> {
    const fields = options.includeSwimLengths
        ? [...DERIVED_METRICS_ACTIVITY_FIELDS, 'swimLengths']
        : [...DERIVED_METRICS_ACTIVITY_FIELDS];

    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection('activities')
        .select(...fields)
        .get();

    return snapshot.docs;
}

export async function fetchDerivedMetricsHealthDocs(
    uid: string,
    metricId: HealthMetricId,
    startDate: string,
    endDate: string,
): Promise<FirestoreQueryDocumentSnapshot[]> {
    let query = admin.firestore()
        .collection('users')
        .doc(uid)
        .collection(HEALTH_SOURCE_RECORDS_COLLECTION_ID)
        .where('metricIds', 'array-contains', metricId)
        .where('calendarDate', '>=', startDate)
        .where('calendarDate', '<=', endDate);

    if (metricId === HEALTH_METRIC_IDS.Vo2Max) {
        // Training uses only manual VO2 references. Keep provider VO2 and unrelated
        // manual measurements outside the read budget, not just the later projection.
        query = query.where('source.sourceRecordType', '==', MANUAL_HEALTH_SOURCE_RECORD_TYPE);
    }

    const snapshot = await query
        .orderBy('calendarDate', 'asc')
        .orderBy(FieldPath.documentId(), 'asc')
        .select(
            'kind',
            'source.provider',
            'source.accountKey',
            'source.sourceRecordType',
            'calendarDate',
            'endTimeMs',
            'metrics',
            'metricIds',
        )
        .limit(DERIVED_HEALTH_SOURCE_DOCUMENT_LIMIT + 1)
        .get();

    if (snapshot.docs.length > DERIVED_HEALTH_SOURCE_DOCUMENT_LIMIT) {
        throw new Error('Derived Health source query exceeded its bounded document limit.');
    }

    return snapshot.docs;
}

export async function hasAnyDerivedMetricsHealthRecord(
    uid: string,
    metricId: HealthMetricId,
    startDate: string,
    endDate: string,
): Promise<boolean> {
    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection(HEALTH_SOURCE_RECORDS_COLLECTION_ID)
        .where('metricIds', 'array-contains', metricId)
        .where('calendarDate', '>=', startDate)
        .where('calendarDate', '<=', endDate)
        .orderBy('calendarDate', 'asc')
        .orderBy(FieldPath.documentId(), 'asc')
        .select('kind')
        .limit(1)
        .get();

    return !snapshot.empty;
}

export async function fetchTrainingBuildBenchmarkSettings(uid: string): Promise<unknown> {
    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection('config')
        .doc('settings')
        .get();

    return snapshot.data() || {};
}

interface TrainingSleepFetchRange {
    startDayMs: number;
    endDayMs: number;
}

function mergeTrainingSleepFetchRanges(
    ranges: readonly TrainingSleepFetchRange[],
): TrainingSleepFetchRange[] {
    return [...ranges]
        .sort((left, right) => left.startDayMs - right.startDayMs || left.endDayMs - right.endDayMs)
        .reduce<TrainingSleepFetchRange[]>((merged, range) => {
            const previous = merged[merged.length - 1];

            if (previous && range.startDayMs <= previous.endDayMs + DAY_MS) {
                previous.endDayMs = Math.max(previous.endDayMs, range.endDayMs);

                return merged;
            }

            merged.push({ ...range });

            return merged;
        }, []);
}

export async function fetchTrainingBuildSleepDocs(
    uid: string,
    activities: readonly DerivedTrainingActivitySource[],
    benchmarkSettings: unknown,
    nowMs = Date.now(),
    workoutSeed?: TrainingBuildWorkoutSeed | null,
): Promise<FirestoreQueryDocumentSnapshot[]> {
    const eventsByDiscipline = groupTrainingBuildActivitiesByDiscipline(activities);
    const selections = resolveTrainingBuildBenchmarkSelections(benchmarkSettings);
    const asOfDayMs = resolveUtcDayStartMs(nowMs);

    const recentStartDayMs = asOfDayMs
        - (((TRAINING_RECOVERY_CURRENT_WINDOW_DAYS + TRAINING_RECOVERY_REFERENCE_WINDOW_DAYS) - 1) * DAY_MS);

    const ranges: TrainingSleepFetchRange[] = [{ startDayMs: recentStartDayMs, endDayMs: asOfDayMs }];
    TRAINING_DISCIPLINES.forEach((discipline) => {
        if (workoutSeed) {
            const cached = workoutSeed.payload.disciplines.find(item => item.discipline === discipline);

            if (cached?.status === 'ready' && cached.current && cached.benchmark) {
                ranges.push({ startDayMs: cached.current.windowStartDayMs, endDayMs: cached.current.windowEndDayMs },
                    { startDayMs: cached.benchmark.windowStartDayMs, endDayMs: cached.benchmark.windowEndDayMs });
            }

            return;
        }

        const selection = selections[discipline];

        if (!selection) {
            return;
        }

        const currentStartDayMs = asOfDayMs - ((selection.durationWeeks * 7 - 1) * DAY_MS);

        const reference = resolveTrainingBuildBenchmarkReference(
            selection,
            discipline,
            eventsByDiscipline[discipline],
            currentStartDayMs,
        );

        if (!reference) {
            return;
        }

        ranges.push({
            startDayMs: currentStartDayMs,
            endDayMs: asOfDayMs,
        }, {
            startDayMs: reference.windowStartDayMs,
            endDayMs: reference.windowEndDayMs,
        });
    });

    const snapshots = await Promise.all(mergeTrainingSleepFetchRanges(ranges).map(range => admin.firestore()
        .collection('users')
        .doc(uid)
        .collection(SLEEP_SESSIONS_COLLECTION_ID)
        .where('sleepDate', '>=', formatUtcDayKey(range.startDayMs))
        .where('sleepDate', '<=', formatUtcDayKey(range.endDayMs))
        .select(...DERIVED_METRICS_TRAINING_SLEEP_FIELDS)
        .get()));

    const docsById = new Map<string, FirestoreQueryDocumentSnapshot>();

    for (const snapshot of snapshots) {
        const enriched = await supplementNightlyHrvSleepDocuments(uid, snapshot.docs.map(doc => ({ id: doc.id, data: doc.data() })));
        enriched.forEach(doc => docsById.set(doc.id, { id: doc.id, data: () => doc.data }));
    }

    return [...docsById.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export async function fetchTrainingReadinessSleepDocs(
    uid: string,
    nowMs = Date.now(),
): Promise<FirestoreQueryDocumentSnapshot[]> {
    const asOfDayMs = resolveUtcDayStartMs(nowMs);
    const firstHistoryDayMs = asOfDayMs - ((TRAINING_READINESS_HISTORY_DAYS - 1) * DAY_MS);
    const firstHistoryCutoffMs = firstHistoryDayMs + DAY_MS - 1;
    const earliestSleepEndMs = Math.max(0, firstHistoryCutoffMs - READINESS_SLEEP_LOOKBACK_MS);

    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection(SLEEP_SESSIONS_COLLECTION_ID)
        .where('endTimeMs', '>=', earliestSleepEndMs)
        .where('endTimeMs', '<=', nowMs)
        .select(...DERIVED_METRICS_TRAINING_READINESS_SLEEP_FIELDS)
        .get();

    const enriched = await supplementNightlyHealthSleepDocuments(uid, snapshot.docs.map(doc => ({ id: doc.id, data: doc.data() })));

    return enriched.map(doc => ({ id: doc.id, data: () => doc.data }));
}

export interface DerivedFormSnapshotSeed {
    status: string | null;
    schemaVersion: number | null;
    builtFromEventMutationVersion: number | null;
    sourceEventCount: number;
    sourceDocCount: number;
    dailyLoads: DerivedFormDailyLoadEntryWithActivityCount[];
}

export async function fetchTrainingBuildWorkoutSeed(
    uid: string, context: TrainingBuildWorkoutSeedContext,
): Promise<TrainingBuildWorkoutSeed | null> {
    const snapshot = await getMetricDocRef(uid, DERIVED_METRIC_KINDS.TrainingBuildComparison).get();

    return resolveTrainingBuildWorkoutSeed(snapshot.data(), context);
}

export async function fetchDerivedFormSnapshotSeed(uid: string): Promise<DerivedFormSnapshotSeed | null> {
    const snapshot = await getMetricDocRef(uid, DERIVED_METRIC_KINDS.Form).get();
    const data = (snapshot.data() || {}) as Record<string, unknown>;
    const payload = resolveDerivedFormMetricPayload(data.payload);

    const isCount = (value: unknown): value is number => typeof value === 'number'
        && Number.isSafeInteger(value) && value >= 0;

    // Normalization is appropriate for display, not for cache admission: dropping
    // missing/malformed entries here would silently replace real load with zero.
    if (data.entryType !== DERIVED_METRICS_ENTRY_TYPES.Snapshot || data.metricKind !== DERIVED_METRIC_KINDS.Form
        || data.status !== 'ready' || data.schemaVersion !== DERIVED_METRIC_SCHEMA_VERSION
        || !isCount(data.builtFromEventMutationVersion) || !isCount(data.sourceEventCount) || !isCount(data.sourceDocCount)
        || data.sourceDocCount < data.sourceEventCount || !payload
        || payload.dailyLoads.length > data.sourceEventCount
        || (payload.dailyLoads.length === 0) !== (data.sourceEventCount === 0)
        || !hasMatchingDerivedFormSourceEventCount(payload, data.sourceEventCount)) return null;

    return {
        status: data.status,
        schemaVersion: data.schemaVersion,
        builtFromEventMutationVersion: data.builtFromEventMutationVersion,
        sourceEventCount: data.sourceEventCount,
        sourceDocCount: data.sourceDocCount,
        dailyLoads: payload.dailyLoads.map(entry => ({
            dayMs: entry.dayMs,
            load: entry.load,
            activityCount: entry.activityCount,
        })),
    };
}

export async function fetchRecoveryLookbackEventDocs(
    uid: string,
    nowMs = Date.now(),
): Promise<FirestoreQueryDocumentSnapshot[]> {
    const lookbackStartMs = resolveRecoveryEventLookbackStartMs(nowMs);

    // Recovery-now does not need full history; a bounded lookback tied to max supported
    // recovery horizon keeps queue processing predictable on large accounts.
    // EventWriter persists sports-lib event JSON with numeric startDate/endDate epoch
    // milliseconds, so this query must use numeric comparisons.
    const snapshot = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection('events')
        .where('startDate', '>=', lookbackStartMs)
        .select(...DERIVED_METRICS_EVENT_FIELDS)
        .get();

    if (!snapshot.docs.length) {
        logger.info('[derived-metrics] Recovery lookback query returned no event docs.', {
            uid,
            lookbackStartMs,
            lookbackWindowSeconds: DERIVED_RECOVERY_LOOKBACK_WINDOW_SECONDS,
        });
    }

    return snapshot.docs;
}

/** Completion only expedites durable pending work; repeated/obsolete events cannot create a rebuild. */
export async function flushPendingDerivedMetricsAfterHistory(
    uid: string, runId: string, revision: number, options?: { repairOnly: true },
): Promise<void> {
    if (!isConnectionHistoryRunId(runId)
        || !Number.isSafeInteger(revision) || revision < 0) return;

    const result = await markDerivedMetricsDirtyAndMaybeQueue(uid, [], {
        completedHistory: { runId, revision, repairOnly: options?.repairOnly },
    });

    if (!result.accepted && result.generation !== null) throw new Error('derived_metrics_history_flush_enqueue_failed');
}

export async function markDerivedMetricsDirtyAndMaybeQueue(
    uid: string,
    requestedMetricKinds: readonly unknown[] | null | undefined,
    options?: {
        incrementEventMutationVersion?: boolean;
        // Only internal sleep/HRV ingress may preserve the workout projection.
        preserveWorkoutInputs?: boolean;
        // Automatic ingress/freshness probes batch; explicit owner edits retain priority.
        background?: boolean;
        // Internal history completion only: promote the pending union without invalidating inputs.
        completedHistory?: { runId: string; revision: number; repairOnly?: boolean };
        // Foreground preparation can expedite this exact queued generation without invalidating inputs.
        expediteGeneration?: number;
    },
    dispatch = queueDerivedMetricsTask,
): Promise<EnsureDerivedMetricsResponse> {
    const metricKinds = normalizeDerivedMetricKinds(requestedMetricKinds);

    if (!isDerivedMetricsUidAllowed(uid)) {
        logger.info('[derived-metrics] Skipping dirty-mark enqueue due to UID allowlist gate.', {
            uid,
            allowlistSize: getDerivedMetricsUidAllowlist().size,
        });

        return {
            accepted: false,
            queued: false,
            generation: null,
            metricKinds,
        };
    }

    if (await readDerivedMetricsWriteBlocked(uid, 'dirty-mark enqueue', { metricKinds })) {
        return {
            accepted: false,
            queued: false,
            generation: null,
            metricKinds,
        };
    }

    const coordinatorRef = getCoordinatorDocRef(uid);
    let nowMs = Date.now();

    let shouldEnqueue = false;
    let generationToQueue: number | null = null;
    let notBeforeMs = nowMs;
    let blockedByDeletion = false;

    await admin.firestore().runTransaction(async (transaction) => {
        // A transaction retry must not enqueue the decision from an abandoned attempt.
        shouldEnqueue = false;
        generationToQueue = null;
        blockedByDeletion = false;
        notBeforeMs = nowMs;
        const coordinatorSnapshot = await transaction.get(coordinatorRef);

        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'dirty-mark transaction', { metricKinds })) {
            blockedByDeletion = true;
            shouldEnqueue = false;
            generationToQueue = null;

            return;
        }

        // Contention may outlive another build: compare its start with the current
        // transaction time, not the timestamp when this request first arrived.
        nowMs = Date.now();
        const rawCoordinatorData = coordinatorSnapshot.data();
        const coordinator = parseCoordinator(rawCoordinatorData);
        const completedHistory = options?.completedHistory;
        const flushPending = completedHistory !== undefined || options?.expediteGeneration !== undefined;

        if (options?.expediteGeneration !== undefined) {
            const deadline = toFiniteNumber(rawCoordinatorData?.buildNotBeforeMs);

            if (!Number.isSafeInteger(options.expediteGeneration) || options.expediteGeneration <= 0
                || coordinator.generation !== options.expediteGeneration || coordinator.status !== 'queued'
                || !coordinator.dirtyMetricKinds.length || deadline === null || deadline <= nowMs) {
                generationToQueue = coordinator.generation;

                return;
            }
        }

        let historyFlushRef: FirebaseFirestore.DocumentReference | undefined;

        const recordHistoryFlush = (generation: number | null): void => {
            if (historyFlushRef && completedHistory) transaction.update(historyFlushRef, {
                derivedMetricsFlush: { revision: completedHistory.revision, generation },
            });
        };

        if (completedHistory) {
            const history = await transaction.get(admin.firestore().doc(`${CONNECTION_HISTORY_COLLECTION}/${completedHistory.runId}`));
            const current = history.data();

            if (!history.exists || current?.userID !== uid || current.processed !== true
                || current.revision !== completedHistory.revision) return;
            const receipt = current.derivedMetricsFlush;

            if (receipt?.revision === completedHistory.revision) {
                // Only the receipt event dispatches its exact, still-unclaimed
                // generation. Repeated terminal events must not race it.
                if (!completedHistory.repairOnly) return;

                if (Number.isSafeInteger(receipt.generation) && receipt.generation > 0 && receipt.generation === coordinator.generation
                    && coordinator.dirtyMetricKinds.length
                    && (coordinator.status === 'queued' || coordinator.status === 'failed')) {
                    shouldEnqueue = true;
                    generationToQueue = coordinator.generation;
                    notBeforeMs = toFiniteNumber(rawCoordinatorData?.buildNotBeforeMs) ?? 0;
                }

                return;
            }

            if (completedHistory.repairOnly) return;

            if (!isDerivedImportService(current.serviceName)) return;

            const [meta] = await transaction.getAll(admin.firestore().doc(`users/${uid}/meta/${current.serviceName}`),
                { fieldMask: ['connectionHistoryImport'] });

            const projection = meta.data()?.connectionHistoryImport;

            // A first delivery can itself be obsolete after a newer import starts.
            if (projection?.runId !== completedHistory.runId || projection.active !== false) return;
            historyFlushRef = history.ref;

            if (!coordinator.dirtyMetricKinds.length) {
                recordHistoryFlush(null);

                return;
            }
        }

        const isAlreadyQueuedOrProcessing = coordinator.status === 'queued' || coordinator.status === 'processing';

        const coordinatorLikelyStuck = isAlreadyQueuedOrProcessing
            && isDerivedMetricsCoordinatorStuck(coordinator, nowMs);

        const immediate = options?.background !== true;

        const promoteQueuedBuild = immediate && coordinator.status === 'queued'
            && typeof rawCoordinatorData?.buildNotBeforeMs === 'number'
            && rawCoordinatorData.buildNotBeforeMs > nowMs;

        const pendingImmediate = coordinator.status === 'processing'
            && (immediate || rawCoordinatorData?.pendingImmediate === true);

        const priorityChanged = pendingImmediate && rawCoordinatorData?.pendingImmediate !== true;

        // Replacing a stuck generation also fences its old worker. Carry its
        // claimed work forward before clearing processingMetricKinds below.
        const retainedMetricKinds = coordinatorLikelyStuck && coordinator.status === 'processing'
            ? mergeDerivedMetricKinds(coordinator.dirtyMetricKinds,
                resolveInFlightMetricKinds(rawCoordinatorData, coordinator.dirtyMetricKinds))
            : coordinator.dirtyMetricKinds;

        const nextDirtyMetricKinds = flushPending ? retainedMetricKinds
            : mergeDerivedMetricKinds(retainedMetricKinds, metricKinds);

        const dirtyMetricKindsChanged = !hasSameDerivedMetricKinds(coordinator.dirtyMetricKinds, nextDirtyMetricKinds);
        const shouldIncrementEventMutationVersion = options?.incrementEventMutationVersion === true;

        const nextEventMutationVersion = shouldIncrementEventMutationVersion
            ? coordinator.eventMutationVersion + 1
            : coordinator.eventMutationVersion;

        const eventMutationVersionChanged = nextEventMutationVersion !== coordinator.eventMutationVersion;

        const invalidateWorkoutInputs = !flushPending
            && (options?.preserveWorkoutInputs !== true || shouldIncrementEventMutationVersion);

        const workoutInputsVersion = readWorkoutInputsVersion(coordinatorSnapshot.data())
            + (invalidateWorkoutInputs ? 1 : 0);

        // Coalesce repeated writes during bulk updates:
        // if a user is already queued/processing and the dirty set did not change,
        // avoid writing the coordinator doc again.
        // Source mutations and explicit repairs still advance the reuse revision;
        // only repeated sleep/HRV invalidations can skip that coordinator write.
        if (isAlreadyQueuedOrProcessing
            && !dirtyMetricKindsChanged
            && !coordinatorLikelyStuck
            && !promoteQueuedBuild
            && !priorityChanged
            && !eventMutationVersionChanged
            && !invalidateWorkoutInputs) {
            shouldEnqueue = false;
            generationToQueue = coordinator.generation;
            recordHistoryFlush(coordinator.status === 'queued' ? coordinator.generation : null);

            if (historyFlushRef && coordinator.status === 'queued') {
                shouldEnqueue = true;
                notBeforeMs = toFiniteNumber(rawCoordinatorData?.buildNotBeforeMs) ?? 0;
            }

            return;
        }

        if (coordinatorLikelyStuck) {
            logger.warn('[derived-metrics] Coordinator appears stuck; forcing requeue.', {
                uid,
                status: coordinator.status,
                generation: coordinator.generation,
                requestedAtMs: coordinator.requestedAtMs,
                startedAtMs: coordinator.startedAtMs,
                updatedAtMs: coordinator.updatedAtMs,
            });
        }

        shouldEnqueue = !isAlreadyQueuedOrProcessing || coordinatorLikelyStuck || promoteQueuedBuild;
        const nextGeneration = shouldEnqueue ? coordinator.generation + 1 : coordinator.generation;
        const nextStatus = shouldEnqueue ? 'queued' : coordinator.status;
        const shouldResetLifecycleFields = shouldEnqueue;
        // A fixed deadline from the last claim, never a sliding debounce. Recovery is prompt.
        notBeforeMs = !immediate && coordinator.status === 'idle'
            ? await backgroundBuildNotBeforeMs(transaction, uid, coordinator.startedAtMs, nowMs) : nowMs;
        generationToQueue = nextGeneration;

        const coordinatorUpdatePayload: Record<string, unknown> = {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
            status: nextStatus,
            generation: nextGeneration,
            eventMutationVersion: nextEventMutationVersion,
            workoutInputsVersion,
            dirtyMetricKinds: nextDirtyMetricKinds,
            updatedAtMs: nowMs,
            pendingImmediate: shouldEnqueue ? false : pendingImmediate,
            ...(shouldResetLifecycleFields ? {
                retryFromGeneration: null,
                startedAtMs: null,
                completedAtMs: null,
                lastError: null,
                processingMetricKinds: [],
            } : {}),
        };

        // Keep queued-age stable while coalescing metadata updates so stuck queued
        // coordinators can still be detected and force-requeued.
        if (nextStatus === 'queued' && shouldEnqueue) {
            coordinatorUpdatePayload.requestedAtMs = nowMs;
            coordinatorUpdatePayload.buildNotBeforeMs = notBeforeMs;
        }

        transaction.set(coordinatorRef, coordinatorUpdatePayload, { merge: true });
        recordHistoryFlush(shouldEnqueue ? nextGeneration : null);
    });

    if (blockedByDeletion) {
        return {
            accepted: false,
            queued: false,
            generation: null,
            metricKinds,
        };
    }

    // History completion already writes a durable receipt in the same
    // transaction. Its retry-enabled Firestore event owns task creation.
    const dispatchNow = shouldEnqueue && (!options?.completedHistory || options.completedHistory.repairOnly === true);

    if (dispatchNow && generationToQueue !== null) {
        try {
            await dispatch(uid, generationToQueue, notBeforeMs);
        } catch (error) {
            logger.error('[derived-metrics] Failed to enqueue derived metrics task', {
                uid,
                generation: generationToQueue,
                error,
            });
            await markDerivedMetricsEnqueueFailed(
                uid,
                generationToQueue,
                error,
                'dirty-mark enqueue failure write',
                'enqueue_failed',
            );

            return {
                accepted: false,
                queued: false,
                generation: generationToQueue,
                metricKinds,
            };
        }
    }

    return {
        accepted: true,
        queued: dispatchNow,
        generation: generationToQueue,
        metricKinds,
    };
}

export async function startDerivedMetricsProcessing(
    uid: string,
    generation: number,
): Promise<StartDerivedMetricsProcessingResult | null> {
    const coordinatorRef = getCoordinatorDocRef(uid);
    let startedResult: StartDerivedMetricsProcessingResult | null = null;
    const followUpRetry = { generation: null as number | null, notBeforeMs: 0 };

    await admin.firestore().runTransaction(async (transaction) => {
        followUpRetry.generation = null;
        const coordinatorSnapshot = await transaction.get(coordinatorRef);

        if (!coordinatorSnapshot.exists) {
            startedResult = null;

            return;
        }

        const rawCoordinatorData = coordinatorSnapshot.data();
        const coordinator = parseCoordinator(rawCoordinatorData);

        if (coordinator.generation !== generation) {
            startedResult = null;

            // Completion may commit a successor before task creation fails (or
            // the caller times out). The predecessor's retry can dispatch only
            // that unclaimed successor, without rebuilding or advancing revisions.
            if (coordinator.generation === generation + 1
                && rawCoordinatorData?.retryFromGeneration === generation
                && (coordinator.status === 'queued' || coordinator.status === 'failed')
                && !await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'follow-up enqueue retry', { generation })) {
                followUpRetry.generation = coordinator.generation;
                followUpRetry.notBeforeMs = toFiniteNumber(rawCoordinatorData?.buildNotBeforeMs) ?? 0;
            }

            return;
        }

        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'processing claim', { generation })) {
            startedResult = null;

            return;
        }

        // Reads and transaction retries may wait behind concurrent imports. Start
        // the build interval at this claim, not at the original request's arrival.
        const nowMs = Date.now();

        if (coordinator.status === 'processing') {
            // Keep healthy in-flight generations single-flight only.
            if (!isDerivedMetricsCoordinatorStuck(coordinator, nowMs)) {
                startedResult = null;

                return;
            }

            const inFlightMetricKinds = resolveInFlightMetricKinds(
                rawCoordinatorData,
                coordinator.dirtyMetricKinds,
            );

            transaction.set(coordinatorRef, {
                entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
                status: 'processing',
                processingMetricKinds: inFlightMetricKinds,
                startedAtMs: nowMs,
                updatedAtMs: nowMs,
                lastError: null,
            }, { merge: true });
            startedResult = {
                dirtyMetricKinds: inFlightMetricKinds,
                startedAtMs: nowMs,
                eventMutationVersion: coordinator.eventMutationVersion,
                workoutInputsVersion: readWorkoutInputsVersion(rawCoordinatorData),
            };

            return;
        }

        // A thrown worker failure retains dirty kinds in failed state. Cloud Tasks
        // retries the same generation; acknowledging it here would lose that retry.
        if (coordinator.status !== 'queued' && coordinator.status !== 'failed') {
            startedResult = null;

            return;
        }

        const dirtyMetricKinds = normalizeDerivedMetricKindsStrict(coordinator.dirtyMetricKinds);

        if (!dirtyMetricKinds.length) {
            transaction.set(coordinatorRef, {
                entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
                status: 'idle',
                processingMetricKinds: [],
                updatedAtMs: nowMs,
                completedAtMs: nowMs,
                lastError: null,
            }, { merge: true });
            startedResult = null;

            return;
        }

        // Retry claims must differ even if the clock has not advanced since failure.
        const claimedAtMs = Math.max(nowMs, (coordinator.startedAtMs ?? -1) + 1);
        transaction.set(coordinatorRef, {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
            status: 'processing',
            dirtyMetricKinds: [],
            processingMetricKinds: dirtyMetricKinds,
            retryFromGeneration: null,
            pendingImmediate: false,
            buildNotBeforeMs: null,
            startedAtMs: claimedAtMs,
            updatedAtMs: nowMs,
            lastError: null,
        }, { merge: true });

        startedResult = {
            dirtyMetricKinds,
            startedAtMs: claimedAtMs,
            eventMutationVersion: coordinator.eventMutationVersion,
            workoutInputsVersion: readWorkoutInputsVersion(rawCoordinatorData),
        };
    });

    if (followUpRetry.generation !== null) {
        try {
            await queueDerivedMetricsTask(uid, followUpRetry.generation, followUpRetry.notBeforeMs);
        } catch (error) {
            await markDerivedMetricsEnqueueFailed(uid, followUpRetry.generation, error,
                'follow-up retry enqueue failure', 'enqueue_follow_up_retry_failed');
            throw error;
        }
    }

    return startedResult;
}

export async function completeDerivedMetricsProcessing(
    uid: string,
    generation: number,
    claim?: DerivedMetricsProcessingClaim,
): Promise<CompleteDerivedMetricsProcessingResult> {
    const coordinatorRef = getCoordinatorDocRef(uid);
    const nowMs = Date.now();
    let notBeforeMs = nowMs;

    let completion: CompleteDerivedMetricsProcessingResult = {
        requeued: false,
        nextGeneration: null,
        dirtyMetricKinds: [],
    };

    const observation = await admin.firestore().runTransaction(async (transaction) => {
        // Firestore may retry after another attempt completes or replaces this claim.
        completion = { requeued: false, nextGeneration: null, dirtyMetricKinds: [] };
        const coordinatorSnapshot = await transaction.get(coordinatorRef);

        if (!coordinatorSnapshot.exists) {
            return;
        }

        const coordinator = parseCoordinator(coordinatorSnapshot.data());

        if (coordinator.generation !== generation || (claim && !matchesProcessingClaim(coordinatorSnapshot.data(), claim))) {
            return;
        }

        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'processing completion', { generation })) {
            return;
        }

        const pendingDirtyMetricKinds = normalizeDerivedMetricKindsStrict(coordinator.dirtyMetricKinds);

        if (pendingDirtyMetricKinds.length) {
            const nextGeneration = coordinator.generation + 1;
            notBeforeMs = coordinatorSnapshot.data()?.pendingImmediate === true
                ? nowMs : await backgroundBuildNotBeforeMs(transaction, uid, coordinator.startedAtMs, nowMs);
            transaction.set(coordinatorRef, {
                entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
                status: 'queued',
                generation: nextGeneration,
                retryFromGeneration: generation,
                dirtyMetricKinds: pendingDirtyMetricKinds,
                processingMetricKinds: [],
                pendingImmediate: false,
                buildNotBeforeMs: notBeforeMs,
                requestedAtMs: nowMs,
                updatedAtMs: nowMs,
                completedAtMs: null,
            }, { merge: true });
            completion = {
                requeued: true,
                nextGeneration,
                dirtyMetricKinds: pendingDirtyMetricKinds,
            };

            return { outcome: 'requeued' as const, kinds: pendingDirtyMetricKinds };
        }

        transaction.set(coordinatorRef, {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
            status: 'idle',
            dirtyMetricKinds: [],
            processingMetricKinds: [],
            pendingImmediate: false,
            buildNotBeforeMs: null,
            updatedAtMs: nowMs,
            completedAtMs: nowMs,
            lastError: null,
        }, { merge: true });
        completion = {
            requeued: false,
            nextGeneration: null,
            dirtyMetricKinds: [],
        };

        return { outcome: 'settled' as const,
            kinds: coordinatorSnapshot.data()?.processingMetricKinds };
    });

    if (observation) recordDerivedMetricCommit('coordinator_commit', observation.outcome, observation.kinds);

    if (completion.requeued && completion.nextGeneration !== null) {
        try {
            if (await readDerivedMetricsWriteBlocked(uid, 'follow-up task enqueue', {
                generation,
                nextGeneration: completion.nextGeneration,
            })) {
                return completion;
            }

            await queueDerivedMetricsTask(uid, completion.nextGeneration, notBeforeMs);
        } catch (error) {
            logger.error('[derived-metrics] Failed to enqueue follow-up derived metrics task', {
                uid,
                generation,
                nextGeneration: completion.nextGeneration,
                error,
            });
            await markDerivedMetricsEnqueueFailed(
                uid,
                completion.nextGeneration,
                error,
                'follow-up enqueue failure write',
                'enqueue_follow_up_failed',
            );
            throw error;
        }
    }

    return completion;
}

export async function abandonDerivedMetricsProcessingAfterWriteBlock(
    uid: string,
    generation: number,
    processedMetricKinds: readonly DerivedMetricKind[],
    logContext: string,
    claim?: DerivedMetricsProcessingClaim,
): Promise<AbandonDerivedMetricsProcessingAfterWriteBlockResult> {
    const db = admin.firestore();
    const normalizedMetricKinds = normalizeDerivedMetricKindsStrict(processedMetricKinds);
    const deletionGuard = await getUserDeletionGuardState(db, uid);

    if (deletionGuard.shouldSkip) {
        return cleanupDerivedMetricsAfterWriteBlock(
            db,
            uid,
            generation,
            normalizedMetricKinds,
            logContext,
            deletionGuard,
            '[derived-metrics] Cleaned up derived metrics after processing write block.',
        );
    }

    const coordinatorRef = getCoordinatorDocRef(uid);
    const nowMs = Date.now();
    let notBeforeMs = nowMs;

    let requeueResult: AbandonDerivedMetricsProcessingAfterWriteBlockResult = {
        cleaned: false,
        requeued: false,
        nextGeneration: null,
        dirtyMetricKinds: normalizedMetricKinds,
    };

    const tryRequeueClaimedWork = async (): Promise<AbandonRequeueAttemptState> => {
        let attemptState: AbandonRequeueAttemptState = 'noop';

        await db.runTransaction(async (transaction) => {
            // A retried transaction may find that completion/promotion already won.
            // Never enqueue an abandoned attempt with its older (possibly delayed) decision.
            attemptState = 'noop';
            notBeforeMs = nowMs;
            requeueResult = { cleaned: false, requeued: false, nextGeneration: null,
                dirtyMetricKinds: normalizedMetricKinds };
            const coordinatorSnapshot = await transaction.get(coordinatorRef);

            if (!coordinatorSnapshot.exists) {
                return;
            }

            const coordinator = parseCoordinator(coordinatorSnapshot.data());

            if (coordinator.generation !== generation || coordinator.status !== 'processing'
                || (claim && !matchesProcessingClaim(coordinatorSnapshot.data(), claim))) {
                return;
            }

            if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'processing write-block abandon', {
                generation,
                metricKinds: normalizedMetricKinds,
                logContext,
            })) {
                attemptState = 'blocked';

                return;
            }

            const retainedDirtyMetricKinds = mergeDerivedMetricKinds(
                normalizeDerivedMetricKindsStrict(coordinator.dirtyMetricKinds),
                normalizedMetricKinds,
            );

            if (!retainedDirtyMetricKinds.length) {
                transaction.set(coordinatorRef, {
                    entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
                    status: 'idle',
                    dirtyMetricKinds: [],
                    processingMetricKinds: [],
                    updatedAtMs: nowMs,
                    completedAtMs: nowMs,
                    lastError: null,
                }, { merge: true });
                requeueResult = {
                    cleaned: false,
                    requeued: false,
                    nextGeneration: null,
                    dirtyMetricKinds: [],
                };
                attemptState = 'cleared-empty';

                return;
            }

            const nextGeneration = coordinator.generation + 1;
            notBeforeMs = coordinatorSnapshot.data()?.pendingImmediate === true
                ? nowMs : await backgroundBuildNotBeforeMs(transaction, uid, coordinator.startedAtMs, nowMs);
            transaction.set(coordinatorRef, {
                entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
                status: 'queued',
                generation: nextGeneration,
                retryFromGeneration: generation,
                dirtyMetricKinds: retainedDirtyMetricKinds,
                processingMetricKinds: [],
                pendingImmediate: false,
                buildNotBeforeMs: notBeforeMs,
                requestedAtMs: nowMs,
                startedAtMs: null,
                completedAtMs: null,
                updatedAtMs: nowMs,
                lastError: `write_blocked_after_claim:${logContext}`,
            }, { merge: true });
            requeueResult = {
                cleaned: false,
                requeued: true,
                nextGeneration,
                dirtyMetricKinds: retainedDirtyMetricKinds,
            };
            attemptState = 'requeued';
        });

        return attemptState;
    };

    let requeueAttemptState = await tryRequeueClaimedWork();

    if (requeueAttemptState === 'blocked') {
        const latestDeletionGuard = await getUserDeletionGuardState(db, uid);

        if (latestDeletionGuard.shouldSkip) {
            return cleanupDerivedMetricsAfterWriteBlock(
                db,
                uid,
                generation,
                normalizedMetricKinds,
                logContext,
                latestDeletionGuard,
                '[derived-metrics] Cleaned up derived metrics after transactional write block.',
            );
        }

        requeueAttemptState = await tryRequeueClaimedWork();

        if (requeueAttemptState === 'blocked') {
            throw new Error('derived_metrics_write_block_changed_during_abandon');
        }
    }

    if (requeueResult.requeued && requeueResult.nextGeneration !== null) {
        try {
            const enqueueDeletionGuard = await getUserDeletionGuardState(db, uid);

            if (enqueueDeletionGuard.shouldSkip) {
                return cleanupDerivedMetricsAfterWriteBlock(
                    db,
                    uid,
                    generation,
                    requeueResult.dirtyMetricKinds,
                    logContext,
                    enqueueDeletionGuard,
                    '[derived-metrics] Cleaned up derived metrics before write-block follow-up enqueue.',
                );
            }

            await queueDerivedMetricsTask(uid, requeueResult.nextGeneration, notBeforeMs);
        } catch (error) {
            logger.error('[derived-metrics] Failed to enqueue write-block follow-up derived metrics task', {
                uid,
                generation,
                nextGeneration: requeueResult.nextGeneration,
                metricKinds: requeueResult.dirtyMetricKinds,
                logContext,
                error,
            });
            const enqueueFailureDeletionGuard = await getUserDeletionGuardState(db, uid);

            if (enqueueFailureDeletionGuard.shouldSkip) {
                return cleanupDerivedMetricsAfterWriteBlock(
                    db,
                    uid,
                    generation,
                    requeueResult.dirtyMetricKinds,
                    logContext,
                    enqueueFailureDeletionGuard,
                    '[derived-metrics] Cleaned up derived metrics after write-block follow-up enqueue failure.',
                );
            }

            await markDerivedMetricsEnqueueFailed(
                uid,
                requeueResult.nextGeneration,
                error,
                'write-block follow-up enqueue failure',
                'enqueue_write_block_follow_up_failed',
            );
            throw error;
        }
    }

    return requeueResult;
}

export async function failDerivedMetricsProcessing(
    uid: string,
    generation: number,
    error: unknown,
    processedMetricKinds: readonly DerivedMetricKind[],
    claim?: DerivedMetricsProcessingClaim,
): Promise<void> {
    const coordinatorRef = getCoordinatorDocRef(uid);
    const nowMs = Date.now();
    const errorMessage = toSafeString((error as { message?: unknown } | null)?.message) || toSafeString(error) || 'unknown_error';

    const committedKinds = await admin.firestore().runTransaction(async (transaction) => {
        const coordinatorSnapshot = await transaction.get(coordinatorRef);

        if (!coordinatorSnapshot.exists) {
            return;
        }

        const coordinator = parseCoordinator(coordinatorSnapshot.data());

        if (coordinator.generation !== generation || (claim && !matchesProcessingClaim(coordinatorSnapshot.data(), claim))) {
            return;
        }

        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'processing failure', { generation })) {
            return;
        }

        const retainedDirtyMetricKinds = mergeDerivedMetricKinds(
            normalizeDerivedMetricKindsStrict(coordinator.dirtyMetricKinds),
            normalizeDerivedMetricKindsStrict(processedMetricKinds),
        );

        transaction.set(coordinatorRef, {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Coordinator,
            status: 'failed',
            dirtyMetricKinds: retainedDirtyMetricKinds,
            processingMetricKinds: [],
            lastError: errorMessage,
            updatedAtMs: nowMs,
        }, { merge: true });

        return normalizeDerivedMetricKindsStrict(processedMetricKinds);
    });

    if (committedKinds) recordDerivedMetricCommit('coordinator_commit', 'failed', committedKinds);
}

async function commitDerivedMetricSnapshotWrites(
    uid: string,
    writes: readonly { metricKind: DerivedMetricKind; data: Record<string, unknown> }[],
    claim?: DerivedMetricsProcessingClaim,
): Promise<boolean> {
    const committed = await admin.firestore().runTransaction(async transaction => {
        if (claim) {
            const coordinator = await transaction.get(getCoordinatorDocRef(uid));

            if (!coordinator.exists || !matchesProcessingClaim(coordinator.data(), claim)) return false;
        }

        // The deletion guard participates in the same commit, including transaction retries.
        if (await readDerivedMetricsWriteBlockedInTransaction(transaction, uid, 'snapshot commit')) return false;

        for (const write of writes) {
            transaction.set(getMetricDocRef(uid, write.metricKind), write.data, { merge: true });
        }

        return true;
    });

    if (committed) {
        for (const outcome of ['ready', 'failed'] as const) {
            const kinds = writes.filter(write => write.data.status === outcome).map(write => write.metricKind);

            if (kinds.length) recordDerivedMetricCommit('snapshot_commit', outcome, kinds);
        }
    }

    return committed;
}

export async function markDerivedMetricSnapshotsBuilding(
    uid: string,
    metricKinds: readonly DerivedMetricKind[],
    claim?: DerivedMetricsProcessingClaim,
): Promise<boolean> {
    if (await readDerivedMetricsWriteBlocked(uid, 'snapshot building write', { metricKinds })) {
        return false;
    }

    const nowMs = Date.now();

    return commitDerivedMetricSnapshotWrites(uid, metricKinds.map(metricKind => ({ metricKind, data: {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Snapshot,
            metricKind,
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            status: 'building',
            updatedAtMs: nowMs,
            lastError: null,
        } })), claim);
}

export async function markDerivedMetricSnapshotsFailed(
    uid: string,
    metricKinds: readonly DerivedMetricKind[],
    error: unknown,
    claim?: DerivedMetricsProcessingClaim,
): Promise<void> {
    if (await readDerivedMetricsWriteBlocked(uid, 'snapshot failure write', { metricKinds })) {
        return;
    }

    const nowMs = Date.now();
    const errorMessage = toSafeString((error as { message?: unknown } | null)?.message) || toSafeString(error) || 'unknown_error';
    await commitDerivedMetricSnapshotWrites(uid, metricKinds.map(metricKind => ({ metricKind, data: {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Snapshot,
            metricKind,
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            status: 'failed',
            updatedAtMs: nowMs,
            lastError: errorMessage,
        } })), claim);
}

export async function writeDerivedMetricSnapshotsReady(
    uid: string,
    metricKinds: readonly DerivedMetricKind[],
    sourceDocs: DerivedMetricBuildSourceDocs,
    options?: {
        buildAtMs?: number | null;
        builtFromEventMutationVersion?: number | null;
        formDailyLoads?: readonly DerivedFormDailyLoadEntryWithActivityCount[] | null;
        formSourceEventCount?: number | null;
        formSourceDocCount?: number | null;
        workoutInputsVersion?: number;
        claim?: DerivedMetricsProcessingClaim;
    },
): Promise<boolean> {
    if (await readDerivedMetricsWriteBlocked(uid, 'snapshot ready write', { metricKinds })) {
        return false;
    }

    const nowMs = Number.isFinite(options?.buildAtMs)
        ? options?.buildAtMs as number
        : Date.now();

    const writes: { metricKind: DerivedMetricKind; data: Record<string, unknown> }[] = [];
    const normalizedFormDailyLoads = normalizeDerivedFormDailyLoadsWithActivityCounts(options?.formDailyLoads || []);

    const hasDailyLoadContextOverride = normalizedFormDailyLoads.length > 0
        || Number.isFinite(options?.formSourceEventCount)
        || Number.isFinite(options?.formSourceDocCount);

    const overrideFormSourceEventCount = Number.isFinite(options?.formSourceEventCount)
        ? Math.max(0, Math.floor(options?.formSourceEventCount as number))
        : 0;

    if (
        hasDailyLoadContextOverride
        && normalizedFormDailyLoads.reduce((total, entry) => total + entry.activityCount, 0)
            !== overrideFormSourceEventCount
    ) {
        throw new Error('Derived Form daily activity counts must match sourceEventCount.');
    }

    const dailyLoadContextOverride = hasDailyLoadContextOverride
        ? buildDailyLoadContextFromDailyLoads(normalizedFormDailyLoads, overrideFormSourceEventCount)
        : null;

    const formSourceDocCount = Number.isFinite(options?.formSourceDocCount)
        ? Math.max(0, Math.floor(options?.formSourceDocCount as number))
        : (sourceDocs.formDocs?.length || 0);

    const recoveryNowSourceDocCount = sourceDocs.recoveryNowDocs?.length || 0;
    const trainingActivitySourceDocCount = sourceDocs.trainingActivityDocs?.length || 0;
    const trainingBuildSleepSourceDocCount = sourceDocs.trainingBuildSleepDocs?.length || 0;
    const trainingReadinessSleepSourceDocCount = sourceDocs.trainingReadinessSleepDocs?.length || 0;
    const bodyWeightHealthSourceDocCount = sourceDocs.bodyWeightHealthDocs?.length || 0;
    const vo2HealthSourceDocCount = sourceDocs.vo2HealthDocs?.length || 0;

    const buildContext = createDerivedMetricBuildExecutionContext(sourceDocs, nowMs, {
        dailyLoadContextOverride,
    });

    const builtFromEventMutationVersion = Number.isFinite(options?.builtFromEventMutationVersion)
        ? Math.max(0, Math.floor(options?.builtFromEventMutationVersion as number))
        : null;

    const resolveSourceDocCountForDependencies = (
        sourceDependencies: readonly DerivedMetricBuildSourceDependency[],
    ): number => {
        let sourceDocCount = 0;

        if (sourceDependencies.includes('formDocs')) {
            sourceDocCount += formSourceDocCount;
        }

        if (sourceDependencies.includes('recoveryNowDocs')) {
            sourceDocCount += recoveryNowSourceDocCount;
        }

        if (sourceDependencies.includes('trainingActivityDocs')) {
            sourceDocCount += trainingActivitySourceDocCount;
        }

        if (sourceDependencies.includes('trainingBuildBenchmarkSettings')) {
            sourceDocCount += 1;
        }

        if (sourceDependencies.includes('trainingBuildSleepDocs')) {
            sourceDocCount += trainingBuildSleepSourceDocCount;
        }

        if (sourceDependencies.includes('trainingReadinessSleepDocs')) {
            sourceDocCount += trainingReadinessSleepSourceDocCount;
        }

        if (sourceDependencies.includes('bodyWeightHealthDocs')) {
            sourceDocCount += bodyWeightHealthSourceDocCount;
        }

        if (sourceDependencies.includes('vo2HealthDocs')) {
            sourceDocCount += vo2HealthSourceDocCount;
        }

        return sourceDocCount;
    };

    const persistBuildResult = <TPayload>(
        metricKind: DerivedMetricKind,
        buildResult: DerivedMetricBuildResult<TPayload>,
        sourceDocCount: number,
    ): void => {
        const workoutSeed = sourceDocs.trainingBuildWorkoutSeed;
        const isBuildComparison = metricKind === DERIVED_METRIC_KINDS.TrainingBuildComparison;

        const workoutInputsReuse = isBuildComparison && Number.isSafeInteger(options?.workoutInputsVersion)
            ? workoutSeed?.metadata ?? createTrainingBuildWorkoutSeedMetadata(
                buildResult.payload as DerivedTrainingBuildComparisonMetricPayload,
                { sourceVersion: options!.workoutInputsVersion!, nowMs,
                    settingsKey: trainingBuildSettingsKey(resolveTrainingBuildBenchmarkSelections(sourceDocs.trainingBuildBenchmarkSettings)) },
                buildContext.trainingActivities.map(activity => activity.startMs), formSourceDocCount, trainingActivitySourceDocCount,
            ) : null;

        // Source counts describe the result's inputs; worker logs separately count actual reads.
        const persistedSourceDocCount = isBuildComparison && workoutSeed
            ? workoutSeed.metadata.formSourceDocCount + workoutSeed.metadata.activitySourceDocCount + 1 + trainingBuildSleepSourceDocCount
            : sourceDocCount;

        const snapshotData: Record<string, unknown> = {
            entryType: DERIVED_METRICS_ENTRY_TYPES.Snapshot,
            metricKind,
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            status: 'ready',
            updatedAtMs: nowMs,
            builtFromEventMutationVersion,
            sourceEventCount: buildResult.sourceEventCount,
            sourceDocCount: persistedSourceDocCount,
            payload: buildResult.payload,
            lastError: null,
            ...(isBuildComparison ? { workoutInputsReuse } : {}),
            ...(metricKind === DERIVED_METRIC_KINDS.TrainingPowerSystems ? {
                legacyPowerSystemsPolicy1: buildLegacyTrainingPowerSystemsMetricPayload(buildContext.trainingActivities, nowMs).payload,
            } : {}),
        };

        if (metricKind === DERIVED_METRIC_KINDS.TrainingPowerSystems
            && Buffer.byteLength(JSON.stringify(snapshotData), 'utf8') > DERIVED_TRAINING_POWER_SYSTEMS_MAX_SNAPSHOT_BYTES) {
            throw new Error('Power-system snapshot exceeds its fixed storage bound.');
        }

        writes.push({ metricKind, data: snapshotData });
    };

    metricKinds.forEach((metricKind) => {
        const definition = DERIVED_METRIC_BUILD_REGISTRY[metricKind];

        if (!definition) {
            return;
        }

        const buildResult = definition.build(buildContext);
        const sourceDocCount = resolveSourceDocCountForDependencies(definition.sourceDependencies);
        persistBuildResult(metricKind, buildResult, sourceDocCount);
    });

    return commitDerivedMetricSnapshotWrites(uid, writes, options?.claim);
}

export function getDefaultDerivedMetricKindsForDashboard(): DerivedMetricKind[] {
    return [...DEFAULT_DERIVED_METRIC_KINDS];
}
