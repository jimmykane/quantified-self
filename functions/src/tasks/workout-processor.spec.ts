import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { Request as WorkoutTaskRequest } from 'firebase-functions/v2/tasks';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { QueueResult } from '../queue-utils';

// Mock firebase-functions v2 tasks
vi.mock('firebase-functions/v2/tasks', () => ({
    onTaskDispatched: (opts: any, handler: any) => handler,
}));

const { mockLoggerInfo, mockLoggerWarn } = vi.hoisted(() => ({
    mockLoggerInfo: vi.fn(),
    mockLoggerWarn: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => ({
    info: mockLoggerInfo,
    warn: mockLoggerWarn,
    error: vi.fn(),
}));

// Hoisted mocks for admin
const { mockCollection, mockDoc, mockGet } = vi.hoisted(() => {
    const mockGet = vi.fn();

    const mockDoc = {
        get: mockGet,
        update: vi.fn(),
    };

    const mockCollection = {
        doc: vi.fn().mockReturnValue(mockDoc),
    };

    return {
        mockCollection,
        mockDoc,
        mockGet,
    };
});

vi.mock('firebase-admin', () => ({
    firestore: () => ({
        collection: vi.fn().mockReturnValue(mockCollection),
    }),
}));

// Mock queue dependencies
const { mockParseWorkoutQueueItemForServiceName, mockIsQueueItemDeletedForUserCleanup } = vi.hoisted(() => ({
    mockParseWorkoutQueueItemForServiceName: vi.fn(),
    mockIsQueueItemDeletedForUserCleanup: vi.fn(),
}));

vi.mock('../queue', () => ({
    parseWorkoutQueueItemForServiceName: mockParseWorkoutQueueItemForServiceName,
}));

vi.mock('../queue/cleanup-tombstone', () => ({
    isQueueItemDeletedForUserCleanup: mockIsQueueItemDeletedForUserCleanup,
}));

// Import AFTER mocks
import { processWorkoutTask } from './workout-processor';

describe('processWorkoutTask', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockIsQueueItemDeletedForUserCleanup.mockResolvedValue(false);
        // Reset doc chain
        mockCollection.doc.mockReturnValue(mockDoc);
    });

    it.each([
        [QueueResult.Processed, 'acknowledged', false],
        [QueueResult.Deferred, 'deferred', false],
        [QueueResult.TokenRefreshDeferred, 'token_refresh_deferred', false],
        [QueueResult.MovedToDLQ, 'dead_lettered', false],
        [QueueResult.RetryIncremented, 'retry', true],
        [QueueResult.Failed, 'failed', true],
    ])('reports %s as an attempt, not a committed import', async (result, outcome, rejects) => {
        mockGet.mockResolvedValue({ exists: true, data: () => ({ processed: false }) });
        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(result);
        const invokeTask = processWorkoutTask as unknown as (request: { data: Record<string, unknown> }) => Promise<void>;
        const invocation = invokeTask({ data: { queueItemId: 'PRIVATE_QUEUE', serviceName: ServiceNames.WahooAPI } });

        if (rejects) await expect(invocation).rejects.toThrow();
        else await invocation;
        expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityImport]', {
            event: 'worker_attempt', telemetryVersion: 1, provider: 'wahoo', outcome, durationMs: expect.any(Number),
        });
        const safe = mockLoggerInfo.mock.calls.filter(([message]) => message === '[ActivityImport]');
        expect(safe).toHaveLength(1);
        expect(JSON.stringify(safe)).not.toContain('PRIVATE_QUEUE');
    });

    it('should process a valid queue item', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;

        const queueData = {
            processed: false,
            some: 'data',
            dispatchRecoveryGeneration: 3,
        };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Processed);

        const request = {
            data: { queueItemId, serviceName }
        };

        // Since we mocked onTaskDispatched to return the handler, processWorkoutTask IS the handler
        await (processWorkoutTask as any)(request);

        expect(mockParseWorkoutQueueItemForServiceName).toHaveBeenCalledWith(
            serviceName,
            expect.objectContaining({
                id: queueItemId,
                ref: mockDoc,
                processed: false,
                some: 'data',
                dispatchRecoveryGeneration: 3,
            }),
        );
    });

    it('passes the dispatch recovery generation to queue processing', async () => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, dispatchRecoveryGeneration: 3 }),
        });
        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.TokenRefreshDeferred);

        const invokeTask = processWorkoutTask as unknown as (
            request: { data: Record<string, unknown> },
        ) => Promise<void>;

        await expect(invokeTask({
            data: {
                queueItemId: 'recovery-item',
                serviceName: ServiceNames.SuuntoApp,
                dispatchRecoveryGeneration: 3,
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).toHaveBeenCalledWith(
            ServiceNames.SuuntoApp,
            expect.objectContaining({ id: 'recovery-item' }),
            undefined,
            undefined,
            undefined,
            undefined,
            3,
        );
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            `[TaskWorker] Deferred ${ServiceNames.SuuntoApp} item recovery-item while another worker refreshes its token.`,
        );
        expect(mockLoggerWarn).not.toHaveBeenCalledWith(
            expect.stringContaining('recovery-item'),
        );
    });

    it('skips an older dispatch recovery generation before provider processing', async () => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, dispatchRecoveryGeneration: 4 }),
        });

        const invokeTask = processWorkoutTask as unknown as (
            request: { data: Record<string, unknown> },
        ) => Promise<void>;

        await expect(invokeTask({
            data: {
                queueItemId: 'stale-recovery-item',
                serviceName: ServiceNames.SuuntoApp,
                dispatchRecoveryGeneration: 3,
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            `[TaskWorker] Skipping stale ${ServiceNames.SuuntoApp} task for item stale-recovery-item; the dispatch recovery generation has advanced.`,
        );
    });

    it('should skip if item already processed', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: true };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        const request = {
            data: { queueItemId, serviceName }
        };

        await (processWorkoutTask as any)(request);

        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])('skips a stale %s task whose payload revision no longer matches the queue document', async serviceName => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, queueRevision: 'revision-2' }),
        });

        await expect((processWorkoutTask as any)({
            data: {
                queueItemId: 'stable-coros-id',
                serviceName,
                queueRevision: 'revision-1',
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])('skips a legacy %s task when the queue document has moved to revisioned processing', async serviceName => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, queueRevision: 'revision-2' }),
        });

        await expect((processWorkoutTask as any)({
            data: {
                queueItemId: 'stable-coros-id',
                serviceName,
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it('skips a legacy COROS task when its creation-time generation was replaced', async () => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, dateCreated: 200 }),
        });

        await expect((processWorkoutTask as any)({
            data: {
                queueItemId: 'stable-coros-id',
                serviceName: ServiceNames.COROSAPI,
                queueDateCreated: 100,
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it('processes a legacy COROS task when its creation-time generation still matches', async () => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, dateCreated: 100 }),
        });
        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Processed);

        const invokeTask = processWorkoutTask as unknown as (
            request: { data: Record<string, unknown> },
        ) => Promise<void>;

        await expect(invokeTask({
            data: {
                queueItemId: 'legacy-coros-id',
                serviceName: ServiceNames.COROSAPI,
                queueDateCreated: 100,
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).toHaveBeenCalledWith(
            ServiceNames.COROSAPI,
            expect.objectContaining({
                id: 'legacy-coros-id',
                dateCreated: 100,
            }),
        );
    });

    it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])('processes the matching %s queue revision normally', async serviceName => {
        mockGet.mockResolvedValue({
            exists: true,
            data: () => ({ processed: false, queueRevision: 'revision-2' }),
        });
        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Processed);

        await expect((processWorkoutTask as any)({
            data: {
                queueItemId: 'stable-coros-id',
                serviceName,
                queueRevision: 'revision-2',
            },
        })).resolves.toBeUndefined();

        expect(mockParseWorkoutQueueItemForServiceName).toHaveBeenCalledWith(
            serviceName,
            expect.objectContaining({
                id: 'stable-coros-id',
                queueRevision: 'revision-2',
            }),
        );
    });

    it('should NOT throw if item exists in failed_jobs (stops Cloud Task retry loop)', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;

        mockGet.mockImplementation(() => {
            // First call (queueDoc.exists)
            return Promise.resolve({ exists: false });
        });

        // Mock the second .doc().get() call for failed_jobs check
        // We need to allow the mock implementation to return a different result for the second call
        // But since we have a chain of mocks, we need to inspect how the mocks are set up in the beforeEach
        // The mockCollection.doc returns mockDoc. mockDoc.get is what we are mocking.

        // Simulating the sequence:
        // 1. queueRef.get() -> returns { exists: false }
        // 2. failedJobRef.get() -> returns { exists: true }
        mockGet
            .mockResolvedValueOnce({ exists: false })
            .mockResolvedValueOnce({ exists: true });

        const request = {
            data: { queueItemId, serviceName }
        };

        // Expect success to stop retry loop
        await expect((processWorkoutTask as any)(request)).resolves.toBeUndefined();
        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it('should throw if item does not exist AND not in failed_jobs (triggers Cloud Task retry)', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;

        // Simulating the sequence:
        // 1. queueRef.get() -> returns { exists: false }
        // 2. failedJobRef.get() -> returns { exists: false }
        mockGet
            .mockResolvedValueOnce({ exists: false })
            .mockResolvedValueOnce({ exists: false });

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).rejects.toThrow(
            '[TaskWorker] Queue item test-id not found in garminAPIActivityQueue'
        );
        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    it('should NOT throw if item was deleted during account cleanup', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;

        mockGet
            .mockResolvedValueOnce({ exists: false })
            .mockResolvedValueOnce({ exists: false });
        mockIsQueueItemDeletedForUserCleanup.mockResolvedValueOnce(true);

        await expect((processWorkoutTask as any)({
            data: { queueItemId, serviceName }
        })).resolves.toBeUndefined();

        expect(mockIsQueueItemDeletedForUserCleanup).toHaveBeenCalledWith('garminAPIActivityQueue', queueItemId);
        expect(mockParseWorkoutQueueItemForServiceName).not.toHaveBeenCalled();
    });

    describe('account cleanup during processing', () => {
        const queueItemId = 'cleanup-race-workout';

        const request: WorkoutTaskRequest = {
            queueName: 'workouts',
            id: 'cleanup-race-task',
            retryCount: 0,
            executionCount: 0,
            scheduledTime: '2026-01-01T00:00:00Z',
            data: { queueItemId, serviceName: ServiceNames.SuuntoApp },
        };

        const firestoreError = new Error('NOT_FOUND: queue update');

        // SAFETY: The task mock returns the callback as the callable export.
        const invokeTask = processWorkoutTask as typeof processWorkoutTask & ((task: WorkoutTaskRequest) => Promise<void>);

        beforeEach(() => {
            mockGet.mockResolvedValueOnce({ exists: true, data: () => ({ processed: false }) });
        });

        it.each([
            ['failed transition', QueueResult.Failed],
            ['retry requested by the processor', QueueResult.RetryIncremented],
            ['thrown Firestore error', firestoreError],
        ])('acknowledges a %s once cleanup removed the queue row', async (_label, result) => {
            mockIsQueueItemDeletedForUserCleanup.mockResolvedValueOnce(true);
            mockGet.mockResolvedValueOnce({ exists: false });

            if (result instanceof Error) {
                mockParseWorkoutQueueItemForServiceName.mockRejectedValueOnce(result);
            } else {
                mockParseWorkoutQueueItemForServiceName.mockResolvedValueOnce(result);
            }

            await expect(invokeTask(request)).resolves.toBeUndefined();

            expect(mockGet).toHaveBeenCalledTimes(2);
            expect(mockIsQueueItemDeletedForUserCleanup).toHaveBeenCalledWith('suuntoAppWorkoutQueue', queueItemId);
            expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityImport]', {
                event: 'worker_attempt', telemetryVersion: 1, provider: 'suunto',
                outcome: 'cleanup_removed', durationMs: expect.any(Number),
            });
            expect(mockLoggerWarn).not.toHaveBeenCalled();
            expect(logger.error).not.toHaveBeenCalled();
        });

        it('keeps a Firestore error retryable without a cleanup marker', async () => {
            mockParseWorkoutQueueItemForServiceName.mockRejectedValueOnce(firestoreError);

            await expect(invokeTask(request)).rejects.toBe(firestoreError);

            expect(mockGet).toHaveBeenCalledOnce();
            expect(logger.error).toHaveBeenCalledOnce();
        });

        it.each([
            ['a queue row still exists', false],
            ['the queue lookup fails', true],
        ])('preserves the original retry when %s', async (_label, lookupFails) => {
            mockIsQueueItemDeletedForUserCleanup.mockResolvedValueOnce(true);
            mockParseWorkoutQueueItemForServiceName.mockRejectedValueOnce(firestoreError);

            if (lookupFails) {
                mockGet.mockRejectedValueOnce(new Error('Firestore unavailable'));
            } else {
                mockGet.mockResolvedValueOnce({ exists: true });
            }

            await expect(invokeTask(request)).rejects.toBe(firestoreError);

            expect(mockGet).toHaveBeenCalledTimes(2);
            expect(logger.error).toHaveBeenCalledOnce();
        });
    });

    it('should throw if processing fails triggering task retry', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockRejectedValue(new Error('Fail'));

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).rejects.toThrow('Fail');
    });

    it('should throw Error if QueueResult.Failed is returned', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Failed);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).rejects.toThrow(`Fatal failure updating state for ${serviceName} item: ${queueItemId}`);
    });

    it('should NOT throw if QueueResult.Processed is returned', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Processed);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).resolves.toBeUndefined();
    });

    it('should throw if QueueResult.RetryIncremented is returned', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.RetryIncremented);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).rejects.toThrow(`Item ${queueItemId} failed and was scheduled for retry.`);
    });

    it('should NOT throw if QueueResult.MovedToDLQ is returned', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.MovedToDLQ);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).resolves.toBeUndefined();
    });

    it('should NOT throw if QueueResult.Deferred is returned', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Deferred);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).resolves.toBeUndefined();
    });

    it('should mark skipped queue result processed instead of acking without a queue transition', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        mockParseWorkoutQueueItemForServiceName.mockResolvedValue(QueueResult.Skipped);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).resolves.toBeUndefined();
        expect(mockDoc.update).toHaveBeenCalledWith(expect.objectContaining({
            processed: true,
            resultStatus: 'skipped',
            skippedReason: 'worker_returned_skipped',
        }));
    });

    it('should throw error for unexpected QueueResult', async () => {
        const queueItemId = 'test-id';
        const serviceName = ServiceNames.GarminAPI;
        const queueData = { processed: false };

        mockGet.mockResolvedValue({
            exists: true,
            data: () => queueData,
        });

        // Use a value that doesn't exist in QueueResult enum
        mockParseWorkoutQueueItemForServiceName.mockResolvedValue('UNKNOWN_RESULT' as any);

        const request = {
            data: { queueItemId, serviceName }
        };

        await expect((processWorkoutTask as any)(request)).rejects.toThrow(`Unexpected result for ${queueItemId}: UNKNOWN_RESULT`);
    });
});
