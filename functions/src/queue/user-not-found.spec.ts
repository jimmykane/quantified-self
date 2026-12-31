
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { ServiceNames } from '@sports-alliance/sports-lib';

// Mock Modules
vi.mock('firebase-functions', () => ({
    config: () => ({
        suuntoapp: { subscription_key: 'key', client_id: 'id' },
        corosapi: { client_id: 'id' },
        garminhealth: { consumer_key: 'key' },
    }),
    region: () => ({
        runWith: () => ({
            pubsub: { schedule: () => ({ onRun: () => { } }) },
            https: { onRequest: () => { } }
        }),
    }),
}));

const mockBatch = {
    set: vi.fn(),
    delete: vi.fn(),
    commit: vi.fn().mockResolvedValue(undefined),
};

const mockDocRef = {
    path: 'users/test-uid',
    parent: { id: 'test-parent-col' },
    delete: vi.fn(),
    update: vi.fn(),
    set: vi.fn(),
    id: 'test-doc-id'
};

const mockSnapshot = {
    empty: false,
    size: 1,
    docs: [{
        id: 'token-1',
        data: () => ({ accessToken: 'foo', refreshToken: 'bar', expiresAt: Date.now() + 10000 }),
        ref: {
            ...mockDocRef,
            parent: { parent: { id: 'test-uid' } } // User ID structure
        }
    }]
};

const mockFirestore = {
    collection: vi.fn(() => ({
        doc: vi.fn(() => ({
            collection: vi.fn(() => ({
                doc: vi.fn(() => mockDocRef),
                count: vi.fn(() => ({ get: vi.fn(() => ({ data: () => ({ count: 5 }) })) })),
                // Add support for Garmin token lookup: .limit(1).get() or just .get()
                limit: vi.fn(() => ({
                    get: vi.fn(() => Promise.resolve(mockSnapshot))
                })),
                get: vi.fn(() => Promise.resolve(mockSnapshot))
            })),
            get: vi.fn(() => Promise.resolve({ data: () => ({}) })),
            set: vi.fn()
        })),
        where: vi.fn(() => ({
            get: vi.fn(() => Promise.resolve(mockSnapshot)),
            where: vi.fn(() => ({ get: vi.fn(() => Promise.resolve(mockSnapshot)) })),
            limit: vi.fn(() => ({ get: vi.fn(() => Promise.resolve(mockSnapshot)) }))
        })),
        add: vi.fn(),
        limit: vi.fn(() => ({ get: vi.fn(() => Promise.resolve(mockSnapshot)) }))
    })),
    collectionGroup: vi.fn(() => {
        const queryBuilder = {
            where: vi.fn(() => queryBuilder),
            limit: vi.fn(() => queryBuilder),
            get: vi.fn(() => Promise.resolve(mockSnapshot))
        };

        return queryBuilder;
    }),
    getAll: vi.fn(() => Promise.resolve([
        { exists: true, data: () => ({}) },
        { exists: false, data: () => undefined },
    ])),
    runTransaction: vi.fn(async (callback: (transaction: {
        get: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
    }) => unknown) => {
        let readCount = 0;

        return callback({
            // Event-write transactions always read the user and deletion
            // tombstone first. Other documents in this lightweight fixture
            // are intentionally absent.
            get: vi.fn(async () => {
                readCount += 1;

                return {
                    exists: readCount === 1,
                    data: () => ({}),
                };
            }),
            set: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        });
    }),
    batch: vi.fn(() => mockBatch),
    bulkWriter: vi.fn(() => ({
        set: vi.fn(),
        delete: vi.fn(),
        close: vi.fn(),
        update: vi.fn()
    })),
};

vi.mock('firebase-admin', () => ({
    default: {
        firestore: Object.assign(vi.fn(() => mockFirestore), {
            Timestamp: {
                fromDate: vi.fn((date) => date)
            }
        }),
        auth: vi.fn(),
        storage: vi.fn(() => ({ bucket: () => ({ file: () => ({ save: vi.fn() }), name: 'b' }) })),
    },
    firestore: Object.assign(vi.fn(() => mockFirestore), {
        Timestamp: {
            fromDate: vi.fn((date) => date)
        }
    }),
    auth: vi.fn(),
    storage: vi.fn(),
}));

import * as admin from 'firebase-admin';

// Import subject under test
import { getUserRoleAndGracePeriod, UserNotFoundError } from '../utils';
import { parseWorkoutQueueItemForServiceName } from '../queue';
import { processGarminAPIActivityQueueItem } from '../garmin/queue';

// We need to mock some internals to force flow
vi.mock('../tokens', () => ({
    getTokenData: vi.fn().mockResolvedValue({ accessToken: 'valid' })
}));

vi.mock('../queue/user-deletion-skip', () => ({
    shouldSkipQueueWorkForDeletedUser: vi.fn().mockResolvedValue(false),
}));

vi.mock('../request-helper', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../request-helper')>();
    const fit = Buffer.alloc(32);
    fit.writeUInt8(14, 0);
    fit.writeUInt8(0x20, 1);
    fit.writeUInt32LE(16, 4);
    fit.write('.FIT', 8, 'ascii');
    const getBinaryResponse = vi.fn().mockResolvedValue({
        body: fit,
        statusCode: 200,
        contentType: 'application/octet-stream',
        contentLength: fit.length,
    });
    return {
        ...actual,
        default: { get: getBinaryResponse, getBinaryResponse },
        get: getBinaryResponse,
        getBinaryResponse,
    };
});

vi.mock('../queue/provider-event-id', () => ({
    resolveProviderImportEventID: vi.fn().mockResolvedValue('event-id'),
}));

vi.mock('../activity-sync/outbound-fingerprint', () => ({
    isActivitySyncOutboundEcho: vi.fn().mockResolvedValue(false),
}));

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
    const mod = await importOriginal<any>();
    return {
        ...mod,
        EventImporterFIT: {
            getFromArrayBuffer: vi.fn().mockResolvedValue({
                getID: () => 'event-id',
                getActivities: () => [],
                startDate: new Date(),
                setID: vi.fn(),
            })
        },
    };
});

vi.mock('../garmin/auth/auth', () => ({
    GarminAPIAuth: () => ({
        authorize: vi.fn().mockReturnValue({}),
        toHeader: vi.fn().mockReturnValue({})
    })
}));

describe('User Not Found Scenarios', () => {

    beforeEach(() => {
        vi.clearAllMocks();
        // Reset admin.auth() mock for basic success by default
        vi.mocked(admin.auth, { partial: true }).mockReturnValue({
            getUser: vi.fn().mockResolvedValue({ uid: 'test-uid' })
        });
    });

    describe('getUserRoleAndGracePeriod', () => {
        it('should throw UserNotFoundError when auth/user-not-found error occurs', async () => {
            vi.mocked(admin.auth, { partial: true }).mockReturnValue({
                getUser: vi.fn().mockRejectedValue({ code: 'auth/user-not-found' })
            });

            await expect(getUserRoleAndGracePeriod('missing-uid')).rejects.toThrow(UserNotFoundError);
        });

        it('should return unavailable rather than a free role for other errors', async () => {
            vi.mocked(admin.auth, { partial: true }).mockReturnValue({
                getUser: vi.fn().mockRejectedValue({ code: 'auth/internal-error' })
            });

            await expect(getUserRoleAndGracePeriod('error-uid')).rejects.toMatchObject({ code: 'unavailable' });
        });
    });

    describe('Queue Processing (Suunto/COROS)', () => {
        // We need to verify that parseWorkoutQueueItemForServiceName catches UserNotFoundError and moves to DLQ
        // Logic path: parse -> getToken -> download -> setEvent -> checkEventUsageLimit -> getUserRole
        // We will mock checkEventUsageLimit logic or rely on real getUserRole throwing.
        // Since setEvent is in utils and we are testing integration, let's let it flow.

        it('should move to DLQ when user is not found during processing', async () => {
            const queueItem: any = {
                id: 'q-item-1',
                retryCount: 0,
                userName: 'test-user',
                ref: {
                    id: 'q-item-1',
                    update: vi.fn(),
                    delete: vi.fn(),
                    parent: { id: 'queue-col' }
                }
            };

            // Mock getUserRole failure
            vi.mocked(admin.auth, { partial: true }).mockReturnValue({
                getUser: vi.fn().mockRejectedValue({ code: 'auth/user-not-found' })
            });

            const bulkWriter = (admin.firestore() as any).bulkWriter();

            await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                queueItem,
                bulkWriter
            );

            // Verify move to DLQ logic
            // In bulkWriter mode, it calls bulkWriter.set(failedJob) and bulkWriter.delete(original)
            expect(bulkWriter.set).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    context: 'USER_NOT_FOUND',
                    error: expect.stringContaining('not found')
                })
            );
            expect(bulkWriter.delete).toHaveBeenCalledWith(queueItem.ref);

            expect(bulkWriter.update).not.toHaveBeenCalled();
        });

        it.each(['download', 'subscription'])('should retry rather than DLQ for a %s lookup failure', async (failureStage) => {
            const queueItem: any = {
                id: 'q-item-retry',
                retryCount: 0,
                userName: 'retry-user',
                ref: {
                    id: 'q-item-retry',
                    update: vi.fn(),
                    delete: vi.fn(),
                    parent: { id: 'queue-col' }
                }
            };

            if (failureStage === 'subscription') {
                vi.mocked(admin.auth).mockReturnValue({
                    getUser: vi.fn().mockRejectedValue({ code: 'app/network-error' }),
                } as unknown as ReturnType<typeof admin.auth>);
            } else {
                const requestHelper = await import('../request-helper');
                requestHelper.getBinaryResponse.mockRejectedValueOnce(new Error('Network Error'));
            }

            const bulkWriter = (admin.firestore() as any).bulkWriter();

            await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                queueItem,
                bulkWriter
            );

            // DLQ should NOT be called
            expect(bulkWriter.set).not.toHaveBeenCalled();
            expect(bulkWriter.delete).not.toHaveBeenCalled();

            // Should increment retry count (which uses ref.update in non-bulk or bulkWriter logic)
            // queue-utils increaseRetryCountForQueueItem calls ref.update if bulkWriter not provided? 
            // OR bulkWriter.update(ref, { retryCount: ... })
            // In our mock bulkWriter, we have update mock.
            // But wait, queue-utils implementation for bulkWriter uses sets/deletes?
            // "increaseRetryCountForQueueItem" -> calls ref.update({ retryCount: ... })
            // Since we passed bulkWriter, it should use bulkWriter.update
            expect(bulkWriter.update).toHaveBeenCalledWith(queueItem.ref, expect.objectContaining({ retryCount: 1 }));
        });

        it('should abort immediately if user not found for FIRST token (Multi-Token scenario)', async () => {
            const queueItem: any = {
                id: 'q-item-multi',
                retryCount: 0,
                userName: 'multi-user',
                ref: {
                    id: 'q-item-multi',
                    update: vi.fn(),
                    delete: vi.fn(),
                    parent: { id: 'queue-col' }
                }
            };

            // Setup mock to return TWO tokens
            // The first one will fail user lookup.
            // We want to ensure the loop breaks and we don't try the second one.
            const twoTokensSnapshot = {
                empty: false,
                size: 2,
                docs: [
                    {
                        id: 'token-1',
                        data: () => ({ accessToken: 't1' }),
                        ref: { parent: { parent: { id: 'uid-1' } } }
                    },
                    {
                        id: 'token-2',
                        data: () => ({ accessToken: 't2' }),
                        ref: { parent: { parent: { id: 'uid-2' } } }
                    }
                ]
            };

            // Mock firestore query failure for first one? No, query succeeds.
            // Mock auth lookup failure.
            vi.mocked(admin.auth, { partial: true }).mockReturnValue({
                getUser: vi.fn().mockRejectedValue({ code: 'auth/user-not-found' })
            });

            // Mock firestore to return 2 tokens
            const firestoreMock = admin.firestore();
            // @ts-expect-error Mocking complex firestore chain
            firestoreMock.collection().where().get.mockResolvedValue(twoTokensSnapshot);


            const bulkWriter = (admin.firestore() as any).bulkWriter();

            await parseWorkoutQueueItemForServiceName(
                ServiceNames.SuuntoApp,
                queueItem,
                bulkWriter
            );

            // Should move to DLQ
            expect(bulkWriter.set).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({ context: 'USER_NOT_FOUND' })
            );

            // Verified it aborted: 
            // If it continued, it might have tried 2nd token. 
            // But since UserNotFoundError calls return QueueResult.MovedToDLQ immediately, 
            // it implicitly verifies we stopped. 
            // If we want to be sure, we could spy on setEvent and check it was called only once?
            // But setEvent is imported.
            // We can check how many times getUser was called?
            // It should be called once (for the first user ID).
            expect(admin.auth().getUser).toHaveBeenCalledTimes(1);
        });
    });

    describe('Queue Processing (Garmin)', () => {
        it('should move to DLQ when user is not found during Garmin processing', async () => {
            const queueItem: any = {
                id: 'g-item-1',
                retryCount: 0,
                callbackURL: 'https://apis.garmin.com/wellness-api/rest/activityFile?id=1&token=t',
                userAccessToken: 'token',
                token: 't',
                activityFileID: '1',
                activityFileType: 'FIT',
                userID: 'test-uid',
                startTimeInSeconds: 1234567890,
                ref: {
                    id: 'g-item-1',
                    update: vi.fn(),
                    delete: vi.fn(),
                    parent: { id: 'queue-col' }
                }
            };

            // Mock getUserRole failure
            vi.mocked(admin.auth, { partial: true }).mockReturnValue({
                getUser: vi.fn().mockRejectedValue({ code: 'auth/user-not-found' })
            });

            const bulkWriter = (admin.firestore() as any).bulkWriter();

            await processGarminAPIActivityQueueItem(
                queueItem,
                bulkWriter
            );

            expect(bulkWriter.set).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    context: 'USER_NOT_FOUND'
                })
            );
            expect(bulkWriter.delete).toHaveBeenCalledWith(queueItem.ref);
        });
    });
});
