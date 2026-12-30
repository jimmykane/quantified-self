import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import * as logger from 'firebase-functions/logger';
import { CLOUD_TASK_RETRY_CONFIG } from '../shared/queue-config';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { DERIVED_METRIC_KINDS, DERIVED_METRIC_SCHEMA_VERSION } from '../../../shared/derived-metrics';
import { HEALTH_METRIC_IDS } from '../../../shared/health';
import {
    abandonDerivedMetricsProcessingAfterWriteBlock,
    areOnlyProjectionSensitiveMetricKinds,
    completeDerivedMetricsProcessing,
    failDerivedMetricsProcessing,
    fetchDerivedFormSnapshotSeed,
    fetchDerivedMetricsActivityDocs,
    fetchDerivedMetricsEventDocs,
    fetchDerivedMetricsHealthDocs,
    hasAnyDerivedMetricsHealthRecord,
    fetchRecoveryLookbackEventDocs,
    fetchTrainingBuildBenchmarkSettings,
    fetchTrainingBuildWorkoutSeed,
    fetchTrainingBuildSleepDocs,
    fetchTrainingReadinessSleepDocs,
    getDerivedRecoveryLookbackWindowSeconds,
    isDerivedMetricsUserWriteBlocked,
    joinTrainingActivitySources,
    markDerivedMetricSnapshotsBuilding,
    markDerivedMetricSnapshotsFailed,
    resolveDerivedMetricSourceRequirements,
    resolveTrainingBuildBenchmarkSelections,
    startDerivedMetricsProcessing,
    writeDerivedMetricSnapshotsReady,
} from '../derived-metrics/derived-metrics.service';
import { trainingBuildSettingsKey } from '../derived-metrics/training-build-workout-seed';
import { observeDerivedMetricAttempt } from '../derived-metrics/monitoring';

interface DerivedMetricsTaskPayload {
    uid: string;
    generation: number;
}

export const processDerivedMetricsTask = onTaskDispatched({
    retryConfig: CLOUD_TASK_RETRY_CONFIG,
    concurrency: 1,
    memory: '2GiB',
    timeoutSeconds: 540,
    region: FUNCTIONS_MANIFEST.ensureDerivedMetrics.region,
}, async (request) => calculateDerivedMetrics(request.data));

export function calculateDerivedMetrics(payload: DerivedMetricsTaskPayload) {
    return observeDerivedMetricAttempt('calculation', () => runCalculation(payload));
}

async function runCalculation(payload: DerivedMetricsTaskPayload) {
    const uid = `${payload?.uid || ''}`.trim();
    const generation = Number(payload?.generation);

    if (!uid || !Number.isFinite(generation)) {
        logger.warn('[derived-metrics] Missing or invalid task payload.', {
            uid,
            generation: payload?.generation,
        });

        return;
    }

    const processingStart = Date.now();
    const startResult = await startDerivedMetricsProcessing(uid, Math.floor(generation));

    if (!startResult) {
        logger.info('[derived-metrics] Skipping build because coordinator did not grant a processing claim.', {
            uid,
            generation,
        });

        return;
    }

    const dirtyMetricKinds = startResult.dirtyMetricKinds;
    const claim = { generation: Math.floor(generation), startedAtMs: startResult.startedAtMs };

    if (!dirtyMetricKinds.length) {
        logger.info('[derived-metrics] No dirty metric kinds to process.', {
            uid,
            generation,
        });

        return;
    }

    const abandonAfterWriteBlock = (logContext: string) => abandonDerivedMetricsProcessingAfterWriteBlock(
        uid,
        Math.floor(generation),
        dirtyMetricKinds,
        logContext,
        claim,
    );

    try {
        if (await isDerivedMetricsUserWriteBlocked(uid, 'task before snapshot building', { generation, dirtyMetricKinds })) {
            await abandonAfterWriteBlock('task before snapshot building');

            return;
        }

        const buildAtMs = Date.now();
        let sourceRequirements = resolveDerivedMetricSourceRequirements(dirtyMetricKinds);

        const trainingBuildBenchmarkSettings = sourceRequirements.needsTrainingBuildBenchmarkSettings
            ? await fetchTrainingBuildBenchmarkSettings(uid) : {};

        const remainingMetricKinds = dirtyMetricKinds.filter(kind => kind !== DERIVED_METRIC_KINDS.TrainingBuildComparison);
        const remainingSourceRequirements = resolveDerivedMetricSourceRequirements(remainingMetricKinds);

        const canReuseWorkoutInputs = dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.TrainingBuildComparison)
            && (!remainingMetricKinds.length || areOnlyProjectionSensitiveMetricKinds(remainingMetricKinds))
            && !remainingSourceRequirements.needsTrainingActivityDocs;

        // Read completed seeds before marking this generation's snapshots building.
        const trainingBuildWorkoutSeed = canReuseWorkoutInputs ? await fetchTrainingBuildWorkoutSeed(uid, {
            nowMs: buildAtMs, sourceVersion: startResult.workoutInputsVersion,
            eventMutationVersion: startResult.eventMutationVersion,
            settingsKey: trainingBuildSettingsKey(resolveTrainingBuildBenchmarkSelections(trainingBuildBenchmarkSettings)),
        }) : null;

        if (trainingBuildWorkoutSeed) {
            sourceRequirements = {
                ...remainingSourceRequirements,
                needsTrainingBuildBenchmarkSettings: true,
                needsTrainingBuildSleepDocs: true,
            };
        }

        const projectionOnlyKinds = areOnlyProjectionSensitiveMetricKinds(
            trainingBuildWorkoutSeed ? remainingMetricKinds : dirtyMetricKinds,
        );

        let projectionFormSnapshotSeed: Awaited<ReturnType<typeof fetchDerivedFormSnapshotSeed>> = null;

        // Activity-backed metrics require both normalized activities and their parent
        // event metadata. Form's daily-load seed cannot replace that join input.
        const canUseProjectionSeed = sourceRequirements.needsFormDocs
            && projectionOnlyKinds
            && !sourceRequirements.needsTrainingActivityDocs;

        if (canUseProjectionSeed) {
            const candidateProjectionSeed = await fetchDerivedFormSnapshotSeed(uid);
            const hasCompatibleSchema = candidateProjectionSeed?.schemaVersion === DERIVED_METRIC_SCHEMA_VERSION;

            const hasCompatibleBuildMutationVersion = candidateProjectionSeed?.builtFromEventMutationVersion
                === startResult.eventMutationVersion;

            if (
                candidateProjectionSeed
                && candidateProjectionSeed.status === 'ready'
                && hasCompatibleSchema
                && hasCompatibleBuildMutationVersion
            ) {
                projectionFormSnapshotSeed = candidateProjectionSeed;
            }
        }

        if (await markDerivedMetricSnapshotsBuilding(uid, dirtyMetricKinds, claim) === false) {
            await abandonAfterWriteBlock('snapshot building commit rejected');

            return;
        }

        const sourceFetchStart = Date.now();

        // Health calendarDate follows the source-local offset. Widen the UTC
        // source windows by one calendar day and let each builder enforce its
        // exact timestamp bounds.
        const healthEndDate = new Date(
            buildAtMs + (24 * 60 * 60 * 1000),
        ).toISOString().slice(0, 10);

        const bodyWeightHealthStartDate = new Date(
            buildAtMs - (56 * 24 * 60 * 60 * 1000),
        ).toISOString().slice(0, 10);

        // Start only required, independent queries. Keep Recovery-now's bounded
        // lookback separate from Form and the two sleep envelopes distinct.
        const sourceQueries = [
            sourceRequirements.needsFormDocs && !projectionFormSnapshotSeed
                ? fetchDerivedMetricsEventDocs(uid) : Promise.resolve([]),
            sourceRequirements.needsRecoveryNowDocs
                ? fetchRecoveryLookbackEventDocs(uid) : Promise.resolve([]),
            sourceRequirements.needsTrainingActivityDocs
                ? fetchDerivedMetricsActivityDocs(uid, { includeSwimLengths: sourceRequirements.needsTrainingSwimLengths })
                : Promise.resolve([]),
            sourceRequirements.needsTrainingReadinessSleepDocs
                ? fetchTrainingReadinessSleepDocs(uid, buildAtMs) : Promise.resolve([]),
            sourceRequirements.needsBodyWeightHealthDocs
                ? fetchDerivedMetricsHealthDocs(
                    uid,
                    HEALTH_METRIC_IDS.BodyWeight,
                    bodyWeightHealthStartDate,
                    healthEndDate,
                )
                : Promise.resolve([]),
            sourceRequirements.needsBodyWeightHealthDocs
                ? hasAnyDerivedMetricsHealthRecord(
                    uid,
                    HEALTH_METRIC_IDS.BodyWeight,
                    '2000-01-01',
                    healthEndDate,
                )
                : Promise.resolve(false),
            sourceRequirements.needsVo2HealthDocs
                ? fetchDerivedMetricsHealthDocs(
                    uid,
                    HEALTH_METRIC_IDS.Vo2Max,
                    '2000-01-01',
                    healthEndDate,
                )
                : Promise.resolve([]),
        ] as const;

        // Drain all queries before failure bookkeeping/retry: event loading can
        // also warm the guarded load cache. Never leave that work detached.
        const sourceResults = await Promise.allSettled(sourceQueries);
        const failedSource = sourceResults.find(result => result.status === 'rejected');

        if (failedSource?.status === 'rejected') throw failedSource.reason;

        const [formDocs, recoveryNowDocs, trainingActivityDocs, trainingReadinessSleepDocs,
            bodyWeightHealthDocs, hasAnyBodyWeightHealthRecord, vo2HealthDocs] = await Promise.all(sourceQueries);

        const trainingActivities = sourceRequirements.needsTrainingActivityDocs
            ? joinTrainingActivitySources(trainingActivityDocs, formDocs, {
                includeUnclassified: dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.TrainingExplanation)
                    || dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.TrainingPowerSystems)
                    || dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.IntensityDistribution)
                    || dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.EasyPercent)
                    || dirtyMetricKinds.includes(DERIVED_METRIC_KINDS.HardPercent),
            })
            : [];

        const trainingBuildSleepDocs = sourceRequirements.needsTrainingBuildSleepDocs
            ? await fetchTrainingBuildSleepDocs(
                uid,
                trainingActivities,
                trainingBuildBenchmarkSettings,
                buildAtMs,
                trainingBuildWorkoutSeed,
            )
            : [];

        const sourceFetchDurationMs = Date.now() - sourceFetchStart;
        const snapshotBuildStart = Date.now();

        if (await isDerivedMetricsUserWriteBlocked(uid, 'task before snapshot ready write', { generation, dirtyMetricKinds })) {
            await abandonAfterWriteBlock('task before snapshot ready write');

            return;
        }

        const published = await writeDerivedMetricSnapshotsReady(uid, dirtyMetricKinds, {
            formDocs,
            recoveryNowDocs,
            trainingActivityDocs,
            ...(trainingBuildWorkoutSeed ? { trainingBuildWorkoutSeed } : {}),
            ...(sourceRequirements.needsTrainingActivityDocs ? { trainingActivities } : {}),
            ...(sourceRequirements.needsTrainingBuildBenchmarkSettings ? { trainingBuildBenchmarkSettings } : {}),
            ...(sourceRequirements.needsTrainingBuildSleepDocs ? { trainingBuildSleepDocs } : {}),
            ...(sourceRequirements.needsTrainingReadinessSleepDocs ? { trainingReadinessSleepDocs } : {}),
            ...(sourceRequirements.needsBodyWeightHealthDocs ? { bodyWeightHealthDocs } : {}),
            ...(sourceRequirements.needsBodyWeightHealthDocs ? { hasAnyBodyWeightHealthRecord } : {}),
            ...(sourceRequirements.needsVo2HealthDocs ? { vo2HealthDocs } : {}),
        }, {
            buildAtMs,
            claim,
            workoutInputsVersion: startResult.workoutInputsVersion,
            builtFromEventMutationVersion: startResult.eventMutationVersion,
            formDailyLoads: projectionFormSnapshotSeed?.dailyLoads || [],
            formSourceEventCount: projectionFormSnapshotSeed?.sourceEventCount ?? null,
            formSourceDocCount: projectionFormSnapshotSeed?.sourceDocCount ?? null,
        });

        if (published === false) {
            await abandonAfterWriteBlock('snapshot ready commit rejected');

            return;
        }

        if (await isDerivedMetricsUserWriteBlocked(uid, 'task before processing completion', { generation, dirtyMetricKinds })) {
            await abandonAfterWriteBlock('task before processing completion');

            return;
        }

        const snapshotBuildAndWriteDurationMs = Date.now() - snapshotBuildStart;
        const completion = await completeDerivedMetricsProcessing(uid, Math.floor(generation), claim);

        logger.info('[derived-metrics] Processed derived metrics task.', {
            uid,
            generation,
            dirtyMetricKinds,
            builtFromEventMutationVersion: startResult.eventMutationVersion,
            formEventDocsScanned: formDocs.length,
            recoveryEventDocsScanned: recoveryNowDocs.length,
            trainingActivityDocsScanned: trainingActivityDocs.length,
            trainingSwimLengthsFetched: sourceRequirements.needsTrainingSwimLengths,
            trainingBuildBenchmarkSettingsFetched: sourceRequirements.needsTrainingBuildBenchmarkSettings,
            trainingBuildSleepDocsScanned: trainingBuildSleepDocs.length,
            trainingReadinessSleepDocsScanned: trainingReadinessSleepDocs.length,
            bodyWeightHealthDocsScanned: bodyWeightHealthDocs.length,
            hasAnyBodyWeightHealthRecord,
            vo2HealthDocsScanned: vo2HealthDocs.length,
            usedProjectionFormSnapshotSeed: !!projectionFormSnapshotSeed,
            usedTrainingBuildWorkoutSeed: !!trainingBuildWorkoutSeed,
            reusedTrainingBuildEventDocs: trainingBuildWorkoutSeed?.metadata.formSourceDocCount || 0,
            reusedTrainingBuildActivityDocs: trainingBuildWorkoutSeed?.metadata.activitySourceDocCount || 0,
            workoutInputsVersion: startResult.workoutInputsVersion,
            sourceFetchDurationMs,
            snapshotBuildAndWriteDurationMs,
            projectionFormSnapshotDailyLoadDays: projectionFormSnapshotSeed?.dailyLoads?.length || 0,
            recoveryLookbackWindowSeconds: getDerivedRecoveryLookbackWindowSeconds(),
            requeued: completion.requeued,
            nextGeneration: completion.nextGeneration,
            durationMs: Date.now() - processingStart,
        });
    } catch (error) {
        const processingError = error instanceof Error
            ? error
            : new Error(`${error ?? 'unknown_derived_metrics_processing_error'}`);

        logger.error('[derived-metrics] Failed to process derived metrics task.', {
            uid,
            generation,
            dirtyMetricKinds,
            builtFromEventMutationVersion: startResult.eventMutationVersion,
            error: processingError,
            durationMs: Date.now() - processingStart,
        });

        if (!await isDerivedMetricsUserWriteBlocked(uid, 'task before failure writes', { generation, dirtyMetricKinds })) {
            await markDerivedMetricSnapshotsFailed(uid, dirtyMetricKinds, processingError, claim);
            await failDerivedMetricsProcessing(uid, Math.floor(generation), processingError, dirtyMetricKinds, claim);
        } else {
            await abandonAfterWriteBlock('task before failure writes');
        }

        throw processingError;
    }
}
