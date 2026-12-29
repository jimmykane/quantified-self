import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as admin from 'firebase-admin';

const {
    mockLoggerError,
    mockLoggerWarn,
    mockLoggerInfo,
    mockRecursiveDelete,
    mockRunTransaction,
    mockTransactionGet,
    mockTransactionUpdate,
    mockGetUserDeletionGuardStateInTransaction,
    mockMarkQueueItemDeletedForUserCleanup,
} = vi.hoisted(() => {
    const mockTransactionUpdate = vi.fn((ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => ref.update?.(data));
    const mockTransactionGet = vi.fn();

    return {
        mockLoggerError: vi.fn(),
        mockLoggerWarn: vi.fn(),
        mockLoggerInfo: vi.fn(),
        mockRecursiveDelete: vi.fn(),
        mockRunTransaction: vi.fn(async (runner: (transaction: { get: typeof mockTransactionGet, update: typeof mockTransactionUpdate }) => unknown) => runner({
            get: mockTransactionGet,
            update: mockTransactionUpdate,
        })),
        mockTransactionUpdate,
        mockTransactionGet,
        mockGetUserDeletionGuardStateInTransaction: vi.fn(),
        mockMarkQueueItemDeletedForUserCleanup: vi.fn(),
    };
});

vi.mock('firebase-functions/logger', () => ({
    error: mockLoggerError,
    warn: mockLoggerWarn,
    info: mockLoggerInfo,
}));

vi.mock('firebase-admin', () => ({
    firestore: vi.fn(() => ({
        runTransaction: mockRunTransaction,
        recursiveDelete: mockRecursiveDelete,
    })),
}));

vi.mock('../shared/user-deletion-guard', () => ({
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

vi.mock('./cleanup-tombstone', () => ({
    markQueueItemDeletedForUserCleanup: mockMarkQueueItemDeletedForUserCleanup,
    QUEUE_CLEANUP_TOMBSTONE_REASONS: {
        UserDeletionGuard: 'user_deletion_guard',
    },
}));

import {
    markQueueItemDispatchedIfUserActive,
    QueueDispatchMarkerResult,
    QueueItemUserGuardedUpdateResult,
    updateQueueItemIfUserActive,
} from './dispatch-marker';

describe('queue dispatch marker guarded updates', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockRecursiveDelete.mockResolvedValue(undefined);
        mockMarkQueueItemDeletedForUserCleanup.mockResolvedValue(true);
        mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
            userExists: true,
            deletionInProgress: false,
            shouldSkip: false,
        });
        mockTransactionGet.mockResolvedValue({ exists: true, data: () => ({}) });
        mockRunTransaction.mockImplementation(async (runner: (transaction: { get: typeof mockTransactionGet, update: typeof mockTransactionUpdate }) => unknown) => runner({
            get: mockTransactionGet,
            update: mockTransactionUpdate,
        }));
    });

    it('deletes queue item after deletion guard only when cleanup tombstone is written', async () => {
        mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: false,
            deletionInProgress: false,
            shouldSkip: true,
        });

        const queueItemDocument = {
            parent: { id: 'sleepSyncQueue' },
            update: vi.fn(),
        };

        const result = await updateQueueItemIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'sleep-item-1',
            userID: 'deleted-user',
            phase: 'sleep_sync_dispatch_marker',
            updateData: { dispatchedToCloudTask: 123 },
            logPrefix: 'SleepSync',
            actionDescription: 'dispatch marker write',
        });

        expect(result).toBe(QueueItemUserGuardedUpdateResult.SkippedDeletedUser);
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'sleep-item-1',
            'user_deletion_guard',
        );
        expect(mockRecursiveDelete).toHaveBeenCalledWith(queueItemDocument);
    });

    it('preserves queue item when cleanup tombstone write fails after deletion guard trips', async () => {
        mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: false,
            deletionInProgress: false,
            shouldSkip: true,
        });
        mockMarkQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);

        const queueItemDocument = {
            parent: { id: 'sleepSyncQueue' },
            update: vi.fn(),
        };

        const result = await updateQueueItemIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'sleep-item-1',
            userID: 'deleted-user',
            phase: 'sleep_sync_dispatch_marker',
            updateData: { dispatchedToCloudTask: 123 },
            logPrefix: 'SleepSync',
            actionDescription: 'dispatch marker write',
        });

        expect(result).toBe(QueueItemUserGuardedUpdateResult.SkippedDeletedUser);
        expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
            'sleepSyncQueue',
            'sleep-item-1',
            'user_deletion_guard',
        );
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
        expect(mockLoggerError).toHaveBeenCalledWith(
            '[SleepSync] Failed to write cleanup tombstone for queue item sleep-item-1; leaving item in place to avoid missing-doc Cloud Task retries.',
        );
    });

    it('allows a caller to defer deletion cleanup to an exact revision guard', async () => {
        mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
            userExists: true,
            deletionInProgress: true,
            shouldSkip: true,
        });

        const queueItemDocument = {
            parent: { id: 'sleepSyncQueue' },
            update: vi.fn(),
        };

        const result = await updateQueueItemIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'sleep-item-guarded-cleanup',
            userID: 'deleting-user',
            phase: 'sleep_sync_dispatch_marker',
            updateData: { dispatchedToCloudTask: 123 },
            logPrefix: 'SleepSync',
            actionDescription: 'dispatch marker write',
            isCurrent: queueItem => queueItem.revision === 'expected',
            cleanupOnDeletedUser: false,
        });

        expect(result).toBe(QueueItemUserGuardedUpdateResult.SkippedDeletedUser);
        expect(mockMarkQueueItemDeletedForUserCleanup).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('does not mark a queue item that was replaced by a newer revision', async () => {
        mockTransactionGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({ revision: 'newer' }),
        });

        const queueItemDocument = {
            parent: { id: 'wahooAPIWorkoutQueue' },
            update: vi.fn(),
        };

        const result = await updateQueueItemIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'wahoo-item-1',
            userID: 'active-user',
            phase: 'wahoo_queue_dispatch_marker',
            updateData: { dispatchedToCloudTask: 123 },
            logPrefix: 'WahooQueue',
            actionDescription: 'Cloud Task dispatch marker',
            isCurrent: (queueItem) => queueItem.revision === 'expected',
        });

        expect(result).toBe(QueueItemUserGuardedUpdateResult.NotCurrent);
        expect(mockTransactionUpdate).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });

    it('does not update a current queue item after its server-owned authority changes', async () => {
        mockTransactionGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({ revision: 'expected' }),
        });

        const queueItemDocument = {
            parent: { id: 'routeDeliverySyncQueue' },
            update: vi.fn(),
        };

        const isAuthorizedInTransaction = vi.fn().mockResolvedValue(false);

        const result = await updateQueueItemIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'route-delivery-1',
            userID: 'active-user',
            phase: 'route_delivery_source_guard',
            updateData: { dispatchedToCloudTask: 123 },
            logPrefix: 'RouteDeliverySync',
            actionDescription: 'provider operation claim',
            isCurrent: queueItem => queueItem.revision === 'expected',
            isAuthorizedInTransaction,
        });

        expect(result).toBe(QueueItemUserGuardedUpdateResult.NotCurrent);
        expect(isAuthorizedInTransaction).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
        );
        expect(mockTransactionUpdate).not.toHaveBeenCalled();
    });

    it('reports a stale dispatch-marker write as not current rather than user deletion', async () => {
        mockTransactionGet.mockResolvedValueOnce({
            exists: true,
            data: () => ({ dispatchedToCloudTask: 456 }),
        });

        const queueItemDocument = {
            parent: { id: 'activitySyncQueue' },
            update: vi.fn(),
        };

        const result = await markQueueItemDispatchedIfUserActive({
            queueItemDocument: queueItemDocument as unknown as admin.firestore.DocumentReference,
            queueItemId: 'activity-sync-item-1',
            userID: 'active-user',
            phase: 'activity_sync_dispatch_marker',
            dispatchedAtMs: 123,
            logPrefix: 'ActivitySync',
            isCurrent: queueItem => queueItem.dispatchedToCloudTask == null,
        });

        expect(result).toBe(QueueDispatchMarkerResult.NotCurrent);
        expect(mockTransactionUpdate).not.toHaveBeenCalled();
        expect(mockRecursiveDelete).not.toHaveBeenCalled();
    });
});
