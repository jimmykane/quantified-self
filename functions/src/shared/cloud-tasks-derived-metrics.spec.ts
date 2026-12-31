import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueDerivedMetricsIngressTask, enqueueDerivedMetricsTask } from './cloud-tasks';
import { DERIVED_METRIC_KINDS } from '../../../shared/derived-metrics';

const hoisted = vi.hoisted(() => {
    const mockTaskQueue = { enqueue: vi.fn() };

    return {
        mockTaskQueue,
        mockFunctions: { taskQueue: vi.fn(() => mockTaskQueue) },
    };
});

vi.mock('firebase-admin/functions', () => ({ getFunctions: () => hoisted.mockFunctions }));

vi.mock('../config', () => ({
    config: {
        cloudtasks: {
            projectId: 'test-project',
            location: 'test-location',
            derivedMetricsIngressQueue: 'processDerivedMetricsIngressTask',
            derivedMetricsQueue: 'processDerivedMetricsTask',
            derivedMetricsIngressBucketSeconds: 30,
        },
    },
}));

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

describe('derived metrics task dispatch', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.mockTaskQueue.enqueue.mockResolvedValue(undefined);
    });

    afterEach(() => vi.useRealTimers());

    it('uses the derived metrics worker queue with the direct worker payload', async () => {
        await expect(enqueueDerivedMetricsTask('user/with spaces', 7.8)).resolves.toBe(true);

        expect(hoisted.mockFunctions.taskQueue).toHaveBeenCalledWith(
            'projects/test-project/locations/test-location/functions/processDerivedMetricsTask',
        );
        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledWith(
            { uid: 'user/with spaces', generation: 7 },
            { id: 'derived-metrics-user-with-spaces-7', scheduleDelaySeconds: 1 },
        );
    });

    it('maps Firebase duplicate errors to a skipped deterministic enqueue', async () => {
        hoisted.mockTaskQueue.enqueue.mockRejectedValue(Object.assign(new Error('Already exists'), {
            code: 'functions/task-already-exists',
        }));

        await expect(enqueueDerivedMetricsTask('user-1', 1)).resolves.toBe(false);
    });

    it('uses the ingress worker queue and an absolute delivery time for each debounce bucket', async () => {
        await expect(enqueueDerivedMetricsIngressTask('user/with spaces', undefined, 1_712_000_015_000)).resolves.toBe(true);

        expect(hoisted.mockFunctions.taskQueue).toHaveBeenCalledWith(
            'projects/test-project/locations/test-location/functions/processDerivedMetricsIngressTask',
        );
        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledWith(
            { uid: 'user/with spaces', bucketStartEpochSec: 1_712_000_010 },
            { id: 'derived-metrics-ingress-user-with-spaces-1712000010', scheduleTime: new Date(1_712_000_042_000) },
        );
    });

    it('keeps different debounce buckets separate', async () => {
        await enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000);
        await enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_055_000);

        expect(hoisted.mockTaskQueue.enqueue.mock.calls[0][1]).toMatchObject({
            id: 'derived-metrics-ingress-user-1-1712000010',
        });
        expect(hoisted.mockTaskQueue.enqueue.mock.calls[1][1]).toMatchObject({
            id: 'derived-metrics-ingress-user-1-1712000040',
        });
    });

    it('keeps targeted sleep ingress separate from event ingress in the same bucket', async () => {
        await enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, {
            taskScope: 'sleep',
            metricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
            incrementEventMutationVersion: false,
        });

        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledWith(
            {
                uid: 'user-1',
                bucketStartEpochSec: 1_712_000_010,
                metricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
                incrementEventMutationVersion: false,
            },
            {
                id: 'derived-metrics-ingress-user-1-1712000010-sleep',
                scheduleTime: new Date(1_712_000_042_000),
            },
        );
    });

    it('keeps owner priority separate from background tasks in the same scope and bucket', async () => {
        const options = { taskScope: 'training-load', metricKinds: [DERIVED_METRIC_KINDS.Form] };
        await enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, options);
        await enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, { ...options, immediate: true });
        const [background, priority] = hoisted.mockTaskQueue.enqueue.mock.calls;
        expect(background[0]).not.toHaveProperty('immediate');
        expect(priority[0]).toMatchObject({ immediate: true, metricKinds: [DERIVED_METRIC_KINDS.Form] });
        expect(priority[1].id).toBe(`${background[1].id}-immediate`);
        expect(priority[1].scheduleTime).toEqual(background[1].scheduleTime);
    });

    describe('same-instance ingress coalescing', () => {
        const nowMs = 1_712_000_015_000;

        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(nowMs);
        });

        it('shares one successful enqueue across concurrent and repeated writes before dispatch', async () => {
            let resolveEnqueue!: () => void;
            hoisted.mockTaskQueue.enqueue.mockImplementationOnce(() => new Promise<void>(resolve => { resolveEnqueue = resolve; }));

            const writes = Array.from({ length: 100 }, () => enqueueDerivedMetricsIngressTask('bulk-user', undefined, nowMs));

            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(1);
            resolveEnqueue();
            const results = await Promise.all(writes);

            expect(results).toEqual([true, ...Array(99).fill(false)]);
            await expect(enqueueDerivedMetricsIngressTask('bulk-user', undefined, nowMs)).resolves.toBe(false);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(1);
        });

        it('shares a Cloud Tasks duplicate response only within the still-open bucket', async () => {
            hoisted.mockTaskQueue.enqueue.mockRejectedValueOnce(Object.assign(new Error('Already exists'), {
                code: 'functions/task-already-exists',
            }));

            await expect(enqueueDerivedMetricsIngressTask('duplicate-user', undefined, nowMs)).resolves.toBe(false);
            await expect(enqueueDerivedMetricsIngressTask('duplicate-user', undefined, nowMs)).resolves.toBe(false);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(1);
        });

        it('propagates a failed shared enqueue to every waiter and lets the next call retry', async () => {
            const error = Object.assign(new Error('Permission denied'), { code: 7 });
            hoisted.mockTaskQueue.enqueue.mockRejectedValueOnce(error);

            const writes = [enqueueDerivedMetricsIngressTask('failed-user', undefined, nowMs),
                enqueueDerivedMetricsIngressTask('failed-user', undefined, nowMs)];

            expect(await Promise.allSettled(writes)).toEqual([
                { status: 'rejected', reason: error }, { status: 'rejected', reason: error },
            ]);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(1);

            await expect(enqueueDerivedMetricsIngressTask('failed-user', undefined, nowMs)).resolves.toBe(true);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(2);
        });

        it('keeps distinct owners, payloads, scopes and priority requests independent', async () => {
            const training = { taskScope: 'training-load', metricKinds: [DERIVED_METRIC_KINDS.Form] };

            const requests = [
                enqueueDerivedMetricsIngressTask('scoped-user', undefined, nowMs),
                enqueueDerivedMetricsIngressTask('another-user', undefined, nowMs),
                enqueueDerivedMetricsIngressTask('scoped-user', undefined, nowMs, training),
                enqueueDerivedMetricsIngressTask('scoped-user', undefined, nowMs, { ...training, immediate: true }),
                enqueueDerivedMetricsIngressTask('scoped-user', undefined, nowMs, { ...training, metricKinds: [DERIVED_METRIC_KINDS.Acwr] }),
            ];

            expect(await Promise.all(requests)).toEqual([true, true, true, true, true]);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(5);
            await expect(enqueueDerivedMetricsIngressTask('scoped-user', undefined, nowMs, training)).resolves.toBe(false);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(5);
        });

        it('uses the normal enqueue path at the dispatch deadline and opens the next bucket independently', async () => {
            await expect(enqueueDerivedMetricsIngressTask('expiry-user', undefined, nowMs)).resolves.toBe(true);
            vi.setSystemTime(1_712_000_041_999);
            await expect(enqueueDerivedMetricsIngressTask('expiry-user', undefined, nowMs)).resolves.toBe(false);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(1);

            vi.setSystemTime(1_712_000_042_000);
            hoisted.mockTaskQueue.enqueue.mockRejectedValueOnce(Object.assign(new Error('Already exists'), {
                code: 'functions/task-already-exists',
            }));
            await expect(enqueueDerivedMetricsIngressTask('expiry-user', undefined, nowMs)).resolves.toBe(false);
            await expect(enqueueDerivedMetricsIngressTask('expiry-user')).resolves.toBe(true);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(3);
            expect(hoisted.mockTaskQueue.enqueue.mock.calls[2][1].id).toBe('derived-metrics-ingress-expiry-user-1712000040');
        });

        it('does not make a late delivery wait for an expired in-flight enqueue', async () => {
            let resolveEnqueue!: () => void;
            hoisted.mockTaskQueue.enqueue
                .mockImplementationOnce(() => new Promise<void>(resolve => { resolveEnqueue = resolve; }))
                .mockRejectedValueOnce(Object.assign(new Error('Already exists'), { code: 'functions/task-already-exists' }));

            const pending = enqueueDerivedMetricsIngressTask('slow-user', undefined, nowMs);

            vi.setSystemTime(1_712_000_042_000);
            await expect(enqueueDerivedMetricsIngressTask('slow-user', undefined, nowMs)).resolves.toBe(false);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(2);
            resolveEnqueue();
            await expect(pending).resolves.toBe(true);
        });

        it('keeps explicit scheduling overrides on the normal enqueue path', async () => {
            await enqueueDerivedMetricsIngressTask('override-user', 9, nowMs);
            await enqueueDerivedMetricsIngressTask('override-user', 9, nowMs);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(2);
        });

        it('falls back to Cloud Tasks when the bounded local cache evicts an entry', async () => {
            for (let index = 0; index <= 256; index++) {
                await enqueueDerivedMetricsIngressTask(`capacity-user-${index}`, undefined, nowMs);
            }

            await enqueueDerivedMetricsIngressTask('capacity-user-0', undefined, nowMs);
            expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(258);
        });
    });

    it('schedules a worker after the remaining batching interval', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_712_000_015_125);
        await enqueueDerivedMetricsTask('user-1', 7, 90);
        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledWith({ uid: 'user-1', generation: 7 },
            { id: 'derived-metrics-user-1-7', scheduleTime: new Date(1_712_000_106_000) });
    });

    it('keeps the worker deadline fixed across slow transient enqueue attempts', async () => {
        vi.useFakeTimers();
        const nowMs = 1_712_000_015_000;
        vi.setSystemTime(nowMs);
        hoisted.mockTaskQueue.enqueue
            .mockImplementationOnce(async () => {
                vi.setSystemTime(nowMs + 20_000);
                throw Object.assign(new Error('Unavailable'), { code: 14 });
            })
            .mockImplementationOnce(async () => {
                vi.setSystemTime(nowMs + 40_000);
                throw Object.assign(new Error('Unavailable'), { code: 'functions/unavailable' });
            });

        const enqueued = expect(enqueueDerivedMetricsTask('user-1', 7, 90)).resolves.toBe(true);
        await vi.runAllTimersAsync();
        await enqueued;

        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledTimes(3);

        for (const [payload, options] of hoisted.mockTaskQueue.enqueue.mock.calls) {
            expect(payload).toEqual({ uid: 'user-1', generation: 7 });
            expect(options).toEqual({
                id: 'derived-metrics-user-1-7',
                scheduleTime: new Date(nowMs + 90_000),
            });
        }
    });

    it('rejects invalid ingress scopes and empty targeted metric lists before dispatch', async () => {
        await expect(enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, {
            taskScope: 'sleep/other',
            metricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
        })).rejects.toThrow('task scope is invalid');
        await expect(enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, {
            taskScope: 'sleep',
            metricKinds: [],
        })).rejects.toThrow('metric kinds are invalid');
        await expect(enqueueDerivedMetricsIngressTask('user-1', undefined, 1_712_000_015_000, {
            metricKinds: [DERIVED_METRIC_KINDS.TrainingBuildComparison],
        })).rejects.toThrow('requires a task scope');

        expect(hoisted.mockTaskQueue.enqueue).not.toHaveBeenCalled();
    });

    it('honors an explicit ingress delay override', async () => {
        await expect(enqueueDerivedMetricsIngressTask('user-1', 9, 1_712_000_015_000)).resolves.toBe(true);

        expect(hoisted.mockTaskQueue.enqueue).toHaveBeenCalledWith(
            { uid: 'user-1', bucketStartEpochSec: 1_712_000_010 },
            { id: 'derived-metrics-ingress-user-1-1712000010', scheduleTime: new Date(1_712_000_024_000) },
        );
    });
});
