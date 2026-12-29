import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY } from '../shared/activity-identity-conflict';
import { syntheticProviderFit, syntheticProviderTcx } from '../../test-utils/provider-summary-recording';
import { ProviderImportDuplicateError } from '../shared/provider-import-duplicate';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UsageLimitExceededError } from '../utils';
import { HttpsError } from 'firebase-functions/v2/https';
import { ServiceNames } from '@sports-alliance/sports-lib';
import type * as admin from 'firebase-admin';

// Mock dependencies using vi.hoisted
const {
    mockSetEvent,
    mockGet,
    mockWhere,
    mockCollection,
    mockCollectionGroup,
    mockRequestGet,
    mockDeferQueueItemForPendingDisconnect,
    mockDeferWorkoutQueueItemForTokenRefreshContention,
    mockIncreaseRetryCountForQueueItem,
    mockMarkQueueItemSkipped,
    mockMoveToDeadLetterQueue,
    mockUpdateToProcessed,
    mockGetTokenData,
    mockUploadDebugFile,
    mockCreateParsingOptions,
    mockEnqueueActivitySyncJobsForImportedEvent,
    mockResolveFirebaseUserIDForGarminUserID,
    mockResolveProviderImportEventID,
    MockTerminalServiceAuthError,
    MockTokenRefreshSkippedForDeletedUserError,
    MockTokenRefreshInProgressError,
    mockShouldSkipQueueWorkForDeletedUser,
    mockRetainGarminFITWorkoutReferences,
    mockGetServiceConnectionMeta,
    mockUpdateQueueItemIfUserActive,
    mockRecordImportCompletion,
    mockSkipVerifiedProviderFITCopy,
} = vi.hoisted(() => {
    class MockTerminalServiceAuthError extends Error {
        readonly name = 'TerminalServiceAuthError';
        readonly dlqContext = 'INVALID_GRANT';
        readonly firebaseUserID = 'firebase-user-123';
        readonly providerUserId = 'garmin-user-id';
    }

    class MockTokenRefreshSkippedForDeletedUserError extends Error {
        readonly name = 'TokenRefreshSkippedForDeletedUserError';
    }

    class MockTokenRefreshInProgressError extends Error {
        readonly name = 'TokenRefreshInProgressError';
    }

    return {
        mockSetEvent: vi.fn(),
        mockGet: vi.fn(),
        mockWhere: vi.fn(),
        mockCollection: vi.fn(),
        mockCollectionGroup: vi.fn(),
        mockRequestGet: vi.fn(),
        mockDeferQueueItemForPendingDisconnect: vi.fn(),
        mockDeferWorkoutQueueItemForTokenRefreshContention: vi.fn(),
        mockIncreaseRetryCountForQueueItem: vi.fn(),
        mockMarkQueueItemSkipped: vi.fn(),
        mockMoveToDeadLetterQueue: vi.fn(),
        mockUpdateToProcessed: vi.fn(),
        mockGetTokenData: vi.fn(),
        mockUploadDebugFile: vi.fn(),
        mockCreateParsingOptions: vi.fn(() => ({ generateUnitStreams: false, deviceInfoMode: 'changes' })),
        mockEnqueueActivitySyncJobsForImportedEvent: vi.fn().mockResolvedValue({ queued: 1, skippedByReason: {} }),
        mockResolveFirebaseUserIDForGarminUserID: vi.fn(),
        mockResolveProviderImportEventID: vi.fn(),
        MockTerminalServiceAuthError,
        MockTokenRefreshSkippedForDeletedUserError,
        MockTokenRefreshInProgressError,
        mockShouldSkipQueueWorkForDeletedUser: vi.fn().mockResolvedValue(false),
        mockRetainGarminFITWorkoutReferences: vi.fn().mockResolvedValue(true),
        mockGetServiceConnectionMeta: vi.fn(),
        mockUpdateQueueItemIfUserActive: vi.fn(),
        mockRecordImportCompletion: vi.fn(),
        mockSkipVerifiedProviderFITCopy: vi.fn().mockResolvedValue(null),
    };
});

vi.mock('../service-connection-meta', async importOriginal => ({
    ...await importOriginal<typeof import('../service-connection-meta')>(),
    getServiceConnectionMeta: mockGetServiceConnectionMeta,
}));

vi.mock('../queue/dispatch-marker', async importOriginal => ({
    ...await importOriginal<typeof import('../queue/dispatch-marker')>(),
    updateQueueItemIfUserActive: mockUpdateQueueItemIfUserActive,
}));

vi.mock('../queue/import-monitoring', async importOriginal => ({
    ...await importOriginal<typeof import('../queue/import-monitoring')>(),
    recordImportCompletion: mockRecordImportCompletion,
}));

vi.mock('../shared/provider-fit-copy', () => ({ skipVerifiedProviderFITCopy: mockSkipVerifiedProviderFITCopy }));

vi.mock('../tokens', () => ({
    getTokenData: mockGetTokenData,
    TerminalServiceAuthError: MockTerminalServiceAuthError,
    TokenRefreshSkippedForDeletedUserError: MockTokenRefreshSkippedForDeletedUserError,
    TokenRefreshInProgressError: MockTokenRefreshInProgressError,
}));

vi.mock('../queue/token-refresh-contention', () => ({
    deferWorkoutQueueItemForTokenRefreshContention: mockDeferWorkoutQueueItemForTokenRefreshContention,
}));

vi.mock('../queue/user-deletion-skip', () => ({
    shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

// Mock @sports-alliance/sports-lib components
vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const actual: any = await importOriginal();
    return {
        ...actual,
        EventImporterFIT: {
            getFromArrayBuffer: vi.fn().mockResolvedValue({
                getID: () => 'event-id',
                name: 'test-event',
                startDate: new Date(),
                setID: function () { return this; },
                toJSON: () => ({}),
                getActivities: () => [],
                clearActivities: () => { },
                addActivities: () => { },
            }),
        },
        EventImporterGPX: {
            getFromString: vi.fn(),
        },
        EventImporterTCX: {
            getFromXML: vi.fn(),
        }
    };
});

vi.mock('../utils', async (importOriginal) => {
    const actual: any = await importOriginal();
    return {
        ...actual,
        setEvent: mockSetEvent,
    };
});

vi.mock('../request-helper', async (importOriginal) => ({
    ...await importOriginal<typeof import('../request-helper')>(),
    get: mockRequestGet,
}));

vi.mock('./auth/auth', () => ({
    GarminAPIAuth: () => ({
        authorize: vi.fn(),
        toHeader: vi.fn().mockReturnValue({}),
    })
}));

vi.mock('../debug-utils', () => ({
    uploadDebugFile: mockUploadDebugFile,
}));

vi.mock('../../../shared/parsing-options', () => ({
    createParsingOptions: mockCreateParsingOptions,
}));

vi.mock('../activity-sync/enqueue-imported-event', () => ({
    enqueueActivitySyncJobsForImportedEvent: mockEnqueueActivitySyncJobsForImportedEvent,
}));

vi.mock('../queue/provider-event-id', () => ({
    resolveProviderImportEventID: mockResolveProviderImportEventID,
}));

vi.mock('../training-plans/completion/fit-workout-evidence', () => ({
    retainGarminFITWorkoutReferences: mockRetainGarminFITWorkoutReferences,
}));

// Mock queue utilities
vi.mock('../queue-utils', () => ({
    deferQueueItemForPendingDisconnect: mockDeferQueueItemForPendingDisconnect,
    increaseRetryCountForQueueItem: mockIncreaseRetryCountForQueueItem,
    markQueueItemSkipped: mockMarkQueueItemSkipped,
    QUEUE_SKIPPED_REASONS: {
        UserDeletedOrDeleting: 'user_deleted_or_deleting',
    },
    updateToProcessed: mockUpdateToProcessed,
    moveToDeadLetterQueue: mockMoveToDeadLetterQueue,
    QueueResult: {
        Processed: 'PROCESSED',
        Skipped: 'SKIPPED',
        Deferred: 'DEFERRED',
        TokenRefreshDeferred: 'TOKEN_REFRESH_DEFERRED',
        MovedToDLQ: 'MOVED_TO_DLQ',
        RetryIncremented: 'RETRY_INCREMENTED',
        Failed: 'FAILED',
    }
}));

// Mock parent queue functions
vi.mock('../queue', () => ({
    addToQueueForGarmin: vi.fn(),
    resolveFirebaseUserIDForGarminUserID: mockResolveFirebaseUserIDForGarminUserID,
    parseQueueItems: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));

// Mock firebase-admin
vi.mock('firebase-admin', () => ({
    default: {
        firestore: () => ({
            collection: mockCollection,
            collectionGroup: mockCollectionGroup
        }),
    },
    firestore: () => ({
        collection: mockCollection,
        collectionGroup: mockCollectionGroup
    }),
}));

// Import SUT
import { processGarminAPIActivityQueueItem, insertGarminAPIActivityFileToQueue } from './queue';
import { addToQueueForGarmin } from '../queue';
import { getTokenData, TerminalServiceAuthError, TokenRefreshInProgressError, TokenRefreshSkippedForDeletedUserError } from '../tokens';
import { updateToProcessed } from '../queue-utils';
import { EventWriteSkippedForDeletedUserError } from '../utils';
import { ResponseBodyTooLargeError } from '../request-helper';
import { EventImporterGPX } from '@sports-alliance/sports-lib';
import * as logger from 'firebase-functions/logger';
import { GARMIN_ACTIVITY_MAX_RESPONSE_BYTES, GARMIN_ACTIVITY_DOWNLOAD_TIMEOUT_MS, GARMIN_ACTIVITY_WEBHOOK_MAX_FILES, GARMIN_ACTIVITY_WEBHOOK_MAX_BYTES } from './queue';

describe('Garmin Queue', () => { // Grouping for cleaner output

    // Shared Setup Helper
    const setupMocks = () => {
        // Reset call history but keep implementations if needed, OR re-implement
        vi.clearAllMocks();
        mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
        mockGetServiceConnectionMeta.mockReset().mockResolvedValue(null);
        mockUpdateQueueItemIfUserActive.mockResolvedValue('updated');
        mockSkipVerifiedProviderFITCopy.mockReset().mockResolvedValue(null);

        // Default: Mock Where returning Get
        mockWhere.mockReturnValue({ get: mockGet, limit: vi.fn().mockReturnValue({ get: mockGet }) });

        // Default: Mock Collection returning Doc -> Collection -> Limit -> Get
        const mockLimit = vi.fn().mockReturnValue({ get: mockGet });
        const mockSubCollection = vi.fn().mockReturnValue({ limit: mockLimit });
        const mockDoc = vi.fn().mockReturnValue({ collection: mockSubCollection });

        mockCollection.mockReturnValue({
            where: mockWhere,
            doc: mockDoc
        });

        // Mock chained collectionGroup query
        // const mockSnapshot = {}; 
        const mockCollectionGroupLimit = vi.fn().mockReturnValue({ get: mockGet }); // Use global mockGet
        // Need to support multiple .where() calls
        const mockWhereReturn = { limit: mockCollectionGroupLimit, where: vi.fn() };
        mockWhereReturn.where.mockReturnValue(mockWhereReturn);

        mockCollectionGroup.mockReturnValue({ where: vi.fn().mockReturnValue(mockWhereReturn) });
        mockSubCollection.mockReturnValue({ where: vi.fn().mockReturnValue(mockWhereReturn) });

        mockRequestGet.mockResolvedValue(new ArrayBuffer(8));
        mockResolveFirebaseUserIDForGarminUserID.mockResolvedValue('firebase-user-id');
        mockResolveProviderImportEventID.mockResolvedValue('event-id');

        // Force setEvent to fail
        vi.mocked(mockSetEvent).mockRejectedValue(new UsageLimitExceededError('Limit exceeded'));
    };

    describe('insertGarminAPIActivityFileToQueue', () => {
        let req: any;
        let res: any;

        beforeEach(() => {
            setupMocks();
            process.env.GARMINAPI_WEBHOOK_SECRET = 'a'.repeat(64);
            req = {
                method: 'POST',
                path: `/${'a'.repeat(64)}/API`,
                body: {
                    activityFiles: [{
                        userId: 'garmin-user-id',
                        userAccessToken: 'garmin-access-token',
                        fileType: 'FIT',
                        callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=123&token=abc',
                        startTimeInSeconds: 1000,
                        manual: false,
                    }]
                }
            };
            res = {
                status: vi.fn().mockReturnThis(),
                send: vi.fn().mockReturnThis(),
            };
        });

        it.each(['/', '/wrong/API'])('rejects forged activity ingress before payload access or account lookup: %s', async path => {
            req.path = path;
            Object.defineProperty(req, 'body', { get() { throw new Error('body accessed'); } });
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(403);
            expect(mockResolveFirebaseUserIDForGarminUserID).not.toHaveBeenCalled();
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it.each([
            'https://evil.example/file?id=123',
            'https://apis.garmin.com.evil.example/wellness-api/rest/activityFile?id=123',
            'https://apis.garmin.com/wellness-api/rest/user/id?id=123',
            'http://apis.garmin.com/wellness-api/rest/activityFile?id=123',
        ])('rejects hostile callback destinations before durable admission: %s', async callbackURL => {
            req.body.activityFiles[0].callbackURL = callbackURL;
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(200);
            expect(mockResolveFirebaseUserIDForGarminUserID).not.toHaveBeenCalled();
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it('bounds descriptor count before doing any account or queue work', async () => {
            req.body.activityFiles = Array(GARMIN_ACTIVITY_WEBHOOK_MAX_FILES + 1).fill(req.body.activityFiles[0]);
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(200);
            expect(mockResolveFirebaseUserIDForGarminUserID).not.toHaveBeenCalled();
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it('bounds payload bytes before doing any account or queue work', async () => {
            req.rawBody = Buffer.alloc(GARMIN_ACTIVITY_WEBHOOK_MAX_BYTES + 1);
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(200);
            expect(mockResolveFirebaseUserIDForGarminUserID).not.toHaveBeenCalled();
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it('retains large string summary IDs and supports OAuth2 callbacks without a user access token', async () => {
            req.body.activityFiles[0].summaryId = '9007199254740993123';
            delete req.body.activityFiles[0].userAccessToken;
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({ activityFileID: '9007199254740993123' }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('should correctly extract metadata and call addToQueueForGarmin', async () => {
            await insertGarminAPIActivityFileToQueue(req, res);

            expect(addToQueueForGarmin).toHaveBeenCalledWith({
                userID: 'garmin-user-id',
                startTimeInSeconds: 1000,
                manual: false,
                activityFileID: '123',
                activityFileType: 'FIT',
                token: 'abc',
                userAccessToken: 'garmin-access-token',
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=123&token=abc',
                firebaseUserID: 'firebase-user-id',
            });
            expect(mockResolveFirebaseUserIDForGarminUserID).toHaveBeenCalledWith('garmin-user-id');
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it.each([
            [999, true], [1000, false], [1001, false], [undefined, true], [null, true], ['1001', true],
        ])('freezes automatic-send suppression for recording start %s against the saved cutoff', async (startTimeInSeconds, suppressed) => {
            mockGetServiceConnectionMeta.mockResolvedValue({ activitySyncCutoffMs: 1000000 });
            req.body.activityFiles[0].startTimeInSeconds = startTimeInSeconds;
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(200);
            const queued = vi.mocked(addToQueueForGarmin).mock.calls[0][0];
            expect(queued.suppressAutomaticActivitySync === true).toBe(suppressed);
            expect(mockGetServiceConnectionMeta).toHaveBeenCalledExactlyOnceWith('firebase-user-id', ServiceNames.GarminAPI);
        });

        it.each([999, 1000, 1001])('uses server-owned manual restoration permission only within its dates (%s)', async startTimeInSeconds => {
            const permission = { id: '00000000-0000-4000-8000-000000000001', startMs: 1000000, endMs: 1000000,
                providerUserId: 'garmin-user-id', connectionGeneration: 'connection', credentialGeneration: 'credential' };

            mockGetServiceConnectionMeta.mockResolvedValue({ providerUserId: 'garmin-user-id', connectionState: 'connected',
                connectionStateGeneration: 'connection', activityHistoryRestoration: permission });
            req.body.activityFiles[0].startTimeInSeconds = startTimeInSeconds;
            req.body.activityFiles[0].historyRestoration = permission; // A provider payload cannot grant this permission.
            await insertGarminAPIActivityFileToQueue(req, res);
            const queued = vi.mocked(addToQueueForGarmin).mock.calls[0][0];

            if (startTimeInSeconds === 1000) expect(queued.historyRestoration).toEqual(permission);
            else expect(queued).not.toHaveProperty('historyRestoration');
            expect(mockGetServiceConnectionMeta).toHaveBeenCalledOnce();
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('keeps a cutoff lookup failure retryable instead of accepting an unclassified callback', async () => {
            mockGetServiceConnectionMeta.mockRejectedValueOnce(new Error('Firestore unavailable'));
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(500);
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it('should handle missing token in callbackURL and use "No token" default', async () => {
            req.body.activityFiles[0].callbackURL = 'https://apis.garmin.com/wellness-api/rest/activityFile?id=123'; // No token
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                token: 'No token'
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('acknowledges an invalid callback without looking up an account', async () => {
            req.body.activityFiles[0].callbackURL = 'https://apis.garmin.com/wellness-api/rest/activityFile?token=abc'; // No id
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(200);
            expect(addToQueueForGarmin).not.toHaveBeenCalled();
        });

        it('should return 500 if addToQueueForGarmin fails', async () => {
            vi.mocked(addToQueueForGarmin).mockRejectedValue(new Error('Queue failure'));
            await insertGarminAPIActivityFileToQueue(req, res);
            expect(res.status).toHaveBeenCalledWith(500);
        });

        it('should return 500 if queue insertion rejects with a falsey value', async () => {
            vi.mocked(addToQueueForGarmin).mockRejectedValue(undefined);

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
        });

        it.each([
            'ProviderQueueUserNotConnectedError',
            'ProviderQueueUserDeletedOrDeletingError',
        ])('should acknowledge activity file notifications for %s', async (errorName) => {
            vi.mocked(addToQueueForGarmin).mockRejectedValue(Object.assign(new Error('not connected'), {
                name: errorName,
            }));

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('should resolve Firebase uid once for multiple files from the same Garmin user', async () => {
            req.body.activityFiles = [
                {
                    userId: 'garmin-user-id',
                    userAccessToken: 'garmin-access-token',
                    fileType: 'FIT',
                    callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=123&token=abc',
                    startTimeInSeconds: 1000,
                    manual: false,
                },
                {
                    userId: 'garmin-user-id',
                    userAccessToken: 'garmin-access-token',
                    fileType: 'FIT',
                    callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=456&token=def',
                    startTimeInSeconds: 2000,
                    manual: false,
                },
            ];

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(mockResolveFirebaseUserIDForGarminUserID).toHaveBeenCalledTimes(1);
            expect(mockResolveFirebaseUserIDForGarminUserID).toHaveBeenCalledWith('garmin-user-id');
            expect(addToQueueForGarmin).toHaveBeenCalledTimes(2);
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                activityFileID: '123',
                firebaseUserID: 'firebase-user-id',
            }));
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                activityFileID: '456',
                firebaseUserID: 'firebase-user-id',
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('should resolve Firebase uid once per distinct Garmin user', async () => {
            req.body.activityFiles = [
                {
                    userId: 'garmin-user-1',
                    userAccessToken: 'garmin-access-token-1',
                    fileType: 'FIT',
                    callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=123&token=abc',
                    startTimeInSeconds: 1000,
                    manual: false,
                },
                {
                    userId: 'garmin-user-2',
                    userAccessToken: 'garmin-access-token-2',
                    fileType: 'FIT',
                    callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=456&token=def',
                    startTimeInSeconds: 2000,
                    manual: false,
                },
                {
                    userId: 'garmin-user-1',
                    userAccessToken: 'garmin-access-token-1',
                    fileType: 'FIT',
                    callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=789&token=ghi',
                    startTimeInSeconds: 3000,
                    manual: false,
                },
            ];
            mockResolveFirebaseUserIDForGarminUserID.mockImplementation(async (garminUserID: string) => `firebase-${garminUserID}`);

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(mockResolveFirebaseUserIDForGarminUserID).toHaveBeenCalledTimes(2);
            expect(addToQueueForGarmin).toHaveBeenCalledTimes(3);
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                userID: 'garmin-user-1',
                activityFileID: '123',
                firebaseUserID: 'firebase-garmin-user-1',
            }));
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                userID: 'garmin-user-2',
                activityFileID: '456',
                firebaseUserID: 'firebase-garmin-user-2',
            }));
            expect(addToQueueForGarmin).toHaveBeenCalledWith(expect.objectContaining({
                userID: 'garmin-user-1',
                activityFileID: '789',
                firebaseUserID: 'firebase-garmin-user-1',
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('should acknowledge and skip files when Garmin user no longer resolves to a Firebase uid', async () => {
            mockResolveFirebaseUserIDForGarminUserID.mockResolvedValue(null);

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(addToQueueForGarmin).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('should return 500 when Firebase uid resolution fails', async () => {
            mockResolveFirebaseUserIDForGarminUserID.mockRejectedValue(new Error('Firestore unavailable'));

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(addToQueueForGarmin).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(500);
        });

        it('should cap concurrent Garmin queue inserts at 10', async () => {
            req.body.activityFiles = Array.from({ length: 25 }, (_, index) => ({
                userId: 'garmin-user-id',
                userAccessToken: 'garmin-access-token',
                fileType: 'FIT',
                callbackURL: `https://apis.garmin.com/wellness-api/rest/activityFile?id=${index}&token=token-${index}`,
                startTimeInSeconds: 1000 + index,
                manual: false,
            }));
            let active = 0;
            let maxActive = 0;
            vi.mocked(addToQueueForGarmin).mockImplementation(async () => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                await new Promise((resolve) => setTimeout(resolve, 5));
                active -= 1;

                return { id: 'queued-doc' } as admin.firestore.DocumentReference;
            });

            await insertGarminAPIActivityFileToQueue(req, res);

            expect(mockResolveFirebaseUserIDForGarminUserID).toHaveBeenCalledTimes(1);
            expect(addToQueueForGarmin).toHaveBeenCalledTimes(25);
            expect(mockGetServiceConnectionMeta).toHaveBeenCalledTimes(1);
            expect(maxActive).toBeLessThanOrEqual(10);
            expect(res.status).toHaveBeenCalledWith(200);
        });
    });

    describe('processGarminAPIActivityQueueItem', () => {
        let queueItem: any;
        const firebaseUserID = 'firebase-user-id';

        beforeEach(() => {
            setupMocks();
            queueItem = {
                id: 'test-item',
                userID: 'garmin-user-id',
                activityFileID: 'file-id',
                activityFileType: 'FIT',
                token: 'token',
                userAccessToken: 'garmin-access-token',
                retryCount: 0,
                manual: false,
                startTimeInSeconds: 12345,
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=file-id&token=token'
            };

            // Mock successful token retrieval with proper parent path for Firebase User ID extraction
            mockGet.mockResolvedValue({
                size: 1,
                docs: [{
                    id: 'garmin-user-id',
                    ref: {
                        parent: {
                            parent: { id: firebaseUserID }
                        }
                    },
                    data: () => ({
                        accessToken: 'token',
                        userID: 'garmin-user-id',
                        serviceName: 'GarminAPI'
                    }),
                }]
            });

            // Mock getTokenData success
            vi.mocked(getTokenData).mockResolvedValue({
                accessToken: 'fresh-token',
                userID: 'garmin-user-id',
            } as any);

            mockSetEvent.mockResolvedValue({
                eventID: 'saved-event-id',
                savedOriginalFiles: [{ path: 'users/firebase-user-id/events/saved-event-id/original.fit' }],
            });
            mockDeferQueueItemForPendingDisconnect.mockResolvedValue('DEFERRED');
            mockDeferWorkoutQueueItemForTokenRefreshContention.mockResolvedValue('TOKEN_REFRESH_DEFERRED');
            mockIncreaseRetryCountForQueueItem.mockResolvedValue('RETRY_INCREMENTED');
            mockMarkQueueItemSkipped.mockResolvedValue('PROCESSED');
            mockMoveToDeadLetterQueue.mockResolvedValue('MOVED_TO_DLQ');
            vi.mocked(updateToProcessed).mockResolvedValue('PROCESSED' as any);
        });

        it.each([
            'https://evil.example/file?id=1',
            'https://apis.garmin.com@evil.example/file?id=1',
            'https://apis.garmin.com/wellness-api/rest/user/id?id=1',
            'https://apis.garmin.com/wellness-api/rest/activityFile?id=1&id=2',
        ])('blocks hostile stored queue URLs before token refresh or download: %s', async callbackURL => {
            queueItem.callbackURL = callbackURL;
            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('MOVED_TO_DLQ');
            expect(getTokenData).not.toHaveBeenCalled();
            expect(mockRequestGet).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(queueItem, expect.any(Error), undefined, 'GARMIN_ACTIVITY_INVALID_CALLBACK_URL');
        });

        it('captures the checked URL before asynchronous token work', async () => {
            const checkedURL = queueItem.callbackURL;
            mockGetTokenData.mockImplementationOnce(async () => {
                queueItem.callbackURL = 'https://evil.example/file';

                return { accessToken: 'fresh-token', userID: 'garmin-user-id' };
            });
            await processGarminAPIActivityQueueItem(queueItem);
            expect(mockRequestGet).toHaveBeenCalledWith(expect.objectContaining({ url: checkedURL, redirect: 'error' }));
        });

        it('applies the deadline, byte limit and redirect refusal to both GPX downloads', async () => {
            queueItem.activityFileType = 'GPX';
            vi.mocked(EventImporterGPX.getFromString).mockRejectedValueOnce(new Error('try FIT'));
            await processGarminAPIActivityQueueItem(queueItem);
            expect(mockRequestGet).toHaveBeenCalledTimes(2);

            for (const [options] of mockRequestGet.mock.calls) {
                expect(options).toEqual(expect.objectContaining({
                    url: queueItem.callbackURL, redirect: 'error', timeout: GARMIN_ACTIVITY_DOWNLOAD_TIMEOUT_MS,
                    maxResponseBytes: GARMIN_ACTIVITY_MAX_RESPONSE_BYTES,
                }));
            }
        });

        it.each(['FIT', 'GPX'])('stops oversized %s downloads without retrying or writing events', async fileType => {
            queueItem.activityFileType = fileType;

            if (fileType === 'GPX') {
                mockRequestGet.mockResolvedValueOnce('initial');
                vi.mocked(EventImporterGPX.getFromString).mockRejectedValueOnce(new Error('try FIT'));
            }

            mockRequestGet.mockRejectedValueOnce(new ResponseBodyTooLargeError(GARMIN_ACTIVITY_MAX_RESPONSE_BYTES, GARMIN_ACTIVITY_MAX_RESPONSE_BYTES + 1));
            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('MOVED_TO_DLQ');
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(queueItem, expect.any(Error), undefined, 'GARMIN_ACTIVITY_FILE_TOO_LARGE');
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
        });

        it('sanitizes download failures without logging or retaining signed URLs or provider bodies', async () => {
            const sensitive = 'private-response-and-pull-token';
            mockRequestGet.mockRejectedValueOnce(Object.assign(new Error(sensitive), { statusCode: 400, error: sensitive }));
            await processGarminAPIActivityQueueItem(queueItem);
            const retainedError = mockIncreaseRetryCountForQueueItem.mock.calls[0][1];
            expect(retainedError.message).toBe('Garmin activity download failed.');
            expect(retainedError.error).toBeUndefined();
            expect(JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls, vi.mocked(logger.error).mock.calls])).not.toContain(sensitive);
        });

        it('should schedule recovery without consuming retry budget when token refresh is already in progress', async () => {
            vi.mocked(getTokenData).mockRejectedValue(new TokenRefreshInProgressError(
                ServiceNames.GarminAPI,
                'garmin-user-id',
            ));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('TOKEN_REFRESH_DEFERRED');
            expect(mockDeferWorkoutQueueItemForTokenRefreshContention).toHaveBeenCalledWith(expect.objectContaining({
                serviceName: ServiceNames.GarminAPI,
                queueItem,
                userID: firebaseUserID,
            }));
            expect(mockRequestGet).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
        });

        it('should successfully process a FIT file and use the correct Firebase User ID', async () => {
            const { EventImporterFIT } = await import('@sports-alliance/sports-lib');
            vi.mocked(EventImporterFIT.getFromArrayBuffer).mockResolvedValueOnce({
                getID: () => 'event-id', name: 'test-event', startDate: new Date('2026-09-17T07:00:00Z'),
                setID: function () { return this; }, toJSON: () => ({}),
                getActivities: () => [{ getID: () => 'activity-id', startDate: new Date('2026-09-17T07:00:00Z') }],
                clearActivities: () => {}, addActivities: () => {},
            } as unknown as Awaited<ReturnType<typeof EventImporterFIT.getFromArrayBuffer>>);
            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(mockCreateParsingOptions).toHaveBeenCalledTimes(1);
            expect(mockRequestGet).toHaveBeenCalledWith(expect.objectContaining({
                headers: { 'Authorization': 'Bearer fresh-token' },
                url: queueItem.callbackURL
            }));
            expect(mockSetEvent).toHaveBeenCalledWith(
                firebaseUserID,
                expect.any(String),
                expect.any(Object),
                expect.any(Object),
                expect.any(Object),
                undefined,
                undefined,
                undefined,
                { identityConflictSource: { bytes: expect.any(ArrayBuffer), format: 'fit' }, recoverIndependentRecording: expect.any(Function), authorizeIndependentRecording: expect.any(Function) },
            );
            expect(mockResolveProviderImportEventID).toHaveBeenCalledWith({
                coordinateCrossProviderCopies: true,
                userID: firebaseUserID,
                startDate: expect.any(Date),
                serviceName: ServiceNames.GarminAPI,
                providerEventID: queueItem.activityFileID,
                providerEventIDField: 'serviceActivityFileID',
                providerAccountID: queueItem.userID,
                providerEventSecondaryID: queueItem.activityFileType,
                providerEventSecondaryIDField: 'serviceActivityFileType',
            }, expect.any(Function));
            expect(mockEnqueueActivitySyncJobsForImportedEvent).toHaveBeenCalledWith(expect.objectContaining({
                userID: firebaseUserID,
                eventID: 'saved-event-id',
                sourceServiceName: ServiceNames.GarminAPI,
                sourceActivityID: queueItem.activityFileID,
            }));
            expect(mockRetainGarminFITWorkoutReferences).toHaveBeenCalledWith(
                expect.anything(), firebaseUserID, 'event-id', 'garmin-user-id', '',
                { activityFileID: queueItem.activityFileID, activityFileType: queueItem.activityFileType }, expect.any(Buffer),
                [{ id: 'activity-id', startTimeMs: Date.parse('2026-09-17T07:00:00Z') }],
            );
            expect(updateToProcessed).toHaveBeenCalledWith(queueItem, undefined);
        });

        it('defers without marking processed when token use is blocked by pending disconnect', async () => {
            const pendingDisconnectError = new Error('service disconnect is pending');
            pendingDisconnectError.name = 'TokenUseSkippedForPendingDisconnectError';
            vi.mocked(getTokenData).mockRejectedValueOnce(pendingDisconnectError);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('DEFERRED');
            expect(mockDeferQueueItemForPendingDisconnect).toHaveBeenCalledWith(
                queueItem,
                undefined,
                {},
                {
                    userID: firebaseUserID,
                    serviceName: ServiceNames.GarminAPI,
                },
            );
            expect(mockMarkQueueItemSkipped).not.toHaveBeenCalledWith(
                queueItem,
                undefined,
                'service_disconnect_pending',
                expect.any(Object),
            );
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(updateToProcessed).not.toHaveBeenCalled();
        });

        it('should not enqueue activity sync when processing with bulkWriter', async () => {
            const bulkWriter = { set: vi.fn(), update: vi.fn(), delete: vi.fn() } as any;

            const result = await processGarminAPIActivityQueueItem(queueItem, bulkWriter);

            expect(result).toBe('PROCESSED');
            expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
        });

        it.each([undefined, false, true])('preserves the admission decision through retries (suppressed=%s)', async suppressAutomaticActivitySync => {
            queueItem.suppressAutomaticActivitySync = suppressAutomaticActivitySync;
            queueItem.retryCount = 4;
            mockGetServiceConnectionMeta.mockResolvedValue({ activitySyncCutoffMs: Date.now() });
            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('PROCESSED');
            expect(mockSetEvent).toHaveBeenCalledOnce();
            expect(updateToProcessed).toHaveBeenCalledWith(queueItem, undefined);

            if (suppressAutomaticActivitySync) expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
            else expect(mockEnqueueActivitySyncJobsForImportedEvent).toHaveBeenCalledOnce();
        });

        it('should successfully process a GPX file', async () => {
            queueItem.activityFileType = 'GPX';
            const { EventImporterGPX } = await import('@sports-alliance/sports-lib');
            vi.mocked(EventImporterGPX.getFromString).mockResolvedValue({
                getID: () => 'event-id',
                startDate: new Date(),
                setID: function () { return this; },
            } as any);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(EventImporterGPX.getFromString).toHaveBeenCalled();
            expect(mockCreateParsingOptions).toHaveBeenCalledTimes(1);
        });

        it('should fallback to FIT if GPX parsing fails', async () => {
            queueItem.activityFileType = 'GPX';
            const { EventImporterGPX, EventImporterFIT } = await import('@sports-alliance/sports-lib');
            vi.mocked(EventImporterGPX.getFromString).mockRejectedValue(new Error('GPX parse error'));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(EventImporterFIT.getFromArrayBuffer).toHaveBeenCalled();
            // Second download attempt
            expect(mockRequestGet).toHaveBeenCalledTimes(2);
            expect(mockCreateParsingOptions).toHaveBeenCalledTimes(2);
            expect(mockRetainGarminFITWorkoutReferences).toHaveBeenCalledOnce();
            expect(mockRetainGarminFITWorkoutReferences).toHaveBeenCalledWith(
                expect.anything(), firebaseUserID, 'event-id', 'garmin-user-id', '',
                { activityFileID: queueItem.activityFileID, activityFileType: 'GPX' }, expect.any(Buffer), [],
            );
        });

        it('should successfully process a TCX file', async () => {
            queueItem.activityFileType = 'TCX';
            mockRequestGet.mockResolvedValue('<TrainingCenterDatabase/>');
            const { EventImporterTCX } = await import('@sports-alliance/sports-lib');
            vi.mocked(EventImporterTCX.getFromXML).mockResolvedValue({
                getID: () => 'event-id',
                startDate: new Date(),
                setID: function () { return this; },
            } as any);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(EventImporterTCX.getFromXML).toHaveBeenCalled();
            expect(mockCreateParsingOptions).toHaveBeenCalledTimes(1);
            expect(mockRetainGarminFITWorkoutReferences).not.toHaveBeenCalled();
        });

        it('should move to DLQ if no token is found', async () => {
            mockGet.mockResolvedValue({ size: 0, docs: [] });

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('MOVED_TO_DLQ');
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                undefined,
                'NO_TOKEN_FOUND'
            );
            expect(mockGetServiceConnectionMeta).not.toHaveBeenCalled();
        });

        it.each([false, true])('still imports from the recorded owner when credentials exist (cached: %s)', async cached => {
            queueItem.firebaseUserID = firebaseUserID;
            const cache = cached ? new Map<string, Promise<admin.firestore.QuerySnapshot>>() : undefined;
            await expect(processGarminAPIActivityQueueItem(queueItem, undefined, cache)).resolves.toBe('PROCESSED');
            expect(mockCollection).toHaveBeenCalledWith('garminAPITokens');
            expect(mockCollection.mock.results[0].value.doc).toHaveBeenCalledWith(firebaseUserID);
            expect(mockCollectionGroup).not.toHaveBeenCalled();
            expect(mockGetTokenData).toHaveBeenCalledOnce();
            expect(mockSetEvent).toHaveBeenCalledOnce();
            expect(mockSetEvent.mock.calls[0][0]).toBe(firebaseUserID);
            expect(mockGetServiceConnectionMeta).not.toHaveBeenCalled();
            expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();

            if (cache) expect(cache.has(`GarminAPI:${queueItem.userID}:${firebaseUserID}`)).toBe(true);
        });

        describe('owned imports after disconnect', () => {
            const disconnectedMeta = {
                connectionStateGeneration: 'cleared-generation',
                connectionAccountsRevisionKey: 'confirmed-empty-accounts',
                connectionAccounts: [],
            };

            beforeEach(() => {
                queueItem.firebaseUserID = firebaseUserID;
                queueItem.dateCreated = 1234;
                queueItem.ref = { parent: { id: 'garminAPIActivityQueue' } };
                mockGet.mockResolvedValue({ size: 0, docs: [] });
                mockGetServiceConnectionMeta.mockResolvedValue(disconnectedMeta);
            });

            it.each([false, true])('commits an info-only skip without retry or DLQ (cached: %s)', async cached => {
                const cache = cached ? new Map() : undefined;
                await expect(processGarminAPIActivityQueueItem(queueItem, undefined, cache)).resolves.toBe('PROCESSED');
                expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(firebaseUserID, ServiceNames.GarminAPI);
                expect(mockCollection).toHaveBeenCalledWith('garminAPITokens');
                expect(mockCollection.mock.results[0].value.doc).toHaveBeenCalledWith(firebaseUserID);
                expect(mockCollectionGroup).not.toHaveBeenCalled();
                expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
                    queueItemDocument: queueItem.ref,
                    userID: firebaseUserID,
                    updateData: expect.objectContaining({
                        processed: true, resultStatus: 'skipped', skippedReason: 'service_disconnected',
                        callbackURL: expect.anything(),
                    }),
                }));
                expect(mockRecordImportCompletion).toHaveBeenCalledWith('garminAPIActivityQueue', expect.objectContaining({ resultStatus: 'skipped' }));
                expect(logger.info).toHaveBeenCalledWith('[GarminWorkoutQueue] Import skipped after disconnect.', {
                    queueItemId: queueItem.id, reason: 'service_disconnected',
                });
                expect(logger.warn).not.toHaveBeenCalled();
                expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
                expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
                expect(mockGetTokenData).not.toHaveBeenCalled();
                expect(mockRequestGet).not.toHaveBeenCalled();
                expect(mockSetEvent).not.toHaveBeenCalled();
            });

            it.each([
                null,
                {},
                { ...disconnectedMeta, connectionState: 'connected' },
                { ...disconnectedMeta, connectionState: 'reconnect_required' },
                { ...disconnectedMeta, connectionState: 'disconnect_pending' },
                { ...disconnectedMeta, connectionStateGeneration: undefined },
                { ...disconnectedMeta, connectionStateGeneration: 42 },
                { ...disconnectedMeta, connectionStateGeneration: ' ' },
                { ...disconnectedMeta, connectionAccountsRevisionKey: undefined },
                { ...disconnectedMeta, connectionAccountsRevisionKey: 42 },
                { ...disconnectedMeta, connectionAccountsRevisionKey: ' ' },
                { ...disconnectedMeta, connectionAccounts: [{ providerUserId: 'garmin-user-id' }] },
                { ...disconnectedMeta, connectionAccounts: undefined },
            ])('preserves missing-token failure handling without confirmed disconnect: %j', async meta => {
                mockGetServiceConnectionMeta.mockResolvedValue(meta);
                await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('MOVED_TO_DLQ');
                expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();
                expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(queueItem, expect.any(Error), undefined, 'NO_TOKEN_FOUND');
                expect(mockRecordImportCompletion).not.toHaveBeenCalled();
            });

            it('does not borrow a cached credential from an earlier owner', async () => {
                const cache = new Map<string, Promise<admin.firestore.QuerySnapshot>>([
                    ['GarminAPI:garmin-user-id:another-owner', Promise.resolve({ size: 1, docs: [] } as unknown as admin.firestore.QuerySnapshot)],
                ]);

                await expect(processGarminAPIActivityQueueItem(queueItem, undefined, cache)).resolves.toBe('PROCESSED');
                expect(mockGet).toHaveBeenCalledOnce();
                expect(mockGetTokenData).not.toHaveBeenCalled();
                expect(mockCollectionGroup).not.toHaveBeenCalled();
            });

            it('guards completion against replaced, completed or removed queue rows', async () => {
                await processGarminAPIActivityQueueItem(queueItem);
                const { isCurrent } = mockUpdateQueueItemIfUserActive.mock.calls[0][0];
                expect(isCurrent({ ...queueItem, processed: false })).toBe(true);

                for (const replacement of [
                    { processed: true }, { firebaseUserID: 'replacement-owner' }, { userID: 'replacement-provider' },
                    { dateCreated: 5678 }, { queueRevision: 'replacement-revision' },
                ]) expect(isCurrent({ ...queueItem, ...replacement })).toBe(false);

                for (const refresh of [
                    { callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=file-id&token=fresh' },
                    { token: 'fresh-pull-token' }, { userAccessToken: 'fresh-access-token' },
                    { activityFileType: 'GPX' }, { startTimeInSeconds: 67890 },
                ]) expect(() => isCurrent({ ...queueItem, ...refresh })).toThrow('Garmin queue payload changed during disconnect check.');
            });

            it('does not close a duplicate webhook payload refreshed while reading disconnect state', async () => {
                const current = { ...queueItem };
                mockGetServiceConnectionMeta.mockImplementationOnce(async () => {
                    current.callbackURL = `${current.callbackURL}-fresh`;

                    return disconnectedMeta;
                });
                mockUpdateQueueItemIfUserActive.mockImplementationOnce(async ({ isCurrent }) =>
                    isCurrent(current) ? 'updated' : 'not_current');

                await expect(processGarminAPIActivityQueueItem(queueItem)).rejects.toThrow('Garmin queue payload changed during disconnect check.');

                expect(mockRecordImportCompletion).not.toHaveBeenCalled();
                expect(logger.info).not.toHaveBeenCalledWith('[GarminWorkoutQueue] Import skipped after disconnect.', expect.anything());
                expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();

                // The same Cloud Task can retry the still-dispatched row, now
                // with the refreshed payload and its owner's available credential.
                mockGet.mockResolvedValue({
                    size: 1,
                    docs: [{ ref: { parent: { parent: { id: firebaseUserID } } }, data: () => ({}) }],
                });
                await expect(processGarminAPIActivityQueueItem(current)).resolves.toBe('PROCESSED');
                expect(mockRequestGet).toHaveBeenCalledWith(expect.objectContaining({ url: current.callbackURL }));
                expect(mockSetEvent).toHaveBeenCalledOnce();
            });

            it('captures the attempted payload before asynchronous disconnect reads', async () => {
                mockGetServiceConnectionMeta.mockImplementationOnce(async () => {
                    queueItem.callbackURL = `${queueItem.callbackURL}-fresh`;

                    return disconnectedMeta;
                });
                mockUpdateQueueItemIfUserActive.mockImplementationOnce(async ({ isCurrent }) =>
                    isCurrent(queueItem) ? 'updated' : 'not_current');

                await expect(processGarminAPIActivityQueueItem(queueItem)).rejects.toThrow('Garmin queue payload changed during disconnect check.');
                expect(mockRecordImportCompletion).not.toHaveBeenCalled();
            });

            it.each(['not_current', 'skipped_deleted_user'])('does not claim a committed skip after %s', async result => {
                mockUpdateQueueItemIfUserActive.mockResolvedValue(result);
                await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('PROCESSED');
                expect(mockRecordImportCompletion).not.toHaveBeenCalled();
                expect(logger.info).not.toHaveBeenCalledWith('[GarminWorkoutQueue] Import skipped after disconnect.', expect.anything());
                expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            });

            it.each(['token_query', 'connection_read', 'completion'])('keeps %s failures retryable instead of claiming a disconnect skip', async stage => {
                const error = new Error('temporary Firestore failure');

                if (stage === 'token_query') mockGet.mockRejectedValueOnce(error);

                if (stage === 'connection_read') mockGetServiceConnectionMeta.mockRejectedValueOnce(error);

                if (stage === 'completion') mockUpdateQueueItemIfUserActive.mockRejectedValueOnce(error);
                await expect(processGarminAPIActivityQueueItem(queueItem)).rejects.toBe(error);
                expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
                expect(mockRecordImportCompletion).not.toHaveBeenCalled();
                expect(mockRequestGet).not.toHaveBeenCalled();
            });
        });

        it('should retry if getTokenData fails', async () => {
            vi.mocked(getTokenData).mockRejectedValue(new Error('Refresh failed'));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });

        it('should skip without retrying or writing when token owner is being deleted before token refresh', async () => {
            mockShouldSkipQueueWorkForDeletedUser.mockResolvedValueOnce(true);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(getTokenData).not.toHaveBeenCalled();
            expect(mockRequestGet).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
            expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
                queueItem,
                undefined,
                'user_deleted_or_deleting',
                { skippedContext: 'USER_DELETION_GUARD' },
            );
        });

        it('should skip without retrying when token refresh reports account deletion', async () => {
            vi.mocked(getTokenData).mockRejectedValue(new TokenRefreshSkippedForDeletedUserError());

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(mockRequestGet).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
                queueItem,
                undefined,
                'user_deleted_or_deleting',
                { skippedContext: 'USER_DELETION_GUARD' },
            );
        });

        it('should skip without retrying when account deletion starts before event write', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(getTokenData).toHaveBeenCalled();
            expect(mockRequestGet).toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
            expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
                queueItem,
                undefined,
                'user_deleted_or_deleting',
                { skippedContext: 'USER_DELETION_GUARD' },
            );
        });

        it('should skip without retrying when setEvent detects account deletion mid-write', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(false);
            mockSetEvent.mockRejectedValueOnce(
                new EventWriteSkippedForDeletedUserError(firebaseUserID, 'event_writer:users/firebase-user-id/events/event-id'),
            );

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('PROCESSED');
            expect(mockRequestGet).toHaveBeenCalled();
            expect(mockSetEvent).toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
            expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
                queueItem,
                undefined,
                'user_deleted_or_deleting',
                { skippedContext: 'USER_DELETION_GUARD' },
            );
        });

        it('should retry when the deletion guard read fails before activity sync enqueue', async () => {
            mockShouldSkipQueueWorkForDeletedUser
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(false)
                .mockRejectedValueOnce(new Error('deletion guard unavailable'));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockSetEvent).toHaveBeenCalled();
            expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined,
            );
            expect(mockMarkQueueItemSkipped).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
        });

        it('should move to DLQ without retrying when getTokenData returns terminal auth', async () => {
            vi.mocked(getTokenData).mockRejectedValue(new TerminalServiceAuthError(
                ServiceNames.GarminAPI,
                firebaseUserID,
                'garmin-user-id',
                400,
                'invalid_grant',
                'refresh token revoked',
                new Error('400 invalid_grant'),
            ));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('MOVED_TO_DLQ');
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
                queueItem,
                expect.objectContaining({
                    name: 'TerminalServiceAuthError',
                    dlqContext: 'INVALID_GRANT',
                }),
                undefined,
                'INVALID_GRANT',
            );
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
        });

        it.each([400, 429, 500, 502, 503, 504])('consumes one retry for HTTP %i without importing or prematurely dead-lettering', async statusCode => {
            mockRequestGet.mockRejectedValueOnce({ statusCode });

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('RETRY_INCREMENTED');

            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledExactlyOnceWith(
                queueItem, expect.any(Error), 1, undefined,
            );
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
        });

        it('imports successfully on redelivery after a transient download failure', async () => {
            mockRequestGet.mockRejectedValueOnce({ statusCode: 500 });

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('RETRY_INCREMENTED');
            await expect(processGarminAPIActivityQueueItem({ ...queueItem, retryCount: 1 })).resolves.toBe('PROCESSED');

            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledTimes(1);
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockSetEvent).toHaveBeenCalledTimes(1);
            expect(mockUpdateToProcessed).toHaveBeenCalledTimes(1);
        });

        it('uses the same one-retry policy for a failed GPX-to-FIT fallback download', async () => {
            queueItem.activityFileType = 'GPX';
            vi.mocked(EventImporterGPX.getFromString).mockRejectedValueOnce(new Error('try FIT'));
            mockRequestGet.mockResolvedValueOnce('initial GPX').mockRejectedValueOnce({ statusCode: 500 });

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('RETRY_INCREMENTED');

            expect(mockRequestGet).toHaveBeenCalledTimes(2);
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledExactlyOnceWith(
                queueItem, expect.any(Error), 1, undefined,
            );
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockSetEvent).not.toHaveBeenCalled();
        });

        it.each(['MOVED_TO_DLQ', 'FAILED'])('returns the committed retry transition outcome %s instead of claiming another retry', async outcome => {
            queueItem.retryCount = 19;
            mockRequestGet.mockRejectedValueOnce({ statusCode: 500 });
            mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(outcome);

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe(outcome);

            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledExactlyOnceWith(
                queueItem, expect.any(Error), 1, undefined,
            );
            expect(mockSetEvent).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
        });

        it('should handle 401 download error by increasing retry count by 1', async () => {
            mockRequestGet.mockRejectedValue({ statusCode: 401 });

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Object),
                1,
                undefined
            );
        });

        it('should handle 410 Gone error by moving to DLQ', async () => {
            mockRequestGet.mockRejectedValue({ statusCode: 410 });

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('MOVED_TO_DLQ');
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
                queueItem,
                expect.any(Object),
                undefined,
                'RESOURCE_GONE'
            );
        });

        it.each(['MOVED_TO_DLQ', 'FAILED', 'PROCESSED'])('returns %s from the missing-user terminal transition', async outcome => {
            const { UserNotFoundError } = await import('../utils');
            mockSetEvent.mockRejectedValue(new UserNotFoundError('User not found'));
            mockMoveToDeadLetterQueue.mockResolvedValueOnce(outcome);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe(outcome);
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                undefined,
                'USER_NOT_FOUND'
            );
        });

        it.each(['RETRY_INCREMENTED', 'MOVED_TO_DLQ', 'FAILED', 'PROCESSED'])('returns %s from the usage-limit transition without changing its retry increment', async outcome => {
            mockSetEvent.mockRejectedValue(new UsageLimitExceededError('Limit exceeded'));
            mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(outcome);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe(outcome);
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                20,
                undefined
            );
        });

        it.each(['RETRY_INCREMENTED', 'MOVED_TO_DLQ', 'FAILED', 'PROCESSED'])('returns %s from a general processing-error transition without changing its retry increment', async outcome => {
            mockSetEvent.mockRejectedValue(new Error('Database error'));
            mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(outcome);

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe(outcome);
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });

        it('retries an unavailable subscription lookup without terminal rejection and can complete on redelivery', async () => {
            const error = new HttpsError('unavailable', 'Could not verify subscription access. Please try again.');
            mockSetEvent.mockRejectedValueOnce(error);

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('RETRY_INCREMENTED');

            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledExactlyOnceWith(queueItem, error, 1, undefined);
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
            expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();

            await expect(processGarminAPIActivityQueueItem({ ...queueItem, retryCount: 1 })).resolves.toBe('PROCESSED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledTimes(1);
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).toHaveBeenCalledTimes(1);
        });

        it('should increment retry count by 1 for generic download errors', async () => {
            mockRequestGet.mockRejectedValue({ statusCode: 503, message: 'Service Unavailable' });

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Object),
                1,
                undefined
            );
        });

        it('should use tokenCache if provided', async () => {
            const tokenCache = new Map();

            const tokenPromise = Promise.resolve({
                size: 1,
                docs: [{
                    id: 'cached-user',
                    ref: { parent: { parent: { id: firebaseUserID } } },
                    data: () => ({ accessToken: 'cached-token', userID: 'garmin-user-id', serviceName: 'GarminAPI' }),
                }]
            });

            tokenCache.set(`GarminAPI:${queueItem.userID}`, tokenPromise);

            const result = await processGarminAPIActivityQueueItem(queueItem, undefined, tokenCache as any);

            expect(result).toBe('PROCESSED');
            expect(await tokenPromise).toBeDefined();
        });

        it('should populate tokenCache if entry is missing', async () => {
            const tokenCache = new Map();
            // mockGet is already setup to return a doc in setupMocks, or we can override here
            mockGet.mockResolvedValue({
                size: 1,
                docs: [{
                    id: 'new-cached-user',
                    ref: { parent: { parent: { id: firebaseUserID } } },
                    data: () => ({ accessToken: 'new-token', userID: 'garmin-user-id', serviceName: 'GarminAPI' }),
                }]
            });

            const result = await processGarminAPIActivityQueueItem(queueItem, undefined, tokenCache as any);

            expect(result).toBe('PROCESSED');
            expect(tokenCache.has(`GarminAPI:${queueItem.userID}`)).toBe(true);
            const cachedPromise = tokenCache.get(`GarminAPI:${queueItem.userID}`);
            expect(await cachedPromise).toBeDefined();
            expect(mockCollectionGroup).toHaveBeenCalledWith('tokens');
        });

        it('should handle tokenCache lookup failure', async () => {
            const tokenCache = new Map();
            const tokenPromise = Promise.reject(new Error('Cache error'));
            tokenCache.set(`GarminAPI:${queueItem.userID}`, tokenPromise);

            const result = await processGarminAPIActivityQueueItem(queueItem, undefined, tokenCache as any);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });

        it('should handle unsupported file types and increment retry count', async () => {
            queueItem.activityFileType = 'UNSUPPORTED';

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });

        it('completes a verified duplicate without importing, fan-out, debug capture or retry', async () => {
            mockSetEvent.mockRejectedValueOnce(new ProviderImportDuplicateError('saved-event'));
            await processGarminAPIActivityQueueItem(queueItem);
            expect(mockUpdateToProcessed).toHaveBeenCalledWith(queueItem, undefined, {
                resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: 'saved-event',
            }, expect.objectContaining({ userID: 'firebase-user-id', isCurrent: expect.any(Function), beforeComplete: expect.any(Function) }));
            expect(mockRetainGarminFITWorkoutReferences).not.toHaveBeenCalled();
            expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUploadDebugFile).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
        });

        it('dead-letters a permanent source identity conflict without retrying or labelling it a parse failure', async () => {
            const error = new ActivityIdentityConflictError();
            mockSetEvent.mockRejectedValueOnce(error);
            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('MOVED_TO_DLQ');
            expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(queueItem, error, undefined, 'ACTIVITY_IDENTITY_CONFLICT');
            expect(mockUploadDebugFile).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
        });

        it.each([['FIT', 'fit'], ['TCX', 'tcx'], ['GPX', 'fit']] as const)(
            'hands off the exact %s download as %s on a qualified identity conflict', async (fileType, format) => {
                const bytes = format === 'fit' ? syntheticProviderFit() : syntheticProviderTcx();
                const { EventImporterGPX, EventImporterTCX } = await import('@sports-alliance/sports-lib');
                queueItem.activityFileType = fileType;
                queueItem.firebaseUserID = firebaseUserID;

                if (fileType === 'GPX') {
                    vi.mocked(EventImporterGPX.getFromString).mockRejectedValueOnce(new Error('Invalid GPX'));
                    mockRequestGet.mockResolvedValueOnce(Buffer.from('<gpx/>')).mockResolvedValueOnce(bytes);
                } else {
                    mockRequestGet.mockResolvedValueOnce(bytes);
                }

                if (fileType === 'TCX') vi.mocked(EventImporterTCX.getFromXML).mockResolvedValueOnce({
                    startDate: new Date('2023-11-14T22:13:20.000Z'),
                } as Awaited<ReturnType<typeof EventImporterTCX.getFromXML>>);
                const error = new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY);
                mockSetEvent.mockRejectedValueOnce(error);
                mockSkipVerifiedProviderFITCopy.mockRejectedValueOnce(new Error('Retained original unavailable'));
                await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('MOVED_TO_DLQ');
                const expectedOptions = { identityConflictSource: { bytes, format } };

                if (format === 'fit') Object.assign(expectedOptions, { recoverIndependentRecording: expect.any(Function), authorizeIndependentRecording: expect.any(Function) });
                expect(mockSetEvent.mock.calls[0][8]).toEqual(expectedOptions);
                expect(mockMoveToDeadLetterQueue).toHaveBeenCalledExactlyOnceWith(queueItem, error, undefined, error.code,
                    expect.objectContaining({ fields: expect.objectContaining({ reviewReason: POSSIBLE_DUPLICATE_SUMMARY, reviewCaptureFormat: format }) }),
                    expect.any(Function));
                const matches = mockMoveToDeadLetterQueue.mock.calls[0][5];
                expect(matches(queueItem)).toBe(true);
                expect(() => matches({ ...queueItem, callbackURL: 'https://example.invalid/replacement' }))
                    .toThrow('Garmin queue payload changed during identity review.');
                expect(mockUploadDebugFile).not.toHaveBeenCalled();
                expect(mockSkipVerifiedProviderFITCopy).not.toHaveBeenCalled();
                expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
            });

        it.each(['PROCESSED', 'FAILED'])('uses the guarded FIT-copy outcome %s without a second terminal write', async outcome => {
            mockSetEvent.mockRejectedValueOnce(new ActivityIdentityConflictError());
            mockSkipVerifiedProviderFITCopy.mockResolvedValueOnce(outcome);

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe(outcome);

            expect(mockSkipVerifiedProviderFITCopy).toHaveBeenCalledExactlyOnceWith(
                queueItem, firebaseUserID, 'event-id', expect.any(ArrayBuffer), expect.any(Function),
            );
            expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
            expect(mockUpdateToProcessed).not.toHaveBeenCalled();
            expect(mockRetainGarminFITWorkoutReferences).not.toHaveBeenCalled();
            expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
            expect(mockUploadDebugFile).not.toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
        });

        it('scopes the retained FIT copy check to the recorded settlement on alias replay', async () => {
            mockResolveProviderImportEventID.mockImplementationOnce(async (_request, onRetainedDuplicate) => {
                onRetainedDuplicate?.('retained-event');

                return 'native-event';
            });
            mockSetEvent.mockRejectedValueOnce(new ActivityIdentityConflictError());
            mockSkipVerifiedProviderFITCopy.mockResolvedValueOnce('PROCESSED');

            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('PROCESSED');
            expect(mockSkipVerifiedProviderFITCopy).toHaveBeenCalledExactlyOnceWith(
                queueItem, firebaseUserID, 'retained-event', expect.any(ArrayBuffer), expect.any(Function),
            );
        });

        it('returns a lifecycle skip when the guarded conflict move was superseded', async () => {
            mockSetEvent.mockRejectedValueOnce(new ActivityIdentityConflictError());
            mockMoveToDeadLetterQueue.mockResolvedValueOnce('PROCESSED');
            await expect(processGarminAPIActivityQueueItem(queueItem)).resolves.toBe('PROCESSED');
            expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
        });

        it('should handle uploadDebugFile failure gracefully and still increment retry count', async () => {
            mockSetEvent.mockRejectedValue(new Error('Parsing error'));
            mockUploadDebugFile.mockRejectedValue(new Error('Upload failed'));

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockUploadDebugFile).toHaveBeenCalled();
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });

        it('should use default values for manual and startTimeInSeconds if missing', async () => {
            delete queueItem.manual;
            delete queueItem.startTimeInSeconds;
            // mockSetEvent is already mocked to succeed
            const result = await processGarminAPIActivityQueueItem(queueItem);
            expect(result).toBe('PROCESSED');
            expect(mockSetEvent).toHaveBeenCalled();
        });

        it('should handle non-Error objects being thrown and convert them to Error', async () => {
            mockSetEvent.mockRejectedValue('String error');

            const result = await processGarminAPIActivityQueueItem(queueItem);

            expect(result).toBe('RETRY_INCREMENTED');
            expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
                queueItem,
                expect.any(Error),
                1,
                undefined
            );
        });
    });
});
