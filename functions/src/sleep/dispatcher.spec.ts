import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PENDING_TASKS } from '../shared/queue-config';
import { PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER } from '../queue-utils';

const {
    mockLoggerError,
    mockLoggerInfo,
    mockLoggerWarn,
    mockGetCloudTaskQueueDepthForQueue,
    mockEnqueueSleepSyncTask,
    mockEnqueueGarminHealthBackfillTask,
    mockQueueCollection,
    mockQueueGet,
    mockQueueSampleGet,
    mockQueueLimit,
    mockQueueOrderBy,
    mockQueueStartAfter,
    mockQueueWhere,
    mockFirestore,
    mockRecursiveDelete,
    mockGetUserDeletionGuardState,
    mockGetUserDeletionGuardStateInTransaction,
    mockTokenCollectionGroup,
    mockTokenWhere,
    mockTokenLimit,
    mockTokenGet,
    mockMarkQueueItemDeletedForUserCleanup,
    mockMarkQueueItemDispatchedIfUserActive,
    mockDeleteSleepQueueRevisionWithTombstone,
} = vi.hoisted(() => {
    const mockLoggerError = vi.fn();
    const mockLoggerInfo = vi.fn();
    const mockLoggerWarn = vi.fn();
    const mockGetCloudTaskQueueDepthForQueue = vi.fn();
    const mockEnqueueSleepSyncTask = vi.fn();
    const mockEnqueueGarminHealthBackfillTask = vi.fn();
    const mockQueueCollection = vi.fn();
    const mockQueueGet = vi.fn();
    const mockQueueSampleGet = vi.fn();
    const mockQueueLimit = vi.fn();
    const mockQueueOrderBy = vi.fn();
    const mockQueueStartAfter = vi.fn();
    const mockQueueWhere = vi.fn();
    const mockRecursiveDelete = vi.fn();
    const mockGetUserDeletionGuardState = vi.fn();
    const mockGetUserDeletionGuardStateInTransaction = vi.fn();

    const mockRunTransaction = vi.fn(async (runner: (transaction: { update: (ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => Promise<void> | void }) => unknown) => runner({
        update: (ref, data) => ref.update?.(data),
    }));

    const mockTokenCollectionGroup = vi.fn();
    const mockTokenWhere = vi.fn();
    const mockTokenLimit = vi.fn();
    const mockTokenGet = vi.fn();
    const mockMarkQueueItemDeletedForUserCleanup = vi.fn();
    const mockMarkQueueItemDispatchedIfUserActive = vi.fn();
    const mockDeleteSleepQueueRevisionWithTombstone = vi.fn();

    const mockFirestore = vi.fn(() => ({
        collection: mockQueueCollection,
        collectionGroup: mockTokenCollectionGroup,
        recursiveDelete: mockRecursiveDelete,
        runTransaction: mockRunTransaction,
    }));

    return {
        mockLoggerError,
        mockLoggerInfo,
        mockLoggerWarn,
        mockGetCloudTaskQueueDepthForQueue,
        mockEnqueueSleepSyncTask,
        mockEnqueueGarminHealthBackfillTask,
        mockQueueCollection,
        mockQueueGet,
        mockQueueSampleGet,
        mockQueueLimit,
        mockQueueOrderBy,
        mockQueueStartAfter,
        mockQueueWhere,
        mockFirestore,
        mockRecursiveDelete,
        mockGetUserDeletionGuardState,
        mockGetUserDeletionGuardStateInTransaction,
        mockTokenCollectionGroup,
        mockTokenWhere,
        mockTokenLimit,
        mockTokenGet,
        mockMarkQueueItemDeletedForUserCleanup,
        mockMarkQueueItemDispatchedIfUserActive,
        mockDeleteSleepQueueRevisionWithTombstone,
    };
});

vi.mock('firebase-functions/v1', () => ({
    region: vi.fn(() => ({
        runWith: vi.fn(() => ({
            pubsub: {
                schedule: vi.fn(() => ({
                    onRun: vi.fn((handler: (payload: unknown) => unknown) => handler),
                })),
            },
        })),
    })),
}));

vi.mock('firebase-functions/logger', () => ({
    error: mockLoggerError,
    info: mockLoggerInfo,
    warn: mockLoggerWarn,
}));

vi.mock('firebase-admin', () => ({
    firestore: mockFirestore,
}));

vi.mock('../config', () => ({
    config: {
        cloudtasks: {
            sleepSyncQueue: 'processSleepSyncTask',
            garminHealthBackfillQueue: 'processGarminHealthBackfillTask',
        },
    },
}));

vi.mock('../utils', () => ({
    enqueueSleepSyncTask: mockEnqueueSleepSyncTask,
    enqueueGarminHealthBackfillTask: mockEnqueueGarminHealthBackfillTask,
    getCloudTaskQueueDepthForQueue: mockGetCloudTaskQueueDepthForQueue,
}));

vi.mock('../shared/user-deletion-guard', () => ({
    getUserDeletionGuardState: mockGetUserDeletionGuardState,
    getUserDeletionGuardStateInTransaction: mockGetUserDeletionGuardStateInTransaction,
    UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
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
    },
}));

vi.mock('../queue/cleanup-tombstone', () => ({
    markQueueItemDeletedForUserCleanup: mockMarkQueueItemDeletedForUserCleanup,
    QUEUE_CLEANUP_TOMBSTONE_REASONS: {
        DispatcherCleanup: 'dispatcher_cleanup',
    },
}));

vi.mock('../queue/dispatch-marker', () => ({
    QueueDispatchMarkerResult: {
        Marked: 'marked',
        SkippedDeletedUser: 'skipped_deleted_user',
        NotCurrent: 'not_current',
    },
    markQueueItemDispatchedIfUserActive: mockMarkQueueItemDispatchedIfUserActive,
}));

vi.mock('./queue-revision', () => ({
    deleteSleepQueueRevisionWithTombstone: mockDeleteSleepQueueRevisionWithTombstone,
    isCurrentSleepQueueRevision: (current: Record<string, unknown>, attempted: Record<string, unknown>) => {
        const attemptedRevision = typeof attempted.queueRevision === 'string' && attempted.queueRevision.trim()
            ? attempted.queueRevision.trim()
            : null;
        const currentRevision = typeof current.queueRevision === 'string' && current.queueRevision.trim()
            ? current.queueRevision.trim()
            : null;
        return current.processed !== true && (attemptedRevision
            ? currentRevision === attemptedRevision
            : currentRevision === null && current.dateCreated === attempted.dateCreated);
    },
}));

import { dispatchSleepSyncQueue, reconcileSleepSyncQueueDispatches } from './dispatcher';

describe('sleep/dispatcher', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockLoggerInfo.mockReset();
        mockGetCloudTaskQueueDepthForQueue.mockResolvedValue(0);
        mockEnqueueSleepSyncTask.mockResolvedValue(true);
        mockEnqueueGarminHealthBackfillTask.mockResolvedValue(true);
        mockRecursiveDelete.mockResolvedValue(undefined);
        mockMarkQueueItemDeletedForUserCleanup.mockResolvedValue(true);
        mockDeleteSleepQueueRevisionWithTombstone.mockImplementation(async (ref, id, _attempted, collectionName, reason) => {
            const tombstoneWritten = await mockMarkQueueItemDeletedForUserCleanup(collectionName, id, reason);

            if (!tombstoneWritten) throw new Error('tombstone write failed');
            await mockRecursiveDelete(ref);

            return true;
        });
        mockMarkQueueItemDispatchedIfUserActive.mockImplementation(async (params) => {
            const deletionGuard = await mockGetUserDeletionGuardStateInTransaction();

            if (deletionGuard.shouldSkip) {
                const tombstoneWritten = await mockMarkQueueItemDeletedForUserCleanup(
                    'sleepSyncQueue',
                    params.queueItemId,
                    'dispatcher_cleanup',
                );

                if (tombstoneWritten) await mockRecursiveDelete(params.queueItemDocument);

                return 'skipped_deleted_user';
            }

            await params.queueItemDocument.update?.({ dispatchedToCloudTask: params.dispatchedAtMs });

            return 'marked';
        });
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

        const queryChain = {
            get: mockQueueGet,
            limit: mockQueueLimit,
            orderBy: mockQueueOrderBy,
            select: () => ({ limit: () => ({ get: mockQueueSampleGet }) }),
            startAfter: mockQueueStartAfter,
            where: mockQueueWhere,
        };

        mockQueueCollection.mockReturnValue(queryChain);
        mockQueueWhere.mockReturnValue(queryChain);
        mockQueueOrderBy.mockReturnValue(queryChain);
        mockQueueLimit.mockReturnValue(queryChain);
        mockQueueStartAfter.mockReturnValue(queryChain);
        mockQueueGet.mockResolvedValue({
            empty: true,
            docs: [],
        });

        mockQueueSampleGet.mockResolvedValue({ docs: [], size: 0 });

        const tokenQueryChain = {
            get: mockTokenGet,
            limit: mockTokenLimit,
            where: mockTokenWhere,
        };

        mockTokenCollectionGroup.mockReturnValue(tokenQueryChain);
        mockTokenWhere.mockReturnValue(tokenQueryChain);
        mockTokenLimit.mockReturnValue(tokenQueryChain);
        mockTokenGet.mockResolvedValue({
            empty: true,
            docs: [],
            size: 0,
        });
    });

    it('counts committed markers across scheduled recovery and leaves failed or replaced work unmarked', async () => {
        const nowMs = 1_700_000_000_000;

        const row = (id: string, fields: Record<string, unknown> = {}) => ({
            id,
            data: () => ({
                provider: 'GarminAPI', type: 'garmin_ping_batch', userID: 'private-user',
                providerUserId: 'private-provider', processed: false,
                dateCreated: nowMs - 5000, dispatchedToCloudTask: null, ...fields,
            }),
            ref: { update: vi.fn().mockResolvedValue(undefined) },
        });

        const unmarked = row('garmin-unmarked');
        const stale = row('garmin-stale', { dispatchedToCloudTask: nowMs - 2 * 60 * 60 * 1000 - 1 });

        const expiredLease = row('garmin-expired-lease', {
            dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
            processingOwner: 'worker',
            processingRevision: 'revision-1',
            processingLeaseExpiresAt: nowMs - 1,
        });

        const recent = row('garmin-recent', { dispatchedToCloudTask: nowMs - 1000 });
        const unconfirmed = row('garmin-unconfirmed');
        const replaced = row('garmin-replaced', { queueRevision: 'revision-1' });
        const malformed = row('garmin-invalid-date', { dateCreated: 'invalid' });
        const noProviderIdentity = row('garmin-no-provider', { providerUserId: undefined });
        const failed = row('garmin-error');
        const suunto = row('suunto', { provider: 'SuuntoApp', type: 'suunto_health_poll' });
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [unmarked, stale, expiredLease, recent, unconfirmed, replaced, malformed, noProviderIdentity, failed, suunto],
        });
        const enqueueError = new Error('Cloud Tasks unavailable');
        mockEnqueueSleepSyncTask.mockImplementation(async (id: string) => {
            if (id === failed.id) throw enqueueError;

            return id !== unconfirmed.id;
        });
        mockMarkQueueItemDispatchedIfUserActive.mockImplementation(async params => {
            if (params.queueItemId === replaced.id) {
                expect(params.isCurrent({ ...replaced.data(), queueRevision: 'revision-2' })).toBe(false);

                return 'not_current';
            }

            await params.queueItemDocument.update({ dispatchedToCloudTask: params.dispatchedAtMs });

            return 'marked';
        });

        const totals = await reconcileSleepSyncQueueDispatches(nowMs);
        expect(totals).toEqual({ inspected: 10, dispatched: 4, skippedRecent: 1 });

        for (const candidate of [unmarked, stale, expiredLease, suunto]) {
            expect(candidate.ref.update).toHaveBeenCalledExactlyOnceWith({ dispatchedToCloudTask: nowMs });
        }

        for (const candidate of [recent, unconfirmed, replaced, malformed, noProviderIdentity, failed]) {
            expect(candidate.ref.update).not.toHaveBeenCalled();
        }

        expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
            '[SleepSyncDispatcher] Failed to dispatch queue item garmin-error',
            enqueueError,
        );
        expect(mockQueueGet).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['empty queues', 0, 0, 2],
        ['one queue at capacity', MAX_PENDING_TASKS, 0, 1],
        ['both queues at capacity', MAX_PENDING_TASKS, MAX_PENDING_TASKS, 0],
    ] as const)('logs only the baseline zero totals once for %s', async (_label, sleepDepth, backfillDepth, expectedScans) => {
        mockGetCloudTaskQueueDepthForQueue.mockImplementation(async (queue: string) =>
            queue === 'processGarminHealthBackfillTask' ? backfillDepth : sleepDepth);
        const handler = dispatchSleepSyncQueue as unknown as () => Promise<void>;
        await expect(handler()).resolves.toBeUndefined();

        expect(mockLoggerInfo.mock.calls.filter(([message]) => message === '[SleepSyncDispatcher] Reconciliation completed'))
            .toEqual([['[SleepSyncDispatcher] Reconciliation completed', { inspected: 0, dispatched: 0, skippedRecent: 0 }]]);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(mockEnqueueGarminHealthBackfillTask).not.toHaveBeenCalled();
        expect(mockQueueGet).toHaveBeenCalledTimes(expectedScans);
        expect(mockQueueWhere.mock.calls.filter(([field]) => field === 'type')).toEqual(
            backfillDepth < MAX_PENDING_TASKS ? [['type', '==', 'garmin_health_backfill']] : [],
        );
        expect(mockQueueSampleGet).toHaveBeenCalledOnce();

        const samples = mockLoggerInfo.mock.calls
            .filter(([message, fields]) => message === '[HealthSleep]' && fields?.event === 'queue_sample')
            .map(([, fields]) => [fields.provider, fields.workload, fields.dueSample, fields.ageLowerBoundMs]);

        expect(samples).toEqual([
            ['GarminAPI', 'sleep_sync', 0, 0],
            ['SuuntoApp', 'sleep_sync', 0, 0],
            ['COROSAPI', 'sleep_sync', 0, 0],
            ['GarminAPI', 'garmin_health_backfill', 0, 0],
        ]);
        expect(mockLoggerInfo).not.toHaveBeenCalledWith(
            '[HealthSleep]', expect.objectContaining({ event: 'queue_sample_unavailable' }),
        );
    });

    it('counts inspected rows and stops dispatching at the remaining capacity', async () => {
        const nowMs = 1_700_000_000_000;
        mockGetCloudTaskQueueDepthForQueue.mockImplementation(async (queue: string) =>
            queue === 'processGarminHealthBackfillTask' ? MAX_PENDING_TASKS : MAX_PENDING_TASKS - 1);

        const row = (id: string, dateCreated: number) => ({
            id,
            data: () => ({ dateCreated, provider: 'GarminAPI', type: 'garmin_ping_batch',
                userID: 'uid', providerUserId: 'provider-user', dispatchedToCloudTask: null }),
            ref: { update: vi.fn() },
        });

        const oldest = row('oldest', nowMs - 2000);
        const waiting = row('waiting', nowMs - 1000);
        mockQueueGet.mockResolvedValue({ docs: [oldest, waiting] });

        await expect(reconcileSleepSyncQueueDispatches(nowMs)).resolves.toEqual({
            inspected: 2,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockQueueGet).toHaveBeenCalledOnce();
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledExactlyOnceWith(oldest.id, nowMs - 2000, undefined, {
            queueRevision: undefined,
            queueDateCreated: nowMs - 2000,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(oldest.ref.update).toHaveBeenCalledExactlyOnceWith({ dispatchedToCloudTask: nowMs });
        expect(waiting.ref.update).not.toHaveBeenCalled();
    });

    it('does not retry a successful scheduled dispatch when aggregate logging fails', async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [{
                id: 'garmin-batch', ref: { update },
                data: () => ({
                    provider: 'GarminAPI', type: 'garmin_ping_batch', userID: 'uid',
                    providerUserId: 'provider-user', dateCreated: Date.now(), dispatchedToCloudTask: null,
                }),
            }],
        });
        mockLoggerInfo.mockImplementation(message => {
            if (message === '[SleepSyncDispatcher] Reconciliation completed') throw new Error('logger unavailable');
        });
        const handler = dispatchSleepSyncQueue as unknown as () => Promise<void>;
        await expect(handler()).resolves.toBeUndefined();
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledOnce();
        expect(update).toHaveBeenCalledOnce();
        expect(mockLoggerInfo.mock.calls.filter(([message]) => message === '[SleepSyncDispatcher] Reconciliation completed'))
            .toEqual([['[SleepSyncDispatcher] Reconciliation completed', { inspected: 1, dispatched: 1, skippedRecent: 0 }]]);
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            '[HealthSleep]', expect.objectContaining({ event: 'dispatch_run', outcome: 'completed' }),
        );
        expect(mockLoggerInfo.mock.calls.filter(([, fields]) => fields?.event === 'queue_sample')).toHaveLength(4);
    });

    it('dispatches undispatched and stale queue items while skipping recently dispatched ones', async () => {
        const nowMs = 1_700_000_000_000;
        const updateRecent = vi.fn().mockResolvedValue(undefined);
        const updateStale = vi.fn().mockResolvedValue(undefined);
        const updateUndispatched = vi.fn().mockResolvedValue(undefined);

        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'recent-item',
                    data: () => ({ dispatchedToCloudTask: nowMs - (10 * 60 * 1000), dateCreated: 100, userID: 'recent-user' }),
                    ref: { update: updateRecent },
                },
                {
                    id: 'undispatched-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 101,
                        userID: 'undispatched-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-user-1',
                    }),
                    ref: { update: updateUndispatched },
                },
                {
                    id: 'stale-item',
                    data: () => ({
                        dispatchedToCloudTask: nowMs - (3 * 60 * 60 * 1000),
                        dateCreated: 102,
                        userID: 'stale-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-user-2',
                    }),
                    ref: { update: updateStale },
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 3,
            dispatched: 2,
            skippedRecent: 1,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('undispatched-item', 101, undefined, {
            queueRevision: undefined,
            queueDateCreated: 101,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('stale-item', 102, undefined, {
            queueRevision: undefined,
            queueDateCreated: 102,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(updateUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
        expect(updateStale).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
        expect(updateRecent).not.toHaveBeenCalled();
    });

    it('routes Garmin Health cursor jobs to the dedicated task queue', async () => {
        const nowMs = 1_700_000_000_000;
        const update = vi.fn().mockResolvedValue(undefined);
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [{
                id: 'garmin-health-backfill-1',
                data: () => ({
                    type: 'garmin_health_backfill',
                    dispatchedToCloudTask: null,
                    dateCreated: 100,
                    queueRevision: 'revision-1',
                    userID: 'garmin-user',
                    provider: 'GarminAPI',
                    providerUserId: 'garmin-provider-user',
                }),
                ref: { update },
            }],
        });

        await expect(reconcileSleepSyncQueueDispatches(nowMs)).resolves.toEqual({
            inspected: 1,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockEnqueueGarminHealthBackfillTask).toHaveBeenCalledWith(
            'garmin-health-backfill-1',
            100,
            undefined,
            {
                queueRevision: 'revision-1',
                queueDateCreated: 100,
                recoveryTaskKey: `dispatch-${nowMs}`,
            },
        );
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('recovers Garmin Health backfills when the regular Sleep task queue is saturated', async () => {
        const nowMs = 1_700_000_000_000;
        const update = vi.fn().mockResolvedValue(undefined);
        mockGetCloudTaskQueueDepthForQueue.mockImplementation(async (queueName: string) => (
            queueName === 'processSleepSyncTask' ? MAX_PENDING_TASKS : 0
        ));
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [{
                id: 'garmin-health-backfill-ready',
                data: () => ({
                    type: 'garmin_health_backfill',
                    dispatchedToCloudTask: null,
                    dateCreated: 150,
                    queueRevision: 'revision-health',
                    userID: 'garmin-user',
                    provider: 'GarminAPI',
                    providerUserId: 'garmin-provider-user',
                }),
                ref: { update },
            }],
        });

        await expect(reconcileSleepSyncQueueDispatches(nowMs)).resolves.toEqual({
            inspected: 1,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockQueueWhere).toHaveBeenCalledWith('type', '==', 'garmin_health_backfill');
        expect(mockEnqueueGarminHealthBackfillTask).toHaveBeenCalledWith(
            'garmin-health-backfill-ready',
            150,
            undefined,
            {
                queueRevision: 'revision-health',
                queueDateCreated: 150,
                recoveryTaskKey: `dispatch-${nowMs}`,
            },
        );
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('redispatches a current revision after its retained processing lease expires', async () => {
        const nowMs = 1_700_000_000_000;
        const update = vi.fn().mockResolvedValue(undefined);
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [{
                id: 'lease-recovery-item',
                data: () => ({
                    processed: false,
                    dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
                    dateCreated: 201,
                    queueRevision: 'revision-2',
                    processingOwner: 'crashed-worker-r1',
                    processingRevision: 'revision:revision-1',
                    processingLeaseExpiresAt: nowMs - 1,
                    userID: 'firebase-user-1',
                    provider: 'SuuntoApp',
                    providerUserId: 'suunto-user-1',
                }),
                ref: { update },
            }],
        });

        await expect(reconcileSleepSyncQueueDispatches(nowMs)).resolves.toEqual({
            inspected: 1,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith(
            'lease-recovery-item',
            201,
            undefined,
            {
                queueRevision: 'revision-2',
                queueDateCreated: 201,
                recoveryTaskKey: `lease-${nowMs}`,
            },
        );
        expect(update).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    });

    it('does not redispatch while another worker still holds the processing lease', async () => {
        const nowMs = 1_700_000_000_000;
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [{
                id: 'active-lease-item',
                data: () => ({
                    processed: false,
                    dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
                    dateCreated: 202,
                    queueRevision: 'revision-2',
                    processingOwner: 'worker-r1',
                    processingRevision: 'revision:revision-1',
                    processingLeaseExpiresAt: nowMs + 1,
                    userID: 'firebase-user-1',
                    provider: 'SuuntoApp',
                    providerUserId: 'suunto-user-1',
                }),
                ref: { update: vi.fn() },
            }],
        });

        await expect(reconcileSleepSyncQueueDispatches(nowMs)).resolves.toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 1,
        });
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
    });

    it('paginates past recently dispatched rows so new queue items still dispatch', async () => {
        const nowMs = 1_700_000_000_000;
        const recentDispatchedAt = nowMs - (10 * 60 * 1000);

        const firstPageRecentDocs = Array.from({ length: 100 }, (_, index) => ({
            id: `recent-item-${index}`,
            data: () => ({ dispatchedToCloudTask: recentDispatchedAt, dateCreated: index, userID: `recent-user-${index}` }),
            ref: { update: vi.fn().mockResolvedValue(undefined) },
        }));

        const updateUndispatched = vi.fn().mockResolvedValue(undefined);

        const undispatchedDoc = {
            id: 'older-undispatched-item',
            data: () => ({
                dispatchedToCloudTask: null,
                dateCreated: 999,
                userID: 'older-undispatched-user',
                provider: 'SuuntoApp',
                providerUserId: 'suunto-user-older',
            }),
            ref: { update: updateUndispatched },
        };

        mockQueueGet
            .mockResolvedValueOnce({
                empty: false,
                docs: firstPageRecentDocs,
            })
            .mockResolvedValueOnce({
                empty: false,
                docs: [undispatchedDoc],
            });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 101,
            dispatched: 1,
            skippedRecent: 100,
        });
        expect(mockQueueOrderBy).toHaveBeenCalledWith('dateCreated', 'asc');
        expect(mockQueueStartAfter).toHaveBeenCalled();
        expect(mockQueueGet).toHaveBeenCalledTimes(3);
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('older-undispatched-item', 999, undefined, {
            queueRevision: undefined,
            queueDateCreated: 999,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(updateUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    });

    it('does not mark queue items as dispatched when Cloud Task enqueue returns false', async () => {
        const nowMs = 1_700_000_000_000;
        const updateUndispatched = vi.fn().mockResolvedValue(undefined);
        mockEnqueueSleepSyncTask.mockResolvedValueOnce(false);
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'undispatched-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 301,
                        userID: 'undispatched-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-user-3',
                    }),
                    ref: { update: updateUndispatched },
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('undispatched-item', 301, undefined, {
            queueRevision: undefined,
            queueDateCreated: 301,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(updateUndispatched).not.toHaveBeenCalled();
        expect(mockLoggerInfo).toHaveBeenCalledWith(expect.stringContaining('Task not enqueued'));
        expect(mockLoggerInfo).toHaveBeenCalledWith('[HealthSleep]', { telemetryVersion: 1, provider: 'SuuntoApp', workload: 'sleep_sync', event: 'dispatch_run', outcome: 'failed' });

        const nextRunMs = nowMs + 30 * 60 * 1000;
        await expect(reconcileSleepSyncQueueDispatches(nextRunMs)).resolves.toEqual({
            inspected: 1,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(updateUndispatched).toHaveBeenCalledExactlyOnceWith({ dispatchedToCloudTask: nextRunMs });
    });

    it('uses the existing backfill task depth for the scheduled observation', async () => {
        mockGetCloudTaskQueueDepthForQueue.mockImplementation(async (queue: string) =>
            queue === 'processGarminHealthBackfillTask' ? 7 : 0);
        mockQueueSampleGet.mockResolvedValue({
            size: 1,
            docs: [{
                data: () => ({
                    provider: 'GarminAPI',
                    type: 'garmin_health_backfill',
                    userID: 'uid',
                    providerUserId: 'provider-user',
                    dateCreated: Date.now() - 1000,
                    retryCount: 0,
                }),
            }],
        });

        const handler = dispatchSleepSyncQueue as unknown as () => Promise<void>;
        await expect(handler()).resolves.toBeUndefined();

        expect(mockGetCloudTaskQueueDepthForQueue).toHaveBeenCalledTimes(2);
        expect(mockQueueSampleGet).toHaveBeenCalledOnce();
        expect(mockLoggerInfo).toHaveBeenCalledWith('[HealthSleep]', expect.objectContaining({
            provider: 'GarminAPI',
            workload: 'garmin_health_backfill',
            event: 'queue_sample',
            sampled: 1,
            excludedSample: 1,
            unknownSample: 0,
            dueSample: 0,
            ageLowerBoundMs: 0,
        }));
    });

    it('an unavailable observation preserves the original scheduled failure', async () => {
        const error = new Error('PRIVATE_API_ERROR');
        mockGetCloudTaskQueueDepthForQueue.mockRejectedValueOnce(error);
        mockQueueSampleGet.mockRejectedValueOnce(new Error('Observation read unavailable'));
        const handler = dispatchSleepSyncQueue as unknown as () => Promise<void>;
        await expect(handler()).rejects.toBe(error);
        expect(mockQueueSampleGet).toHaveBeenCalledOnce();
        expect(mockLoggerInfo).toHaveBeenCalledWith('[HealthSleep]', { telemetryVersion: 1, provider: 'unknown', workload: 'sleep_sync', event: 'dispatch_run', outcome: 'failed' });
        expect(mockLoggerInfo.mock.calls.filter(([, fields]) => fields?.event === 'queue_sample_unavailable')).toHaveLength(4);
        expect(mockLoggerInfo).not.toHaveBeenCalledWith('[SleepSyncDispatcher] Reconciliation completed', expect.anything());
    });

    it('preserves the Suunto webhook delay when recovering an undispatched queue row', async () => {
        const nowMs = 1_700_000_000_000;
        vi.useFakeTimers();
        vi.setSystemTime(nowMs + 45_000);

        try {
            const update = vi.fn().mockResolvedValue(undefined);
            mockQueueGet.mockResolvedValue({
                empty: false,
                docs: [{
                    id: 'coalesced-suunto-health',
                    data: () => ({
                        dateCreated: nowMs,
                        dispatchAfterMs: nowMs + 90_000,
                        dispatchedToCloudTask: null,
                        processed: false,
                        userID: 'suunto-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'provider-user',
                    }),
                    ref: { update },
                }],
            });

            await reconcileSleepSyncQueueDispatches(nowMs);
            expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith(
                'coalesced-suunto-health', nowMs, 45,
                expect.objectContaining({ queueDateCreated: nowMs }),
            );
            expect(update).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not write the dispatch marker when deletion starts after Cloud Task enqueue', async () => {
        const nowMs = 1_700_000_000_000;
        const updateUndispatched = vi.fn().mockResolvedValue(undefined);
        const itemRef = { update: updateUndispatched, path: 'sleepSyncQueue/undispatched-item', parent: { id: 'sleepSyncQueue' } };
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
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'undispatched-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 301,
                        userID: 'undispatched-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-user-3',
                    }),
                    ref: itemRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('undispatched-item', 301, undefined, {
            queueRevision: undefined,
            queueDateCreated: 301,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(mockRecursiveDelete).toHaveBeenCalledWith(itemRef);
        expect(updateUndispatched).not.toHaveBeenCalled();
    });

    it('deletes user-owned queue items instead of dispatching when account deletion is active', async () => {
        const nowMs = 1_700_000_000_000;
        const updateDeleted = vi.fn().mockResolvedValue(undefined);
        const deletedRef = { update: updateDeleted, path: 'sleepSyncQueue/deleted-user-item' };
        mockGetUserDeletionGuardState.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'deleted-user-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 401,
                        userID: 'deleted-user-id',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-deleted-user',
                    }),
                    ref: deletedRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'deleted-user-id');
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'deleted-user-item',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(deletedRef);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(updateDeleted).not.toHaveBeenCalled();
    });

    it('deletes malformed queue items without user or provider identity instead of dispatching', async () => {
        const nowMs = 1_700_000_000_000;
        const updateMalformed = vi.fn().mockResolvedValue(undefined);
        const malformedRef = { update: updateMalformed, path: 'sleepSyncQueue/malformed-item' };
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'malformed-item',
                    data: () => ({ dispatchedToCloudTask: null, dateCreated: 501 }),
                    ref: malformedRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
        expect(mockTokenCollectionGroup).not.toHaveBeenCalled();
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'malformed-item',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(malformedRef);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(updateMalformed).not.toHaveBeenCalled();
    });

    it('deletes malformed user-owned queue items without provider identity instead of dispatching', async () => {
        const nowMs = 1_700_000_000_000;
        const updateMalformed = vi.fn().mockResolvedValue(undefined);
        const malformedRef = { update: updateMalformed, path: 'sleepSyncQueue/malformed-user-item' };
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'malformed-user-item',
                    data: () => ({ dispatchedToCloudTask: null, dateCreated: 551, userID: 'user-with-malformed-sleep-job' }),
                    ref: malformedRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
        expect(mockTokenCollectionGroup).not.toHaveBeenCalled();
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'malformed-user-item',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(malformedRef);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(updateMalformed).not.toHaveBeenCalled();
    });

    it('deletes queue items with an invalid dateCreated instead of dispatching a permanently stale task', async () => {
        const nowMs = 1_700_000_000_000;
        const updateMalformed = vi.fn().mockResolvedValue(undefined);
        const malformedRef = { update: updateMalformed, path: 'sleepSyncQueue/malformed-date-item' };
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'malformed-date-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: '601',
                        userID: 'user-with-malformed-date',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-user',
                    }),
                    ref: malformedRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'malformed-date-item',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(malformedRef);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(updateMalformed).not.toHaveBeenCalled();
    });

    it('resolves legacy provider-keyed queue items before dispatching', async () => {
        const nowMs = 1_700_000_000_000;
        const updateLegacy = vi.fn().mockResolvedValue(undefined);
        const legacyRef = { update: updateLegacy, path: 'sleepSyncQueue/legacy-provider-item' };

        const tokenLookupResult = {
            empty: false,
            size: 1,
            docs: [
                {
                    id: 'token-1',
                    ref: {
                        parent: {
                            parent: { id: 'resolved-user-id' },
                        },
                    },
                },
            ],
        };

        mockTokenGet
            .mockResolvedValueOnce(tokenLookupResult)
            .mockResolvedValueOnce(tokenLookupResult);
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'legacy-provider-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 601,
                        provider: 'GarminAPI',
                        providerUserId: 'garmin-provider-user',
                    }),
                    ref: legacyRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockTokenCollectionGroup).toHaveBeenCalledWith('tokens');
        expect(mockTokenWhere).toHaveBeenCalledWith('serviceName', '==', 'garminAPI');
        expect(mockTokenWhere).toHaveBeenCalledWith('userID', '==', 'garmin-provider-user');
        expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'resolved-user-id');
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('legacy-provider-item', 601, undefined, {
            queueRevision: undefined,
            queueDateCreated: 601,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(updateLegacy).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    });

    it('writes a cleanup tombstone when provider identity disappears after Cloud Task enqueue', async () => {
        const nowMs = 1_700_000_000_000;
        const updateLegacy = vi.fn().mockResolvedValue(undefined);
        const legacyRef = { update: updateLegacy, path: 'sleepSyncQueue/provider-disappeared-after-enqueue' };
        mockTokenGet
            .mockResolvedValueOnce({
                empty: false,
                size: 1,
                docs: [
                    {
                        id: 'token-1',
                        ref: {
                            parent: {
                                parent: { id: 'resolved-user-id' },
                            },
                        },
                    },
                ],
            })
            .mockResolvedValueOnce({
                empty: true,
                size: 0,
                docs: [],
            });
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'provider-disappeared-after-enqueue',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 651,
                        provider: 'GarminAPI',
                        providerUserId: 'garmin-provider-user',
                    }),
                    ref: legacyRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('provider-disappeared-after-enqueue', 651, undefined, {
            queueRevision: undefined,
            queueDateCreated: 651,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'provider-disappeared-after-enqueue',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(legacyRef);
        expect(updateLegacy).not.toHaveBeenCalled();
    });

    it('leaves an item in place when dispatcher cleanup tombstone write fails', async () => {
        const nowMs = 1_700_000_000_000;
        const updateLegacy = vi.fn().mockResolvedValue(undefined);
        const legacyRef = { update: updateLegacy, path: 'sleepSyncQueue/tombstone-write-failed' };
        mockMarkQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);
        mockTokenGet
            .mockResolvedValueOnce({
                empty: false,
                size: 1,
                docs: [
                    {
                        id: 'token-1',
                        ref: {
                            parent: {
                                parent: { id: 'resolved-user-id' },
                            },
                        },
                    },
                ],
            })
            .mockResolvedValueOnce({
                empty: true,
                size: 0,
                docs: [],
            });
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'tombstone-write-failed',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 652,
                        provider: 'GarminAPI',
                        providerUserId: 'garmin-provider-user',
                    }),
                    ref: legacyRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('tombstone-write-failed', 652, undefined, {
            queueRevision: undefined,
            queueDateCreated: 652,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'tombstone-write-failed',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
        expect(updateLegacy).not.toHaveBeenCalled();
        expect(mockLoggerError).toHaveBeenCalledWith(
            expect.stringContaining('Failed to delete queue item tombstone-write-failed'),
            expect.any(Error),
        );
    });

    it('deletes legacy provider-keyed queue items when no local token resolves', async () => {
        const nowMs = 1_700_000_000_000;
        const updateLegacy = vi.fn().mockResolvedValue(undefined);
        const legacyRef = { update: updateLegacy, path: 'sleepSyncQueue/orphan-provider-item' };
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'orphan-provider-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 701,
                        provider: 'SuuntoApp',
                        providerUserId: 'orphan-suunto-user',
                    }),
                    ref: legacyRef,
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 1,
            dispatched: 0,
            skippedRecent: 0,
        });
        expect(mockTokenWhere).toHaveBeenCalledWith('serviceName', '==', 'suuntoApp');
        expect(mockTokenWhere).toHaveBeenCalledWith('userName', '==', 'orphan-suunto-user');
        expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'orphan-provider-item',
            'dispatcher_cleanup',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(legacyRef);
        expect(mockEnqueueSleepSyncTask).not.toHaveBeenCalled();
        expect(updateLegacy).not.toHaveBeenCalled();
    });

    it('leaves an item undispatched when deletion guard lookup fails and continues with other candidates', async () => {
        const nowMs = 1_700_000_000_000;
        const updateGuardFailure = vi.fn().mockResolvedValue(undefined);
        const updateHealthy = vi.fn().mockResolvedValue(undefined);
        mockGetUserDeletionGuardState
            .mockRejectedValueOnce(new Error('guard unavailable'))
            .mockResolvedValueOnce({
                userExists: true,
                deletionInProgress: false,
                shouldSkip: false,
            });
        mockQueueGet.mockResolvedValue({
            empty: false,
            docs: [
                {
                    id: 'guard-failure-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 801,
                        userID: 'guard-failure-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-guard-failure',
                    }),
                    ref: { update: updateGuardFailure },
                },
                {
                    id: 'healthy-item',
                    data: () => ({
                        dispatchedToCloudTask: null,
                        dateCreated: 802,
                        userID: 'healthy-user',
                        provider: 'SuuntoApp',
                        providerUserId: 'suunto-healthy',
                    }),
                    ref: { update: updateHealthy },
                },
            ],
        });

        const result = await reconcileSleepSyncQueueDispatches(nowMs);

        expect(result).toEqual({
            inspected: 2,
            dispatched: 1,
            skippedRecent: 0,
        });
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledTimes(1);
        expect(mockEnqueueSleepSyncTask).toHaveBeenCalledWith('healthy-item', 802, undefined, {
            queueRevision: undefined,
            queueDateCreated: 802,
            recoveryTaskKey: `dispatch-${nowMs}`,
        });
        expect(updateGuardFailure).not.toHaveBeenCalled();
        expect(updateHealthy).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
        expect(mockLoggerError).toHaveBeenCalledWith(
            '[SleepSyncDispatcher] Failed to check deletion guard for queue item guard-failure-item and user guard-failure-user; leaving item undispatched for a future run.',
            expect.any(Error),
        );
    });
});
