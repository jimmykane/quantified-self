import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from 'firebase-functions/logger';
import { DERIVED_METRIC_KINDS } from '../../../shared/derived-metrics';

const taskDispatchRegistration = vi.hoisted(() => ({
    options: [] as unknown[],
}));

vi.mock('firebase-functions/v2/tasks', () => ({
    onTaskDispatched: (opts: unknown, handler: any) => {
        taskDispatchRegistration.options.push(opts);
        return handler;
    },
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
    getDefaultDerivedMetricKindsForDashboard: vi.fn(),
    markDerivedMetricsDirtyAndMaybeQueue: vi.fn(),
}));

vi.mock('../derived-metrics/derived-metrics.service', async () => {
    const actual = await vi.importActual<typeof import('../derived-metrics/derived-metrics.service')>(
        '../derived-metrics/derived-metrics.service',
    );
    return {
        ...actual,
        getDefaultDerivedMetricKindsForDashboard: hoisted.getDefaultDerivedMetricKindsForDashboard,
        markDerivedMetricsDirtyAndMaybeQueue: hoisted.markDerivedMetricsDirtyAndMaybeQueue,
    };
});

import { processDerivedMetricsIngressTask } from './derived-metrics-ingress-worker';

describe('processDerivedMetricsIngressTask', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.getDefaultDerivedMetricKindsForDashboard.mockReturnValue([
            DERIVED_METRIC_KINDS.Form,
            DERIVED_METRIC_KINDS.RecoveryNow,
        ]);
        hoisted.markDerivedMetricsDirtyAndMaybeQueue.mockResolvedValue({
            accepted: true,
            queued: true,
            generation: 12,
            metricKinds: [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
        });
    });

    it('retains memory headroom for derived-metric ingress tasks', () => {
        expect(taskDispatchRegistration.options).toContainEqual(expect.objectContaining({
            memory: '512MiB',
            timeoutSeconds: 120,
            region: 'europe-west2',
        }));
    });

    it.each([
        { accepted: true, queued: true, generation: 12, outcome: 'queued' },
        { accepted: true, queued: false, generation: 12, outcome: 'coalesced' },
        { accepted: false, queued: false, generation: null, outcome: 'not_admitted' },
        { accepted: false, queued: false, generation: 12, outcome: 'not_admitted' },
    ])('reports admission truthfully without calling rejected enqueue attempts lifecycle exclusions: $outcome / $generation', async result => {
        const { outcome, ...admission } = result;
        hoisted.markDerivedMetricsDirtyAndMaybeQueue.mockResolvedValueOnce({ ...admission, metricKinds: [DERIVED_METRIC_KINDS.Form] });
        const run = processDerivedMetricsIngressTask as unknown as (request: { data: { uid: string } }) => Promise<void>;

        if (!admission.accepted && admission.generation !== null) {
            await expect(run({ data: { uid: 'PRIVATE_OWNER' } })).rejects.toThrow('derived_metrics_ingress_enqueue_failed');
            expect(logger.info).toHaveBeenCalledWith('[DerivedMetrics]', expect.objectContaining({
                event: 'worker_attempt', stage: 'ingress', outcome: 'failed',
            }));
        } else {
            await expect(run({ data: { uid: 'PRIVATE_OWNER' } })).resolves.toBeUndefined();
        }

        const observations = vi.mocked(logger.info).mock.calls.filter(([message, fields]) => message === '[DerivedMetrics]' && fields.event === 'ingress');
        expect(observations).toEqual([['[DerivedMetrics]', { telemetryVersion: 1, event: 'ingress', outcome }]]);
    });

    it('marks derived metrics dirty with event mutation increment', async () => {
        await (processDerivedMetricsIngressTask as any)({
            data: {
                uid: 'user-1',
                bucketStartEpochSec: 1712000010,
            },
        });

        expect(hoisted.markDerivedMetricsDirtyAndMaybeQueue).toHaveBeenCalledWith(
            'user-1',
            [DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.RecoveryNow],
            { incrementEventMutationVersion: true, background: true },
        );
    });

    it('marks only the requested metric dirty for sleep ingress without changing event mutation version', async () => {
        await (processDerivedMetricsIngressTask as any)({
            data: {
                uid: 'user-1',
                bucketStartEpochSec: 1712000010,
                metricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
                incrementEventMutationVersion: false,
            },
        });

        expect(hoisted.getDefaultDerivedMetricKindsForDashboard).not.toHaveBeenCalled();
        expect(hoisted.markDerivedMetricsDirtyAndMaybeQueue).toHaveBeenCalledWith(
            'user-1',
            [DERIVED_METRIC_KINDS.TrainingBuildComparison],
            { incrementEventMutationVersion: false, preserveWorkoutInputs: true, background: true },
        );
    });

    it.each([
        [DERIVED_METRIC_KINDS.TrainingReadiness, DERIVED_METRIC_KINDS.TrainingBuildComparison],
        [DERIVED_METRIC_KINDS.TrainingBuildComparison, DERIVED_METRIC_KINDS.TrainingCapacity],
    ])('preserves workout inputs only for strictly sleep/HRV metric sets: %s', async (...metricKinds) => {
        await (processDerivedMetricsIngressTask as any)({ data: { uid: 'user-1', metricKinds, incrementEventMutationVersion: false } });
        const options = hoisted.markDerivedMetricsDirtyAndMaybeQueue.mock.calls[0][2];
        expect(options.preserveWorkoutInputs === true).toBe(!metricKinds.includes(DERIVED_METRIC_KINDS.TrainingCapacity));
    });

    it.each([true, false, undefined, 'true', 1])('accepts only boolean internal priority: %s', async immediate => {
        await (processDerivedMetricsIngressTask as unknown as (request: unknown) => Promise<void>)({ data: { uid: 'user-1', immediate } });
        expect(hoisted.markDerivedMetricsDirtyAndMaybeQueue).toHaveBeenCalledWith('user-1', expect.any(Array),
            { incrementEventMutationVersion: true, background: immediate !== true });
    });

    it('rejects malformed targeted metric kinds instead of rebuilding every metric', async () => {
        await (processDerivedMetricsIngressTask as any)({
            data: {
                uid: 'user-1',
                metricKinds: ['not-a-metric'],
            },
        });

        expect(hoisted.getDefaultDerivedMetricKindsForDashboard).not.toHaveBeenCalled();
        expect(hoisted.markDerivedMetricsDirtyAndMaybeQueue).not.toHaveBeenCalled();
    });

    it('skips payloads missing uid', async () => {
        await (processDerivedMetricsIngressTask as any)({
            data: {
                uid: '',
                bucketStartEpochSec: 1712000010,
            },
        });

        expect(hoisted.markDerivedMetricsDirtyAndMaybeQueue).not.toHaveBeenCalled();
    });

    it('rethrows errors so Cloud Tasks retries can apply', async () => {
        const transientError = new Error('transient_ingress_failure');
        hoisted.markDerivedMetricsDirtyAndMaybeQueue.mockRejectedValueOnce(transientError);

        await expect((processDerivedMetricsIngressTask as any)({
            data: {
                uid: 'user-2',
                bucketStartEpochSec: 1712000010,
            },
        })).rejects.toThrow('transient_ingress_failure');
    });

    it('retries a failed rebuild enqueue instead of acknowledging the invalidation', async () => {
        hoisted.markDerivedMetricsDirtyAndMaybeQueue.mockResolvedValueOnce({
            accepted: false, queued: false, generation: 12, metricKinds: [DERIVED_METRIC_KINDS.Form],
        });
        await expect((processDerivedMetricsIngressTask as unknown as (request: unknown) => Promise<void>)({
            data: { uid: 'user-1' },
        })).rejects.toThrow('derived_metrics_ingress_enqueue_failed');
    });

    it.each([
        { accepted: false, queued: false, generation: null }, // Deletion or rollout skip.
        { accepted: true, queued: false, generation: 12 }, // Coalesced with existing work.
    ])('acknowledges intentional skips and coalesced work: %j', async result => {
        hoisted.markDerivedMetricsDirtyAndMaybeQueue.mockResolvedValueOnce({
            ...result, metricKinds: [DERIVED_METRIC_KINDS.Form],
        });
        await expect((processDerivedMetricsIngressTask as unknown as (request: unknown) => Promise<void>)({
            data: { uid: 'user-1' },
        })).resolves.toBeUndefined();
    });
});
