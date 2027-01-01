import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY } from './shared/activity-identity-conflict';
import { syntheticProviderFit } from '../test-utils/provider-summary-recording';
import { ProviderImportDuplicateError } from './shared/provider-import-duplicate';
import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';
import { getExpireAtTimestamp, TTL_CONFIG } from './shared/ttl-config';
import { PROVIDER_MAX_RETRY_COUNT, MAX_PENDING_TASKS, DISPATCH_SPREAD_SECONDS } from './shared/queue-config';
import { ServiceNames, ActivityParsingOptions, EventImporterFIT, COROSAPIEventMetaData, SuuntoAppEventMetaData } from '@sports-alliance/sports-lib';
import * as logger from 'firebase-functions/logger';
import { HistoryLifecycleChangedError, type HistoryExecution } from './connection-history/execution';

const mockGetAll = vi.hoisted(() => vi.fn());
const mockEnqueueActivitySyncJobsForImportedEvent = vi.hoisted(() => vi.fn().mockResolvedValue({ queued: 1, skippedByReason: {} }));

vi.mock('./activity-sync/enqueue-imported-event', () => ({
    enqueueActivitySyncJobsForImportedEvent: mockEnqueueActivitySyncJobsForImportedEvent,
}));

const mockGetServiceConnectionMeta = vi.hoisted(() => vi.fn());
const mockRestoreCompletedGarminActivity = vi.hoisted(() => vi.fn().mockResolvedValue(false));

vi.mock('./garmin/activity-history-restoration', async importOriginal => ({
    ...await importOriginal<typeof import('./garmin/activity-history-restoration')>(),
    restoreCompletedGarminActivity: mockRestoreCompletedGarminActivity,
}));

vi.mock('./service-connection-meta', async importOriginal => ({
    ...await importOriginal<typeof import('./service-connection-meta')>(),
    getServiceConnectionMeta: mockGetServiceConnectionMeta,
}));

// Mock firebase-functions first (needed by auth modules at load time)
vi.mock('firebase-functions', () => ({
    config: () => ({
        suuntoapp: {
            client_id: 'test-suunto-client-id',
            client_secret: 'test-suunto-client-secret',
            subscription_key: 'test-suunto-subscription-key',
        },
        corosapi: {
            client_id: 'test-coros-client-id',
            client_secret: 'test-coros-client-secret',
        },
        garminhealth: {
            consumer_key: 'test-garmin-consumer-key',
            consumer_secret: 'test-garmin-consumer-secret',
        },
    }),
    region: () => ({
        https: { onRequest: () => { } },
        runWith: () => ({
            https: { onRequest: () => { } },
            pubsub: { schedule: () => ({ onRun: () => { } }) },
        }),
    }),
}));

const { mockDocRef, mockBatch, mockCollection, mockRecursiveDelete, mockShouldSkipQueueWorkForDeletedUser, mockGetUserDeletionGuardState, mockGetUserDeletionGuardStateInTransaction, mockRunTransaction, mockMarkQueueItemDeletedForUserCleanup, mockIsActivitySyncOutboundEcho, mockGetActiveCOROSTokenSnapshot, mockDownloadCOROSFITFile, mockRecoverCOROSFITFileURL, mockDeferWorkoutQueueItemForTokenRefreshContention } = vi.hoisted(() => {
    const docRef = {
        update: vi.fn(() => Promise.resolve()),
        set: vi.fn(() => Promise.resolve()),
        create: vi.fn(() => Promise.resolve()),
        delete: vi.fn(() => Promise.resolve()),
        id: 'mock-doc-id',
        get: vi.fn(() => Promise.resolve({
            exists: true,
            data: () => ({
                id: 'user1-work1',
                dateCreated: 123456,
                processed: false,
                retryCount: 0,
                dispatchedToCloudTask: null,
            }),
        })),
        parent: {
            id: 'tokens',
            parent: { id: 'mock-user-id' }
        },
        collection: vi.fn(() => collection),
    };

    const docSnapshot = {
        id: 'mock-doc-id',
        ref: docRef,
        data: vi.fn(() => ({})),
    };

    const batch = {
        set: vi.fn(),
        delete: vi.fn(),
        commit: vi.fn().mockResolvedValue(undefined)
    };

    const collection: any = {
        doc: vi.fn(() => docRef),
        get: vi.fn(() => Promise.resolve({
            docs: [docSnapshot],
            size: 1,
        })),
        where: vi.fn().mockImplementation(function (this: any) { return this; }),
        select: vi.fn(() => collection),
        limit: vi.fn().mockImplementation(function (this: any) { return this; }),
        orderBy: vi.fn().mockImplementation(function (this: any) { return this; }),
    };

    return {
        mockDocRef: docRef,
        mockBatch: batch,
        mockDocSnapshot: docSnapshot,
        mockCollection: collection,
        mockRecursiveDelete: vi.fn().mockResolvedValue(undefined),
        mockShouldSkipQueueWorkForDeletedUser: vi.fn().mockResolvedValue(false),
        mockGetUserDeletionGuardState: vi.fn().mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        }),
        mockGetUserDeletionGuardStateInTransaction: vi.fn().mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        }),
        mockRunTransaction: vi.fn(async (runner: (transaction: {
            get: (ref: { get?: () => Promise<unknown> }) => Promise<unknown>,
            update: (ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => Promise<void> | void
        }) => unknown) => runner({
            get: async (ref) => ref.get ? ref.get() : { exists: true, data: () => ({}) },
            update: (ref, data) => ref.update?.(data),
        })),
        mockMarkQueueItemDeletedForUserCleanup: vi.fn().mockResolvedValue(true),
        mockIsActivitySyncOutboundEcho: vi.fn().mockResolvedValue(false),
        mockGetActiveCOROSTokenSnapshot: vi.fn().mockResolvedValue({ id: 'corosOpenId' }),
        mockDownloadCOROSFITFile: vi.fn().mockResolvedValue(Buffer.from('test-fit-data')),
        mockRecoverCOROSFITFileURL: vi.fn().mockResolvedValue('https://oss.coros.com/fit/recovered.fit'),
        mockDeferWorkoutQueueItemForTokenRefreshContention: vi.fn(),
    };
});

const { mockFitActivityReferencesFromEvent, mockRetainSuuntoGuideCompletions, mockRetainCOROSTrainingCompletion } = vi.hoisted(() => ({
    mockFitActivityReferencesFromEvent: vi.fn().mockReturnValue([]),
    mockRetainSuuntoGuideCompletions: vi.fn().mockResolvedValue({ retained: false, linkedWorkoutIds: [] }),
    mockRetainCOROSTrainingCompletion: vi.fn().mockResolvedValue({ retained: false, linkedWorkoutIds: [] }),
}));

// Mock firebase-admin before importing modules that use it
vi.mock('firebase-admin', () => {
    const mockFirestore = {
        collection: vi.fn(() => mockCollection),
        collectionGroup: vi.fn(() => mockCollection),
        getAll: mockGetAll,
        batch: vi.fn(() => mockBatch),
        runTransaction: mockRunTransaction,
        recursiveDelete: mockRecursiveDelete,
        bulkWriter: vi.fn(() => ({
            update: vi.fn(),
            set: vi.fn(),
            delete: vi.fn(),
            close: vi.fn().mockResolvedValue(undefined),
        })),
    };

    const mockFirestoreFn: any = vi.fn(() => mockFirestore);
    mockFirestoreFn.Timestamp = {
        fromDate: vi.fn((date) => date),
    };

    return {
        default: {
            firestore: mockFirestoreFn,
            initializeApp: vi.fn(),
            credential: { cert: vi.fn() },
        },
        firestore: mockFirestoreFn,
    };
});

// Mock the history module
vi.mock('./history', () => ({
    getServiceWorkoutQueueName: vi.fn((serviceName: ServiceNames, fromHistory = false) => {
        const baseName = `${serviceName}WorkoutQueue`;
        return fromHistory ? `${baseName}History` : baseName;
    }),
}));

// Mock request-helper (used by queue.ts)
vi.mock('./request-helper', async (importOriginal) => {
    const { ResponseBodyTooLargeError } = await importOriginal<typeof import('./request-helper')>();
    const mock: any = vi.fn().mockResolvedValue(Buffer.from('test-fit-data'));
    mock.get = vi.fn().mockResolvedValue(Buffer.from('test-fit-data'));
    mock.getBinaryResponse = mock.get;
    mock.post = vi.fn().mockResolvedValue(Buffer.from('test-fit-data'));
    mock.put = vi.fn().mockResolvedValue(Buffer.from('test-fit-data'));
    mock.delete = vi.fn().mockResolvedValue(Buffer.from('test-fit-data'));
    return {
        __esModule: true,
        ResponseBodyTooLargeError,
        default: mock,
        ...mock
    };
});

// Mock utils
vi.mock('./utils', () => ({
    generateIDFromParts: vi.fn((parts) => parts.join('-')),
    setEvent: vi.fn(),
    UsageLimitExceededError: class extends Error { },
    EventWriteSkippedForDeletedUserError: class EventWriteSkippedForDeletedUserError extends Error {
        readonly name = 'EventWriteSkippedForDeletedUserError';

        constructor(
            public readonly userID = 'mock-user-id',
            public readonly phase = 'event_write_start',
        ) {
            super(`Skipping event write for user ${userID}`);
        }
    },
    UserNotFoundError: class extends Error { },
    enqueueWorkoutTask: vi.fn(),
    getCloudTaskQueueDepth: vi.fn().mockResolvedValue(0),
    generateEventID: vi.fn().mockResolvedValue('standardized-event-id'),
}));

import * as utils from './utils';
import { getBinaryResponse, ResponseBodyTooLargeError } from './request-helper';
import { SUUNTO_FIT_MAX_RESPONSE_BYTES } from './suunto/constants';

vi.mock('./queue/provider-event-id', () => ({
    resolveProviderImportEventID: vi.fn().mockResolvedValue('standardized-event-id'),
}));

import { resolveProviderImportEventID } from './queue/provider-event-id';

vi.mock('./tokens', () => {
    class MockTerminalServiceAuthError extends Error {
        readonly name = 'TerminalServiceAuthError';
        readonly dlqContext: 'INVALID_GRANT' | 'AUTH_RECONNECT_REQUIRED';

        constructor(
            public readonly serviceName: ServiceNames,
            public readonly firebaseUserID: string | null,
            public readonly providerUserId: string,
            public readonly statusCode: number | null,
            public readonly providerErrorCode: string | null,
            public readonly providerErrorMessage: string | null,
            public readonly originalError: unknown,
        ) {
            super(`${serviceName} connection requires reconnect`);
            const errorHint = `${providerErrorCode || ''} ${providerErrorMessage || ''}`.toLowerCase();
            this.dlqContext = errorHint.includes('invalid_grant')
                ? 'INVALID_GRANT'
                : 'AUTH_RECONNECT_REQUIRED';
        }
    }

    class MockTokenRefreshInProgressError extends Error {
        readonly name = 'TokenRefreshInProgressError';
    }

    return {
        getTokenData: vi.fn().mockResolvedValue({
            accessToken: 'mock-access-token',
            userName: 'mock-user',
            openId: 'mock-openid'
        }),
        TerminalServiceAuthError: MockTerminalServiceAuthError,
        TokenRefreshInProgressError: MockTokenRefreshInProgressError,
        TokenRefreshSkippedForDeletedUserError: class TokenRefreshSkippedForDeletedUserError extends Error {
            readonly name = 'TokenRefreshSkippedForDeletedUserError';
        },
    };
});

vi.mock('./queue/token-refresh-contention', () => ({
    deferWorkoutQueueItemForTokenRefreshContention: mockDeferWorkoutQueueItemForTokenRefreshContention,
}));

vi.mock('./queue/user-deletion-skip', () => ({
    shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

vi.mock('./activity-sync/outbound-fingerprint', () => ({
    isActivitySyncOutboundEcho: mockIsActivitySyncOutboundEcho,
}));

vi.mock('./coros/account', () => ({
    getActiveCOROSTokenSnapshot: mockGetActiveCOROSTokenSnapshot,
}));

vi.mock('./coros/file-download', () => ({
    downloadCOROSFITFile: (...args: unknown[]) => mockDownloadCOROSFITFile(...args),
    PermanentCOROSFITDownloadError: class PermanentCOROSFITDownloadError extends Error {
        constructor(message: string) {
            super(message);
            this.name = 'PermanentCOROSFITDownloadError';
        }
    },
}));

vi.mock('./coros/workout-detail', () => {
    class RetryableCOROSFITDetailError extends Error {
        readonly name = 'RetryableCOROSFITDetailError';
        constructor(public readonly providerCode?: string) {
            super('COROS FIT detail is temporarily unavailable.');
        }
    }
    class COROSFITDetailAuthError extends Error {
        readonly name = 'COROSFITDetailAuthError';
        constructor(public readonly providerCode?: string) {
            super('COROS authorization is required to recover the FIT detail.');
        }
    }
    class PermanentCOROSFITDetailError extends Error {
        readonly name = 'PermanentCOROSFITDetailError';
        constructor(public readonly reason: string, public readonly providerCode?: string) {
            super('COROS FIT detail response cannot be used.');
        }
    }
    return {
        recoverCOROSFITFileURL: (...args: unknown[]) => mockRecoverCOROSFITFileURL(...args),
        RetryableCOROSFITDetailError,
        COROSFITDetailAuthError,
        PermanentCOROSFITDetailError,
    };
});

vi.mock('./shared/user-deletion-guard', () => {
    class MockUserDeletionGuardReadError extends Error {
        readonly name = 'UserDeletionGuardReadError';
        readonly code = 'unavailable';
        readonly statusCode = 503;

        constructor(
            public readonly uid: string,
            public readonly phase: string,
            public readonly originalError: unknown,
        ) {
            super(`Could not read deletion guard for user ${uid} during ${phase}.`);
        }
    }

    return {
        getUserDeletionGuardState: mockGetUserDeletionGuardState,
        getUserDeletionGuardStateInTransaction: mockGetUserDeletionGuardStateInTransaction,
        UserDeletionGuardReadError: MockUserDeletionGuardReadError,
    };
});

vi.mock('./queue/cleanup-tombstone', () => ({
    markQueueItemDeletedForUserCleanup: mockMarkQueueItemDeletedForUserCleanup,
    QUEUE_CLEANUP_TOMBSTONE_REASONS: {
        AccountDeletionCleanup: 'account_deletion_cleanup',
        ServiceDisconnectCleanup: 'service_disconnect_cleanup',
        DispatcherCleanup: 'dispatcher_cleanup',
        UserDeletionGuard: 'user_deletion_guard',
    },
}));

vi.mock('./garmin/queue', () => ({
    processGarminAPIActivityQueueItem: vi.fn().mockResolvedValue('PROCESSED'),
}));

vi.mock('./suunto/guide-completion', () => ({
    fitActivityReferencesFromEvent: mockFitActivityReferencesFromEvent,
    retainSuuntoGuideCompletions: mockRetainSuuntoGuideCompletions,
}));

vi.mock('./coros/training-completion', () => ({
    retainCOROSTrainingCompletion: mockRetainCOROSTrainingCompletion,
}));

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const original: any = await importOriginal();
    return {
        ...original,
        EventImporterFIT: {
            getFromArrayBuffer: vi.fn().mockResolvedValue({
                setID: vi.fn(),
                getID: () => 'mock-fit-event-id',
                startDate: new Date('2026-01-14T10:00:00.000Z'),
            }),
        },
        COROSAPIEventMetaData: class {
            constructor() { }
            toJSON() { return {}; }
        },
        SuuntoAppEventMetaData: class {
            constructor() { }
            toJSON() { return {}; }
        },
        ActivityParsingOptions: class {
            constructor() { }
        },
    };
});

// Import after mocks are set up
import {
    addToQueueForSuunto,
    addToQueueForGarmin,
    addToQueueForCOROS,
    parseWorkoutQueueItemForServiceName,
    resolveFirebaseUserIDForGarminUserID,
    ProviderQueueUserDeletedOrDeletingError,
    ProviderQueueUserNotConnectedError,
} from './queue';
import { QueueItemInterface, SuuntoAppWorkoutQueueItemInterface, COROSAPIWorkoutQueueItemInterface } from './queue/queue-item.interface';
import { getTokenData, TerminalServiceAuthError, TokenRefreshInProgressError, TokenRefreshSkippedForDeletedUserError } from './tokens';
import { processGarminAPIActivityQueueItem } from './garmin/queue';
import { QUEUE_SKIPPED_REASONS, QueueResult, increaseRetryCountForQueueItem, updateToProcessed, moveToDeadLetterQueue } from './queue-utils';
import * as queueUtils from './queue-utils';
import { PermanentCOROSFITDownloadError } from './coros/file-download';
import {
    COROSFITDetailAuthError,
    PermanentCOROSFITDetailError,
} from './coros/workout-detail';
import { claimCOROSEventWriteRevision } from './coros/queue-processing';

function createSyntheticFitPayload(dataBytes = Buffer.alloc(16)): Buffer {
    const headerSize = 14;
    const result = Buffer.alloc(headerSize + dataBytes.length + 2);
    result.writeUInt8(headerSize, 0);
    result.writeUInt8(0x20, 1);
    result.writeUInt32LE(dataBytes.length, 4);
    result.write('.FIT', 8, 'ascii');
    dataBytes.copy(result, headerSize);

    return result;
}

function createBinaryResponse(body: Buffer, contentType = 'application/octet-stream') {
    return {
        body,
        statusCode: 200,
        contentType,
        contentLength: body.length,
    };
}

describe('queue', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        mockGetAll.mockReset();
        mockGetServiceConnectionMeta.mockReset().mockResolvedValue(null);
        mockRestoreCompletedGarminActivity.mockReset().mockResolvedValue(false);
        mockDeferWorkoutQueueItemForTokenRefreshContention.mockResolvedValue(QueueResult.TokenRefreshDeferred);
        mockDocRef.update.mockResolvedValue(undefined);
        mockDocRef.set.mockResolvedValue(undefined);
        mockDocRef.create.mockImplementation(async data => {
            mockDocRef.get.mockResolvedValue({ exists: true, data: () => data });
        });
        mockDocRef.delete.mockResolvedValue(undefined);
        mockDocRef.get.mockResolvedValue({
            exists: true,
            data: () => ({
                id: 'user1-work1',
                dateCreated: 123456,
                processed: false,
                retryCount: 0,
                dispatchedToCloudTask: null,
            }),
        });
        vi.mocked(utils.enqueueWorkoutTask).mockResolvedValue(true);
        mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
        mockIsActivitySyncOutboundEcho.mockReset();
        mockIsActivitySyncOutboundEcho.mockResolvedValue(false);
        mockGetActiveCOROSTokenSnapshot.mockReset();
        mockGetActiveCOROSTokenSnapshot.mockResolvedValue({ id: 'corosOpenId' });
        mockDownloadCOROSFITFile.mockReset();
        mockDownloadCOROSFITFile.mockResolvedValue(Buffer.from('test-fit-data'));
        mockRecoverCOROSFITFileURL.mockReset();
        mockRecoverCOROSFITFileURL.mockResolvedValue('https://oss.coros.com/fit/recovered.fit');
        mockFitActivityReferencesFromEvent.mockReset();
        mockFitActivityReferencesFromEvent.mockReturnValue([]);
        mockRetainSuuntoGuideCompletions.mockReset();
        mockRetainSuuntoGuideCompletions.mockResolvedValue({ retained: false, linkedWorkoutIds: [] });
        mockRetainCOROSTrainingCompletion.mockReset();
        mockRetainCOROSTrainingCompletion.mockResolvedValue({ retained: false, linkedWorkoutIds: [] });
        mockGetUserDeletionGuardState.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        mockMarkQueueItemDeletedForUserCleanup.mockResolvedValue(true);
        mockRunTransaction.mockImplementation(async (runner: (transaction: {
            get: (ref: { get?: () => Promise<unknown> }) => Promise<unknown>,
            update: (ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => Promise<void> | void
        }) => unknown) => runner({
            get: async (ref) => ref.get ? ref.get() : { exists: true, data: () => ({}) },
            update: (ref, data) => ref.update?.(data),
        }));
        mockRecursiveDelete.mockResolvedValue(undefined);
        const admin = await import('firebase-admin');
        const mockCollection = admin.firestore().collectionGroup('tokens') as any;
        mockCollection.get.mockResolvedValue({
            docs: [
                {
                    id: 'mock-doc-id',
                    ref: {
                        id: 'mock-doc-id',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'mock-user-id' }
                        }
                    },
                    data: vi.fn(() => ({})),
                }
            ],
            size: 1,
        });
    });

    describe('increaseRetryCountForQueueItem', () => {
        it('increments retries without rewriting the retained upload continuation', async () => {
            const continuation = {
                type: 'suunto_blob_put_v1' as const,
                uploadUrl: 'https://storage.suunto.com/upload?signed=secret',
                uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
            };

            const storedJob = { destinationUploadContinuation: continuation };

            const mockRef = {
                update: vi.fn(async (patch: Partial<QueueItemInterface>) => {
                    Object.assign(storedJob, patch);
                }),
            };

            const queueItem: QueueItemInterface = {
                id: 'test-item-1',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
                destinationUploadContinuation: continuation,
            };

            await increaseRetryCountForQueueItem(queueItem, new Error('Test error'));

            expect(queueItem.retryCount).toBe(1);
            expect(queueItem.totalRetryCount).toBe(1);
            expect(queueItem.errors).toHaveLength(1);
            expect(queueItem.errors![0].error).toBe('Test error');
            expect(mockRef.update).toHaveBeenCalledExactlyOnceWith({
                dispatchedToCloudTask: null,
                errors: expect.any(Array),
                retryCount: 1,
                totalRetryCount: 1,
            });
            expect(storedJob.destinationUploadContinuation).toEqual(continuation);
        });

        it.each([9, 18])('keeps legacy provider work retryable after %i failures', async retryCount => {
            const admin = await import('firebase-admin');
            const ref = { update: vi.fn().mockResolvedValue(undefined), parent: { id: 'suuntoAppWorkoutQueue' } };

            const item = { id: 'legacy-provider-retry', ref, retryCount, totalRetryCount: retryCount,
                processed: false, dateCreated: Date.now() } as unknown as QueueItemInterface;

            expect(await increaseRetryCountForQueueItem(item, new Error('Temporary download failure')))
                .toBe(QueueResult.RetryIncremented);
            expect(ref.update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: retryCount + 1 }));
            expect(admin.firestore().batch().set).not.toHaveBeenCalled();
        });

        it('should move to DLQ if max retries reached', async () => {
            const admin = await import('firebase-admin');
            const firestore = admin.firestore();
            const batch = firestore.batch();

            const mockRef = {
                update: vi.fn(() => Promise.resolve()),
                delete: vi.fn(() => Promise.resolve()),
                parent: { id: 'original-col' }
            };

            const queueItem: QueueItemInterface = {
                id: 'test-item-2',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
                destinationUploadContinuation: {
                    type: 'suunto_blob_put_v1',
                    uploadUrl: 'https://blob.example/upload?sensitive=1',
                    uploadHeaders: { Authorization: 'signed-value' },
                },
            };

            // Exhaust the provider application retry budget.
            await increaseRetryCountForQueueItem(queueItem, new Error('Big error'), PROVIDER_MAX_RETRY_COUNT);

            // Should NOT verify update on original ref
            expect(mockRef.update).not.toHaveBeenCalled();

            // Should verify batch delete and set (DLQ logic)
            expect(batch.delete).toHaveBeenCalledWith(mockRef);
            expect(batch.set).toHaveBeenCalled();
            expect(vi.mocked(batch.set).mock.calls[0][1]).not.toHaveProperty('destinationUploadContinuation');
            expect(batch.commit).toHaveBeenCalled();
        });

        it('should preserve an explicit DLQ context when a typed retry budget is exhausted', async () => {
            const admin = await import('firebase-admin');
            const batch = admin.firestore().batch();

            const mockRef = {
                update: vi.fn(() => Promise.resolve()),
                parent: { id: 'activitySyncQueue' },
            };

            const queueItem: QueueItemInterface = {
                id: 'provider-retry-exhausted',
                ref: mockRef as any,
                retryCount: PROVIDER_MAX_RETRY_COUNT - 1,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await increaseRetryCountForQueueItem(
                queueItem,
                new Error('Provider unavailable'),
                1,
                undefined,
                'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
            );

            expect(batch.set).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    context: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
                }),
            );
        });

        it('should accumulate errors', async () => {
            const mockRef = {
                update: vi.fn(() => Promise.resolve()),
            };

            const queueItem: QueueItemInterface = {
                id: 'test-item-3',
                ref: mockRef as any,
                retryCount: 1,
                totalRetryCount: 1,
                errors: [{ error: 'Previous error', atRetryCount: 1, date: Date.now() - 1000 }],
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await increaseRetryCountForQueueItem(queueItem, new Error('New error'));

            expect(queueItem.errors).toHaveLength(2);
            expect(queueItem.errors![1].error).toBe('New error');
        });

        it('should throw if no ref is provided', async () => {
            const queueItem: QueueItemInterface = {
                id: 'test-item-4',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await expect(
                increaseRetryCountForQueueItem(queueItem, new Error('Test'))
            ).rejects.toThrow('No document reference supplied');
        });

        it('should call ref.update with serialized queue item', async () => {
            const mockUpdate = vi.fn(() => Promise.resolve());
            const mockRef = { update: mockUpdate };

            const queueItem: QueueItemInterface = {
                id: 'test-item-5',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await increaseRetryCountForQueueItem(queueItem, new Error('Test'));

            expect(mockUpdate).toHaveBeenCalled();
            const updateArg = (mockUpdate.mock.calls[0] as any[])[0];
            expect(updateArg.retryCount).toBe(1);
            expect(updateArg.dispatchedToCloudTask).toBeNull();
            expect(updateArg.ref).toBeUndefined(); // ref should be stripped
        });
    });

    describe('updateToProcessed', () => {
        it('should set processed to true', async () => {
            const mockUpdate = vi.fn(() => Promise.resolve());
            const mockRef = { update: mockUpdate };

            const queueItem: QueueItemInterface = {
                id: 'test-item-1',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await updateToProcessed(queueItem);

            expect(mockUpdate).toHaveBeenCalledWith(
                expect.objectContaining({
                    processed: true,
                    processedAt: expect.any(Number),
                })
            );
        });

        it('should throw if no ref is provided', async () => {
            const queueItem: QueueItemInterface = {
                id: 'test-item-2',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await expect(
                updateToProcessed(queueItem)
            ).rejects.toThrow('No document reference supplied');
        });
    });

    describe('moveToDeadLetterQueue', () => {
        it('should move queue item to failed_jobs collection', async () => {
            const admin = await import('firebase-admin');
            const firestore = admin.firestore();
            const batch = firestore.batch();

            const mockRef = {
                parent: { id: 'original-col' },
                update: vi.fn(),
                delete: vi.fn(),
                id: 'ref-id'
            };

            const queueItem: QueueItemInterface = {
                id: 'test-item-dlq',
                ref: mockRef as any,
                retryCount: 9,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
                destinationUploadContinuation: {
                    type: 'suunto_blob_put_v1',
                    uploadUrl: 'https://blob.example/upload?sensitive=1',
                    uploadHeaders: { Authorization: 'signed-value' },
                },
            };

            await moveToDeadLetterQueue(queueItem, new Error('Fatal error'));



            // Verify explicit expiration date calculation
            const calledArg = vi.mocked(batch.set).mock.calls[0][1];
            expect(calledArg).not.toHaveProperty('destinationUploadContinuation');
            // Allow small delta for execution time difference if not mocking system time
            const expectedExpiry = Date.now() + TTL_CONFIG.QUEUE_ITEM_IN_DAYS * 24 * 60 * 60 * 1000;
            // The mock Timestamp implementation returns the date object directly in toDate or we can check logic
            // Since we mocked firestore.Timestamp.fromDate to return the date, we can check basic validity
            // But here we just want to ensure it IS the timestamp we expect.
            // Let's refine the expectation to be strictly about the call structure we refactored to.
            expect(batch.set).toHaveBeenCalledWith(
                expect.any(Object),
                expect.objectContaining({
                    expireAt: expect.anything() // We trust getExpireAtTimestamp unit test for the value
                })
            );
            expect(batch.delete).toHaveBeenCalledWith(mockRef);
            expect(batch.commit).toHaveBeenCalled();
        });
    });

    describe('dispatchConnectionHistoryWorkoutBatch', () => {
        const execution = (serviceName = ServiceNames.SuuntoApp): HistoryExecution => ({
            userID: 'history-user', serviceName, runId: 'history-run', providerUserId: 'history-account',
            tokenPath: 'token', cooldownStartedAtMs: 1, requiredDocumentFieldValues: [],
            beforeRequest: vi.fn().mockResolvedValue(undefined), inTransaction: vi.fn(), onQueued: vi.fn(),
        });

        function child(id: string, overrides: Record<string, unknown> = {}) {
            const data = {
                dateCreated: Date.now(), queueRevision: `revision-${id}`, firebaseUserID: 'history-user',
                userName: 'history-account', openId: 'history-account', connectionHistoryRunId: 'history-run',
                processed: false, retryCount: 0, dispatchedToCloudTask: null, ...overrides,
            };

            const ref = { update: vi.fn(), get: vi.fn(async () => ({ exists: true, data: () => data })) };

            return { id, ref, exists: true, data: () => data };
        }

        beforeEach(() => vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0));

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('dispatches only the selected %s children with a 60-second spread and revisions', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const context = execution(serviceName);
            const docs = [child('one'), child('two'), child('three')];
            mockGetAll.mockResolvedValue(docs);

            await dispatchConnectionHistoryWorkoutBatch(context, docs.map(doc => doc.id));

            expect(context.beforeRequest).toHaveBeenCalledTimes(1);
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(3);
            docs.forEach((doc, index) => {
                expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(index + 1, serviceName, doc.id, expect.any(Number),
                    index * 20, { recoveryTaskKey: 0, queueRevision: `revision-${doc.id}` });
                expect(doc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            });
            expect(mockCollection.where).not.toHaveBeenCalled();
            expect(logger.info).toHaveBeenCalledWith('Dispatched 3/3 tasks spread over 60s');
        });

        it.each([
            { serviceName: ServiceNames.SuuntoApp, size: 1 },
            { serviceName: ServiceNames.SuuntoApp, size: 100 },
            { serviceName: ServiceNames.COROSAPI, size: 1 },
            { serviceName: ServiceNames.COROSAPI, size: 100 },
        ])('keeps a $size-item $serviceName history batch within one minute', async ({ serviceName, size }) => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const docs = Array.from({ length: size }, (_, index) => child(`item-${index}`));
            mockGetAll.mockResolvedValue(docs);

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), docs.map(doc => doc.id));

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(size);
            docs.forEach((doc, index) => {
                expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(index + 1, serviceName, doc.id,
                    expect.any(Number), Math.floor(index * 60 / size),
                    { recoveryTaskKey: 0, queueRevision: `revision-${doc.id}` });
            });
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('preserves completed, dispatched, retrying, leased, parked, other-run/account/owner and missing %s rows', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');

            const docs = [
                child('done', { processed: true }), child('issued', { dispatchedToCloudTask: Date.now() }),
                child('retry', { retryCount: 1 }), child('leased', { processingLeaseExpiresAt: Date.now() + 60_000 }),
                child('parked', { resultStatus: 'deferred' }), child('other-run', { connectionHistoryRunId: 'other' }),
                child('other-account', { userName: 'other', openId: 'other' }), child('other-owner', { firebaseUserID: 'other' }),
                { id: 'missing', exists: false, data: () => undefined },
            ];

            mockGetAll.mockResolvedValue(docs);

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), docs.map(doc => doc.id));

            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(mockRunTransaction).not.toHaveBeenCalled();
        });

        it('rechecks lifecycle before dispatching and leaves queue rows alone after disconnect', async () => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const context = execution();
            vi.mocked(context.beforeRequest).mockRejectedValue(new HistoryLifecycleChangedError());
            await expect(dispatchConnectionHistoryWorkoutBatch(context, ['one'])).rejects.toBeInstanceOf(HistoryLifecycleChangedError);
            expect(mockGetAll).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('honors queue capacity without scanning or modifying unrelated work', async () => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(MAX_PENDING_TASKS);
            await dispatchConnectionHistoryWorkoutBatch(execution(), ['one']);
            expect(mockGetAll).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('paces the capacity-limited %s selection over 60 seconds without marking unissued children', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const docs = [child('one'), child('two'), child('three'), child('four')];
            mockGetAll.mockResolvedValue(docs);
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(MAX_PENDING_TASKS - 3);

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), docs.map(doc => doc.id));

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(3);
            docs.slice(0, 3).forEach((doc, index) => {
                expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(index + 1, serviceName, doc.id,
                    expect.any(Number), index * 20, { recoveryTaskKey: 0, queueRevision: `revision-${doc.id}` });
                expect(doc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            });
            expect(docs[3].ref.update).not.toHaveBeenCalled();
        });

        it.each([undefined, 14])('leaves the row recoverable when enqueue succeeds but marker writes fail (code=%s)', async code => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const doc = child('one');
            doc.ref.update.mockRejectedValue(Object.assign(new Error('PRIVATE_MARKER_FAILURE'), { code }));
            mockGetAll.mockResolvedValue([doc]);
            await dispatchConnectionHistoryWorkoutBatch(execution(), [doc.id]);
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(doc.ref.update).toHaveBeenCalledTimes(code === 14 ? 3 : 1);
            expect(doc.data().dispatchedToCloudTask).toBeNull();
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('does not dispatch a replacement %s revision if the old task name is reserved', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const doc = child('one');
            mockGetAll.mockResolvedValue([doc]);
            doc.ref.get.mockResolvedValue({ exists: true, data: () => ({
                ...doc.data(), queueRevision: 'replacement', connectionHistoryRunId: 'replacement-run',
            }) });
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(false);

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), [doc.id]);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(doc.ref.update).not.toHaveBeenCalled();
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI].flatMap(serviceName =>
            ['completed', 'replaced'].map(transition => ({ serviceName, transition }))))(
            'does not mark $serviceName history dispatched after it was $transition during enqueue', async ({ serviceName, transition }) => {
                const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
                const doc = child('one');
                mockGetAll.mockResolvedValue([doc]);

                const changed = { ...doc.data(), ...(transition === 'completed'
                    ? { processed: true }
                    : { queueRevision: 'replacement', connectionHistoryRunId: 'replacement-run' }) };

                vi.mocked(utils.enqueueWorkoutTask).mockImplementationOnce(async () => {
                    doc.ref.get.mockResolvedValue({ exists: true, data: () => changed });

                    return true;
                });

                await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), [doc.id]);

                expect(utils.enqueueWorkoutTask).toHaveBeenCalledExactlyOnceWith(serviceName, doc.id, doc.data().dateCreated, 0,
                    { recoveryTaskKey: 0, queueRevision: 'revision-one' });
                expect(doc.ref.update).not.toHaveBeenCalled();
            });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('preserves a replacement %s revision after recovery enqueue succeeds', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const doc = child('one');
            mockGetAll.mockResolvedValue([doc]);
            const replacement = { ...doc.data(), queueRevision: 'replacement', connectionHistoryRunId: 'replacement-run' };
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(false).mockImplementationOnce(async () => {
                doc.ref.get.mockResolvedValue({ exists: true, data: () => replacement });

                return true;
            });

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), [doc.id]);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2);
            expect(utils.enqueueWorkoutTask).toHaveBeenLastCalledWith(serviceName, doc.id, doc.data().dateCreated, 0,
                { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1, queueRevision: 'revision-one' });
            expect(doc.ref.update).toHaveBeenCalledExactlyOnceWith({ dispatchRecoveryGeneration: 1 });
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])('still recovers a reserved task name for the unchanged %s revision', async serviceName => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const doc = child('one');
            mockGetAll.mockResolvedValue([doc]);
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

            await dispatchConnectionHistoryWorkoutBatch(execution(serviceName), [doc.id]);

            expect(doc.ref.update).toHaveBeenCalledWith({ dispatchRecoveryGeneration: 1 });
            expect(utils.enqueueWorkoutTask).toHaveBeenLastCalledWith(serviceName, doc.id, doc.data().dateCreated, 0,
                { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1, queueRevision: 'revision-one' });
            expect(doc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it.each([false, true])('waits for every started enqueue after a partial failure (diagnostic throws=%s)', async diagnosticThrows => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            const docs = [child('failed'), child('succeeds')];
            mockGetAll.mockResolvedValue(docs);
            let completeEnqueue!: (value: boolean) => void;
            vi.mocked(utils.enqueueWorkoutTask).mockRejectedValueOnce(new Error('PRIVATE_ENQUEUE_FAILURE'))
                .mockImplementationOnce(() => new Promise(resolve => { completeEnqueue = resolve; }));
            const warning = vi.mocked(logger.warn);

            if (diagnosticThrows) warning.mockImplementationOnce(() => { throw new Error('PRIVATE_LOG_FAILURE'); });
            let outcome = 'pending';

            const pending = dispatchConnectionHistoryWorkoutBatch(execution(), docs.map(doc => doc.id))
                .then(() => { outcome = 'completed'; }, () => { outcome = 'failed'; });

            try {
                await vi.waitFor(() => expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2));
                expect(outcome).toBe('pending');
                completeEnqueue(true);
                await pending;
                expect(outcome).toBe('completed');
                expect(docs[0].ref.update).not.toHaveBeenCalled();
                expect(docs[1].ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            } finally { completeEnqueue?.(true); await pending; warning.mockReset(); }
        });

        it('rejects oversized batches and leaves other providers untouched', async () => {
            const { dispatchConnectionHistoryWorkoutBatch } = await import('./queue');
            await expect(dispatchConnectionHistoryWorkoutBatch(execution(), Array(101).fill('one'))).rejects.toThrow('Unsupported');
            await expect(dispatchConnectionHistoryWorkoutBatch(execution(ServiceNames.WahooAPI), ['one'])).rejects.toThrow('Unsupported');
            await expect(dispatchConnectionHistoryWorkoutBatch(execution(ServiceNames.GarminAPI), ['one'])).rejects.toThrow('Unsupported');
            await dispatchConnectionHistoryWorkoutBatch(execution(), []);
            expect(mockGetAll).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });
    });

    describe('dispatchQueueItemTasks', () => {
        it.each(['completed', 'failed'] as const)('preserves the %s dispatch result when monitoring unexpectedly rejects', async outcome => {
            const telemetry = await import('./queue/import-monitoring');
            const { dispatchQueueItemTasks } = await import('./queue');
            const dispatchError = new Error('PRIVATE_DISPATCH_FAILURE');
            const observation = vi.spyOn(telemetry, 'observeImportQueue').mockRejectedValueOnce(new Error('PRIVATE_PROBE_FAILURE'));
            const unavailable = vi.spyOn(telemetry, 'recordImportQueueUnavailable');
            const recordDispatch = vi.spyOn(telemetry, 'recordImportDispatch');

            try {
                if (outcome === 'failed') vi.mocked(utils.getCloudTaskQueueDepth).mockRejectedValueOnce(dispatchError);
                else vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValueOnce(MAX_PENDING_TASKS);
                const result = dispatchQueueItemTasks(ServiceNames.GarminAPI);

                if (outcome === 'failed') await expect(result).rejects.toBe(dispatchError);
                else await expect(result).resolves.toBeUndefined();
                expect(observation).toHaveBeenCalledExactlyOnceWith(expect.anything(), ServiceNames.GarminAPI);
                expect(unavailable).toHaveBeenCalledExactlyOnceWith(ServiceNames.GarminAPI);
                expect(recordDispatch).toHaveBeenCalledExactlyOnceWith(ServiceNames.GarminAPI, outcome);
                expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            } finally {
                observation.mockRestore(); unavailable.mockRestore(); recordDispatch.mockRestore();
            }
        });

        it('does not fail an idle dispatch when the observation Firestore client cannot initialize', async () => {
            const telemetry = await import('./queue/import-monitoring');
            const admin = await import('firebase-admin');
            const { dispatchQueueItemTasks } = await import('./queue');
            const client = vi.spyOn(admin, 'firestore').mockImplementationOnce(() => { throw new Error('PRIVATE_CLIENT_FAILURE'); });
            const unavailable = vi.spyOn(telemetry, 'recordImportQueueUnavailable');

            try {
                vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValueOnce(MAX_PENDING_TASKS);
                await expect(dispatchQueueItemTasks(ServiceNames.GarminAPI)).resolves.toBeUndefined();
                expect(unavailable).toHaveBeenCalledExactlyOnceWith(ServiceNames.GarminAPI);
                expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            } finally { client.mockRestore(); unavailable.mockRestore(); }
        });

        it('should skip dispatch if queue is full', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(MAX_PENDING_TASKS); // Max pending
            const { dispatchQueueItemTasks } = await import('./queue');

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);

            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('should dispatch available slots when queue is partially full', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(MAX_PENDING_TASKS - 2); // 2 slots available
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            // Mock query results
            const createdAt = Date.now();
            const first = { dateCreated: createdAt, processed: false, dispatchedToCloudTask: null, firebaseUserID: 'firebase-doc1', userID: 'garmin-doc1' };
            const second = { dateCreated: createdAt, processed: false, dispatchedToCloudTask: null, firebaseUserID: 'firebase-doc2', userID: 'garmin-doc2' };
            const mockDoc1 = { id: 'doc1', ref: { update: vi.fn(), get: vi.fn(async () => ({ exists: true, data: () => first })), parent: { id: 'col' }, id: 'doc1' }, data: () => first };
            const mockDoc2 = { id: 'doc2', ref: { update: vi.fn(), get: vi.fn(async () => ({ exists: true, data: () => second })), parent: { id: 'col' }, id: 'doc2' }, data: () => second };

            const firestore = admin.firestore();
            const collection = firestore.collection('any');
            // We need to spy on the chain: collection -> where -> where -> where -> limit -> get
            // The global mock implementation of `limit` returns `mockCollection`, and `get` returns docs.
            // We can override the return value of `get`
            vi.mocked(collection.get).mockResolvedValue({
                docs: [mockDoc1, mockDoc2] as any,
                size: 2,
                empty: false,
                query: {} as any,
                forEach: vi.fn(),
                docChanges: vi.fn(),
                readTime: {} as any,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);

            expect(utils.getCloudTaskQueueDepth).toHaveBeenCalledWith(true);
            // Verify limit was called with batch size
            expect(collection.limit).toHaveBeenCalledWith(2);

            // Verify enqueue called for both
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2);
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.GarminAPI, 'doc1', expect.any(Number), expect.any(Number), { recoveryTaskKey: 0 });
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.GarminAPI, 'doc2', expect.any(Number), expect.any(Number), { recoveryTaskKey: 0 });

            // Verify dispatchedToCloudTask update
            expect(mockDoc1.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            expect(mockDoc2.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])('keeps scheduled %s dispatch on the shared 15-minute spread', async serviceName => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const mockDocs = ['1', '2', '3'].map(id => {
                const data = {
                    dateCreated: Date.now(), firebaseUserID: `firebase-${id}`, processed: false,
                    dispatchedToCloudTask: null, userID: `garmin-${id}`, userName: `suunto-${id}`,
                    openId: `coros-${id}`, workoutSummaryID: `wahoo-${id}`, summaryUpdatedAt: 1234,
                };

                return { id, ref: { update: vi.fn(), get: vi.fn(async () => ({ exists: true, data: () => data })) }, data: () => data };
            });

            const firestore = admin.firestore();
            const delayPerItem = Math.floor(DISPATCH_SPREAD_SECONDS / mockDocs.length);

            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: mockDocs as any,
                size: 3,
                empty: false,
                isEqual: vi.fn(), // Fix TS error
            });

            await dispatchQueueItemTasks(serviceName);

            expect(utils.getCloudTaskQueueDepth).toHaveBeenCalledWith(true);
            expect(DISPATCH_SPREAD_SECONDS).toBe(900);
            // A three-item scheduled batch remains at 0, 300 and 600 seconds.
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(1, serviceName, '1', expect.any(Number), 0, { recoveryTaskKey: 0 });
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(2, serviceName, '2', expect.any(Number), delayPerItem, { recoveryTaskKey: 0 });
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(3, serviceName, '3', expect.any(Number), delayPerItem * 2, { recoveryTaskKey: 0 });
            mockDocs.forEach(doc => expect(doc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) }));
            expect(logger.info).toHaveBeenCalledWith('Dispatched 3/3 tasks spread over 900s');
        });

        it('should delete user-owned queue docs instead of dispatching when account deletion is active', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            mockGetUserDeletionGuardState.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const updateDeleted = vi.fn().mockResolvedValue(undefined);
            const deletedRef = { update: updateDeleted, path: 'suuntoAppWorkoutQueue/deleted-doc' };

            const mockDoc = {
                id: 'deleted-doc',
                ref: deletedRef,
                data: () => ({
                    dateCreated: Date.now(),
                    firebaseUserID: 'deleted-user-id',
                    userName: 'suunto-provider-user',
                    dispatchedToCloudTask: null,
                }),
            };

            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'deleted-user-id');
            expect(mockRecursiveDelete).toHaveBeenCalledWith(deletedRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(updateDeleted).not.toHaveBeenCalled();
        });

        it('should delete malformed queue docs without Firebase or provider user ids before dispatch', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const updateMalformed = vi.fn().mockResolvedValue(undefined);
            const malformedRef = { update: updateMalformed, path: 'suuntoAppWorkoutQueue/malformed-doc' };

            const mockDoc = {
                id: 'malformed-doc',
                ref: malformedRef,
                data: () => ({
                    dateCreated: Date.now(),
                    dispatchedToCloudTask: null,
                }),
            };

            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
            expect(mockRecursiveDelete).toHaveBeenCalledWith(malformedRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(updateMalformed).not.toHaveBeenCalled();
        });

        it('should resolve legacy provider-keyed queue docs before dispatch and delete them when the resolved user is deleting', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            mockGetUserDeletionGuardState.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });
            const { dispatchQueueItemTasks } = await import('./queue');

            const updateDeleted = vi.fn().mockResolvedValue(undefined);
            const legacyRef = { update: updateDeleted, path: 'suuntoAppWorkoutQueue/legacy-provider-doc' };

            const legacyDoc = {
                id: 'legacy-provider-doc',
                ref: legacyRef,
                data: () => ({
                    dateCreated: Date.now(),
                    userName: 'legacy-suunto-provider-user',
                    dispatchedToCloudTask: null,
                }),
            };

            const resolvedTokenDoc = {
                id: 'token-1',
                ref: {
                    parent: {
                        parent: { id: 'resolved-deleting-user-id' },
                    },
                },
            };

            mockCollection.get
                .mockResolvedValueOnce({
                    docs: [legacyDoc],
                    size: 1,
                    empty: false,
                    isEqual: vi.fn(),
                })
                .mockResolvedValueOnce({
                    docs: [resolvedTokenDoc],
                    size: 1,
                    empty: false,
                    isEqual: vi.fn(),
                });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'resolved-deleting-user-id');
            expect(mockRecursiveDelete).toHaveBeenCalledWith(legacyRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(updateDeleted).not.toHaveBeenCalled();
        });

        it('should delete legacy provider-keyed queue docs instead of dispatching when no local token resolves', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');

            const updateOrphan = vi.fn().mockResolvedValue(undefined);
            const orphanRef = { update: updateOrphan, path: 'suuntoAppWorkoutQueue/orphan-provider-doc' };

            const orphanDoc = {
                id: 'orphan-provider-doc',
                ref: orphanRef,
                data: () => ({
                    dateCreated: Date.now(),
                    userName: 'orphan-suunto-provider-user',
                    dispatchedToCloudTask: null,
                }),
            };

            mockCollection.get
                .mockResolvedValueOnce({
                    docs: [orphanDoc],
                    size: 1,
                    empty: false,
                    isEqual: vi.fn(),
                })
                .mockResolvedValueOnce({
                    docs: [],
                    size: 0,
                    empty: true,
                    isEqual: vi.fn(),
                });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
            expect(mockRecursiveDelete).toHaveBeenCalledWith(orphanRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(updateOrphan).not.toHaveBeenCalled();
        });

        it('should leave dispatch marker untouched when deletion guard lookup fails and continue other queue docs', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            mockGetUserDeletionGuardState
                .mockRejectedValueOnce(new Error('guard unavailable'))
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                });
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const updateGuardFailure = vi.fn().mockResolvedValue(undefined);
            const updateHealthy = vi.fn().mockResolvedValue(undefined);

            const mockDocs = [
                {
                    id: 'guard-failure-doc',
                    ref: { update: updateGuardFailure, path: 'suuntoAppWorkoutQueue/guard-failure-doc' },
                    data: () => ({
                        dateCreated: Date.now(),
                        firebaseUserID: 'guard-failure-user',
                        userName: 'suunto-provider-user-1',
                    }),
                },
                {
                    id: 'healthy-doc',
                    ref: { update: updateHealthy, path: 'suuntoAppWorkoutQueue/healthy-doc' },
                    data: () => ({
                        dateCreated: Date.now(),
                        firebaseUserID: 'healthy-user',
                        userName: 'suunto-provider-user-2',
                    }),
                },
            ];

            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: mockDocs as any,
                size: 2,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'healthy-doc', expect.any(Number), expect.any(Number), { recoveryTaskKey: 0 });
            expect(updateGuardFailure).not.toHaveBeenCalled();
            expect(updateHealthy).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should not fail scheduled dispatch when post-enqueue marker guard read has retryable contention', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const contentionError: any = new Error('Too much contention on these documents. Please try again.');
            contentionError.code = 10;
            contentionError.details = 'Too much contention on these documents. Please try again.';
            mockGetUserDeletionGuardStateInTransaction.mockRejectedValue(contentionError);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const updateContended = vi.fn().mockResolvedValue(undefined);

            const contendedRef = {
                update: updateContended,
                path: 'suuntoAppWorkoutQueue/contended-doc',
                parent: { id: 'suuntoAppWorkoutQueue' },
            };

            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: [{
                    id: 'contended-doc',
                    ref: contendedRef,
                    data: () => ({
                        dateCreated: Date.now(),
                        firebaseUserID: 'contended-user',
                        userName: 'suunto-provider-user-contended',
                    }),
                }] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'contended-doc', expect.any(Number), 0, { recoveryTaskKey: 0 });
            expect(mockGetUserDeletionGuardState).toHaveBeenCalledTimes(1);
            expect(mockGetUserDeletionGuardStateInTransaction).toHaveBeenCalledTimes(3);
            expect(updateContended).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should not write the dispatch marker when deletion starts after Cloud Task enqueue', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            mockGetUserDeletionGuardState
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                });
            mockGetUserDeletionGuardStateInTransaction
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: true,
                    shouldSkip: true,
                });
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const updateRaced = vi.fn().mockResolvedValue(undefined);
            const racedRef = { update: updateRaced, path: 'suuntoAppWorkoutQueue/raced-doc', parent: { id: 'suuntoAppWorkoutQueue' } };
            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: [{
                    id: 'raced-doc',
                    ref: racedRef,
                    data: () => ({
                        dateCreated: Date.now(),
                        firebaseUserID: 'raced-user',
                        userName: 'suunto-provider-user-raced',
                    }),
                }] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'raced-doc', expect.any(Number), 0, { recoveryTaskKey: 0 });
            expect(mockRecursiveDelete).toHaveBeenCalledWith(racedRef);
            expect(updateRaced).not.toHaveBeenCalled();
        });

        it('does not mark a newer Wahoo revision with an older scheduled task', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const staleRevision = {
                dateCreated: Date.now(),
                firebaseUserID: 'wahoo-user',
                wahooUserID: 'wahoo-provider-user',
                workoutID: 'workout-1',
                workoutSummaryID: 'summary-1',
                summaryUpdatedAt: '2026-07-18T10:00:00.000Z',
                FITFileURI: 'https://cdn.wahooligan.com/summary-1.fit',
                starts: '2026-07-18T09:00:00.000Z',
                processed: false,
                retryCount: 0,
                dispatchedToCloudTask: null,
            };

            const latestRevision = {
                ...staleRevision,
                workoutSummaryID: 'summary-2',
                summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
                FITFileURI: 'https://cdn.wahooligan.com/summary-2.fit',
            };

            const update = vi.fn().mockResolvedValue(undefined);

            const wahooRef = {
                get: vi.fn().mockResolvedValue({ exists: true, data: () => latestRevision }),
                update,
                parent: { id: 'wahooAPIWorkoutQueue' },
            };

            vi.mocked(admin.firestore().collection('any').get, { partial: true }).mockResolvedValue({
                docs: [{ id: 'wahoo-queue-1', ref: wahooRef, data: () => staleRevision }] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.WahooAPI);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(
                ServiceNames.WahooAPI,
                'wahoo-queue-1',
                staleRevision.dateCreated,
                0,
                { recoveryTaskKey: 0 },
            );
            expect(update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should treat missing dispatch marker docs as success when scheduled dispatch races with DLQ move', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const notFoundError: any = new Error('No document to update');
            notFoundError.code = 5;

            const mockDoc = {
                id: 'doc-moved-to-dlq',
                ref: { update: vi.fn().mockRejectedValueOnce(notFoundError) },
                data: () => ({ dateCreated: Date.now(), firebaseUserID: 'firebase-dlq', userName: 'suunto-provider-dlq' }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    originalCollection: 'suuntoAppWorkoutQueue',
                }),
            });

            await dispatchQueueItemTasks(ServiceNames.SuuntoApp);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'doc-moved-to-dlq', expect.any(Number), 0, { recoveryTaskKey: 0 });
            expect(mockDoc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            expect(mockDocRef.get).toHaveBeenCalled();
        });

        it('should do nothing if no items found', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [],
                size: 0,
                empty: true,
                isEqual: vi.fn(), // Fix TS error
            });

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);

            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('advances dispatch recovery generation and retries when Cloud Tasks names are stale-reserved', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask)
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const dateCreated = 1_777_000_000_000;
            let persistedDispatchedAt: number | null = null;
            let persistedDispatchRecoveryGeneration = 0;

            const readQueueData = () => ({
                dateCreated,
                dispatchedToCloudTask: persistedDispatchedAt,
                dispatchRecoveryGeneration: persistedDispatchRecoveryGeneration,
                firebaseUserID: 'firebase-stuck',
                userID: 'garmin-stuck',
                retryCount: 0,
                processed: false,
            });

            const mockDoc = {
                id: 'stuck-doc',
                ref: {
                    get: vi.fn(async () => ({ exists: true, data: readQueueData })),
                    update: vi.fn(async (data: { dispatchedToCloudTask?: number, dispatchRecoveryGeneration?: number }) => {
                        if (typeof data.dispatchRecoveryGeneration === 'number') {
                            persistedDispatchRecoveryGeneration = data.dispatchRecoveryGeneration;
                        }

                        if (typeof data.dispatchedToCloudTask === 'number') {
                            persistedDispatchedAt = data.dispatchedToCloudTask;
                        }
                    }),
                    parent: { id: 'col' },
                    id: 'stuck-doc',
                },
                data: readQueueData,
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockImplementation(async () => {
                return {
                    docs: [mockDoc] as any,
                    size: 1,
                    empty: false,
                    isEqual: vi.fn(),
                };
            });

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2);
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(
                1,
                ServiceNames.GarminAPI,
                'stuck-doc',
                dateCreated,
                0,
                { recoveryTaskKey: 0 },
            );
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(
                2,
                ServiceNames.GarminAPI,
                'stuck-doc',
                dateCreated,
                0,
                { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1 },
            );
            expect(mockDoc.ref.update).toHaveBeenCalledWith({ dispatchRecoveryGeneration: 1 });
            expect(mockDoc.ref.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            expect(persistedDispatchRecoveryGeneration).toBe(1);
            expect(persistedDispatchedAt).toEqual(expect.any(Number));
        });

        it('reuses a newer persisted dispatch recovery generation instead of incrementing again', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask)
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const dateCreated = 1_777_000_000_001;
            const update = vi.fn();

            const mockDoc = {
                id: 'stuck-doc',
                ref: {
                    get: vi.fn(async () => ({
                        exists: true,
                        data: () => ({
                            dateCreated,
                            dispatchedToCloudTask: null,
                            dispatchRecoveryGeneration: 1,
                            firebaseUserID: 'firebase-stuck',
                            userID: 'garmin-stuck',
                            retryCount: 0,
                            processed: false,
                        }),
                    })),
                    update,
                    parent: { id: 'col' },
                    id: 'stuck-doc',
                },
                data: () => ({
                    dateCreated,
                    dispatchedToCloudTask: null,
                    dispatchRecoveryGeneration: 0,
                    firebaseUserID: 'firebase-stuck',
                    userID: 'garmin-stuck',
                    retryCount: 0,
                    processed: false,
                }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2);
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(
                2,
                ServiceNames.GarminAPI,
                'stuck-doc',
                dateCreated,
                0,
                { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1 },
            );
            expect(update).not.toHaveBeenCalledWith({ dispatchRecoveryGeneration: 2 });
            expect(update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('does not advance dispatch recovery generation when the queue doc was already dispatched', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(false);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const update = vi.fn();

            const mockDoc = {
                id: 'already-dispatched-doc',
                ref: {
                    get: vi.fn(async () => ({
                        exists: true,
                        data: () => ({
                            dateCreated: 1_777_000_000_002,
                            dispatchedToCloudTask: 1_777_000_000_100,
                            dispatchRecoveryGeneration: 0,
                            firebaseUserID: 'firebase-stuck',
                            userID: 'garmin-stuck',
                            retryCount: 0,
                            processed: false,
                        }),
                    })),
                    update,
                    parent: { id: 'col' },
                    id: 'already-dispatched-doc',
                },
                data: () => ({
                    dateCreated: 1_777_000_000_002,
                    dispatchedToCloudTask: null,
                    dispatchRecoveryGeneration: 0,
                    firebaseUserID: 'firebase-stuck',
                    userID: 'garmin-stuck',
                    retryCount: 0,
                    processed: false,
                }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.GarminAPI);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(update).not.toHaveBeenCalledWith({ dispatchRecoveryGeneration: expect.any(Number) });
            expect(update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('does not mark a replacement COROS revision dispatched for an older task enqueue', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(true);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const update = vi.fn();

            const mockDoc = {
                id: 'stable-coros-id',
                ref: {
                    get: vi.fn(async () => ({
                        exists: true,
                        data: () => ({
                            dateCreated: 1_777_000_000_003,
                            queueRevision: 'revision-2',
                            dispatchedToCloudTask: null,
                            firebaseUserID: 'firebase-coros',
                            openId: 'open-id',
                            retryCount: 0,
                            processed: false,
                        }),
                    })),
                    update,
                    parent: { id: 'corosAPIWorkoutQueue' },
                    id: 'stable-coros-id',
                },
                data: () => ({
                    dateCreated: 1_777_000_000_003,
                    queueRevision: 'revision-1',
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'firebase-coros',
                    openId: 'open-id',
                    retryCount: 0,
                    processed: false,
                }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(ServiceNames.COROSAPI);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(
                ServiceNames.COROSAPI,
                'stable-coros-id',
                1_777_000_000_003,
                0,
                { recoveryTaskKey: 0, queueRevision: 'revision-1' },
            );
            expect(update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI].flatMap(serviceName =>
            [undefined, 'revision-1'].map(queueRevision => ({ serviceName, queueRevision }))))(
            'does not advance dispatch recovery for superseded $serviceName work ($queueRevision)', async ({ serviceName, queueRevision }) => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(false);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const update = vi.fn();

            const mockDoc = {
                id: 'stable-coros-recovery-id',
                ref: {
                    get: vi.fn(async () => ({
                        exists: true,
                        data: () => ({
                            dateCreated: 200,
                            queueRevision: 'revision-2',
                            dispatchedToCloudTask: null,
                            firebaseUserID: 'firebase-coros',
                            openId: 'open-id',
                            retryCount: 0,
                            processed: false,
                        }),
                    })),
                    update,
                    parent: { id: 'corosAPIWorkoutQueue' },
                    id: 'stable-coros-recovery-id',
                },
                data: () => ({
                    dateCreated: 100,
                    queueRevision,
                    dispatchRecoveryGeneration: 0,
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'firebase-coros',
                    openId: 'open-id',
                    retryCount: 0,
                    processed: false,
                }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(serviceName);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(update).not.toHaveBeenCalledWith({ dispatchRecoveryGeneration: expect.any(Number) });
            expect(update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it.each([ServiceNames.COROSAPI, ServiceNames.GarminAPI])('does not let a legacy %s dispatch mark a revisioned history replacement', async serviceName => {
            const utils = await import('./utils');
            vi.mocked(utils.getCloudTaskQueueDepth).mockResolvedValue(0);
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValueOnce(true);
            const { dispatchQueueItemTasks } = await import('./queue');
            const admin = await import('firebase-admin');

            const update = vi.fn();

            const mockDoc = {
                id: 'legacy-coros-id',
                ref: {
                    get: vi.fn(async () => ({
                        exists: true,
                        data: () => ({
                            dateCreated: 200,
                            queueRevision: 'revision-2',
                            dispatchedToCloudTask: null,
                            firebaseUserID: 'firebase-coros',
                            openId: 'open-id',
                            retryCount: 0,
                            processed: false,
                        }),
                    })),
                    update,
                    parent: { id: 'corosAPIWorkoutQueue' },
                    id: 'legacy-coros-id',
                },
                data: () => ({
                    dateCreated: 100,
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'firebase-coros',
                    openId: 'open-id',
                    retryCount: 0,
                    processed: false,
                }),
            };

            const firestore = admin.firestore();
            vi.mocked(firestore.collection('any').get, { partial: true }).mockResolvedValue({
                docs: [mockDoc] as any,
                size: 1,
                empty: false,
                isEqual: vi.fn(),
            });

            await dispatchQueueItemTasks(serviceName);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(
                serviceName,
                'legacy-coros-id',
                100,
                0,
                { recoveryTaskKey: 0 },
            );
            expect(update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });
    });

    describe('addToQueue deferred dispatch', () => {
        it('should defer dispatch for manual/bulk items', async () => {
            const utils = await import('./utils');
            // Reset mocks
            vi.mocked(utils.enqueueWorkoutTask).mockClear();

            const { addToQueueForGarmin } = await import('./queue');

            await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: true, // DEFER
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            });

            // Should NOT call enqueue
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('should delete deferred queue docs when deletion starts after write', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockClear();
            mockGetUserDeletionGuardState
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

            const { addToQueueForGarmin } = await import('./queue');

            await expect(addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: true,
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should immediate dispatch for normal items', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockClear();

            const { addToQueueForGarmin } = await import('./queue');

            await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false, // IMMEDIATE
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            });

            // Should call enqueue
            expect(utils.enqueueWorkoutTask).toHaveBeenCalled();
        });

        it('should not fail provider enqueue when post-enqueue dispatch marker guard read has retryable contention', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockClear();
            const contentionError: any = new Error('Too much contention on these documents. Please try again.');
            contentionError.code = 10;
            contentionError.details = 'Too much contention on these documents. Please try again.';
            mockGetUserDeletionGuardStateInTransaction.mockRejectedValue(contentionError);

            const { addToQueueForGarmin } = await import('./queue');

            await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            });

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(mockGetUserDeletionGuardStateInTransaction).toHaveBeenCalledTimes(3);
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should retry post-enqueue dispatch marker writes when retryable contention clears', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockClear();
            const contentionError: any = new Error('Too much contention on these documents. Please try again.');
            contentionError.code = 10;
            mockDocRef.update
                .mockRejectedValueOnce(contentionError)
                .mockResolvedValue(undefined);

            const { addToQueueForGarmin } = await import('./queue');

            await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            });

            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(1);
            expect(mockDocRef.update).toHaveBeenCalledTimes(2);
            expect(mockDocRef.update).toHaveBeenLastCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should not write the immediate dispatch marker when Cloud Tasks recovery remains blocked', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValue(false);

            const { addToQueueForGarmin } = await import('./queue');

            await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            });

            expect(utils.enqueueWorkoutTask).toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledTimes(2);
            expect(utils.enqueueWorkoutTask).toHaveBeenNthCalledWith(2, ServiceNames.GarminAPI, 'u1-f1', expect.any(Number), undefined, { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1 });
            expect(mockDocRef.update).toHaveBeenCalledWith({ dispatchRecoveryGeneration: 1 });
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('should not write the dispatch marker when deletion starts after immediate Cloud Task enqueue', async () => {
            const utils = await import('./utils');
            vi.mocked(utils.enqueueWorkoutTask).mockClear();
            mockGetUserDeletionGuardState
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                })
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                });
            mockGetUserDeletionGuardStateInTransaction
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: true,
                    shouldSkip: true,
                });

            const { addToQueueForGarmin } = await import('./queue');

            await expect(addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'f1',
                activityFileType: 'FIT',
                token: 't1',
                userAccessToken: 'at1',
                callbackURL: 'cb1'
            })).rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(utils.enqueueWorkoutTask).toHaveBeenCalled();
            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });
    });

    describe('increaseRetryCountForQueueItem - dispatchedToCloudTask reset', () => {
        it('should reset dispatchedToCloudTask to null when item had a timestamp', async () => {
            const mockUpdate = vi.fn(() => Promise.resolve());
            const mockRef = { update: mockUpdate };

            const queueItem: QueueItemInterface = {
                id: 'test-dispatch-reset',
                ref: mockRef as any,
                retryCount: 1,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: 1704067200000, // A timestamp value
            };

            await increaseRetryCountForQueueItem(queueItem, new Error('Transient failure'));

            expect(mockUpdate).toHaveBeenCalled();
            const updateArg = (mockUpdate.mock.calls[0] as any[])[0];

            // Critical: dispatchedToCloudTask must be null so dispatcher picks it up again
            expect(updateArg.dispatchedToCloudTask).toBeNull();
            expect(updateArg.retryCount).toBe(2);
        });

        it('should keep dispatchedToCloudTask as null if it was already null', async () => {
            const mockUpdate = vi.fn(() => Promise.resolve());
            const mockRef = { update: mockUpdate };

            const queueItem: QueueItemInterface = {
                id: 'test-dispatch-was-null',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await increaseRetryCountForQueueItem(queueItem, new Error('Some error'));

            const updateArg = (mockUpdate.mock.calls[0] as any[])[0];
            expect(updateArg.dispatchedToCloudTask).toBeNull();
        });
    });

    describe('EVENT_EMPTY_ERROR handling', () => {
        it('should move to DLQ immediately when FIT file has no activities', async () => {
            // This test verifies the fix for empty FIT files going to DLQ immediately
            // instead of retrying 10 times

            const admin = await import('firebase-admin');
            const firestore = admin.firestore();
            const batch = firestore.batch();

            const mockRef = {
                parent: { id: 'suuntoAppWorkoutQueue' },
                update: vi.fn(),
                delete: vi.fn(),
                id: 'empty-fit-item'
            };

            const queueItem: QueueItemInterface = {
                id: 'empty-fit-item',
                ref: mockRef as any,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            // Create an error with the EVENT_EMPTY_ERROR code
            const emptyEventError: any = new Error('No activities found');
            emptyEventError.code = 'EVENT_EMPTY_ERROR';

            // Call moveToDeadLetterQueue directly since parseWorkoutQueueItemForServiceName
            // requires complex token mocking
            const result = await moveToDeadLetterQueue(queueItem, emptyEventError, undefined, 'EVENT_EMPTY_ERROR');

            // Should have moved to DLQ
            expect(result).toBe('MOVED_TO_DLQ');
            expect(batch.set).toHaveBeenCalled();
            expect(batch.delete).toHaveBeenCalledWith(mockRef);

            // Verify the context is preserved
            const setCallArgs = (batch.set as any).mock.calls[0][1];
            expect(setCallArgs.context).toBe('EVENT_EMPTY_ERROR');
        });
    });

    describe('addToQueue functions', () => {
        it('addToQueueForSuunto should insert item with correct ID', async () => {
            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1', activityNotificationOrigin: 'live' });
            expect(result.id).toBe('mock-doc-id');
            const admin = await import('firebase-admin');
            const doc = admin.firestore().collection('suuntoAppWorkoutQueue').doc('user1-work1');
            expect(doc.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'user1-work1',
                userName: 'user1',
                activityNotificationOrigin: 'live',
                workoutID: 'work1',
                firebaseUserID: 'mock-user-id',
                dispatchedToCloudTask: null
            }));
            expect(doc.set).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', expect.any(Number), undefined, { recoveryTaskKey: 0 });
            expect(doc.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('keeps Suunto recovery and unclassified callers silent without changing import dispatch', async () => {
            await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });
            expect(mockDocRef.create).toHaveBeenCalledOnce();
            expect(vi.mocked(mockDocRef.create).mock.calls[0][0]).not.toHaveProperty('activityNotificationOrigin');
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', expect.any(Number), undefined, { recoveryTaskKey: 0 });
        });

        it('namespaces shared-account Suunto queue items by Firebase owner', async () => {
            await addToQueueForSuunto({
                userName: 'user1',
                workoutID: 'work1',
                firebaseUserID: 'shared-owner-2',
            });

            const admin = await import('firebase-admin');
            expect(admin.firestore().collection('suuntoAppWorkoutQueue').doc)
                .toHaveBeenCalledWith('user1-work1-shared-owner-2');
            expect(mockDocRef.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'user1-work1-shared-owner-2',
                firebaseUserID: 'shared-owner-2',
                userName: 'user1',
                workoutID: 'work1',
            }));
        });

        it('addToQueueForSuunto should not create provider-only queue docs when no local token resolves', async () => {
            mockCollection.get.mockResolvedValueOnce({
                docs: [],
                size: 0,
            });

            await expect(addToQueueForSuunto({ userName: 'orphan-provider-user', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserNotConnectedError);

            expect(mockDocRef.create).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should not create queue docs when the resolved Firebase user is being deleted', async () => {
            mockGetUserDeletionGuardState.mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'mock-user-id');
            expect(mockDocRef.create).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should delete the queue doc and skip dispatch when deletion starts after create', async () => {
            mockGetUserDeletionGuardState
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

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('addToQueueForSuunto should preserve the queue doc when deletion starts after create but tombstone write fails', async () => {
            mockGetUserDeletionGuardState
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
            mockMarkQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockRecursiveDelete).not.toHaveBeenCalledWith(mockDocRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('addToQueueForSuunto should fail retryably without dispatch when the post-create deletion guard cannot be read', async () => {
            mockGetUserDeletionGuardState
                .mockResolvedValueOnce({
                    userExists: true,
                    deletionInProgress: false,
                    shouldSkip: false,
                })
                .mockRejectedValueOnce(new Error('guard unavailable after create'));

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toMatchObject({
                    name: 'UserDeletionGuardReadError',
                    code: 'unavailable',
                    statusCode: 503,
                });

            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockRecursiveDelete).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should fail retryably when the provider enqueue deletion guard cannot be read', async () => {
            mockGetUserDeletionGuardState.mockRejectedValueOnce(new Error('guard unavailable'));

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toMatchObject({
                    name: 'UserDeletionGuardReadError',
                    code: 'unavailable',
                    statusCode: 503,
                });

            expect(mockDocRef.create).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should treat missing dispatch marker doc as success when the worker already moved it to failed_jobs', async () => {
            const notFoundError: any = new Error('No document to update');
            notFoundError.code = 5;
            mockDocRef.update.mockRejectedValueOnce(notFoundError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    originalCollection: 'suuntoAppWorkoutQueue',
                }),
            });

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', expect.any(Number), undefined, { recoveryTaskKey: 0 });
            expect(mockDocRef.get).toHaveBeenCalled();
        });

        it('addToQueueForSuunto should treat duplicate uid backfill not-found as success when the item already moved to failed_jobs', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            const notFoundError: any = new Error('No document to update');
            notFoundError.code = 5;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get
                .mockResolvedValueOnce({
                    exists: true,
                    data: () => ({
                        id: 'user1-work1',
                        dateCreated: 123456,
                        processed: false,
                        retryCount: 0,
                        dispatchedToCloudTask: Date.now(),
                    }),
                })
                .mockResolvedValueOnce({
                    exists: true,
                    data: () => ({
                        originalCollection: 'suuntoAppWorkoutQueue',
                    }),
                });
            mockDocRef.update.mockRejectedValueOnce(notFoundError);

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.update).toHaveBeenCalledWith({ firebaseUserID: 'mock-user-id' });
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should rethrow missing dispatch marker doc errors when failed_jobs does not contain the item', async () => {
            const notFoundError: any = new Error('No document to update');
            notFoundError.code = 5;
            mockDocRef.update.mockRejectedValueOnce(notFoundError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: false,
                data: () => undefined,
            });

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' })).rejects.toThrow('No document to update');
        });

        it('addToQueueForSuunto should not re-dispatch duplicate unprocessed queue items that already have a dispatch marker', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: Date.now(),
                }),
            });

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'user1-work1',
                userName: 'user1',
                workoutID: 'work1'
            }));
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it.each([undefined, true])('Suunto redispatch preserves duplicate origin (fromHistory=%s)', async fromHistory => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    fromHistory,
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: null,
                }),
            });

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'user1-work1',
                userName: 'user1',
                workoutID: 'work1'
            }));
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', 123456, undefined, { recoveryTaskKey: 0 });
            expect(mockDocRef.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('addToQueueForSuunto should not mark duplicate unprocessed queue items dispatched when Cloud Tasks recovery remains blocked', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: null,
                }),
            });
            vi.mocked(utils.enqueueWorkoutTask).mockResolvedValue(false);

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', 123456, undefined, { recoveryTaskKey: 0 });
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.SuuntoApp, 'user1-work1', 123456, undefined, { recoveryTaskKey: '0-1', dispatchRecoveryGeneration: 1 });
            expect(mockDocRef.update).toHaveBeenCalledWith({ dispatchRecoveryGeneration: 1 });
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('addToQueueForSuunto should delete duplicate queue docs and skip redispatch when deletion starts after duplicate lookup', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: Date.now(),
                    firebaseUserID: 'mock-user-id',
                }),
            });
            mockGetUserDeletionGuardState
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

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should not backfill duplicate uid when deletion starts before duplicate redispatch', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: Date.now(),
                }),
            });
            mockGetUserDeletionGuardState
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

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ firebaseUserID: 'mock-user-id' });
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should not backfill duplicate uid when deletion starts inside the backfill transaction', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 0,
                    dispatchedToCloudTask: Date.now(),
                }),
            });
            mockGetUserDeletionGuardState.mockResolvedValue({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            });
            mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
                userExists: false,
                deletionInProgress: false,
                shouldSkip: true,
            });

            await expect(addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' }))
                .rejects.toBeInstanceOf(ProviderQueueUserDeletedOrDeletingError);

            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockDocRef);
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ firebaseUserID: 'mock-user-id' });
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForSuunto should skip duplicate queue items that are already processed', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'user1-work1',
                    dateCreated: 123456,
                    processed: true,
                    retryCount: 0,
                    dispatchedToCloudTask: Date.now(),
                }),
            });

            const result = await addToQueueForSuunto({ userName: 'user1', workoutID: 'work1' });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForCOROS should insert item', async () => {
            const queueItem: any = {
                id: 'coros1',
                openId: 'oid1',
                activityNotificationOrigin: 'live',
                workoutID: 'wid1',
                FITFileURI: 'https://coros.test/old.fit',
                dateCreated: 123456,
                retryCount: 0,
                processed: false,
                dispatchedToCloudTask: null,
            };

            const result = await addToQueueForCOROS(queueItem);
            expect(result.id).toBe('mock-doc-id');
            const admin = await import('firebase-admin');
            const doc = admin.firestore().collection('COROSAPIWorkoutQueue').doc('coros1');
            expect(doc.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'coros1',
                openId: 'oid1',
                firebaseUserID: 'mock-user-id',
            }));
            expect(doc.set).not.toHaveBeenCalled();
        });

        it.each([undefined, true])('Garmin queue creation retains its sending decision (suppressed=%s)', async suppressAutomaticActivitySync => {
            const queueItem = {
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'file123',
                activityFileType: 'FIT' as const,
                token: 't1',
                userAccessToken: 'ut1',
                callbackURL: 'cb1',
                suppressAutomaticActivitySync,
            };

            const result = await addToQueueForGarmin(queueItem);
            expect(result.id).toBe('mock-doc-id');
            const admin = await import('firebase-admin');
            const doc = admin.firestore().collection('garminAPIActivityQueue').doc('u1-file123');
            expect(doc.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'u1-file123',
                activityFileID: 'file123',
                activityNotificationOrigin: 'live',
                firebaseUserID: 'mock-user-id',
            }));
            expect(doc.create.mock.calls[0][0].suppressAutomaticActivitySync === true).toBe(suppressAutomaticActivitySync === true);
            expect(doc.set).not.toHaveBeenCalled();
        });

        it('addToQueueForGarmin should use supplied firebaseUserID without resolving provider identity again', async () => {
            mockCollection.where.mockClear();

            const queueItem = {
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'file123',
                activityFileType: 'FIT' as const,
                token: 't1',
                userAccessToken: 'ut1',
                callbackURL: 'cb1',
                firebaseUserID: 'pre-resolved-user-id',
            };

            await addToQueueForGarmin(queueItem);

            expect(mockCollection.where).not.toHaveBeenCalled();
            expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'pre-resolved-user-id');
            expect(mockDocRef.create).toHaveBeenCalledWith(expect.objectContaining({
                id: 'u1-file123',
                firebaseUserID: 'pre-resolved-user-id',
            }));
        });

        it('resolveFirebaseUserIDForGarminUserID should resolve the token owner from Garmin userID', async () => {
            mockCollection.where.mockClear();

            const firebaseUserID = await resolveFirebaseUserIDForGarminUserID('u1');

            expect(firebaseUserID).toBe('mock-user-id');
            expect(mockCollection.where).toHaveBeenNthCalledWith(1, 'userID', '==', 'u1');
            expect(mockCollection.where).toHaveBeenNthCalledWith(2, 'serviceName', '==', ServiceNames.GarminAPI);
        });

        it.each([false, true])('Garmin restoration uses a fresh revision and the existing dispatch path (coordinator=%s)', async coordinator => {
            const permission = { id: '00000000-0000-4000-8000-000000000001', startMs: 100000, endMs: 200000,
                providerUserId: 'u1', connectionGeneration: 'connection', credentialGeneration: 'credential',
                ...(coordinator ? { runId: '00000000-0000-4000-8000-000000000001' } : {}) };

            mockDocRef.create.mockRejectedValueOnce(Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }));
            mockRestoreCompletedGarminActivity.mockImplementationOnce(async (_ref, payload) => {
                mockDocRef.get.mockResolvedValue({ exists: true, data: () => payload });

                return true;
            });
            await addToQueueForGarmin({ userID: 'u1', firebaseUserID: 'mock-user-id', startTimeInSeconds: 150, manual: false,
                activityFileID: 'file123', activityFileType: 'FIT', token: 'new-token', userAccessToken: 'new-access-token',
                callbackURL: 'new-callback', historyRestoration: permission });
            expect(mockRestoreCompletedGarminActivity).toHaveBeenCalledWith(mockDocRef, expect.objectContaining({
                processed: false, retryCount: 0, queueRevision: permission.id, fromHistory: true, suppressAutomaticActivitySync: true,
                callbackURL: 'new-callback', firebaseUserID: 'mock-user-id', expireAt: expect.anything(),
                ...(coordinator ? { connectionHistoryRunId: permission.id } : {}),
            }), permission);
            const persisted = mockRestoreCompletedGarminActivity.mock.calls[0][1];
            expect(persisted).not.toHaveProperty('historyRestoration');

            if (!coordinator) expect(persisted).not.toHaveProperty('connectionHistoryRunId');
            expect(utils.enqueueWorkoutTask).toHaveBeenCalled();
        });

        it('does not relabel a new Garmin recording within the manual range as a restored history import', async () => {
            const permission = { id: '00000000-0000-4000-8000-000000000001', startMs: 100000, endMs: 200000,
                providerUserId: 'u1', connectionGeneration: 'connection', credentialGeneration: 'credential',
                runId: '00000000-0000-4000-8000-000000000001' };

            mockDocRef.create.mockImplementationOnce(async payload => {
                mockDocRef.get.mockResolvedValue({ exists: true, data: () => payload });
            });
            await addToQueueForGarmin({ userID: 'u1', firebaseUserID: 'mock-user-id', startTimeInSeconds: 150, manual: false,
                activityFileID: 'file123', activityFileType: 'FIT', token: 'new-token', userAccessToken: 'new-access-token',
                callbackURL: 'new-callback', historyRestoration: permission });
            const created = mockDocRef.create.mock.calls[0][0];
            expect(created).toMatchObject({ queueRevision: permission.id, activityNotificationOrigin: 'live' });
            expect(created).not.toHaveProperty('fromHistory');
            expect(created).not.toHaveProperty('connectionHistoryRunId');
            expect(created).not.toHaveProperty('suppressAutomaticActivitySync');
            expect(mockRestoreCompletedGarminActivity).not.toHaveBeenCalled();
        });

        it('addToQueueForGarmin should skip duplicate processed items without resetting lifecycle state', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'u1-file123',
                    dateCreated: 123456,
                    processed: true,
                    retryCount: 9,
                    totalRetryCount: 9,
                    dispatchedToCloudTask: 1_777_000_000_000,
                    token: 'old-token',
                    callbackURL: 'old-callback',
                    userAccessToken: 'old-access-token',
                }),
            });

            const result = await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'file123',
                activityFileType: 'FIT',
                token: 'new-token',
                userAccessToken: 'new-access-token',
                callbackURL: 'new-callback',
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.create).toHaveBeenCalled();
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it.each([
            { stored: true, incoming: undefined }, { stored: undefined, incoming: true },
        ])('Garmin duplicate refresh preserves its first sending decision ($stored / $incoming)', async ({ stored, incoming }) => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'u1-file123',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 4,
                    totalRetryCount: 7,
                    errors: [{ date: 1, error: 'old', atRetryCount: 3 }],
                    dispatchRecoveryGeneration: 2,
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'mock-user-id',
                    token: 'old-token',
                    callbackURL: 'old-callback',
                    userAccessToken: 'old-access-token',
                    activityFileType: 'TCX',
                    startTimeInSeconds: 111,
                    suppressAutomaticActivitySync: stored,
                }),
            });

            const result = await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'file123',
                activityFileType: 'FIT',
                token: 'new-token',
                userAccessToken: 'new-access-token',
                callbackURL: 'new-callback',
                suppressAutomaticActivitySync: incoming,
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(mockDocRef.update).toHaveBeenCalledWith({
                token: 'new-token',
                callbackURL: 'new-callback',
                userAccessToken: 'new-access-token',
                activityFileType: 'FIT',
                startTimeInSeconds: 123,
            });
            expect(mockDocRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                processed: false,
                retryCount: 0,
                totalRetryCount: expect.any(Number),
                errors: expect.any(Array),
                dispatchedToCloudTask: null,
                dispatchRecoveryGeneration: expect.any(Number),
            }));
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.GarminAPI, 'u1-file123', 123456, undefined, { recoveryTaskKey: '7-2', dispatchRecoveryGeneration: 2 });
            expect(mockDocRef.update).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
        });

        it('addToQueueForGarmin should refresh duplicate in-flight callback fields without duplicate dispatch', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'u1-file123',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 2,
                    dispatchedToCloudTask: 1_777_000_000_000,
                    firebaseUserID: 'mock-user-id',
                    token: 'old-token',
                    callbackURL: 'old-callback',
                    userAccessToken: 'old-access-token',
                    activityFileType: 'FIT',
                    startTimeInSeconds: 111,
                }),
            });

            const result = await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: false,
                activityFileID: 'file123',
                activityFileType: 'FIT',
                token: 'new-token',
                userAccessToken: 'new-access-token',
                callbackURL: 'new-callback',
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.update).toHaveBeenCalledWith({
                token: 'new-token',
                callbackURL: 'new-callback',
                userAccessToken: 'new-access-token',
                startTimeInSeconds: 123,
            });
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('does not refresh an older Garmin callback over a restored queue revision', async () => {
            mockDocRef.create.mockRejectedValueOnce(Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }));

            const pending = { firebaseUserID: 'mock-user-id', userID: 'u1', activityFileID: 'file123', processed: false,
                dateCreated: 100, retryCount: 8, callbackURL: 'old-callback', dispatchedToCloudTask: null };

            mockDocRef.get.mockResolvedValueOnce({ exists: true, data: () => pending })
                .mockResolvedValueOnce({ exists: true, data: () => ({ ...pending, dateCreated: 200, queueRevision: 'restored' }) });
            await addToQueueForGarmin({ userID: 'u1', firebaseUserID: 'mock-user-id', startTimeInSeconds: 150, manual: false,
                activityFileID: 'file123', activityFileType: 'FIT', token: 'new-token', userAccessToken: 'new-access-token',
                callbackURL: 'new-callback' });
            expect(mockDocRef.update).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForGarmin should keep duplicate manual pending items deferred after refreshing callback fields', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'u1-file123',
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 1,
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'mock-user-id',
                    token: 'old-token',
                    callbackURL: 'old-callback',
                    userAccessToken: 'old-access-token',
                    activityFileType: 'FIT',
                    startTimeInSeconds: 111,
                }),
            });

            const result = await addToQueueForGarmin({
                userID: 'u1',
                startTimeInSeconds: 123,
                manual: true,
                activityFileID: 'file123',
                activityFileType: 'FIT',
                token: 'new-token',
                userAccessToken: 'new-access-token',
                callbackURL: 'new-callback',
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.update).toHaveBeenCalledWith({
                token: 'new-token',
                callbackURL: 'new-callback',
                userAccessToken: 'new-access-token',
                startTimeInSeconds: 123,
            });
            expect(mockDocRef.update).not.toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it('addToQueueForCOROS should skip duplicate processed items without resetting lifecycle state', async () => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'coros1',
                    dateCreated: 123456,
                    processed: true,
                    retryCount: 3,
                    dispatchedToCloudTask: 1_777_000_000_000,
                    FITFileURI: 'https://coros.test/old.fit',
                }),
            });

            const result = await addToQueueForCOROS({
                id: 'coros1',
                dateCreated: Date.now(),
                openId: 'oid1',
                workoutID: 'wid1',
                FITFileURI: 'https://coros.test/new.fit',
                mode: 9,
                subMode: 6,
                detailMode: 13,
                detailSubMode: 2,
                deviceName: 'COROS VERTIX',
                startTimezone: 8,
                endTimezone: 12,
                planWorkoutId: '443847671331979261',
                componentIndex: 1,
                componentKey: 'component:1:9:6',
                retryCount: 0,
                processed: false,
                dispatchedToCloudTask: null,
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(mockDocRef.update).not.toHaveBeenCalled();
            expect(utils.enqueueWorkoutTask).not.toHaveBeenCalled();
        });

        it.each([undefined, true])('COROS refresh preserves duplicate lifecycle and origin (fromHistory=%s)', async fromHistory => {
            const alreadyExistsError: any = new Error('ALREADY_EXISTS');
            alreadyExistsError.code = 6;
            mockDocRef.create.mockRejectedValueOnce(alreadyExistsError);
            mockDocRef.get.mockResolvedValueOnce({
                exists: true,
                data: () => ({
                    id: 'coros1',
                    fromHistory,
                    dateCreated: 123456,
                    processed: false,
                    retryCount: 2,
                    dispatchedToCloudTask: null,
                    firebaseUserID: 'mock-user-id',
                    FITFileURI: 'https://coros.test/old.fit',
                }),
            });

            const result = await addToQueueForCOROS({
                id: 'coros1',
                dateCreated: Date.now(),
                openId: 'oid1',
                workoutID: 'wid1',
                FITFileURI: 'https://coros.test/new.fit',
                mode: 9,
                subMode: 6,
                detailMode: 13,
                detailSubMode: 2,
                deviceName: 'COROS VERTIX',
                startTimezone: 8,
                endTimezone: 12,
                planWorkoutId: '443847671331979261',
                componentIndex: 1,
                componentKey: 'component:1:9:6',
                retryCount: 0,
                processed: false,
                dispatchedToCloudTask: null,
            });

            expect(result.id).toBe('mock-doc-id');
            expect(mockDocRef.set).not.toHaveBeenCalled();
            expect(mockDocRef.update).toHaveBeenCalledWith({
                FITFileURI: 'https://coros.test/new.fit',
                mode: 9,
                subMode: 6,
                detailMode: 13,
                detailSubMode: 2,
                deviceName: 'COROS VERTIX',
                startTimezone: 8,
                endTimezone: 12,
                planWorkoutId: '443847671331979261',
                componentIndex: 1,
                componentKey: 'component:1:9:6',
            });
            expect(mockDocRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 0,
                processed: false,
                dispatchedToCloudTask: null,
            }));
            expect(utils.enqueueWorkoutTask).toHaveBeenCalledWith(ServiceNames.COROSAPI, 'coros1', 123456, undefined, { recoveryTaskKey: 2 });
        });
    });

    describe('parseWorkoutQueueItemForServiceName', () => {
        let mockRef: any;
        let suuntoQueueItem: SuuntoAppWorkoutQueueItemInterface;

        function prepareCOROSRevisionBlockedByOlderLease(id: string): COROSAPIWorkoutQueueItemInterface {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id,
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                queueRevision: 'revision-2',
                openId: 'corosOpenId',
                workoutID: `workout-${id}`,
                FITFileURI: `https://coros.com/${id}.fit`,
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: 123,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockRef.get.mockResolvedValue({
                exists: true,
                data: () => ({
                    ...corosItem,
                    ref: undefined,
                    processingOwner: 'worker-r1',
                    processingRevision: 'revision:revision-1',
                    processingLeaseExpiresAt: Date.now() + 60_000,
                }),
            });

            return corosItem;
        }

        beforeEach(() => {
            mockRef = {
                parent: { id: 'suuntoAppWorkoutQueue' },
                update: vi.fn(),
                delete: vi.fn(),
                get: vi.fn(),
                id: 'test-suunto-item'
            };

            suuntoQueueItem = {
                id: 'test-suunto-item',
                ref: mockRef,
                userName: 'suuntoUser',
                workoutID: 'sw1',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            vi.mocked(getTokenData, { partial: true }).mockResolvedValue({
                accessToken: 'fresh-token',
                userName: 'suuntoUser'
            });

            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(createSyntheticFitPayload()));
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI].flatMap(serviceName =>
            [undefined, false, true].map(fromHistory => ({ serviceName, fromHistory }))))(
            'persists $serviceName imports and only forwards ordinary work (fromHistory=$fromHistory)', async ({ serviceName, fromHistory }) => {
                const item = { ...suuntoQueueItem, fromHistory, retryCount: 3, openId: 'corosOpenId',
                    FITFileURI: 'https://oss.coros.com/run.fit' };

                if (serviceName === ServiceNames.COROSAPI) {
                    mockRef.parent.id = 'COROSAPIWorkoutQueue';
                    let live: Record<string, unknown> = { ...item, ref: undefined };
                    mockRef.get.mockImplementation(async () => ({ exists: true, data: () => ({ ...live }) }));
                    mockRef.update.mockImplementation(async update => { live = { ...live, ...update }; });
                    vi.mocked(getTokenData).mockResolvedValue({ accessToken: 'token', openId: 'corosOpenId' } as Awaited<ReturnType<typeof getTokenData>>);
                }

                const saved = { eventID: 'canonical-event', savedOriginalFiles: [{ path: 'users/mock-user-id/events/canonical-event/original.fit' }] };
                vi.mocked(utils.setEvent).mockResolvedValueOnce(saved);
                await expect(parseWorkoutQueueItemForServiceName(serviceName, item)).resolves.toBe(QueueResult.Processed);
                expect(utils.setEvent).toHaveBeenCalledOnce();
                expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({ processed: true }));

                if (fromHistory) expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
                else expect(mockEnqueueActivitySyncJobsForImportedEvent).toHaveBeenCalledExactlyOnceWith({
                    userID: 'mock-user-id', eventID: saved.eventID, sourceServiceName: serviceName,
                    sourceActivityID: item.workoutID, originalFiles: saved.savedOriginalFiles,
                });
            },
        );

        it('acknowledges a verified cross-provider duplicate as skipped without retrying or completing another import', async () => {
            vi.mocked(resolveProviderImportEventID).mockResolvedValueOnce('saved-garmin-event');
            vi.mocked(utils.setEvent).mockRejectedValueOnce(new ProviderImportDuplicateError('saved-garmin-event'));
            const complete = vi.spyOn(queueUtils, 'updateToProcessed').mockResolvedValueOnce(QueueResult.Processed);

            try {
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.Processed);
                expect(complete).toHaveBeenCalledExactlyOnceWith(suuntoQueueItem, undefined, {
                    resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: 'saved-garmin-event',
                }, expect.objectContaining({ beforeComplete: expect.any(Function), isCurrent: expect.any(Function) }));
                expect(mockRetainSuuntoGuideCompletions).not.toHaveBeenCalled();
                expect(mockBatch.set).not.toHaveBeenCalled();
            } finally { complete.mockRestore(); }
        });

        it.each(['current', 'replaced', 'deleting'])(
            'completes a COROS duplicate only through its guarded revision: %s', async scenario => {
                const corosItem: COROSAPIWorkoutQueueItemInterface = {
                    ...suuntoQueueItem, openId: 'corosOpenId', workoutID: 'coros-workout',
                    firebaseUserID: 'mock-user-id', queueRevision: 'revision-1', FITFileURI: 'https://oss.coros.com/run.fit',
                };

                mockRef.parent.id = 'COROSAPIWorkoutQueue';
                let live = { ...corosItem } as Record<string, unknown>;
                mockRef.get.mockImplementation(async () => ({ exists: true, data: () => ({ ...live }) }));
                mockRef.update.mockImplementation(async update => { live = { ...live, ...update }; });
                vi.mocked(getTokenData, { partial: true }).mockResolvedValue({ accessToken: 'token', openId: 'corosOpenId' });
                vi.mocked(resolveProviderImportEventID).mockResolvedValueOnce('saved-event');
                vi.mocked(utils.setEvent).mockImplementationOnce(async () => {
                    if (scenario === 'replaced') live.queueRevision = 'revision-2';

                    if (scenario === 'deleting') mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
                        userExists: true, deletionInProgress: true, shouldSkip: true,
                    });
                    throw new ProviderImportDuplicateError('saved-event');
                });
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem)).resolves.toBe(QueueResult.Processed);

                if (scenario === 'current') expect(live).toMatchObject({
                    processed: true, resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: 'saved-event',
                });
                else {
                    expect(live.processed).toBe(false);
                    expect(live.resultStatus).toBeUndefined();
                }

                expect(mockRetainCOROSTrainingCompletion).not.toHaveBeenCalled();
                expect(mockBatch.set).not.toHaveBeenCalled();
            });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI].flatMap(serviceName =>
            ['USER_NOT_FOUND', 'EVENT_EMPTY_ERROR'].flatMap(context =>
                [QueueResult.MovedToDLQ, QueueResult.Failed, QueueResult.Processed].map(outcome => ({ serviceName, context, outcome })))))(
            'preserves $outcome from $serviceName terminal transition $context', async ({ serviceName, context, outcome }) => {
                const item = { ...suuntoQueueItem, openId: 'corosOpenId', FITFileURI: 'https://oss.coros.com/run.fit' };
                vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(createSyntheticFitPayload(Buffer.alloc(600))));

                if (serviceName === ServiceNames.COROSAPI) {
                    mockRef.parent.id = 'COROSAPIWorkoutQueue';
                    let live: Record<string, unknown> = { ...item, ref: undefined };
                    mockRef.get.mockImplementation(async () => ({ exists: true, data: () => ({ ...live }) }));
                    mockRef.update.mockImplementation(async update => { live = { ...live, ...update }; });
                    vi.mocked(getTokenData).mockResolvedValue({ accessToken: 'token', openId: 'corosOpenId' } as Awaited<ReturnType<typeof getTokenData>>);
                }

                const error = context === 'USER_NOT_FOUND' ? new utils.UserNotFoundError('User not found')
                    : Object.assign(new Error('No activities found'), { code: 'EVENT_EMPTY_ERROR' });

                vi.mocked(utils.setEvent).mockRejectedValueOnce(error);
                const transition = vi.spyOn(queueUtils, 'moveToDeadLetterQueue').mockResolvedValueOnce(outcome);

                try {
                    await expect(parseWorkoutQueueItemForServiceName(serviceName, item)).resolves.toBe(outcome);
                    expect(transition).toHaveBeenCalledExactlyOnceWith(item, error, undefined, context);
                } finally { transition.mockRestore(); }
            },
        );

        it('dead-letters a verified Suunto identity conflict without another parse retry', async () => {
            vi.mocked(utils.setEvent).mockRejectedValueOnce(new ActivityIdentityConflictError());
            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'ACTIVITY_IDENTITY_CONFLICT' }));
            expect(mockBatch.delete).toHaveBeenCalledWith(mockRef);
        });

        it.each([ServiceNames.SuuntoApp, ServiceNames.COROSAPI])(
            'passes original FIT evidence and a current-owner review for %s', async service => {
                const bytes = syntheticProviderFit();

                const item = { ...suuntoQueueItem, firebaseUserID: 'mock-user-id', openId: 'corosOpenId',
                    FITFileURI: 'https://oss.coros.com/synthetic.fit', queueRevision: 'review-revision' };

                let live = { ...item } as Record<string, unknown>;

                if (service === ServiceNames.COROSAPI) {
                    mockRef.parent.id = 'COROSAPIWorkoutQueue';
                    mockRef.get.mockImplementation(async () => ({ exists: true, data: () => ({ ...live }) }));
                    mockRef.update.mockImplementation(async update => { live = { ...live, ...update }; });
                    mockDownloadCOROSFITFile.mockResolvedValueOnce(bytes);
                    vi.mocked(getTokenData).mockResolvedValue({ accessToken: 'synthetic', openId: 'corosOpenId' } as Awaited<ReturnType<typeof getTokenData>>);
                } else {
                    vi.mocked(getBinaryResponse).mockResolvedValueOnce(createBinaryResponse(bytes));
                }

                const error = new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY);
                vi.mocked(utils.setEvent).mockRejectedValueOnce(error);

                const transition = vi.spyOn(queueUtils, 'moveToDeadLetterQueue').mockImplementationOnce(async (_item, _error, _writer, _context, review, matches) => {
                    expect(matches?.(live)).toBe(true);
                    expect(matches?.({ ...live, workoutID: 'replacement-workout' })).toBe(false);

                    if (service === ServiceNames.COROSAPI) {
                        expect(matches?.({ ...live, processingOwner: 'different-worker' })).toBe(false);
                        expect(() => matches?.({ ...live, FITFileURI: 'https://example.invalid/replacement' }))
                            .toThrow('COROS queue payload changed during identity review.');
                    }

                    expect(review?.uid).toBe('mock-user-id');

                    return QueueResult.MovedToDLQ;
                });

                try {
                    await expect(parseWorkoutQueueItemForServiceName(service, item)).resolves.toBe(QueueResult.MovedToDLQ);
                    const expectedOptions = { identityConflictSource: { bytes, format: 'fit' } };

                    if (service === ServiceNames.SuuntoApp) Object.assign(expectedOptions, { authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) });
                    expect(vi.mocked(utils.setEvent).mock.calls[0][8]).toEqual(expectedOptions);
                    expect(transition).toHaveBeenCalledExactlyOnceWith(item, error, undefined, error.code, expect.objectContaining({
                        fields: expect.objectContaining({ reviewReason: POSSIBLE_DUPLICATE_SUMMARY, reviewCaptureFormat: 'fit' }),
                    }), expect.any(Function));
                } finally { transition.mockRestore(); }
            });

        it('tries a usable sibling token after a legacy shared-provider identity conflict', async () => {
            const tokenFor = (id: string) => ({ id: `token-${id}`, ref: { parent: { id: 'tokens', parent: { id } } }, data: () => ({}) });
            mockCollection.get.mockResolvedValueOnce({ size: 2, docs: [tokenFor('owner-a'), tokenFor('owner-b')], empty: false });
            vi.mocked(utils.setEvent).mockImplementation(async (uid: string) => {
                if (uid === 'owner-a') throw new ActivityIdentityConflictError();

                return { eventID: 'standardized-event-id', savedOriginalFiles: [] };
            });
            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.Processed);
            expect(vi.mocked(utils.setEvent).mock.calls.map(([uid]) => uid)).toEqual(['owner-a', 'owner-b']);
            expect(mockBatch.set).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'ACTIVITY_IDENTITY_CONFLICT' }));
        });

        it('should call garmin processor for GarminAPI service', async () => {
            const garminItem: any = { id: 'garmin1' };
            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.GarminAPI, garminItem);
            expect(processGarminAPIActivityQueueItem).toHaveBeenCalled();
            expect(result).toBe('PROCESSED');
        });

        it('should process SuuntoApp item successfully', async () => {
            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.Processed);
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'mock-user-id', // Corrected from mock-doc-id based on hierarchy fix
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' }, authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) },
            );
            expect(mockFitActivityReferencesFromEvent).toHaveBeenCalledOnce();
            expect(mockRetainSuuntoGuideCompletions).toHaveBeenCalledWith(
                expect.anything(),
                'mock-user-id',
                'standardized-event-id',
                'suuntoUser',
                expect.any(String),
                expect.any(Buffer),
                'test-suunto-client-id',
                [],
            );
            expect(vi.mocked(resolveProviderImportEventID)).toHaveBeenCalledWith({
                coordinateCrossProviderCopies: true,
                userID: 'mock-user-id',
                startDate: new Date('2026-01-14T10:00:00.000Z'),
                serviceName: ServiceNames.SuuntoApp,
                providerEventID: 'sw1',
                providerEventIDField: 'serviceWorkoutID',
                providerAccountID: suuntoQueueItem.userName,
            }, expect.any(Function));
        });

        it('processes a shared-account Suunto queue item only for its bound Firebase owner', async () => {
            const firstToken = {
                id: 'first-token',
                ref: {
                    parent: {
                        id: 'tokens',
                        parent: { id: 'shared-owner-1' },
                    },
                },
                data: vi.fn(() => ({})),
            };

            const secondToken = {
                id: 'second-token',
                ref: {
                    parent: {
                        id: 'tokens',
                        parent: { id: 'shared-owner-2' },
                    },
                },
                data: vi.fn(() => ({})),
            };

            mockCollection.get.mockResolvedValueOnce({
                size: 2,
                docs: [firstToken, secondToken],
                empty: false,
            });
            suuntoQueueItem.firebaseUserID = 'shared-owner-2';

            const result = await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                suuntoQueueItem,
            );

            expect(result).toBe(QueueResult.Processed);
            expect(getTokenData).toHaveBeenCalledTimes(1);
            expect(getTokenData).toHaveBeenCalledWith(secondToken, ServiceNames.SuuntoApp);
            const admin = await import('firebase-admin');
            expect(admin.firestore().collection).toHaveBeenCalledWith('suuntoAppAccessTokens');
            expect(mockCollection.doc).toHaveBeenCalledWith('shared-owner-2');
            expect(mockDocRef.collection).toHaveBeenCalledWith('tokens');
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'shared-owner-2',
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' }, authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) },
            );
        });

        it('keeps cached Suunto token queries isolated per Firebase owner', async () => {
            const tokenFor = (firebaseUserID: string) => ({
                id: `token-${firebaseUserID}`,
                ref: {
                    parent: {
                        id: 'tokens',
                        parent: { id: firebaseUserID },
                    },
                },
                data: vi.fn(() => ({})),
            });

            const firstToken = tokenFor('shared-owner-1');
            const secondToken = tokenFor('shared-owner-2');
            mockCollection.get.mockReset();
            mockCollection.get
                .mockResolvedValueOnce({ size: 1, docs: [firstToken], empty: false })
                .mockResolvedValueOnce({ size: 1, docs: [secondToken], empty: false });
            const tokenCache = new Map();

            await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                { ...suuntoQueueItem, id: 'owner-1-item', firebaseUserID: 'shared-owner-1' },
                undefined,
                tokenCache,
            );
            await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                { ...suuntoQueueItem, id: 'owner-2-item', firebaseUserID: 'shared-owner-2' },
                undefined,
                tokenCache,
            );

            expect(mockCollection.get).toHaveBeenCalledTimes(2);
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'shared-owner-1',
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' }, authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) },
            );
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'shared-owner-2',
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' }, authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) },
            );
        });

        it('should mark processed as skipped without retrying or writing user data when token owner is being deleted before token refresh', async () => {
            mockShouldSkipQueueWorkForDeletedUser.mockResolvedValueOnce(true);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(getTokenData).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting,
                skippedContext: 'USER_DELETION_GUARD',
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
            expect(mockBatch.delete).not.toHaveBeenCalledWith(mockRef);
        });

        it('should mark processed as skipped without retrying when token refresh reports account deletion', async () => {
            vi.mocked(getTokenData).mockRejectedValueOnce(new TokenRefreshSkippedForDeletedUserError());

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting,
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('should defer initial token-refresh contention without consuming the provider retry budget', async () => {
            vi.mocked(getTokenData).mockRejectedValueOnce(new TokenRefreshInProgressError(
                ServiceNames.SuuntoApp,
                'token-1',
            ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.TokenRefreshDeferred);
            expect(mockDeferWorkoutQueueItemForTokenRefreshContention).toHaveBeenCalledWith(expect.objectContaining({
                serviceName: ServiceNames.SuuntoApp,
                queueItem: suuntoQueueItem,
                userID: 'mock-user-id',
            }));
            expect(getBinaryResponse).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                retryCount: expect.any(Number),
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('should mark processed as skipped without retrying when account deletion starts before event write', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(getTokenData).toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting,
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('should mark processed as skipped when setEvent detects account deletion mid-write', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(false);
            vi.mocked(utils.setEvent).mockRejectedValueOnce(
                new utils.EventWriteSkippedForDeletedUserError('mock-user-id', 'event_writer:users/mock-user-id/events/standardized-event-id'),
            );

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting,
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('should retry when the deletion guard read fails before activity sync enqueue', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(false)
                .mockRejectedValueOnce(new Error('deletion guard unavailable'));
            vi.mocked(utils.setEvent).mockResolvedValueOnce({
                eventID: 'standardized-event-id',
                savedOriginalFiles: [],
            });

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 1,
                dispatchedToCloudTask: null,
            }));
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
            }));
        });

        it('should move to DLQ if no token found', async () => {
            const admin = await import('firebase-admin');
            vi.spyOn(admin.firestore().collectionGroup('tokens'), 'get').mockResolvedValueOnce({
                size: 0,
                docs: [],
                empty: true
            } as any);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.delete).toHaveBeenCalledWith(mockRef);
        });

        describe('owned Suunto imports after completed disconnect', () => {
            const disconnectedMeta = {
                connectionStateGeneration: 'cleared-generation',
                connectionAccountsRevisionKey: 'empty-accounts-revision',
                connectionAccounts: [],
            };

            const committedLogs = () => vi.mocked(logger.info).mock.calls.filter(([message, data]) =>
                message === '[ActivityImport]' && data?.event === 'committed');

            beforeEach(() => {
                suuntoQueueItem.firebaseUserID = 'mock-user-id';
                mockGetServiceConnectionMeta.mockResolvedValue(disconnectedMeta);
                mockCollection.get.mockResolvedValue({ size: 0, docs: [], empty: true });
                mockRef.get.mockResolvedValue({ exists: true, data: () => ({ ...suuntoQueueItem }) });
            });

            it.each([false, true])('commits an INFO skip without provider work or DLQ (cached: %s)', async cached => {
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem,
                    undefined, cached ? new Map() : undefined)).resolves.toBe(QueueResult.Processed);
                expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                    processed: true, resultStatus: 'skipped', skippedReason: 'service_disconnected',
                }));
                expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith('mock-user-id', ServiceNames.SuuntoApp);
                expect(logger.info).toHaveBeenCalledWith('[SuuntoWorkoutQueue] Import skipped after completed disconnect.', {
                    queueItemId: suuntoQueueItem.id, reason: 'service_disconnected',
                });
                expect(logger.warn).not.toHaveBeenCalled();
                expect(mockBatch.set).not.toHaveBeenCalled();
                expect(mockBatch.delete).not.toHaveBeenCalled();
                expect(getTokenData).not.toHaveBeenCalled();
                expect(getBinaryResponse).not.toHaveBeenCalled();
                expect(utils.setEvent).not.toHaveBeenCalled();
                expect(committedLogs()).toEqual([[expect.any(String), expect.objectContaining({
                    provider: 'suunto', outcome: 'skipped',
                })]]);
            });

            it.each([null, {}, { ...disconnectedMeta, connectionState: 'connected' },
                { ...disconnectedMeta, connectionState: 'reconnect_required' },
                { ...disconnectedMeta, connectionState: 'disconnect_pending' },
                { ...disconnectedMeta, connectionAccounts: [{ providerUserId: 'another-account' }] },
            ])('retains missing-token failure when disconnect is not confirmed: %j', async meta => {
                mockGetServiceConnectionMeta.mockResolvedValue(meta);
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.MovedToDLQ);
                expect(mockRef.update).not.toHaveBeenCalled();
                expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ context: 'NO_TOKEN_FOUND' }));
            });

            it('does not classify a legacy unowned job as disconnected', async () => {
                suuntoQueueItem.firebaseUserID = undefined;
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.MovedToDLQ);
                expect(mockGetServiceConnectionMeta).not.toHaveBeenCalled();
            });

            it('does not borrow another retained account or hide a missing exact credential', async () => {
                mockCollection.get.mockResolvedValueOnce({ size: 0, docs: [], empty: true })
                    .mockResolvedValueOnce({ size: 1, docs: [{}], empty: false });
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.MovedToDLQ);
                expect(mockRef.update).not.toHaveBeenCalled();
                expect(getTokenData).not.toHaveBeenCalled();
            });

            it.each(['processed', 'owner', 'account', 'workout', 'date', 'revision', 'removed'])('does not overwrite a changed %s row', async state => {
                const changes = {
                    processed: { processed: true }, owner: { firebaseUserID: 'another-owner' },
                    account: { userName: 'another-account' }, workout: { workoutID: 'another-workout' },
                    date: { dateCreated: 1 }, revision: { queueRevision: 'replacement-revision' }, removed: {},
                };

                mockRef.get.mockResolvedValue({ exists: state !== 'removed', data: () => ({ ...suuntoQueueItem, ...changes[state as keyof typeof changes] }) });
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.Processed);
                expect(mockRef.update).not.toHaveBeenCalled();
                expect(mockBatch.set).not.toHaveBeenCalled();
                expect(logger.info).not.toHaveBeenCalledWith('[SuuntoWorkoutQueue] Import skipped after completed disconnect.', expect.anything());
                expect(committedLogs()).toEqual([]);
            });

            it('does not write or count a skip after account deletion wins', async () => {
                mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({ shouldSkip: true });
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).resolves.toBe(QueueResult.Processed);
                expect(mockRef.update).not.toHaveBeenCalled();
                expect(committedLogs()).toEqual([]);
            });

            it.each(['metadata', 'credentials', 'completion'])('leaves %s failures retryable without a false completion', async stage => {
                const error = new Error('temporary Firestore failure');

                if (stage === 'metadata') mockGetServiceConnectionMeta.mockRejectedValueOnce(error);
                else if (stage === 'credentials') mockCollection.get.mockResolvedValueOnce({ size: 0, docs: [], empty: true }).mockRejectedValueOnce(error);
                else mockRunTransaction.mockRejectedValueOnce(error);
                await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem)).rejects.toBe(error);
                expect(mockRef.update).not.toHaveBeenCalled();
                expect(mockBatch.set).not.toHaveBeenCalled();
                expect(committedLogs()).toEqual([]);
            });
        });

        it('service-scopes Suunto token lookups before processing', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens') as any;
            tokenCollection.where.mockClear();
            tokenCollection.get.mockResolvedValueOnce({
                size: 0,
                docs: [],
                empty: true,
            });

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(tokenCollection.where).toHaveBeenCalledWith('userName', '==', 'suuntoUser');
            expect(tokenCollection.where).toHaveBeenCalledWith('serviceName', '==', ServiceNames.SuuntoApp);
        });

        it('service-scopes COROS token lookups when using the token cache', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens') as any;
            tokenCollection.where.mockClear();
            tokenCollection.get.mockResolvedValueOnce({
                size: 0,
                docs: [],
                empty: true,
            });

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'test-coros-item',
                ref: {
                    parent: { id: 'COROSAPIWorkoutQueue' },
                    update: vi.fn(),
                    delete: vi.fn(),
                    id: 'test-coros-item',
                } as any,
                openId: 'corosOpenId',
                workoutID: 'cw1',
                FITFileURI: 'https://coros.com/fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem, undefined, new Map());

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(tokenCollection.where).toHaveBeenCalledWith('openId', '==', 'corosOpenId');
            expect(tokenCollection.where).toHaveBeenCalledWith('serviceName', '==', ServiceNames.COROSAPI);
        });

        it('should move to DLQ immediately when token refresh returns terminal invalid_grant', async () => {
            vi.mocked(getTokenData).mockRejectedValueOnce(new TerminalServiceAuthError(
                ServiceNames.SuuntoApp,
                'mock-user-id',
                'suuntoUser',
                400,
                'invalid_grant',
                'User no longer active/connected with the partner',
                new Error('400 invalid_grant'),
            ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'INVALID_GRANT',
                originalCollection: 'suuntoAppWorkoutQueue',
            }));
            expect(mockBatch.delete).toHaveBeenCalledWith(mockRef);
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                retryCount: expect.any(Number),
            }));
        });

        it('should defer without consuming retries when token use is blocked by pending disconnect', async () => {
            const pendingDisconnectError = new Error('service disconnect is pending');
            pendingDisconnectError.name = 'TokenUseSkippedForPendingDisconnectError';
            vi.mocked(getTokenData).mockRejectedValueOnce(pendingDisconnectError);
            mockRef.get.mockResolvedValue({
                exists: true,
                data: () => ({ ...suuntoQueueItem, ref: undefined }),
            });
            mockDocRef.get.mockResolvedValue({
                exists: true,
                data: () => ({
                    disconnectState: 'disconnect_pending',
                    disconnectGeneration: 'suunto-pending-generation',
                }),
            });

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Deferred);
            expect(getBinaryResponse).not.toHaveBeenCalled();
            expect(mockBatch.set).not.toHaveBeenCalled();
            expect(mockBatch.delete).not.toHaveBeenCalledWith(mockRef);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'deferred',
                deferredReason: 'service_disconnect_pending',
                dispatchedToCloudTask: expect.any(Number),
                serviceDisconnectPendingDeferredAt: expect.any(Number),
                serviceDisconnectPendingGeneration: 'suunto-pending-generation',
            }));
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                retryCount: expect.any(Number),
            }));
        });

        it('should prefer INVALID_GRANT when multiple terminal auth failures disagree on DLQ context', async () => {
            const admin = await import('firebase-admin');
            vi.spyOn(admin.firestore().collectionGroup('tokens'), 'get').mockResolvedValueOnce({
                size: 2,
                docs: [{
                    id: 'generic-terminal-token',
                    ref: {
                        id: 'generic-terminal-token',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'generic-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }, {
                    id: 'invalid-grant-token',
                    ref: {
                        id: 'invalid-grant-token',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'invalid-grant-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }],
                empty: false,
            } as any);
            vi.mocked(getTokenData)
                .mockRejectedValueOnce(new TerminalServiceAuthError(
                    ServiceNames.SuuntoApp,
                    'generic-user-id',
                    'suuntoUser',
                    401,
                    null,
                    'Unauthorized',
                    new Error('401 unauthorized'),
                ))
                .mockRejectedValueOnce(new TerminalServiceAuthError(
                    ServiceNames.SuuntoApp,
                    'invalid-grant-user-id',
                    'suuntoUser',
                    400,
                    'invalid_grant',
                    'User no longer active/connected with the partner',
                    new Error('400 invalid_grant'),
                ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'INVALID_GRANT',
                originalCollection: 'suuntoAppWorkoutQueue',
            }));
        });

        it('should retry when a terminal auth failure is mixed with retryable token failures', async () => {
            const admin = await import('firebase-admin');
            vi.spyOn(admin.firestore().collectionGroup('tokens'), 'get').mockResolvedValueOnce({
                size: 2,
                docs: [{
                    id: 'retryable-token',
                    ref: {
                        id: 'retryable-token',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'retryable-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }, {
                    id: 'invalid-grant-token',
                    ref: {
                        id: 'invalid-grant-token',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'invalid-grant-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }],
                empty: false,
            } as any);
            vi.mocked(getTokenData)
                .mockRejectedValueOnce(Object.assign(new Error('temporary provider failure'), { statusCode: 500 }))
                .mockRejectedValueOnce(new TerminalServiceAuthError(
                    ServiceNames.SuuntoApp,
                    'invalid-grant-user-id',
                    'suuntoUser',
                    400,
                    'invalid_grant',
                    'User no longer active/connected with the partner',
                    new Error('400 invalid_grant'),
                ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(mockBatch.set).not.toHaveBeenCalled();
            expect(mockBatch.delete).not.toHaveBeenCalledWith(mockRef);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 1,
                errors: expect.arrayContaining([
                    expect.objectContaining({ error: 'temporary provider failure' }),
                ]),
            }));
        });

        it('should continue to later matching tokens when an earlier token hits terminal invalid_grant', async () => {
            const admin = await import('firebase-admin');
            vi.spyOn(admin.firestore().collectionGroup('tokens'), 'get').mockResolvedValueOnce({
                size: 2,
                docs: [{
                    id: 'stale-token-doc',
                    ref: {
                        id: 'stale-token-doc',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'stale-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }, {
                    id: 'healthy-token-doc',
                    ref: {
                        id: 'healthy-token-doc',
                        parent: {
                            id: 'tokens',
                            parent: { id: 'healthy-user-id' },
                        },
                    },
                    data: vi.fn(() => ({})),
                }],
                empty: false,
            } as any);
            vi.mocked(getTokenData)
                .mockRejectedValueOnce(new TerminalServiceAuthError(
                    ServiceNames.SuuntoApp,
                    'stale-user-id',
                    'suuntoUser',
                    400,
                    'invalid_grant',
                    'User no longer active/connected with the partner',
                    new Error('400 invalid_grant'),
                ))
                .mockResolvedValueOnce({
                    accessToken: 'healthy-token',
                    userName: 'suuntoUser',
                } as any);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.Processed);
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'healthy-user-id',
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' }, authorizeIndependentRecording: expect.any(Function), recoverIndependentRecording: expect.any(Function) },
            );
            expect(mockBatch.set).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'INVALID_GRANT',
            }));
        });

        it('should handle COROSAPI item successfully', async () => {
            const dateCreated = Date.now();

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'test-coros-item',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: 'cw1',
                FITFileURI: 'https://coros.com/fit',
                planWorkoutId: '123456789',
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockRef.get.mockResolvedValue({
                exists: true,
                data: () => ({
                    ...corosItem,
                    ref: undefined,
                }),
            });

            vi.mocked(getTokenData, { partial: true }).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId'
            });

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem);
            expect(result).toBe(QueueResult.Processed);
            expect(mockGetActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(1, 'mock-user-id', 'corosOpenId');
            expect(mockGetActiveCOROSTokenSnapshot).toHaveBeenNthCalledWith(2, 'mock-user-id', 'corosOpenId');
            expect(mockDownloadCOROSFITFile).toHaveBeenCalledWith('https://coros.com/fit');
            expect(vi.mocked(utils.setEvent)).toHaveBeenCalledWith(
                'mock-user-id',
                'standardized-event-id',
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(Buffer), format: 'fit' } },
            );
            expect(mockRetainCOROSTrainingCompletion).toHaveBeenCalledWith(
                expect.anything(),
                'mock-user-id',
                'standardized-event-id',
                'corosOpenId',
                'mock-doc-id',
                null,
                '123456789',
                'root',
                [],
            );
            expect(vi.mocked(resolveProviderImportEventID)).toHaveBeenCalledWith({
                coordinateCrossProviderCopies: true,
                userID: 'mock-user-id',
                startDate: new Date('2026-01-14T10:00:00.000Z'),
                serviceName: ServiceNames.COROSAPI,
                providerEventID: 'cw1',
                providerEventIDField: 'serviceWorkoutID',
                providerEventSecondaryID: 'root',
                providerEventSecondaryIDField: 'serviceWorkoutComponentKey',
                legacyProviderEventSecondaryIdentities: [{
                    field: 'serviceFITFileURI',
                    value: 'https://coros.com/fit',
                }],
                allowLegacySecondaryFieldPresenceMatch: true,
            });
        });

        it('does not persist an event after the COROS queue revision advances mid-task', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockRef.get = vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    queueRevision: 'revision-2',
                }),
            });

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'stale-coros-revision',
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                queueRevision: 'revision-1',
                openId: 'corosOpenId',
                workoutID: 'cw-stale',
                FITFileURI: 'https://coros.com/stale.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            vi.mocked(getTokenData, { partial: true }).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            });

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
            }));
        });

        it('keeps a revisioned COROS task retryable when its Firebase owner is missing', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens');

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'ownerless-coros-revision',
                ref: mockRef,
                queueRevision: 'revision-1',
                openId: 'corosOpenId',
                workoutID: 'cw-ownerless',
                FITFileURI: 'https://coros.com/ownerless.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: 123,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Failed);

            expect(tokenCollection.get).not.toHaveBeenCalled();
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalled();
        });

        it('runs queue cleanup when an early COROS claim finds a deleting user', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens');

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'deleting-user-coros-revision',
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                queueRevision: 'revision-1',
                openId: 'corosOpenId',
                workoutID: 'cw-deleting-user',
                FITFileURI: 'https://coros.com/deleting-user.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: 123,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
                userExists: true,
                deletionInProgress: true,
                shouldSkip: true,
            });

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(tokenCollection.get).not.toHaveBeenCalled();
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
                'COROSAPIWorkoutQueue',
                corosItem.id,
                'user_deletion_guard',
            );
            expect(mockRecursiveDelete).toHaveBeenCalledWith(mockRef);
        });

        it('keeps a duplicate COROS task retryable while another event-write lease is active', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'busy-coros-revision',
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                queueRevision: 'revision-1',
                openId: 'corosOpenId',
                workoutID: 'cw-busy',
                FITFileURI: 'https://coros.com/busy.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: 123,
            };

            mockRef.get.mockResolvedValue({
                exists: true,
                data: () => ({
                    ...corosItem,
                    ref: undefined,
                    processingOwner: 'other-worker',
                    processingRevision: 'revision:revision-1',
                    processingLeaseExpiresAt: Date.now() + 60_000,
                }),
            });
            vi.mocked(getTokenData, { partial: true }).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            });

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Failed);
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(utils.setEvent).not.toHaveBeenCalled();
        });

        it('does not run a failing COROS download or retry transition while an older revision owns the lease', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens');
            const corosItem = prepareCOROSRevisionBlockedByOlderLease('blocked-download');
            mockDownloadCOROSFITFile.mockRejectedValueOnce(new Error('download failed'));

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Failed);

            expect(tokenCollection.get).not.toHaveBeenCalled();
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalled();
            expect(mockBatch.delete).not.toHaveBeenCalledWith(mockRef);
        });

        it('does not defer a COROS revision while an older revision owns the lease', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens');
            const corosItem = prepareCOROSRevisionBlockedByOlderLease('blocked-disconnect');
            const pendingDisconnectError = new Error('service disconnect is pending');
            pendingDisconnectError.name = 'TokenUseSkippedForPendingDisconnectError';
            mockGetActiveCOROSTokenSnapshot.mockRejectedValueOnce(pendingDisconnectError);

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Failed);

            expect(tokenCollection.get).not.toHaveBeenCalled();
            expect(mockGetActiveCOROSTokenSnapshot).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalled();
        });

        it('does not complete a COROS outbound echo while an older revision owns the lease', async () => {
            const admin = await import('firebase-admin');
            const tokenCollection = admin.firestore().collectionGroup('tokens');
            const corosItem = prepareCOROSRevisionBlockedByOlderLease('blocked-echo');
            mockIsActivitySyncOutboundEcho.mockResolvedValueOnce(true);

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Failed);

            expect(tokenCollection.get).not.toHaveBeenCalled();
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(mockIsActivitySyncOutboundEcho).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalled();
        });

        it('serializes a COROS revision that advances after the claim but before setEvent begins', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            const dateCreated = Date.now();

            const firstRevision: COROSAPIWorkoutQueueItemInterface = {
                id: 'mid-flight-coros-revision',
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                queueRevision: 'revision-1',
                openId: 'corosOpenId',
                workoutID: 'cw-mid-flight',
                FITFileURI: 'https://coros.com/mid-flight.fit',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: 123,
            };

            const secondRevision: COROSAPIWorkoutQueueItemInterface = {
                ...firstRevision,
                queueRevision: 'revision-2',
                FITFileURI: 'https://coros.com/newer.fit',
                dispatchedToCloudTask: null,
            };

            let liveQueueState: Record<string, unknown> = { ...firstRevision };
            delete liveQueueState.ref;
            mockRef.get.mockImplementation(async () => ({
                exists: true,
                data: () => ({ ...liveQueueState }),
            }));
            mockRunTransaction.mockImplementation(async (runner: (transaction: {
                get: () => Promise<unknown>;
                update: (_ref: unknown, update: Record<string, unknown>) => void;
            }) => unknown) => runner({
                get: async () => ({
                    exists: true,
                    data: () => ({ ...liveQueueState }),
                }),
                update: (_ref, update) => {
                    for (const [field, value] of Object.entries(update)) {
                        if (field === 'processingOwner'
                            || field === 'processingRevision'
                            || field === 'processingLeaseExpiresAt') {
                            if (typeof value === 'object') {
                                delete liveQueueState[field];
                                continue;
                            }
                        }

                        liveQueueState[field] = value;
                    }
                },
            }));
            vi.mocked(getTokenData, { partial: true }).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            });

            vi.mocked(resolveProviderImportEventID).mockImplementationOnce(async () => {
                // History wins after R1's transactional claim and preserves its
                // lease while installing R2 as the durable queue payload.
                liveQueueState = {
                    ...secondRevision,
                    processingOwner: liveQueueState.processingOwner,
                    processingRevision: liveQueueState.processingRevision,
                    processingLeaseExpiresAt: liveQueueState.processingLeaseExpiresAt,
                };
                delete liveQueueState.ref;

                return 'standardized-event-id';
            });
            let competingClaimResult: string | undefined;
            vi.mocked(utils.setEvent).mockImplementationOnce(async () => {
                expect(liveQueueState.queueRevision).toBe('revision-2');
                expect(liveQueueState.processingRevision).toBe('revision:revision-1');
                competingClaimResult = await claimCOROSEventWriteRevision(
                    secondRevision,
                    'mock-user-id',
                    'worker-r2',
                );

                return undefined as any;
            });

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, firstRevision))
                .resolves.toBe(QueueResult.Processed);

            expect(competingClaimResult).toBe('busy');
            expect(utils.setEvent).toHaveBeenCalledTimes(1);
            expect(liveQueueState).toEqual(expect.objectContaining({
                queueRevision: 'revision-2',
                processed: false,
                dispatchedToCloudTask: null,
            }));
            expect(liveQueueState).not.toHaveProperty('processingOwner');
            expect(liveQueueState).not.toHaveProperty('processingRevision');
            expect(liveQueueState).not.toHaveProperty('processingLeaseExpiresAt');
        });

        it('recovers and deletion-guards a missing COROS FIT URL before import', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            const dateCreated = Date.now();
            mockRef.get = vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    dateCreated,
                    openId: 'corosOpenId',
                    workoutID: '418173315956375553',
                    componentKey: 'root',
                }),
            });

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'missing-fit-url',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                mode: 8,
                subMode: 1,
                detailMode: 8,
                detailSubMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: null,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(mockRecoverCOROSFITFileURL).toHaveBeenCalledWith(
                expect.objectContaining({ accessToken: 'fresh-token' }),
                expect.objectContaining({ id: 'missing-fit-url', componentKey: 'root' }),
            );
            expect(mockRef.update).toHaveBeenCalledWith({
                FITFileURI: 'https://oss.coros.com/fit/recovered.fit',
            });
            expect(mockDownloadCOROSFITFile).toHaveBeenCalledWith('https://oss.coros.com/fit/recovered.fit');
            expect(vi.mocked(resolveProviderImportEventID)).toHaveBeenCalledWith(expect.objectContaining({
                providerEventSecondaryID: 'root',
                providerEventSecondaryIDField: 'serviceWorkoutComponentKey',
                legacyProviderEventSecondaryIdentities: [{
                    field: 'serviceFITFileURI',
                    value: 'https://oss.coros.com/fit/recovered.fit',
                }],
                allowLegacySecondaryFieldPresenceMatch: true,
            }));
            expect(mockGetUserDeletionGuardStateInTransaction).toHaveBeenCalled();
        });

        it('recovers an expired signed COROS URL without refreshing OAuth', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            const dateCreated = Date.now();
            mockRef.get = vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    dateCreated,
                    openId: 'corosOpenId',
                    workoutID: '418173315956375553',
                    componentKey: 'root',
                }),
            });
            mockDownloadCOROSFITFile
                .mockRejectedValueOnce(Object.assign(new Error('expired signed URL'), { statusCode: 403 }))
                .mockResolvedValueOnce(Buffer.from('test-fit-data'));

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'expired-fit-url',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                FITFileURI: 'https://oss.coros.com/fit/expired.fit',
                mode: 8,
                subMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: null,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(mockDownloadCOROSFITFile).toHaveBeenNthCalledWith(1, 'https://oss.coros.com/fit/expired.fit');
            expect(mockDownloadCOROSFITFile).toHaveBeenNthCalledWith(2, 'https://oss.coros.com/fit/recovered.fit');
            expect(getTokenData).toHaveBeenCalledTimes(1);
        });

        it('refreshes OAuth once only when the COROS detail endpoint rejects authorization', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            const dateCreated = Date.now();
            mockRef.get = vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    dateCreated,
                    openId: 'corosOpenId',
                    workoutID: '418173315956375553',
                    componentKey: 'root',
                }),
            });
            mockRecoverCOROSFITFileURL
                .mockRejectedValueOnce(new COROSFITDetailAuthError('5006'))
                .mockResolvedValueOnce('https://oss.coros.com/fit/after-refresh.fit');

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'detail-auth-fit-url',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                mode: 8,
                subMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: null,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(getTokenData).toHaveBeenCalledTimes(2);
            expect(getTokenData).toHaveBeenLastCalledWith(expect.anything(), ServiceNames.COROSAPI, true);
            expect(mockRecoverCOROSFITFileURL).toHaveBeenCalledTimes(2);
            expect(mockDownloadCOROSFITFile).toHaveBeenCalledWith('https://oss.coros.com/fit/after-refresh.fit');
        });

        it('defers COROS detail recovery when another worker owns the forced token refresh', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            const dateCreated = Date.now();
            mockRef.get.mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    firebaseUserID: 'mock-user-id',
                    dateCreated,
                    openId: 'corosOpenId',
                    workoutID: '418173315956375553',
                    componentKey: 'root',
                    dispatchedToCloudTask: 123,
                }),
            });
            mockRecoverCOROSFITFileURL.mockRejectedValueOnce(new COROSFITDetailAuthError('5006'));
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'stale-token', openId: 'corosOpenId' })
                .mockRejectedValueOnce(new TokenRefreshInProgressError(ServiceNames.COROSAPI, 'token-1'));

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'detail-auth-contention',
                ref: mockRef,
                firebaseUserID: 'mock-user-id',
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                mode: 8,
                subMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated,
                dispatchedToCloudTask: 123,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.TokenRefreshDeferred);

            expect(getTokenData).toHaveBeenCalledTimes(2);
            expect(mockDeferWorkoutQueueItemForTokenRefreshContention).toHaveBeenCalledWith(expect.objectContaining({
                serviceName: ServiceNames.COROSAPI,
                queueItem: corosItem,
                userID: 'mock-user-id',
            }));
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
        });

        it('moves permanently invalid COROS detail responses to the DLQ', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockRecoverCOROSFITFileURL.mockRejectedValueOnce(
                new PermanentCOROSFITDetailError('workout_id_mismatch'),
            );

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'invalid-fit-detail',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                mode: 8,
                subMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.MovedToDLQ);

            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'COROS_FIT_DETAIL_REJECTED',
            }));
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
        });

        it('does not process a recovered URL when the guarded queue identity is stale', async () => {
            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockRef.get = vi.fn().mockResolvedValue({
                exists: true,
                data: () => ({
                    processed: false,
                    openId: 'corosOpenId',
                    workoutID: '418173315956375553',
                    componentKey: 'component:1:9:1',
                }),
            });

            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'stale-fit-detail',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: '418173315956375553',
                mode: 8,
                subMode: 1,
                componentKey: 'root',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.RetryIncremented);

            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).not.toHaveBeenCalledWith({
                FITFileURI: 'https://oss.coros.com/fit/recovered.fit',
            });
        });

        it('should acknowledge an inbound COROS item from an inactive legacy account without writing an event', async () => {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'inactive-coros-item',
                ref: mockRef,
                openId: 'legacyCorosOpenId',
                workoutID: 'cw-old',
                FITFileURI: 'https://coros.com/old.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockGetActiveCOROSTokenSnapshot.mockRejectedValueOnce(Object.assign(
                new Error('The COROS account is no longer active.'),
                { code: 'unauthenticated' },
            ));

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(getTokenData).not.toHaveBeenCalled();
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(getBinaryResponse).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: 'inactive_provider_account',
                skippedContext: 'INACTIVE_PROVIDER_ACCOUNT',
            }));
        });

        it('acknowledges a COROS item when the connected account changes after token refresh', async () => {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'switched-coros-item',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: 'cw-switched',
                FITFileURI: 'https://coros.com/switched.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockGetActiveCOROSTokenSnapshot
                .mockResolvedValueOnce({ id: 'corosOpenId' })
                .mockRejectedValueOnce(Object.assign(
                    new Error('The COROS account changed.'),
                    { code: 'unauthenticated' },
                ));
            vi.mocked(getTokenData).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            } as unknown as Awaited<ReturnType<typeof getTokenData>>);

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(getTokenData).toHaveBeenCalledTimes(1);
            expect(mockDownloadCOROSFITFile).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: 'inactive_provider_account',
                skippedContext: 'INACTIVE_PROVIDER_ACCOUNT',
            }));
        });

        it('does not persist a COROS activity when the account changes during FIT download', async () => {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'download-race-coros-item',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: 'cw-download-race',
                FITFileURI: 'https://coros.com/download-race.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockGetActiveCOROSTokenSnapshot
                .mockResolvedValueOnce({ id: 'corosOpenId' })
                .mockResolvedValueOnce({ id: 'corosOpenId' })
                .mockRejectedValueOnce(Object.assign(
                    new Error('The COROS account changed during download.'),
                    { code: 'unauthenticated' },
                ));
            vi.mocked(getTokenData).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            } as unknown as Awaited<ReturnType<typeof getTokenData>>);

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(mockDownloadCOROSFITFile).toHaveBeenCalledTimes(1);
            expect(mockGetActiveCOROSTokenSnapshot).toHaveBeenCalledTimes(3);
            expect(mockIsActivitySyncOutboundEcho).not.toHaveBeenCalled();
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: 'inactive_provider_account',
            }));
        });

        it('moves a permanently rejected COROS FIT download directly to the DLQ', async () => {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'invalid-coros-fit-item',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: 'cw-invalid',
                FITFileURI: 'https://coros.com/not-fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockDownloadCOROSFITFile.mockRejectedValueOnce(
                new PermanentCOROSFITDownloadError('COROS file is not a valid FIT payload.'),
            );

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.MovedToDLQ);

            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'COROS_FIT_DOWNLOAD_REJECTED',
            }));
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
        });

        it('should suppress a COROS upload echo before writing a duplicate event', async () => {
            const corosItem: COROSAPIWorkoutQueueItemInterface = {
                id: 'test-coros-echo',
                ref: mockRef,
                openId: 'corosOpenId',
                workoutID: 'cw-echo',
                FITFileURI: 'https://coros.com/echo.fit',
                retryCount: 0,
                processed: false,
                dateCreated: Date.now(),
                dispatchedToCloudTask: null,
            };

            mockRef.parent.id = 'COROSAPIWorkoutQueue';
            mockIsActivitySyncOutboundEcho.mockResolvedValueOnce(true);
            vi.mocked(getTokenData).mockResolvedValue({
                accessToken: 'fresh-token',
                openId: 'corosOpenId',
            } as unknown as Awaited<ReturnType<typeof getTokenData>>);

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.COROSAPI, corosItem))
                .resolves.toBe(QueueResult.Processed);

            expect(mockIsActivitySyncOutboundEcho).toHaveBeenCalledWith({
                userID: 'mock-user-id',
                sourceServiceName: ServiceNames.COROSAPI,
                fileBuffer: expect.any(Buffer),
            });
            expect(vi.mocked(utils.setEvent)).not.toHaveBeenCalled();
            expect(vi.mocked(resolveProviderImportEventID)).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                processed: true,
                resultStatus: 'skipped',
                skippedReason: 'outbound_provider_echo',
            }));
        });

        it.each([401, 403])('recovers a Suunto download HTTP %s with one token refresh and retry', async statusCode => {
            vi.mocked(getBinaryResponse)
                .mockRejectedValueOnce({ statusCode })
                .mockResolvedValueOnce(createBinaryResponse(createSyntheticFitPayload()));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(getBinaryResponse).toHaveBeenCalledTimes(2);
            expect(result).toBe(QueueResult.Processed);
            expect(getTokenData).toHaveBeenCalledTimes(2); // Initial + Force Refresh
            expect(getTokenData).toHaveBeenLastCalledWith(
                vi.mocked(getTokenData).mock.calls[0][0], ServiceNames.SuuntoApp, true,
            );
        });

        it.each([false, true])('moves an oversized Suunto FIT to DLQ without parsing or retrying (after refresh: %s)', async (afterRefresh) => {
            const error = Object.assign(new ResponseBodyTooLargeError(
                SUUNTO_FIT_MAX_RESPONSE_BYTES, SUUNTO_FIT_MAX_RESPONSE_BYTES + 1,
            ), { message: 'private provider body and credential URL' });

            if (afterRefresh) vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode: 401 });
            vi.mocked(getBinaryResponse).mockRejectedValueOnce(error);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(getBinaryResponse).toHaveBeenCalledTimes(afterRefresh ? 2 : 1);
            expect(EventImporterFIT.getFromArrayBuffer).not.toHaveBeenCalled();
            expect(utils.setEvent).not.toHaveBeenCalled();
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'SUUNTO_ACTIVITY_FILE_TOO_LARGE',
                error: 'Suunto FIT response exceeded the 128 MiB download limit.',
            }));
            expect(JSON.stringify(mockBatch.set.mock.calls)).not.toContain('private provider body');
            expect(mockBatch.delete).toHaveBeenCalledWith(mockRef);
        });

        it.each([401, 403])('defers a Suunto HTTP %s retry when another worker owns token refresh', async statusCode => {
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({
                    accessToken: 'stale-token',
                    userName: 'suuntoUser',
                })
                .mockRejectedValueOnce(new TokenRefreshInProgressError(ServiceNames.SuuntoApp, 'token-1'));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.TokenRefreshDeferred);
            expect(getTokenData).toHaveBeenCalledTimes(2);
            expect(mockDeferWorkoutQueueItemForTokenRefreshContention).toHaveBeenCalledWith(expect.objectContaining({
                serviceName: ServiceNames.SuuntoApp,
                queueItem: suuntoQueueItem,
                userID: 'mock-user-id',
            }));
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({
                retryCount: expect.any(Number),
            }));
        });

        it.each([401, 403])('retains terminal invalid_grant handling after download HTTP %s', async statusCode => {
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({
                    accessToken: 'stale-token',
                    userName: 'suuntoUser',
                })
                .mockRejectedValueOnce(new TerminalServiceAuthError(
                    ServiceNames.SuuntoApp,
                    'mock-user-id',
                    'suuntoUser',
                    400,
                    'invalid_grant',
                    'User no longer active/connected with the partner',
                    new Error('400 invalid_grant'),
                ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(getTokenData).toHaveBeenCalledTimes(2);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'INVALID_GRANT',
                originalCollection: 'suuntoAppWorkoutQueue',
            }));
            expect(mockBatch.delete).toHaveBeenCalledWith(mockRef);
        });

        it.each([401, 403])('records refreshed Suunto 403 after HTTP %s as access denied without fabricated retries', async statusCode => {
            vi.mocked(getBinaryResponse)
                .mockRejectedValueOnce({ statusCode })
                .mockRejectedValueOnce(Object.assign(new Error('private-provider-response'), { statusCode: 403 }));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'SUUNTO_WORKOUT_ACCESS_DENIED',
                retryCount: 0,
                error: 'Suunto workout access denied after token refresh (HTTP 403).',
            }));
            expect(getTokenData).toHaveBeenCalledTimes(2);
            expect(getBinaryResponse).toHaveBeenCalledTimes(2);
            expect(utils.setEvent).not.toHaveBeenCalled();
            expect(JSON.stringify(mockBatch.set.mock.calls)).not.toContain('private-provider-response');
        });

        it('does not download with a different account returned during 403 recovery', async () => {
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-account-token', userName: 'suuntoUser' })
                .mockResolvedValueOnce({ accessToken: 'new-account-token', userName: 'different-account' });

            await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(getBinaryResponse).toHaveBeenCalledTimes(1);
            expect(utils.setEvent).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({ resultStatus: 'skipped' }));
        });

        it('skips the refreshed download if account deletion starts during 403 recovery', async () => {
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'suuntoUser' })
                .mockRejectedValueOnce(new TokenRefreshSkippedForDeletedUserError());

            await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(getBinaryResponse).toHaveBeenCalledTimes(1);
            expect(utils.setEvent).not.toHaveBeenCalled();
            expect(mockBatch.set).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                skippedReason: QUEUE_SKIPPED_REASONS.UserDeletedOrDeleting,
            }));
        });

        it('defers instead of downloading if disconnect starts during 403 recovery', async () => {
            const error = Object.assign(new Error('disconnect pending'), { name: 'TokenUseSkippedForPendingDisconnectError' });
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'suuntoUser' })
                .mockRejectedValueOnce(error);
            mockRef.get.mockResolvedValue({ exists: true, data: () => ({ ...suuntoQueueItem, ref: undefined }) });
            mockDocRef.get.mockResolvedValue({ exists: true, data: () => ({
                disconnectState: 'disconnect_pending', disconnectGeneration: 'pending-generation',
            }) });

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem))
                .resolves.toBe(QueueResult.Deferred);

            expect(getBinaryResponse).toHaveBeenCalledTimes(1);
            expect(utils.setEvent).not.toHaveBeenCalled();
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it.each([403, 503])('keeps a refresh HTTP %s failure retryable without claiming workout access denied', async refreshStatusCode => {
            vi.mocked(getBinaryResponse).mockRejectedValueOnce({ statusCode: 403 });
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'old-token', userName: 'suuntoUser' })
                .mockRejectedValueOnce(Object.assign(new Error('refresh unavailable'), { statusCode: refreshStatusCode }));

            await expect(parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem))
                .resolves.toBe(QueueResult.RetryIncremented);

            expect(getBinaryResponse).toHaveBeenCalledTimes(1);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1 }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('should handle 500 Internal Server Error by retrying instead of immediate DLQ', async () => {
            vi.mocked(getBinaryResponse).mockRejectedValue({ statusCode: 500 });

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 1,
            }));
            expect(mockBatch.set).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'MAX_RETRY_REACHED'
            }));
        });

        it('retries a successful Suunto response that is not a complete FIT without parsing or retaining its body', async () => {
            const providerBody = Buffer.from('{"privateProviderMessage":"FIT is still preparing"}', 'utf8');
            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(
                providerBody,
                'application/json; charset=utf-8',
            ));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(EventImporterFIT.getFromArrayBuffer).not.toHaveBeenCalled();
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 1,
                errors: expect.arrayContaining([expect.objectContaining({
                    error: expect.stringContaining(`${providerBody.length} bytes`),
                })]),
            }));
            const persistedUpdate = mockRef.update.mock.calls[0][0];
            expect(JSON.stringify(persistedUpdate)).not.toContain('privateProviderMessage');
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('retains a Suunto-specific DLQ context when incomplete FIT responses exhaust retries', async () => {
            suuntoQueueItem.retryCount = PROVIDER_MAX_RETRY_COUNT - 1;
            const providerBody = Buffer.from('temporary provider response', 'utf8');
            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(providerBody, 'text/plain'));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'SUUNTO_FIT_RESPONSE_RETRY_EXHAUSTED',
                error: expect.stringContaining(`${providerBody.length} bytes`),
            }));
            expect(JSON.stringify(mockBatch.set.mock.calls[0][1])).not.toContain('temporary provider response');
        });

        it('keeps an incomplete Suunto response retryable when another matching token returned 403', async () => {
            const admin = await import('firebase-admin');
            vi.spyOn(admin.firestore().collectionGroup('tokens'), 'get').mockResolvedValueOnce({
                size: 2,
                docs: [{
                    id: 'forbidden-token',
                    ref: {
                        id: 'forbidden-token',
                        parent: { id: 'tokens', parent: { id: 'forbidden-user-id' } },
                    },
                    data: vi.fn(() => ({})),
                }, {
                    id: 'provider-ready-token',
                    ref: {
                        id: 'provider-ready-token',
                        parent: { id: 'tokens', parent: { id: 'provider-ready-user-id' } },
                    },
                    data: vi.fn(() => ({})),
                }],
                empty: false,
            } as any);
            vi.mocked(getTokenData, { partial: true })
                .mockResolvedValueOnce({ accessToken: 'forbidden', userName: 'suuntoUser' })
                .mockResolvedValueOnce({ accessToken: 'refreshed-forbidden', userName: 'suuntoUser' })
                .mockResolvedValueOnce({ accessToken: 'provider-ready', userName: 'suuntoUser' });
            vi.mocked(getBinaryResponse)
                .mockRejectedValueOnce({ statusCode: 403 })
                .mockRejectedValueOnce({ statusCode: 403 })
                .mockResolvedValueOnce(createBinaryResponse(Buffer.from('FIT is still preparing'), 'text/plain'));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1 }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('redownloads a suspiciously small valid Suunto FIT when parsing reports no session', async () => {
            const smallFit = createSyntheticFitPayload(Buffer.alloc(20));
            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(smallFit));

            const emptyEventError = Object.assign(new Error('No activities found'), {
                code: 'EVENT_EMPTY_ERROR',
            });

            vi.mocked(EventImporterFIT.getFromArrayBuffer).mockRejectedValueOnce(emptyEventError);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.RetryIncremented);
            expect(mockRef.update).toHaveBeenCalledWith(expect.objectContaining({
                retryCount: 1,
                errors: [expect.objectContaining({
                    error: expect.stringContaining('sessionless_suspiciously_small'),
                })],
            }));
            expect(mockBatch.set).not.toHaveBeenCalled();
        });

        it('keeps a full-sized structurally valid sessionless FIT terminal', async () => {
            const fullSizedFit = createSyntheticFitPayload(Buffer.alloc(600));
            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(fullSizedFit));

            const emptyEventError = Object.assign(new Error('No activities found'), {
                code: 'EVENT_EMPTY_ERROR',
            });

            vi.mocked(EventImporterFIT.getFromArrayBuffer).mockRejectedValueOnce(emptyEventError);

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);

            expect(result).toBe(QueueResult.MovedToDLQ);
            expect(mockBatch.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
                context: 'EVENT_EMPTY_ERROR',
            }));
            expect(mockRef.update).not.toHaveBeenCalledWith(expect.objectContaining({ retryCount: 1 }));
        });

        it('should unwrap multipart FIT payload before parsing', async () => {
            const fitPayload = Buffer.alloc(14 + 3 + 2); // header + data + crc
            fitPayload.writeUInt8(14, 0);
            fitPayload.writeUInt32LE(3, 4);
            fitPayload.write('.FIT', 8, 'ascii');
            fitPayload.writeUInt8(0x01, 14);
            fitPayload.writeUInt8(0x02, 15);
            fitPayload.writeUInt8(0x03, 16);

            const boundary = '------WebKitFormBoundaryQueueSpec';

            const multipart = Buffer.concat([
                Buffer.from(
                    `${boundary}\r\n` +
                    'Content-Disposition: form-data; name="file"; filename="example.fit"\r\n' +
                    'Content-Type: application/octet-stream\r\n\r\n',
                    'latin1'
                ),
                fitPayload,
                Buffer.from(`\r\n${boundary}--\r\n`, 'latin1'),
            ]);

            vi.mocked(getBinaryResponse).mockResolvedValue(createBinaryResponse(multipart, 'multipart/form-data'));

            const result = await parseWorkoutQueueItemForServiceName(ServiceNames.SuuntoApp, suuntoQueueItem);
            expect(result).toBe(QueueResult.Processed);

            const importerCalls = vi.mocked(EventImporterFIT.getFromArrayBuffer).mock.calls;
            expect(importerCalls.length).toBeGreaterThan(0);
            const parsedPayload = importerCalls[0][0] as ArrayBuffer;
            const parsedPayloadBuffer = Buffer.from(parsedPayload);

            expect(parsedPayload).toBeInstanceOf(ArrayBuffer);
            expect(parsedPayloadBuffer.readUInt8(0)).toBe(14);
            expect(parsedPayloadBuffer.subarray(8, 12).toString('ascii')).toBe('.FIT');
        });
    });
});
