import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DERIVED_METRIC_KINDS, DERIVED_METRIC_SCHEMA_VERSION } from '../../../shared/derived-metrics';

const taskDispatchRegistration = vi.hoisted(() => ({
    options: [] as unknown[],
}));

vi.mock('firebase-functions/v2/tasks', () => ({
    onTaskDispatched: vi.fn((_opts: unknown, handler: any) => {
        taskDispatchRegistration.options.push(_opts);
        return handler;
    }),
}));

vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

vi.mock('../shared/queue-config', () => ({
    CLOUD_TASK_RETRY_CONFIG: {},
}));

vi.mock('../../../shared/functions-manifest', () => ({
    FUNCTIONS_MANIFEST: {
        ensureDerivedMetrics: {
            region: 'europe-west2',
        },
    },
}));

const hoisted = vi.hoisted(() => ({
    abandonDerivedMetricsProcessingAfterWriteBlock: vi.fn(),
    fetchDerivedFormSnapshotSeed: vi.fn(),
    completeDerivedMetricsProcessing: vi.fn(),
    failDerivedMetricsProcessing: vi.fn(),
    fetchDerivedMetricsActivityDocs: vi.fn(),
    fetchDerivedMetricsEventDocs: vi.fn(),
    fetchDerivedMetricsHealthDocs: vi.fn(),
    hasAnyDerivedMetricsHealthRecord: vi.fn(),
    fetchRecoveryLookbackEventDocs: vi.fn(),
    fetchTrainingBuildBenchmarkSettings: vi.fn(),
    fetchTrainingBuildWorkoutSeed: vi.fn(),
    fetchTrainingBuildSleepDocs: vi.fn(),
    fetchTrainingReadinessSleepDocs: vi.fn(),
    getDerivedRecoveryLookbackWindowSeconds: vi.fn(() => 0),
    isDerivedMetricsUserWriteBlocked: vi.fn(),
    joinTrainingActivitySources: vi.fn(),
    markDerivedMetricSnapshotsBuilding: vi.fn(),
    markDerivedMetricSnapshotsFailed: vi.fn(),
    startDerivedMetricsProcessing: vi.fn(),
    writeDerivedMetricSnapshotsReady: vi.fn(),
}));

vi.mock('../derived-metrics/derived-metrics.service', async () => {
    const actual = await vi.importActual<typeof import('../derived-metrics/derived-metrics.service')>(
        '../derived-metrics/derived-metrics.service',
    );
    return {
        ...actual,
        abandonDerivedMetricsProcessingAfterWriteBlock: hoisted.abandonDerivedMetricsProcessingAfterWriteBlock,
        fetchDerivedFormSnapshotSeed: hoisted.fetchDerivedFormSnapshotSeed,
        completeDerivedMetricsProcessing: hoisted.completeDerivedMetricsProcessing,
        failDerivedMetricsProcessing: hoisted.failDerivedMetricsProcessing,
        fetchDerivedMetricsActivityDocs: hoisted.fetchDerivedMetricsActivityDocs,
        fetchDerivedMetricsEventDocs: hoisted.fetchDerivedMetricsEventDocs,
        fetchDerivedMetricsHealthDocs: hoisted.fetchDerivedMetricsHealthDocs,
        hasAnyDerivedMetricsHealthRecord: hoisted.hasAnyDerivedMetricsHealthRecord,
        fetchRecoveryLookbackEventDocs: hoisted.fetchRecoveryLookbackEventDocs,
        fetchTrainingBuildBenchmarkSettings: hoisted.fetchTrainingBuildBenchmarkSettings,
        fetchTrainingBuildWorkoutSeed: hoisted.fetchTrainingBuildWorkoutSeed,
        fetchTrainingBuildSleepDocs: hoisted.fetchTrainingBuildSleepDocs,
        fetchTrainingReadinessSleepDocs: hoisted.fetchTrainingReadinessSleepDocs,
        getDerivedRecoveryLookbackWindowSeconds: hoisted.getDerivedRecoveryLookbackWindowSeconds,
        isDerivedMetricsUserWriteBlocked: hoisted.isDerivedMetricsUserWriteBlocked,
        joinTrainingActivitySources: hoisted.joinTrainingActivitySources,
        markDerivedMetricSnapshotsBuilding: hoisted.markDerivedMetricSnapshotsBuilding,
        markDerivedMetricSnapshotsFailed: hoisted.markDerivedMetricSnapshotsFailed,
        startDerivedMetricsProcessing: hoisted.startDerivedMetricsProcessing,
        writeDerivedMetricSnapshotsReady: hoisted.writeDerivedMetricSnapshotsReady,
    };
});

import { processDerivedMetricsTask } from './derived-metrics-worker';

describe('processDerivedMetricsTask', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValue(null);
        hoisted.fetchTrainingBuildWorkoutSeed.mockResolvedValue(null);
        hoisted.abandonDerivedMetricsProcessingAfterWriteBlock.mockResolvedValue({
            cleaned: true,
            requeued: false,
            nextGeneration: null,
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
        });
        hoisted.startDerivedMetricsProcessing.mockResolvedValue({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            startedAtMs: Date.now(),
            eventMutationVersion: 11,
        });
        hoisted.isDerivedMetricsUserWriteBlocked.mockResolvedValue(false);
        hoisted.markDerivedMetricSnapshotsBuilding.mockResolvedValue(undefined);
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValue([{ id: 'form-doc' }] as any);
        hoisted.fetchDerivedMetricsHealthDocs.mockResolvedValue([] as any);
        hoisted.hasAnyDerivedMetricsHealthRecord.mockResolvedValue(false);
        hoisted.fetchDerivedMetricsActivityDocs.mockResolvedValue([{ id: 'activity-doc' }] as any);
        hoisted.fetchRecoveryLookbackEventDocs.mockResolvedValue([{ id: 'recovery-doc' }] as any);
        hoisted.fetchTrainingBuildBenchmarkSettings.mockResolvedValue({ trainingSettings: {} });
        hoisted.fetchTrainingBuildSleepDocs.mockResolvedValue([{ id: 'sleep-doc' }] as any);
        hoisted.fetchTrainingReadinessSleepDocs.mockResolvedValue([{ id: 'readiness-sleep-doc' }] as any);
        hoisted.joinTrainingActivitySources.mockReturnValue([{ activityId: 'joined-activity' }]);
        hoisted.writeDerivedMetricSnapshotsReady.mockResolvedValue(undefined);
        hoisted.completeDerivedMetricsProcessing.mockResolvedValue({
            requeued: false,
            nextGeneration: null,
        });
    });

    it('starts independent source queries together and waits for the activity join before Build sleep', async () => {
        let release!: (value: unknown[]) => void;
        const pending = new Promise<unknown[]>(resolve => { release = resolve; });
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: Object.values(DERIVED_METRIC_KINDS), startedAtMs: Date.now(), eventMutationVersion: 11,
        });
        hoisted.fetchDerivedMetricsEventDocs.mockReturnValueOnce(pending);
        const task = (processDerivedMetricsTask as any)({ data: { uid: 'owner', generation: 12 } });

        try {
            await vi.waitFor(() => expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledTimes(1));
            expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledTimes(1);
            expect(hoisted.fetchRecoveryLookbackEventDocs).toHaveBeenCalledTimes(1);
            expect(hoisted.fetchTrainingReadinessSleepDocs).toHaveBeenCalledTimes(1);
            expect(hoisted.fetchDerivedMetricsHealthDocs).toHaveBeenCalledTimes(2);
            expect(hoisted.hasAnyDerivedMetricsHealthRecord).toHaveBeenCalledTimes(1);
            expect(hoisted.joinTrainingActivitySources).not.toHaveBeenCalled();
            expect(hoisted.fetchTrainingBuildSleepDocs).not.toHaveBeenCalled();
            expect(hoisted.writeDerivedMetricSnapshotsReady).not.toHaveBeenCalled();
        } finally { release([{ id: 'form-doc' }]); await task; }

        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledWith(
            [{ id: 'activity-doc' }], [{ id: 'form-doc' }], expect.anything());
        expect(hoisted.fetchTrainingBuildSleepDocs).toHaveBeenCalledWith('owner',
            [{ activityId: 'joined-activity' }], expect.anything(), expect.any(Number), null);
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledTimes(1);
    });

    it('drains other source queries before failure writes and never publishes partial results', async () => {
        let release!: (value: unknown[]) => void;
        const pending = new Promise<unknown[]>(resolve => { release = resolve; });
        hoisted.fetchDerivedMetricsEventDocs.mockRejectedValueOnce(new Error('event query failed'));
        hoisted.fetchRecoveryLookbackEventDocs.mockReturnValueOnce(pending);

        const result = (processDerivedMetricsTask as any)({ data: { uid: 'owner', generation: 12 } })
            .then(() => null, (error: Error) => error);

        try {
            await vi.waitFor(() => expect(hoisted.fetchRecoveryLookbackEventDocs).toHaveBeenCalledTimes(1));
            expect(hoisted.markDerivedMetricSnapshotsFailed).not.toHaveBeenCalled();
            expect(hoisted.failDerivedMetricsProcessing).not.toHaveBeenCalled();
            expect(hoisted.writeDerivedMetricSnapshotsReady).not.toHaveBeenCalled();
        } finally { release([]); }

        expect((await result)?.message).toBe('event query failed');
        expect(hoisted.markDerivedMetricSnapshotsFailed).toHaveBeenCalledTimes(1);
        expect(hoisted.failDerivedMetricsProcessing).toHaveBeenCalledTimes(1);
        expect(hoisted.writeDerivedMetricSnapshotsReady).not.toHaveBeenCalled();
    });

    it('isolates full-history Training builds while retaining memory headroom', () => {
        expect(taskDispatchRegistration.options).toContainEqual(expect.objectContaining({
            concurrency: 1,
            memory: '2GiB',
            timeoutSeconds: 540,
        }));
    });

    it.each([false, true])('avoids workout history reads on a valid Build seed (with Readiness: %s)', async withReadiness => {
        const kinds = [DERIVED_METRIC_KINDS.TrainingBuildComparison,
            ...(withReadiness ? [DERIVED_METRIC_KINDS.TrainingReadiness] : [])];

        const startedAtMs = Date.now();
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({ dirtyMetricKinds: kinds,
            startedAtMs, eventMutationVersion: 11, workoutInputsVersion: 3 });

        const seed = { payload: {}, sourceEventCount: 200,
            metadata: { formSourceDocCount: 100, activitySourceDocCount: 200 } };

        hoisted.fetchTrainingBuildWorkoutSeed.mockResolvedValueOnce(seed);

        if (withReadiness) hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValueOnce({ status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, builtFromEventMutationVersion: 11,
            dailyLoads: [], sourceEventCount: 0, sourceDocCount: 100 });
        await (processDerivedMetricsTask as any)({ data: { uid: 'seed-owner', generation: 12 } });
        expect(hoisted.fetchTrainingBuildWorkoutSeed).toHaveBeenCalledWith('seed-owner', expect.objectContaining({
            sourceVersion: 3, eventMutationVersion: 11, settingsKey: expect.any(String) }));
        expect(hoisted.fetchDerivedMetricsEventDocs).not.toHaveBeenCalled();
        expect(hoisted.fetchDerivedMetricsActivityDocs).not.toHaveBeenCalled();
        expect(hoisted.joinTrainingActivitySources).not.toHaveBeenCalled();
        expect(hoisted.fetchTrainingBuildSleepDocs).toHaveBeenCalledWith('seed-owner', [], expect.anything(), expect.any(Number), seed);
        expect(hoisted.fetchTrainingReadinessSleepDocs).toHaveBeenCalledTimes(withReadiness ? 1 : 0);
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('seed-owner', kinds,
            expect.objectContaining({ trainingBuildWorkoutSeed: seed, formDocs: [], trainingActivityDocs: [] }),
            expect.objectContaining({ workoutInputsVersion: 3, claim: { generation: 12, startedAtMs } }));
        expect(hoisted.fetchTrainingBuildWorkoutSeed.mock.invocationCallOrder[0])
            .toBeLessThan(hoisted.markDerivedMetricSnapshotsBuilding.mock.invocationCallOrder[0]);
    });

    it.each([
        { schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, builtFromEventMutationVersion: 10 },
        { schemaVersion: DERIVED_METRIC_SCHEMA_VERSION, builtFromEventMutationVersion: 12 },
        { schemaVersion: DERIVED_METRIC_SCHEMA_VERSION + 1, builtFromEventMutationVersion: 11 },
    ])('reads events when its Form seed is incompatible, but avoids the Build activity scan: %j', async metadata => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison, DERIVED_METRIC_KINDS.TrainingReadiness],
            startedAtMs: Date.now(), eventMutationVersion: 11, workoutInputsVersion: 3 });
        hoisted.fetchTrainingBuildWorkoutSeed.mockResolvedValueOnce({ metadata: {} });
        hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValueOnce({ status: 'ready', ...metadata });
        await (processDerivedMetricsTask as any)({ data: { uid: 'seed-owner', generation: 12 } });
        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledOnce();
        expect(hoisted.fetchDerivedMetricsActivityDocs).not.toHaveBeenCalled();
    });

    it.each([DERIVED_METRIC_KINDS.TrainingDurability, DERIVED_METRIC_KINDS.PowerCurve])(
        'does not attempt workout reuse when %s still requires an activity scan', async kind => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison, kind],
            startedAtMs: Date.now(), eventMutationVersion: 11, workoutInputsVersion: 3 });
        await (processDerivedMetricsTask as any)({ data: { uid: 'seed-owner', generation: 12 } });
        expect(hoisted.fetchTrainingBuildWorkoutSeed).not.toHaveBeenCalled();
        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledOnce();
        expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledOnce();
    });

    it('queries recovery docs from lookback even when form docs are also requested', async () => {
        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'user-1',
                generation: 12,
            },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-1');
        expect(hoisted.fetchRecoveryLookbackEventDocs).toHaveBeenCalledWith('user-1');
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('user-1', [
            DERIVED_METRIC_KINDS.Form,
            DERIVED_METRIC_KINDS.RecoveryNow,
        ], {
            formDocs: [{ id: 'form-doc' }],
            recoveryNowDocs: [{ id: 'recovery-doc' }],
            trainingActivityDocs: [],
        }, {
            buildAtMs: expect.any(Number),
            builtFromEventMutationVersion: 11,
            claim: { generation: 12, startedAtMs: expect.any(Number) },
            workoutInputsVersion: undefined,
            formDailyLoads: [],
            formSourceEventCount: null,
            formSourceDocCount: null,
        });
    });

    it('queries full event docs for non-form tss-derived kinds', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.Acwr],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([{ id: 'tss-doc' }] as any);
        hoisted.fetchRecoveryLookbackEventDocs.mockResolvedValueOnce([] as any);

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'user-2',
                generation: 13,
            },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-2');
        expect(hoisted.fetchRecoveryLookbackEventDocs).not.toHaveBeenCalled();
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('user-2', [
            DERIVED_METRIC_KINDS.Acwr,
        ], {
            formDocs: [{ id: 'tss-doc' }],
            recoveryNowDocs: [],
            trainingActivityDocs: [],
        }, {
            buildAtMs: expect.any(Number),
            builtFromEventMutationVersion: 12,
            formDailyLoads: [],
            claim: { generation: 13, startedAtMs: expect.any(Number) },
            workoutInputsVersion: undefined,
            formSourceEventCount: null,
            formSourceDocCount: null,
        });
    });

    it('loads true Health Weight and only manual Health VO2 for their targeted snapshots', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [
                DERIVED_METRIC_KINDS.BodyWeightTrend,
                DERIVED_METRIC_KINDS.TrainingCapacity,
            ],
            startedAtMs: Date.now(),
            eventMutationVersion: 15,
        });
        hoisted.fetchDerivedMetricsHealthDocs
            .mockResolvedValueOnce([{ id: 'weight-health' }] as any)
            .mockResolvedValueOnce([{ id: 'manual-vo2' }] as any);
        hoisted.hasAnyDerivedMetricsHealthRecord.mockResolvedValueOnce(true);

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-health', generation: 16 },
        });

        expect(hoisted.fetchDerivedMetricsHealthDocs).toHaveBeenNthCalledWith(
            1,
            'user-health',
            'body_weight',
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        );
        expect(hoisted.hasAnyDerivedMetricsHealthRecord).toHaveBeenCalledWith(
            'user-health',
            'body_weight',
            '2000-01-01',
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        );
        expect(hoisted.fetchDerivedMetricsHealthDocs).toHaveBeenNthCalledWith(
            2,
            'user-health',
            'vo2_max',
            '2000-01-01',
            expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        );
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith(
            'user-health',
            [DERIVED_METRIC_KINDS.BodyWeightTrend, DERIVED_METRIC_KINDS.TrainingCapacity],
            expect.objectContaining({
                bodyWeightHealthDocs: [{ id: 'weight-health' }],
                hasAnyBodyWeightHealthRecord: true,
                vo2HealthDocs: [{ id: 'manual-vo2' }],
            }),
            expect.any(Object),
        );
    });

    it('uses projection form snapshot seed for projection-only kinds without full event scan', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.Acwr, DERIVED_METRIC_KINDS.FormNow],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });
        hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValueOnce({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            builtFromEventMutationVersion: 12,
            sourceEventCount: 5,
            sourceDocCount: 7,
            dailyLoads: [
                { dayMs: Date.UTC(2026, 0, 1), load: 10, activityCount: 2 },
                { dayMs: Date.UTC(2026, 0, 2), load: 20, activityCount: 3 },
            ],
        });

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'user-seed',
                generation: 90,
            },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).not.toHaveBeenCalled();
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('user-seed', [
            DERIVED_METRIC_KINDS.Acwr,
            DERIVED_METRIC_KINDS.FormNow,
        ], {
            formDocs: [],
            recoveryNowDocs: [],
            trainingActivityDocs: [],
        }, {
            buildAtMs: expect.any(Number),
            builtFromEventMutationVersion: 12,
            formDailyLoads: [
                { dayMs: Date.UTC(2026, 0, 1), load: 10, activityCount: 2 },
                { dayMs: Date.UTC(2026, 0, 2), load: 20, activityCount: 3 },
            ],
            formSourceEventCount: 5,
            formSourceDocCount: 7,
            claim: { generation: 90, startedAtMs: expect.any(Number) },
            workoutInputsVersion: undefined,
        });
    });

    it('builds readiness history from a Form seed and bounded sleep docs without scanning events', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingReadiness],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });
        hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValueOnce({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            builtFromEventMutationVersion: 12,
            sourceEventCount: 5,
            sourceDocCount: 7,
            dailyLoads: [{ dayMs: Date.UTC(2026, 6, 15), load: 30, activityCount: 5 }],
        });

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-readiness', generation: 91 },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).not.toHaveBeenCalled();
        expect(hoisted.fetchDerivedMetricsActivityDocs).not.toHaveBeenCalled();
        expect(hoisted.fetchTrainingReadinessSleepDocs).toHaveBeenCalledWith(
            'user-readiness',
            expect.any(Number),
        );
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith(
            'user-readiness',
            [DERIVED_METRIC_KINDS.TrainingReadiness],
            {
                formDocs: [],
                recoveryNowDocs: [],
                trainingActivityDocs: [],
                trainingReadinessSleepDocs: [{ id: 'readiness-sleep-doc' }],
            },
            expect.objectContaining({
                builtFromEventMutationVersion: 12,
                formDailyLoads: [{ dayMs: Date.UTC(2026, 6, 15), load: 30, activityCount: 5 }],
                formSourceEventCount: 5,
                formSourceDocCount: 7,
            }),
        );
    });

    it('reads parent events and activities for activity-backed metrics instead of using a Form projection seed', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingSummary],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });
        hoisted.fetchDerivedFormSnapshotSeed.mockResolvedValueOnce({
            status: 'ready',
            schemaVersion: DERIVED_METRIC_SCHEMA_VERSION,
            builtFromEventMutationVersion: 12,
            sourceEventCount: 5,
            sourceDocCount: 7,
            dailyLoads: [{ dayMs: Date.UTC(2026, 0, 1), load: 10, activityCount: 5 }],
        });
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([{ id: 'power-doc' }] as any);

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-power', generation: 91 },
        });

        expect(hoisted.fetchDerivedFormSnapshotSeed).not.toHaveBeenCalled();
        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-power');
        expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledWith('user-power', {
            includeSwimLengths: false,
        });
    });

    it('retains unclassified Training disciplines for exact-type power-system fitting', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingPowerSystems],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-power-systems', generation: 92 },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-power-systems');
        expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledWith('user-power-systems', {
            includeSwimLengths: false,
        });
        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledWith(
            [{ id: 'activity-doc' }],
            [{ id: 'form-doc' }],
            { includeUnclassified: true },
        );
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith(
            'user-power-systems',
            [DERIVED_METRIC_KINDS.TrainingPowerSystems],
            expect.objectContaining({
                trainingActivities: [{ activityId: 'joined-activity' }],
            }),
            expect.objectContaining({
                builtFromEventMutationVersion: 12,
            }),
        );
    });

    it('includes swim lengths only when swimming performance is requested', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingSwimPerformance],
            startedAtMs: Date.now(),
            eventMutationVersion: 12,
        });

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-swim', generation: 92 },
        });

        expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledWith('user-swim', {
            includeSwimLengths: true,
        });
        expect(hoisted.fetchTrainingBuildBenchmarkSettings).not.toHaveBeenCalled();
    });

    it('fetches benchmark settings only for the training build comparison and passes them to its builder', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
            startedAtMs: Date.now(),
            eventMutationVersion: 13,
        });
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([{ id: 'training-doc' }] as any);
        const settings = { trainingSettings: { buildBenchmarks: { running: { mode: 'period', durationWeeks: 12 } } } };
        hoisted.fetchTrainingBuildBenchmarkSettings.mockResolvedValueOnce(settings);

        await (processDerivedMetricsTask as any)({
            data: { uid: 'user-training-build', generation: 92 },
        });

        expect(hoisted.fetchDerivedFormSnapshotSeed).not.toHaveBeenCalled();
        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-training-build');
        expect(hoisted.fetchTrainingBuildBenchmarkSettings).toHaveBeenCalledWith('user-training-build');
        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledOnce();
        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledWith(
            [{ id: 'activity-doc' }],
            [{ id: 'training-doc' }],
            { includeUnclassified: false },
        );
        expect(hoisted.fetchTrainingBuildSleepDocs).toHaveBeenCalledWith(
            'user-training-build',
            [{ activityId: 'joined-activity' }],
            settings,
            expect.any(Number),
            null,
        );
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('user-training-build', [
            DERIVED_METRIC_KINDS.TrainingBuildComparison,
        ], {
            formDocs: [{ id: 'training-doc' }],
            recoveryNowDocs: [],
            trainingActivityDocs: [{ id: 'activity-doc' }],
            trainingActivities: [{ activityId: 'joined-activity' }],
            trainingBuildBenchmarkSettings: settings,
            trainingBuildSleepDocs: [{ id: 'sleep-doc' }],
        }, expect.objectContaining({ builtFromEventMutationVersion: 13 }));
        expect(hoisted.fetchTrainingBuildSleepDocs.mock.calls[0][1]).toBe(
            hoisted.writeDerivedMetricSnapshotsReady.mock.calls[0][2].trainingActivities,
        );
    });

    it.each([
        DERIVED_METRIC_KINDS.IntensityDistribution,
        DERIVED_METRIC_KINDS.EasyPercent,
        DERIVED_METRIC_KINDS.HardPercent,
    ])('retains unclassified activities when refreshing only %s', async metricKind => {
        const actual = await vi.importActual<typeof import('../derived-metrics/derived-metrics.service')>(
            '../derived-metrics/derived-metrics.service',
        );

        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [metricKind], startedAtMs: Date.now(), eventMutationVersion: 13,
        });
        const startDate = new Date('2026-01-01T10:00:00Z');
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([
            { id: 'event', data: () => ({ startDate }) },
        ]);
        hoisted.fetchDerivedMetricsActivityDocs.mockResolvedValueOnce([
            { id: 'unclassified', data: () => ({ eventID: 'event', startDate, type: 'unknown-zone-sport' }) },
        ]);
        hoisted.joinTrainingActivitySources.mockImplementationOnce(actual.joinTrainingActivitySources);

        await (processDerivedMetricsTask as unknown as (
            request: { data: { uid: string; generation: number } },
        ) => Promise<void>)({ data: { uid: 'intensity-owner', generation: 93 } });

        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith(
            'intensity-owner', [metricKind], expect.objectContaining({
                trainingActivities: [expect.objectContaining({ activityId: 'unclassified', discipline: null })],
            }), expect.anything(),
        );
        expect(hoisted.fetchDerivedFormSnapshotSeed).not.toHaveBeenCalled();
    });

    it('retains unclassified activities when Training Explanation needs them', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.TrainingExplanation],
            startedAtMs: Date.now(),
            eventMutationVersion: 13,
        });
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([{ id: 'training-doc' }]);

        await (processDerivedMetricsTask as unknown as (
            request: { data: { uid: string; generation: number } },
        ) => Promise<void>)({
            data: { uid: 'user-training-explanation', generation: 93 },
        });

        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledOnce();
        expect(hoisted.joinTrainingActivitySources).toHaveBeenCalledWith(
            [{ id: 'activity-doc' }],
            [{ id: 'training-doc' }],
            { includeUnclassified: true },
        );
    });

    it('exits before snapshot writes when user deletion becomes active after claiming work', async () => {
        hoisted.isDerivedMetricsUserWriteBlocked.mockResolvedValueOnce(true);

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'deleted-user',
                generation: 12,
            },
        });

        expect(hoisted.startDerivedMetricsProcessing).toHaveBeenCalledWith('deleted-user', 12);
        expect(hoisted.markDerivedMetricSnapshotsBuilding).not.toHaveBeenCalled();
        expect(hoisted.writeDerivedMetricSnapshotsReady).not.toHaveBeenCalled();
        expect(hoisted.completeDerivedMetricsProcessing).not.toHaveBeenCalled();
        expect(hoisted.abandonDerivedMetricsProcessingAfterWriteBlock).toHaveBeenCalledWith(
            'deleted-user',
            12,
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            'task before snapshot building',
            { generation: 12, startedAtMs: expect.any(Number) },
        );
    });

    it('finalizes claimed work when deletion becomes active before ready snapshot writes', async () => {
        hoisted.isDerivedMetricsUserWriteBlocked
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'deleted-before-ready',
                generation: 16,
            },
        });

        expect(hoisted.markDerivedMetricSnapshotsBuilding).toHaveBeenCalled();
        expect(hoisted.writeDerivedMetricSnapshotsReady).not.toHaveBeenCalled();
        expect(hoisted.completeDerivedMetricsProcessing).not.toHaveBeenCalled();
        expect(hoisted.abandonDerivedMetricsProcessingAfterWriteBlock).toHaveBeenCalledWith(
            'deleted-before-ready',
            16,
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            'task before snapshot ready write',
            { generation: 16, startedAtMs: expect.any(Number) },
        );
    });

    it('finalizes claimed work when deletion becomes active before coordinator completion', async () => {
        hoisted.isDerivedMetricsUserWriteBlocked
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'deleted-before-complete',
                generation: 17,
            },
        });

        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalled();
        expect(hoisted.completeDerivedMetricsProcessing).not.toHaveBeenCalled();
        expect(hoisted.abandonDerivedMetricsProcessingAfterWriteBlock).toHaveBeenCalledWith(
            'deleted-before-complete',
            17,
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            'task before processing completion',
            { generation: 17, startedAtMs: expect.any(Number) },
        );
    });

    it('queries parent events and child activities for intensity KPI derived kinds', async () => {
        hoisted.startDerivedMetricsProcessing.mockResolvedValueOnce({
            dirtyMetricKinds: [DERIVED_METRIC_KINDS.FormNow, DERIVED_METRIC_KINDS.EasyPercent],
            startedAtMs: Date.now(),
            eventMutationVersion: 13,
        });
        hoisted.fetchDerivedMetricsEventDocs.mockResolvedValueOnce([{ id: 'kpi-doc' }] as any);

        await (processDerivedMetricsTask as any)({
            data: {
                uid: 'user-3',
                generation: 14,
            },
        });

        expect(hoisted.fetchDerivedMetricsEventDocs).toHaveBeenCalledWith('user-3');
        expect(hoisted.fetchDerivedMetricsActivityDocs).toHaveBeenCalledWith('user-3', { includeSwimLengths: false });
        expect(hoisted.writeDerivedMetricSnapshotsReady).toHaveBeenCalledWith('user-3', [
            DERIVED_METRIC_KINDS.FormNow,
            DERIVED_METRIC_KINDS.EasyPercent,
        ], {
            formDocs: [{ id: 'kpi-doc' }],
            recoveryNowDocs: [],
            trainingActivityDocs: [{ id: 'activity-doc' }],
            trainingActivities: [{ activityId: 'joined-activity' }],
        }, {
            buildAtMs: expect.any(Number),
            builtFromEventMutationVersion: 13,
            claim: { generation: 14, startedAtMs: expect.any(Number) },
            workoutInputsVersion: undefined,
            formDailyLoads: [],
            formSourceEventCount: null,
            formSourceDocCount: null,
        });
    });

    it('rethrows processing errors so Cloud Tasks retry policy can apply', async () => {
        const transientError = new Error('transient_processing_failure');
        hoisted.writeDerivedMetricSnapshotsReady.mockRejectedValueOnce(transientError);

        await expect((processDerivedMetricsTask as any)({
            data: {
                uid: 'user-4',
                generation: 15,
            },
        })).rejects.toThrow('transient_processing_failure');

        expect(hoisted.markDerivedMetricSnapshotsFailed).toHaveBeenCalledWith(
            'user-4',
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            transientError,
            { generation: 15, startedAtMs: expect.any(Number) },
        );
        expect(hoisted.failDerivedMetricsProcessing).toHaveBeenCalledWith(
            'user-4',
            15,
            transientError,
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            { generation: 15, startedAtMs: expect.any(Number) },
        );
    });

    it.each(['building', 'ready'] as const)('does not complete a generation after a rejected %s commit', async stage => {
        if (stage === 'building') hoisted.markDerivedMetricSnapshotsBuilding.mockResolvedValueOnce(false);
        else hoisted.writeDerivedMetricSnapshotsReady.mockResolvedValueOnce(false);
        await (processDerivedMetricsTask as any)({ data: { uid: 'blocked-commit', generation: 12 } });
        expect(hoisted.abandonDerivedMetricsProcessingAfterWriteBlock).toHaveBeenCalledWith('blocked-commit', 12,
            expect.any(Array), `snapshot ${stage} commit rejected`, { generation: 12, startedAtMs: expect.any(Number) });
        expect(hoisted.completeDerivedMetricsProcessing).not.toHaveBeenCalled();

        if (stage === 'building') expect(hoisted.fetchDerivedMetricsEventDocs).not.toHaveBeenCalled();
    });

    it('finalizes claimed work without failed snapshot writes when deletion becomes active after processing error', async () => {
        const transientError = new Error('transient_processing_failure');
        hoisted.writeDerivedMetricSnapshotsReady.mockRejectedValueOnce(transientError);
        hoisted.isDerivedMetricsUserWriteBlocked
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        await expect((processDerivedMetricsTask as any)({
            data: {
                uid: 'deleted-during-error',
                generation: 15,
            },
        })).rejects.toThrow('transient_processing_failure');

        expect(hoisted.markDerivedMetricSnapshotsFailed).not.toHaveBeenCalled();
        expect(hoisted.failDerivedMetricsProcessing).not.toHaveBeenCalled();
        expect(hoisted.abandonDerivedMetricsProcessingAfterWriteBlock).toHaveBeenCalledWith(
            'deleted-during-error',
            15,
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            'task before failure writes',
            { generation: 15, startedAtMs: expect.any(Number) },
        );
    });
});
