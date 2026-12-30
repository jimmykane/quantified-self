import { sourceReferenceFingerprint } from '../reparse/non-activity-sources';
import { ActivityIdentityConflictError, ACTIVITY_IDENTITY_CONFLICT_MESSAGE } from '../shared/activity-identity-conflict';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
    const capturedTaskOptions: unknown[] = [];
    const sourceMetadata = vi.fn();
    const reparseEventFromOriginalFiles = vi.fn();
    const writeReparseStatus = vi.fn();

    const isReparsePersistenceSkippedForUserDeletionError = vi.fn((error: unknown) =>
        error instanceof Error && ['EventWriteSkippedForDeletedUserError', 'EventWriteSkippedForDeletedEventError'].includes(error.name));

    const isSportsLibReparseTerminalFailureMessage = vi.fn((errorMessage: string) =>
        errorMessage.startsWith('[sports-lib-reparse] Reparse target sports-lib version ')
        || /^Event .* was not found for user .*$/.test(errorMessage)
        || errorMessage.includes('Reparse exceeded safe runtime budget')
        || errorMessage.includes('is too heavy for automatic reparse')
        || errorMessage.includes('Previous heavy reparse attempt did not complete before retry'));

    const getSportsLibReparseFailureReason = vi.fn((errorMessage: string) =>
        errorMessage.includes('Reparse exceeded safe runtime budget')
        || errorMessage.includes('is too heavy for automatic reparse')
        || errorMessage.includes('Previous heavy reparse attempt did not complete before retry')
            ? 'TOO_HEAVY_FOR_AUTO_REPARSE'
            : 'REPARSE_FAILED');

    const resolveTargetSportsLibVersion = vi.fn(() => '9.0.99');
    const resolveRuntimeSportsLibVersion = vi.fn(() => '9.0.99');

    const classifySportsLibReparseVersionDisposition = vi.fn((targetVersion: string, runtimeVersion: string) => {
        if (targetVersion === runtimeVersion) return 'match';

        return targetVersion < runtimeVersion ? 'target_superseded' : 'runtime_behind';
    });

    const getSportsLibReparseEventDurationMs = vi.fn(() => null);

    const isSportsLibReparseDurationHeavy = vi.fn((durationMs: number | null | undefined) =>
        typeof durationMs === 'number' && durationMs >= 24 * 60 * 60 * 1000);

    const isSportsLibReparseTooHeavyForAutomaticReparse = vi.fn(() => false);
    const enqueueSportsLibReparseHeavyTask = vi.fn().mockResolvedValue(true);

    const getUserDeletionGuardState = vi.fn().mockResolvedValue({
        userExists: true,
        deletionInProgress: false,
        shouldSkip: false,
    });

    const runtimeDefaults = {
        enabled: false,
        scanLimit: 200,
        enqueueLimit: 100,
        uidAllowlist: null as string[] | null,
    };

    const jobGet = vi.fn();
    const jobSet = vi.fn().mockResolvedValue(undefined);
    const recursiveDelete = vi.fn().mockResolvedValue(undefined);

    const collection = vi.fn((collectionName: string) => ({
        doc: vi.fn((id: string) => ({
            path: `${collectionName}/${id}`,
            get: jobGet,
            set: jobSet,
        })),
    }));

    const eventDocGet = vi.fn().mockResolvedValue({ exists: false, data: () => ({}) });
    const doc = vi.fn(() => ({ get: eventDocGet }));

    const serverTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');
    const deleteField = vi.fn(() => 'DELETE_FIELD');

    return {
        capturedTaskOptions,
        sourceMetadata,
        reparseEventFromOriginalFiles,
        writeReparseStatus,
        isReparsePersistenceSkippedForUserDeletionError,
        isSportsLibReparseTerminalFailureMessage,
        getSportsLibReparseFailureReason,
        resolveTargetSportsLibVersion,
        resolveRuntimeSportsLibVersion,
        classifySportsLibReparseVersionDisposition,
        getSportsLibReparseEventDurationMs,
        isSportsLibReparseDurationHeavy,
        isSportsLibReparseTooHeavyForAutomaticReparse,
        enqueueSportsLibReparseHeavyTask,
        getUserDeletionGuardState,
        runtimeDefaults,
        jobGet,
        jobSet,
        recursiveDelete,
        collection,
        eventDocGet,
        doc,
        serverTimestamp,
        deleteField,
    };
});

vi.mock('firebase-functions/v2/tasks', () => ({
    onTaskDispatched: (opts: unknown, handler: any) => {
        hoisted.capturedTaskOptions.push(opts);
        return handler;
    },
}));

vi.mock('../reparse/sports-lib-reparse.service', () => ({
    SPORTS_LIB_REPARSE_AUTO_TOO_HEAVY_DURATION_MS: null,
    SPORTS_LIB_REPARSE_FAILURE_REASONS: {
        ReparseFailed: 'REPARSE_FAILED',
        TooHeavyForAutoReparse: 'TOO_HEAVY_FOR_AUTO_REPARSE',
    },
    SPORTS_LIB_REPARSE_HEAVY_REASONS: { Duration: 'duration_gte_24h', ManualAdmin: 'manual_admin' },
    SPORTS_LIB_REPARSE_HEAVY_SAFE_RUNTIME_BUDGET_MS: 15 * 60 * 1000,
    SPORTS_LIB_REPARSE_JOBS_COLLECTION: 'sportsLibReparseJobs',
    SPORTS_LIB_REPARSE_NORMAL_SAFE_RUNTIME_BUDGET_MS: 25 * 60 * 1000,
    SPORTS_LIB_REPARSE_PROCESSING_TIERS: { Normal: 'normal', Heavy: 'heavy' },
    SPORTS_LIB_REPARSE_RUNTIME_DEFAULTS: hoisted.runtimeDefaults,
    SPORTS_LIB_REPARSE_SKIP_REASON_NO_ORIGINAL_FILES: 'NO_ORIGINAL_FILES',
    getSportsLibReparseEventDurationMs: hoisted.getSportsLibReparseEventDurationMs,
    getSportsLibReparseFailureReason: hoisted.getSportsLibReparseFailureReason,
    isSportsLibReparseDurationHeavy: hoisted.isSportsLibReparseDurationHeavy,
    isSportsLibReparseTooHeavyForAutomaticReparse: hoisted.isSportsLibReparseTooHeavyForAutomaticReparse,
    reparseEventFromOriginalFiles: hoisted.reparseEventFromOriginalFiles,
    extractSourceFiles: (data: { originalFiles?: unknown[] }) => data.originalFiles || [],
    isReparsePersistenceSkippedForUserDeletionError: hoisted.isReparsePersistenceSkippedForUserDeletionError,
    isSportsLibReparseTerminalFailureMessage: hoisted.isSportsLibReparseTerminalFailureMessage,
    writeReparseStatus: hoisted.writeReparseStatus,
    resolveTargetSportsLibVersion: hoisted.resolveTargetSportsLibVersion,
    resolveRuntimeSportsLibVersion: hoisted.resolveRuntimeSportsLibVersion,
    classifySportsLibReparseVersionDisposition: hoisted.classifySportsLibReparseVersionDisposition,
}));

vi.mock('../shared/cloud-tasks', () => ({
    enqueueSportsLibReparseHeavyTask: hoisted.enqueueSportsLibReparseHeavyTask,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: hoisted.getUserDeletionGuardState,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        constructor(uid: string, phase: string, originalError: unknown) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
            this.cause = originalError;
        }
    },
}));

vi.mock('firebase-admin', () => {
    const firestoreFn = vi.fn(() => ({
        collection: hoisted.collection,
        doc: hoisted.doc,
        recursiveDelete: hoisted.recursiveDelete,
    }));
    return { firestore: firestoreFn, storage: () => ({ bucket: () => ({ file: () => ({ getMetadata: hoisted.sourceMetadata }) }) }) };
});

vi.mock('firebase-admin/firestore', async importOriginal => ({
    ...await importOriginal<typeof import('firebase-admin/firestore')>(),
    FieldValue: {
        serverTimestamp: hoisted.serverTimestamp,
        delete: hoisted.deleteField,
    },
}));

import { processSportsLibReparseHeavyTask, processSportsLibReparseTask } from './sports-lib-reparse-worker';

describe('processSportsLibReparseTask', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.runtimeDefaults.enabled = false;
        hoisted.runtimeDefaults.scanLimit = 200;
        hoisted.runtimeDefaults.enqueueLimit = 100;
        hoisted.runtimeDefaults.uidAllowlist = null;
        hoisted.eventDocGet.mockResolvedValue({ exists: false, data: () => ({}) });
        hoisted.getSportsLibReparseEventDurationMs.mockReturnValue(null);
        hoisted.isSportsLibReparseDurationHeavy.mockImplementation((durationMs: number | null | undefined) =>
            typeof durationMs === 'number' && durationMs >= 24 * 60 * 60 * 1000);
        hoisted.isSportsLibReparseTooHeavyForAutomaticReparse.mockImplementation(() => false);
        hoisted.isSportsLibReparseTerminalFailureMessage.mockImplementation((errorMessage: string) =>
            errorMessage.startsWith('[sports-lib-reparse] Reparse target sports-lib version ')
            || /^Event .* was not found for user .*$/.test(errorMessage)
            || errorMessage.includes('Reparse exceeded safe runtime budget')
            || errorMessage.includes('is too heavy for automatic reparse')
            || errorMessage.includes('Previous heavy reparse attempt did not complete before retry'));
        hoisted.getSportsLibReparseFailureReason.mockImplementation((errorMessage: string) =>
            errorMessage.includes('Reparse exceeded safe runtime budget')
            || errorMessage.includes('is too heavy for automatic reparse')
            || errorMessage.includes('Previous heavy reparse attempt did not complete before retry')
                ? 'TOO_HEAVY_FOR_AUTO_REPARSE'
                : 'REPARSE_FAILED');
        hoisted.enqueueSportsLibReparseHeavyTask.mockResolvedValue(true);
        hoisted.getUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        hoisted.reparseEventFromOriginalFiles.mockResolvedValue({
            status: 'completed',
            sourceFilesCount: 1,
            parsedActivitiesCount: 1,
            staleActivitiesDeleted: 0,
        });
        hoisted.resolveTargetSportsLibVersion.mockReturnValue('9.0.99');
        hoisted.resolveRuntimeSportsLibVersion.mockReturnValue('9.0.99');
        hoisted.classifySportsLibReparseVersionDisposition.mockImplementation((targetVersion: string, runtimeVersion: string) => {
            if (targetVersion === runtimeVersion) return 'match';

            return targetVersion < runtimeVersion ? 'target_superseded' : 'runtime_behind';
        });
    });

    it('should register with reparse runtime limits', () => {
        expect(hoisted.capturedTaskOptions[0]).toMatchObject({
            memory: '1GiB',
            cpu: 1,
            concurrency: 1,
            timeoutSeconds: 1800,
        });
        expect(hoisted.capturedTaskOptions[0]).not.toHaveProperty('maxInstances');
    });

    it('should register heavy worker with capped heavy runtime limits and retry config', () => {
        expect(hoisted.capturedTaskOptions[1]).toMatchObject({
            memory: '8GiB',
            cpu: 4,
            concurrency: 1,
            maxInstances: 1,
            timeoutSeconds: 960,
            retryConfig: expect.objectContaining({
                maxAttempts: 10,
            }),
            rateLimits: {
                maxConcurrentDispatches: 1,
                maxDispatchesPerSecond: 1,
            },
        });
    });

    it('should skip when job is already completed', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'completed',
                attemptCount: 1,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should skip when job is already superseded', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'superseded',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.98',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should skip when job already has a terminal failure', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'failed',
                terminalFailure: true,
                lastError: 'Event e1 was not found for user u1',
                attemptCount: 1,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should throw when jobId is missing from task payload', async () => {
        await expect((processSportsLibReparseTask as any)({ data: {} })).rejects.toThrow(
            'Missing jobId in sports-lib reparse task payload.',
        );
        expect(hoisted.jobGet).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should skip when job document does not exist', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: false,
            data: () => ({}),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'missing-job' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should process and complete job successfully', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            mode: 'reimport',
            targetSportsLibVersion: '9.0.99',
            beforePersist: expect.any(Function),
        }));
        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'completed',
            targetSportsLibVersion: '9.0.99',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'completed',
        }), { merge: true });
    });

    it.each([
        { userExists: false, deletionInProgress: false, shouldSkip: true },
        { userExists: true, deletionInProgress: false, shouldSkip: false, demo: { state: 'ready' } },
    ])('skips reparse writes on a missing or demo account %j', async guard => {
        hoisted.getUserDeletionGuardState.mockResolvedValueOnce(guard);
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'deleted-user',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should no-op before persisting reparsed event data when deletion starts mid-run', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: false,
                deletionInProgress: false,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'deleted-user',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockImplementation(async (_uid, _eventId, options) => {
            await options.beforePersist();

            return {
                status: 'completed',
                sourceFilesCount: 1,
                parsedActivitiesCount: 1,
                staleActivitiesDeleted: 0,
            };
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should mark job failed before rethrowing deletion guard read errors during reparse', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockRejectedValueOnce(new Error('guard read failed'));
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockImplementation(async (_uid, _eventId, options) => {
            await options.beforePersist();

            return {
                status: 'completed',
                sourceFilesCount: 1,
                parsedActivitiesCount: 1,
                staleActivitiesDeleted: 0,
            };
        });

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } }))
            .rejects.toThrow('Could not read deletion guard for user u1 during sports_lib_reparse_worker.');

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(2, expect.objectContaining({
            status: 'failed',
            lastError: 'Could not read deletion guard for user u1 during sports_lib_reparse_worker.',
        }), { merge: true });
    });

    it('should no-op before writing reparse status when deletion starts after parsing', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: false,
                deletionInProgress: false,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'deleted-user',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should requeue duration-heavy jobs to the heavy worker without parsing on normal worker', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).toHaveBeenCalledWith('job-1');
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'pending',
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
            eventDurationMs: 33 * 60 * 60 * 1000,
        }), { merge: true });
    });

    it('preserves the source replacement generation when routing to the heavy worker', async () => {
        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'pending', attemptCount: 1, sourceRetryGeneration: 2, eventDurationMs: 25 * 60 * 60 * 1000,
            targetSportsLibVersion: '9.0.99' }) });
        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });
        expect(hoisted.enqueueSportsLibReparseHeavyTask).toHaveBeenCalledWith('job-1', { taskNameSuffix: 'source-2' });
        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
    });

    it('should mark duration-heavy jobs failed when the heavy task is not created', async () => {
        hoisted.enqueueSportsLibReparseHeavyTask.mockResolvedValueOnce(false);
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).toHaveBeenCalledWith('job-1');
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'pending',
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
            eventDurationMs: 33 * 60 * 60 * 1000,
        }), { merge: true });
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(2, expect.objectContaining({
            status: 'failed',
            lastError: 'Heavy reparse task was not created because a task name already exists for job job-1.',
            enqueuedAt: 'DELETE_FIELD',
        }), { merge: true });
    });

    it('should delete duration-heavy jobs when deletion starts after heavy task is not created', async () => {
        hoisted.enqueueSportsLibReparseHeavyTask.mockResolvedValueOnce(false);
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).toHaveBeenCalledWith('job-1');
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'pending',
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should delete duration-heavy jobs when deletion starts before heavy task enqueue', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'pending',
            processingTier: 'heavy',
            heavyReason: 'duration_gte_24h',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should no-op before heavy requeue writes when deletion starts after the start check', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'deleting-user',
                eventId: 'e1',
                eventPath: 'users/deleting-user/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should mark job failed when the deletion guard cannot be read before heavy requeue', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockRejectedValueOnce(new Error('guard read failed'));
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } }))
            .rejects.toThrow('Could not read deletion guard for user u1 during sports_lib_reparse_worker.');

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'failed',
            lastError: 'Could not read deletion guard for user u1 during sports_lib_reparse_worker.',
        }), { merge: true });
    });

    it('should skip jobs already marked heavy when a normal retry task fires', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                processingTier: 'heavy',
                heavyReason: 'manual_admin',
                attemptCount: 1,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should process duration-heavy jobs on the heavy worker', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs: 33 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseHeavyTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            mode: 'reimport',
            targetSportsLibVersion: '9.0.99',
            deadlineMs: expect.any(Number),
            beforePersist: expect.any(Function),
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'processing',
            processingTier: 'heavy',
        }), { merge: true });
    });

    it('should process extreme-duration heavy jobs when the automatic duration cap is disabled', async () => {
        const eventDurationMs = 93 * 60 * 60 * 1000;
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'pending',
                processingTier: 'heavy',
                heavyReason: 'duration_gte_24h',
                attemptCount: 3,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs,
            }),
        });

        await (processSportsLibReparseHeavyTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            mode: 'reimport',
            targetSportsLibVersion: '9.0.99',
            deadlineMs: expect.any(Number),
            beforePersist: expect.any(Function),
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'processing',
            processingTier: 'heavy',
            attemptCount: 4,
        }), { merge: true });
    });

    it('should mark retried heavy processing jobs too heavy without parsing again', async () => {
        const eventDurationMs = 33 * 60 * 60 * 1000;
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                eventPath: 'users/u1/events/e1',
                status: 'processing',
                processingTier: 'heavy',
                heavyReason: 'duration_gte_24h',
                attemptCount: 1,
                targetSportsLibVersion: '9.0.99',
                eventDurationMs,
            }),
        });

        await (processSportsLibReparseHeavyTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'failed',
            reason: 'TOO_HEAVY_FOR_AUTO_REPARSE',
            targetSportsLibVersion: '9.0.99',
            lastError: expect.stringContaining('Previous heavy reparse attempt did not complete before retry'),
            terminalFailure: true,
            terminalFailureAt: 'SERVER_TIMESTAMP',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'failed',
            lastError: expect.stringContaining('Previous heavy reparse attempt did not complete before retry'),
            failureReason: 'TOO_HEAVY_FOR_AUTO_REPARSE',
            terminalFailure: true,
            terminalFailureAt: 'SERVER_TIMESTAMP',
        }), { merge: true });
    });

    it('should fallback to resolved target version when job targetSportsLibVersion is missing', async () => {
        hoisted.resolveTargetSportsLibVersion.mockReturnValue('9.1.4');
        hoisted.resolveRuntimeSportsLibVersion.mockReturnValue('9.1.4');
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 2,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            mode: 'reimport',
            targetSportsLibVersion: '9.1.4',
            beforePersist: expect.any(Function),
        }));
    });

    it('should persist skipped status when strict reparse returns NO_ORIGINAL_FILES', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockResolvedValue({
            status: 'skipped',
            reason: 'NO_ORIGINAL_FILES',
            sourceFilesCount: 0,
            parsedActivitiesCount: 0,
            staleActivitiesDeleted: 0,
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'skipped',
            reason: 'NO_ORIGINAL_FILES',
            targetSportsLibVersion: '9.0.99',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'completed',
        }), { merge: true });
    });

    it.each(['MONITORING_SOURCE', 'ROUTE_SOURCE', 'NON_ACTIVITY_SOURCE', 'MIXED_SOURCES_REQUIRING_REVIEW'])(
        'acknowledges %s without a failed job and persists the private classification', async reason => {
            hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({
                uid: 'u1', eventId: 'e1', status: 'pending', attemptCount: 0, targetSportsLibVersion: '9.0.99',
            }) });
            const nonActivitySources = { schemaVersion: 1, sourceFingerprint: 'fingerprint', sources: [] };
            hoisted.reparseEventFromOriginalFiles.mockResolvedValue({ status: 'skipped', reason, nonActivitySources,
                sourceFilesCount: 1, parsedActivitiesCount: 0, staleActivitiesDeleted: 0 });
            await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });
            expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
                status: 'skipped', reason, nonActivitySources, lastError: 'DELETE_FIELD', terminalFailure: 'DELETE_FIELD',
            }));
            expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', skipReason: reason }), { merge: true });
            expect(hoisted.jobSet.mock.calls.some(([payload]) => payload.status === 'failed')).toBe(false);
        });

    it.each(['normal', 'heavy'])('recovers a committed skip after interruption on the %s worker', async tier => {
        const sources = [{ path: 'original.fit' }];

        const status = { status: 'skipped', reason: 'MONITORING_SOURCE', nonActivitySources: {
            schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint(sources),
            sources: [{ path: 'original.fit', bucket: 'quantified-self-io', generation: '1', md5: 'checksum', sha256: 'hash', kind: 'monitoring' }],
        } };

        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'processing', processingTier: tier, attemptCount: 1, targetSportsLibVersion: '9.0.99' }) });
        hoisted.eventDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ originalFiles: sources }) })
            .mockResolvedValueOnce({ exists: true, data: () => status });
        hoisted.sourceMetadata.mockResolvedValue([{ generation: '1', md5Hash: 'checksum' }]);
        await ((tier === 'heavy' ? processSportsLibReparseHeavyTask : processSportsLibReparseTask) as any)({ data: { jobId: 'job-1' } });
        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', skipReason: 'MONITORING_SOURCE' }), { merge: true });
        expect(hoisted.jobSet.mock.calls.some(([payload]) => payload.status === 'failed')).toBe(false);
    });

    it.each(['normal', 'heavy'])('retries a metadata outage during committed skip recovery on the %s worker', async tier => {
        const sources = [{ path: 'original.fit' }];

        const status = { status: 'skipped', reason: 'MONITORING_SOURCE', nonActivitySources: {
            schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint(sources),
            sources: [{ path: 'original.fit', bucket: 'quantified-self-io', generation: '1', md5: 'checksum', sha256: 'hash', kind: 'monitoring' }],
        } };

        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'processing', processingTier: tier, attemptCount: 1, targetSportsLibVersion: '9.0.99' }) });
        hoisted.eventDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ originalFiles: sources }) })
            .mockResolvedValueOnce({ exists: true, data: () => status });
        hoisted.sourceMetadata.mockRejectedValue({ code: 503 });
        await expect(((tier === 'heavy' ? processSportsLibReparseHeavyTask : processSportsLibReparseTask) as any)(
            { data: { jobId: 'job-1' } })).rejects.toEqual({ code: 503 });
        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it.each(['normal', 'heavy'])('finishes its committed skip even when the original was replaced before retry (%s)', async tier => {
        const sources = [{ path: 'original.fit' }];

        const status = { status: 'skipped', reason: 'ROUTE_SOURCE', targetSportsLibVersion: '9.0.99',
            checkedAt: new Timestamp(100, 2), nonActivitySources: {
                schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint(sources),
                sources: [{ path: 'original.fit', bucket: 'quantified-self-io', generation: '1', md5: 'checksum', sha256: 'hash', kind: 'route' }],
            } };

        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'processing', processingTier: tier, attemptCount: 1, targetSportsLibVersion: '9.0.99',
            updatedAt: new Timestamp(100, 1) }) });
        hoisted.eventDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ originalFiles: [{ path: 'replacement.fit' }] }) })
            .mockResolvedValueOnce({ exists: true, data: () => status });
        await ((tier === 'heavy' ? processSportsLibReparseHeavyTask : processSportsLibReparseTask) as any)({ data: { jobId: 'job-1' } });
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', skipReason: 'ROUTE_SOURCE' }), { merge: true });
        expect(hoisted.sourceMetadata).not.toHaveBeenCalled();
        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
    });

    it.each(['older_attempt', 'different_target'])('does not bypass the heavy interruption guard for a skip from %s', async mismatch => {
        const status = { status: 'skipped', reason: 'ROUTE_SOURCE',
            targetSportsLibVersion: mismatch === 'different_target' ? '9.0.98' : '9.0.99',
            checkedAt: new Timestamp(100, mismatch === 'older_attempt' ? 1 : 3), nonActivitySources: {
                schemaVersion: 1, sourceFingerprint: sourceReferenceFingerprint([{ path: 'original.fit' }]),
                sources: [{ path: 'original.fit', bucket: 'quantified-self-io', generation: '1', md5: 'checksum', sha256: 'hash', kind: 'route' }],
            } };

        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'processing', processingTier: 'heavy', attemptCount: 1, targetSportsLibVersion: '9.0.99',
            updatedAt: new Timestamp(100, 2) }) });
        hoisted.eventDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ originalFiles: [{ path: 'replacement.fit' }] }) })
            .mockResolvedValueOnce({ exists: true, data: () => status });
        await (processSportsLibReparseHeavyTask as any)({ data: { jobId: 'job-1' } });
        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'failed', reason: 'TOO_HEAVY_FOR_AUTO_REPARSE',
        }));
        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
    });

    it('does not write failure metadata after the event disappears during skip persistence', async () => {
        hoisted.jobGet.mockResolvedValue({ exists: true, data: () => ({ uid: 'u1', eventId: 'e1',
            status: 'pending', attemptCount: 0, targetSportsLibVersion: '9.0.99' }) });
        hoisted.reparseEventFromOriginalFiles.mockResolvedValue({ status: 'skipped', reason: 'MONITORING_SOURCE',
            sourceFilesCount: 1, parsedActivitiesCount: 0, staleActivitiesDeleted: 0 });
        const missingEvent = new Error('Event deleted'); missingEvent.name = 'EventWriteSkippedForDeletedEventError';
        hoisted.writeReparseStatus.mockRejectedValueOnce(missingEvent);
        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });
        expect(hoisted.writeReparseStatus).toHaveBeenCalledTimes(1);
        expect(hoisted.recursiveDelete).toHaveBeenCalled();
        expect(hoisted.jobSet.mock.calls.some(([payload]) => payload.status === 'failed')).toBe(false);
    });

    it('should mark failed and rethrow on errors', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockRejectedValue(new Error('parse failed'));

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } })).rejects.toThrow('parse failed');

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'failed',
            lastError: 'parse failed',
            terminalFailure: 'DELETE_FIELD',
            terminalFailureAt: 'DELETE_FIELD',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'failed',
            lastError: 'parse failed',
            terminalFailure: 'DELETE_FIELD',
            terminalFailureAt: 'DELETE_FIELD',
        }), { merge: true });
    });

    it('should stop without completing when guarded completed status write skips for account deletion', async () => {
        const deletionSkipError = new Error('Skipping event write for deleted user.');
        deletionSkipError.name = 'EventWriteSkippedForDeletedUserError';
        hoisted.writeReparseStatus.mockRejectedValueOnce(deletionSkipError);
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'completed',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should mark failed before rethrowing deletion guard read errors from failure status writes', async () => {
        const guardReadError = new Error('Could not read deletion guard for user u1 during sports_lib_reparse_status.');
        guardReadError.name = 'UserDeletionGuardReadError';
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockRejectedValue(new Error('parse failed'));
        hoisted.writeReparseStatus.mockRejectedValueOnce(guardReadError);

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } }))
            .rejects.toThrow('Could not read deletion guard for user u1 during sports_lib_reparse_status.');

        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(2, expect.objectContaining({
            status: 'failed',
            lastError: 'Could not read deletion guard for user u1 during sports_lib_reparse_status.',
        }), { merge: true });
    });

    it('should mark job completed without failure status write when deletion starts after reparse failure', async () => {
        hoisted.getUserDeletionGuardState
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            })
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockRejectedValue(new Error('parse failed'));

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenNthCalledWith(1, expect.objectContaining({
            status: 'processing',
        }), { merge: true });
        expect(hoisted.recursiveDelete).toHaveBeenCalledWith(expect.objectContaining({
            path: 'sportsLibReparseJobs/job-1',
        }));
    });

    it('should terminalize invalid version metadata without parsing or writing event status', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: 'invalid-version',
            }),
        });
        hoisted.classifySportsLibReparseVersionDisposition.mockImplementationOnce(() => {
            throw new Error('[sports-lib-reparse] Invalid target sports-lib version "invalid-version"');
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'failed',
            lastError: '[sports-lib-reparse] Invalid target sports-lib version "invalid-version"',
            terminalFailure: true,
            terminalFailureAt: 'SERVER_TIMESTAMP',
        }), { merge: true });
    });

    it('should supersede an older target without parsing or writing event status', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.98',
                eventDurationMs: 25 * 60 * 60 * 1000,
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.enqueueSportsLibReparseHeavyTask).not.toHaveBeenCalled();
        expect(hoisted.jobSet).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'superseded',
            supersededBySportsLibVersion: '9.0.99',
            lastError: 'DELETE_FIELD',
            terminalFailure: 'DELETE_FIELD',
        }), { merge: true });
    });

    it('should retry without touching Firestore when the runtime is behind a newer target', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.1.0',
            }),
        });

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } }))
            .rejects.toThrow('Retrying after rollout');

        expect(hoisted.reparseEventFromOriginalFiles).not.toHaveBeenCalled();
        expect(hoisted.writeReparseStatus).not.toHaveBeenCalled();
        expect(hoisted.jobSet).not.toHaveBeenCalled();
    });

    it('should mark failed and suppress retry when event is missing', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });
        hoisted.reparseEventFromOriginalFiles.mockRejectedValue(new Error(
            'Event e1 was not found for user u1',
        ));

        await expect((processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } })).resolves.toBeUndefined();

        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'failed',
            lastError: 'Event e1 was not found for user u1',
            terminalFailure: true,
            terminalFailureAt: 'SERVER_TIMESTAMP',
        }));
        expect(hoisted.jobSet).toHaveBeenCalledWith(expect.objectContaining({
            status: 'failed',
            lastError: 'Event e1 was not found for user u1',
            terminalFailure: true,
            terminalFailureAt: 'SERVER_TIMESTAMP',
        }), { merge: true });
    });

    it.each([false, true])('commits identity review once and suppresses repeat deliveries (heavy: %s)', async heavy => {
        const job = { uid: 'u1', eventId: 'e1', status: 'pending', attemptCount: 0, targetSportsLibVersion: '9.0.99' };
        hoisted.jobGet.mockResolvedValueOnce({ exists: true, data: () => job });
        hoisted.reparseEventFromOriginalFiles.mockRejectedValueOnce(new ActivityIdentityConflictError());
        // Service specs cover the real classification of source-key ambiguity; this suite covers the worker commit.
        hoisted.isSportsLibReparseTerminalFailureMessage.mockReturnValueOnce(true);
        hoisted.getSportsLibReparseFailureReason.mockReturnValueOnce('ACTIVITY_IDENTITY_CONFLICT');
        const worker = heavy ? processSportsLibReparseHeavyTask : processSportsLibReparseTask;
        await expect((worker as any)({ data: { jobId: 'job-1' } })).resolves.toBeUndefined();
        expect(hoisted.isSportsLibReparseTerminalFailureMessage).toHaveBeenCalledWith(ACTIVITY_IDENTITY_CONFLICT_MESSAGE);
        expect(hoisted.getSportsLibReparseFailureReason).toHaveBeenCalledWith(ACTIVITY_IDENTITY_CONFLICT_MESSAGE);
        expect(hoisted.writeReparseStatus).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            status: 'failed', reason: 'ACTIVITY_IDENTITY_CONFLICT', terminalFailure: true,
        }));
        expect(hoisted.jobSet).toHaveBeenLastCalledWith(expect.objectContaining({
            status: 'failed', failureReason: 'ACTIVITY_IDENTITY_CONFLICT', terminalFailure: true,
        }), { merge: true });
        const commits = hoisted.jobSet.mock.calls.length;
        hoisted.jobGet.mockResolvedValueOnce({ exists: true, data: () => ({ ...job, status: 'failed', terminalFailure: true }) });
        await expect((worker as any)({ data: { jobId: 'job-1' } })).resolves.toBeUndefined();
        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledTimes(1);
        expect(hoisted.jobSet).toHaveBeenCalledTimes(commits);
    });

    it('should process users without entitlement gating', async () => {
        hoisted.jobGet.mockResolvedValue({
            exists: true,
            data: () => ({
                uid: 'u1',
                eventId: 'e1',
                status: 'pending',
                attemptCount: 0,
                targetSportsLibVersion: '9.0.99',
            }),
        });

        await (processSportsLibReparseTask as any)({ data: { jobId: 'job-1' } });

        expect(hoisted.reparseEventFromOriginalFiles).toHaveBeenCalledWith('u1', 'e1', expect.objectContaining({
            mode: 'reimport',
            targetSportsLibVersion: '9.0.99',
            beforePersist: expect.any(Function),
        }));
    });
});
