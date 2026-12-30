import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER } from '../queue-utils';
import { MAX_PENDING_TASKS } from '../shared/queue-config';
import { ServiceNames } from '@sports-alliance/sports-lib';
import type { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';

const {
  mockLoggerInfo,
  mockLoggerError,
  mockLoggerWarn,
  mockGetCloudTaskQueueDepthForQueue,
  mockEnqueueActivitySyncTask,
  mockActivitySyncTaskExists,
  mockQueueGet,
  mockQueueWhere,
  mockQueueOrderBy,
  mockQueueStartAfter,
  mockQueueLimit,
  mockQueueCollection,
  mockFirestore,
  mockRecursiveDelete,
  mockGetUserDeletionGuardState,
  mockGetUserDeletionGuardStateInTransaction,
  mockMarkQueueItemDeletedForUserCleanup,
} = vi.hoisted(() => {
  const mockLoggerInfo = vi.fn();
  const mockLoggerError = vi.fn();
  const mockLoggerWarn = vi.fn();
  const mockGetCloudTaskQueueDepthForQueue = vi.fn();
  const mockEnqueueActivitySyncTask = vi.fn();
  const mockActivitySyncTaskExists = vi.fn();
  const mockQueueGet = vi.fn();
  const mockQueueWhere = vi.fn();
  const mockQueueOrderBy = vi.fn();
  const mockQueueStartAfter = vi.fn();
  const mockQueueLimit = vi.fn();
  const mockQueueCollection = vi.fn();
  const mockRecursiveDelete = vi.fn();
  const mockMarkQueueItemDeletedForUserCleanup = vi.fn();

  let transactionTail = Promise.resolve();

  const mockRunTransaction = vi.fn(<T>(runner: (transaction: {
    get: (ref: { currentData?: Record<string, unknown> }) => Promise<{
      exists: boolean;
      data: () => Record<string, unknown>;
    }>;
    update: (ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => Promise<void> | void;
  }) => T | Promise<T>) => {
    const result = transactionTail.then(() => runner({
      get: async ref => ({
        exists: true,
        data: () => ref.currentData || { processed: false, dispatchedToCloudTask: null },
      }),
      update: (ref, data) => ref.update?.(data),
    }));

    transactionTail = result.then(() => undefined, () => undefined);

    return result;
  });

  const mockFirestore = vi.fn(() => ({
    collection: mockQueueCollection,
    recursiveDelete: mockRecursiveDelete,
    runTransaction: mockRunTransaction,
  }));

  const mockGetUserDeletionGuardState = vi.fn();
  const mockGetUserDeletionGuardStateInTransaction = vi.fn();

  return {
    mockLoggerInfo,
    mockLoggerError,
    mockLoggerWarn,
    mockGetCloudTaskQueueDepthForQueue,
    mockEnqueueActivitySyncTask,
    mockActivitySyncTaskExists,
    mockQueueGet,
    mockQueueWhere,
    mockQueueOrderBy,
    mockQueueStartAfter,
    mockQueueLimit,
    mockQueueCollection,
    mockFirestore,
    mockRecursiveDelete,
    mockGetUserDeletionGuardState,
    mockGetUserDeletionGuardStateInTransaction,
    mockMarkQueueItemDeletedForUserCleanup,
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
  info: mockLoggerInfo,
  error: mockLoggerError,
  warn: mockLoggerWarn,
}));

vi.mock('firebase-admin', () => ({
  firestore: mockFirestore,
}));

vi.mock('../config', () => ({
  config: {
    cloudtasks: {
      activitySyncQueue: 'processActivitySyncTask',
    },
  },
}));

vi.mock('../utils', () => ({
  enqueueActivitySyncTask: mockEnqueueActivitySyncTask,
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
    UserDeletionGuard: 'user_deletion_guard',
  },
}));

vi.mock('./monitoring-probe', () => ({ observeActivityDeliveryQueue: vi.fn(), recordActivityDeliveryQueueUnavailable: vi.fn() }));

import { observeActivityDeliveryQueue, recordActivityDeliveryQueueUnavailable } from './monitoring-probe';
import { dispatchActivitySyncQueue, reconcileActivitySyncQueueDispatches as reconcile } from './dispatcher';

const reconcileActivitySyncQueueDispatches = (nowMs: number) => reconcile(nowMs, undefined, {
  enqueue: mockEnqueueActivitySyncTask, taskExists: mockActivitySyncTaskExists, queueDepth: mockGetCloudTaskQueueDepthForQueue,
});

type RecoveryRow = Omit<Partial<ActivitySyncQueueItemInterface>, 'processed'> & { processed?: boolean };

describe('activity-sync/dispatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCloudTaskQueueDepthForQueue.mockResolvedValue(0);
    mockEnqueueActivitySyncTask.mockReset().mockResolvedValue(true);
    mockActivitySyncTaskExists.mockReset().mockResolvedValue(false);
    mockRecursiveDelete.mockResolvedValue(undefined);
    mockMarkQueueItemDeletedForUserCleanup.mockResolvedValue(true);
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
      where: mockQueueWhere,
      orderBy: mockQueueOrderBy,
      startAfter: mockQueueStartAfter,
      limit: mockQueueLimit,
      get: mockQueueGet,
    };

    mockQueueCollection.mockReturnValue(queryChain);
    mockQueueWhere.mockReturnValue(queryChain);
    mockQueueOrderBy.mockReturnValue(queryChain);
    mockQueueStartAfter.mockReturnValue(queryChain);
    mockQueueLimit.mockReturnValue(queryChain);
    mockQueueGet.mockResolvedValue({
      empty: true,
      docs: [],
    });
  });

  it('skips reconciliation when Cloud Tasks queue is already at capacity', async () => {
    mockGetCloudTaskQueueDepthForQueue.mockResolvedValue(MAX_PENDING_TASKS);

    const result = await reconcileActivitySyncQueueDispatches(1_700_000_000_000);

    expect(result).toEqual({
      inspected: 0,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockQueueCollection).not.toHaveBeenCalled();
  });

  it('keeps the scheduled dispatcher failure even when monitoring also fails', async () => {
    const error = new Error('private dispatch error');
    mockGetCloudTaskQueueDepthForQueue.mockRejectedValueOnce(error);
    vi.mocked(observeActivityDeliveryQueue).mockRejectedValueOnce(new Error('private observation error'));
    await expect((dispatchActivitySyncQueue as unknown as () => Promise<void>)()).rejects.toBe(error);
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'dispatch_run', outcome: 'failed' }));
    expect(observeActivityDeliveryQueue).toHaveBeenCalledOnce();
    expect(recordActivityDeliveryQueueUnavailable).toHaveBeenCalledOnce();
  });

  it('observes the existing native depth without fetching it twice or changing idle dispatch', async () => {
    vi.mocked(observeActivityDeliveryQueue).mockResolvedValueOnce(undefined);
    await (dispatchActivitySyncQueue as unknown as () => Promise<void>)();
    expect(mockGetCloudTaskQueueDepthForQueue).toHaveBeenCalledOnce();
    expect(observeActivityDeliveryQueue).toHaveBeenCalledWith(expect.anything(), expect.any(Function), 0);
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'dispatch_run', outcome: 'completed' }));
  });

  it('dispatches undispatched and stale queue items and skips recent ones', async () => {
    const nowMs = 1_700_000_000_000;
    const updateUndispatched = vi.fn().mockResolvedValue(undefined);
    const updateStale = vi.fn().mockResolvedValue(undefined);
    const updateRecent = vi.fn().mockResolvedValue(undefined);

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
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 101, userID: 'undispatched-user' }),
          ref: {
            update: updateUndispatched,
            currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 101 },
          },
        },
        {
          id: 'stale-item',
          data: () => ({ dispatchedToCloudTask: nowMs - (3 * 60 * 60 * 1000), dateCreated: 102, userID: 'stale-user' }),
          ref: {
            update: updateStale,
            currentData: {
              processed: false,
              dispatchedToCloudTask: nowMs - (3 * 60 * 60 * 1000),
              dateCreated: 102,
            },
          },
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 3,
      dispatched: 2,
      skippedRecent: 1,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledTimes(2);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('undispatched-item', 101);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('stale-item', 102, undefined, { queueDateCreated: 102, dispatchRecoveryGeneration: 1 });
    expect(updateUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    expect(updateStale).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs, dispatchRecoveryGeneration: 1, activitySyncRecoveryAttemptAt: nowMs, activitySyncActiveTaskTimestamp: null });
    expect(updateRecent).not.toHaveBeenCalled();
  });

  it('does not overwrite a provider-operation claim after Cloud Task enqueue', async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [{
        id: 'claimed-after-enqueue',
        data: () => ({ dispatchedToCloudTask: null, dateCreated: 100, userID: 'user-1' }),
        ref: {
          update,
          currentData: {
            processed: false,
            dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
            dateCreated: 100,
          },
        },
      }],
    });

    const result = await reconcileActivitySyncQueueDispatches(1_700_000_000_000);

    expect(result).toEqual({ inspected: 1, dispatched: 0, skippedRecent: 0 });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not redispatch an active provider operation claim', async () => {
    const nowMs = 1_700_000_000_000;
    const update = vi.fn().mockResolvedValue(undefined);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [{
        id: 'provider-operation-in-flight',
        data: () => ({
          dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
          providerOperationStartedAt: nowMs - (10 * 60 * 1000),
          dateCreated: 100,
          userID: 'user-1',
        }),
        ref: { update },
      }],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({ inspected: 1, dispatched: 0, skippedRecent: 1 });
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not bypass the configured delay for a scheduled provider status poll', async () => {
    const nowMs = 1_700_000_000_000;
    const update = vi.fn().mockResolvedValue(undefined);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [{
        id: 'pending-provider-status-poll',
        data: () => ({
          dispatchedToCloudTask: nowMs + (4 * 60 * 60 * 1000),
          dateCreated: 100,
          userID: 'user-1',
        }),
        ref: { update },
      }],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({ inspected: 1, dispatched: 0, skippedRecent: 1 });
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('redispatches a stale provider operation claim without replacing its resume marker', async () => {
    const nowMs = 1_700_000_000_000;
    const update = vi.fn().mockResolvedValue(undefined);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [{
        id: 'stale-provider-operation',
        data: () => ({
          dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
          providerOperationStartedAt: nowMs - (3 * 60 * 60 * 1000),
          dateCreated: 100,
          userID: 'user-1',
        }),
        ref: { update, currentData: {
          processed: false, dateCreated: 100,
          dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
          providerOperationStartedAt: nowMs - (3 * 60 * 60 * 1000),
        } },
      }],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({ inspected: 1, dispatched: 1, skippedRecent: 0 });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('stale-provider-operation', 100, undefined, { queueDateCreated: 100, dispatchRecoveryGeneration: 1 });
    expect(update).toHaveBeenCalledWith({ dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      dispatchRecoveryGeneration: 1, activitySyncRecoveryAttemptAt: nowMs, activitySyncActiveTaskTimestamp: null });
  });

  it('continues processing other candidates when dispatching one item fails', async () => {
    const nowMs = 1_700_000_000_000;
    const updateFirst = vi.fn().mockResolvedValue(undefined);
    const updateSecond = vi.fn().mockResolvedValue(undefined);
    mockEnqueueActivitySyncTask
      .mockRejectedValueOnce(new Error('task creation failed'))
      .mockResolvedValueOnce(true);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'first-item',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 201, userID: 'first-user' }),
          ref: { update: updateFirst },
        },
        {
          id: 'second-item',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 202, userID: 'second-user' }),
          ref: {
            update: updateSecond,
            currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 202 },
          },
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 2,
      dispatched: 1,
      skippedRecent: 0,
    });
    expect(updateFirst).not.toHaveBeenCalled();
    expect(updateSecond).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    expect(mockLoggerError).toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'dispatch_run', outcome: 'failed' }));
  });

  it('does not mark queue item as dispatched when a deduplicated Cloud Task is still live', async () => {
    const nowMs = 1_700_000_000_000;
    const updateUndispatched = vi.fn().mockResolvedValue(undefined);
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);
    mockActivitySyncTaskExists.mockResolvedValueOnce(true);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'undispatched-item',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 301, userID: 'undispatched-user' }),
          ref: { update: updateUndispatched },
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 1,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('undispatched-item', 301);
    expect(updateUndispatched).not.toHaveBeenCalled();
    expect(mockLoggerInfo).not.toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'dispatch_run', outcome: 'failed' }));
  });

  function recoveryRow(nowMs: number, overrides: RecoveryRow = {}) {
    const currentData: RecoveryRow = {
      processed: false, dateCreated: 101, userID: 'user-1',
      dispatchedToCloudTask: nowMs - 3 * 60 * 60 * 1000, ...overrides,
    };

    const update = vi.fn(async (patch: RecoveryRow) => { Object.assign(currentData, patch); });
    const doc = { id: 'recovery-item', data: () => ({ ...currentData }), ref: { currentData, update } };

    mockQueueGet.mockResolvedValue({ empty: false, docs: [doc] });

    return { currentData, doc, update };
  }

  it('recovers an undispatched item after ALREADY_EXISTS when no named task is live', async () => {
    const nowMs = 1_700_000_000_000;
    const { currentData } = recoveryRow(nowMs, { dispatchedToCloudTask: null });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);

    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 1 });
    expect(mockEnqueueActivitySyncTask.mock.calls).toEqual([
      ['recovery-item', 101],
      ['recovery-item', 101, undefined, { queueDateCreated: 101, dispatchRecoveryGeneration: 1 }],
    ]);
    expect(currentData).toMatchObject({ dispatchedToCloudTask: nowMs, dispatchRecoveryGeneration: 1 });
  });

  it('does not supersede a live retry for a stale item', async () => {
    const nowMs = 1_700_000_000_000;
    const { update } = recoveryRow(nowMs);
    mockActivitySyncTaskExists.mockResolvedValueOnce(true);
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([ServiceNames.COROSAPI, ServiceNames.WahooAPI])('preserves a live overdue %s poll and recovers it only after the task disappears', async destinationServiceName => {
    const nowMs = 1_700_000_000_000;
    const due = nowMs - 3 * 60 * 60 * 1000;
    const { currentData, update } = recoveryRow(nowMs, { destinationServiceName, destinationUploadID: 'accepted', destinationProviderUserID: 'pinned', dispatchRecoveryGeneration: 2 });
    mockActivitySyncTaskExists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(mockActivitySyncTaskExists).toHaveBeenCalledWith('recovery-item', due, 2);
    expect(update).not.toHaveBeenCalled();
    await expect(reconcileActivitySyncQueueDispatches(nowMs + 1)).resolves.toMatchObject({ dispatched: 1 });
    expect(currentData).toMatchObject({ destinationUploadID: 'accepted', destinationProviderUserID: 'pinned', dispatchRecoveryGeneration: 3 });
  });

  it.each([ServiceNames.COROSAPI, ServiceNames.WahooAPI])('preserves a live %s delayed retry after the retry transition clears its deadline', async destinationServiceName => {
    const nowMs = 1_700_000_000_000;
    const activeTaskTimestamp = nowMs - 15 * 60 * 1000;

    const { currentData, update } = recoveryRow(nowMs, {
      destinationServiceName, destinationUploadID: 'accepted', destinationProviderUserID: 'pinned',
      dispatchRecoveryGeneration: 2, dispatchedToCloudTask: null, activitySyncActiveTaskTimestamp: activeTaskTimestamp,
    });

    mockActivitySyncTaskExists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(mockActivitySyncTaskExists).toHaveBeenCalledWith('recovery-item', activeTaskTimestamp, 2);
    expect(update).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(currentData).toMatchObject({ dispatchedToCloudTask: null, dispatchRecoveryGeneration: 2, activitySyncActiveTaskTimestamp: activeTaskTimestamp });

    await expect(reconcileActivitySyncQueueDispatches(nowMs + 30 * 60 * 1000)).resolves.toMatchObject({ dispatched: 1 });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledExactlyOnceWith('recovery-item', 101, undefined, { queueDateCreated: 101, dispatchRecoveryGeneration: 3 });
    expect(currentData).toMatchObject({ dispatchRecoveryGeneration: 3, activitySyncActiveTaskTimestamp: null, destinationUploadID: 'accepted' });
  });

  it('checks a legacy delayed task with no recovery generation before attempting the original name', async () => {
    const nowMs = 1_700_000_000_000;
    const activeTaskTimestamp = nowMs - 15 * 60_000;
    const { update } = recoveryRow(nowMs, { dispatchedToCloudTask: null, activitySyncActiveTaskTimestamp: activeTaskTimestamp });
    mockActivitySyncTaskExists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(mockActivitySyncTaskExists).toHaveBeenCalledWith('recovery-item', activeTaskTimestamp, 0);
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('does not reserve recovery if the active delayed task changed during its liveness checks', async () => {
    const nowMs = 1_700_000_000_000;
    const { currentData, update } = recoveryRow(nowMs, { dispatchedToCloudTask: null, dispatchRecoveryGeneration: 2, activitySyncActiveTaskTimestamp: nowMs - 1000 });
    mockActivitySyncTaskExists.mockImplementationOnce(async () => {
      currentData.activitySyncActiveTaskTimestamp = nowMs;

      return false;
    });
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([{ retryCount: 1, totalRetryCount: 1 }, { retryCount: 0, totalRetryCount: 1 }])('does not replace an initial task that commits retry state during its missing-task lookup: %j', async retryState => {
    const nowMs = 1_700_000_000_000;
    const { currentData, update } = recoveryRow(nowMs, { dispatchedToCloudTask: null, dispatchRecoveryGeneration: 1, retryCount: 0, totalRetryCount: 0 });
    mockActivitySyncTaskExists.mockImplementationOnce(async () => {
      Object.assign(currentData, retryState);

      return false;
    });
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(currentData).toMatchObject({ dispatchRecoveryGeneration: 1, dispatchedToCloudTask: null, ...retryState });

    mockActivitySyncTaskExists.mockResolvedValueOnce(true);
    await expect(reconcileActivitySyncQueueDispatches(nowMs + 30 * 60 * 1000)).resolves.toMatchObject({ dispatched: 0 });
    expect(mockActivitySyncTaskExists).toHaveBeenLastCalledWith('recovery-item', 101, 1);
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it('reserves only one generation for concurrent dispatchers reading the same stale snapshot', async () => {
    const nowMs = 1_700_000_000_000;
    const { doc, currentData, update } = recoveryRow(nowMs);
    const snapshot = { ...currentData };
    mockQueueGet.mockResolvedValue({ empty: false, docs: [{ ...doc, data: () => snapshot }] });
    const outcomes = await Promise.all([reconcileActivitySyncQueueDispatches(nowMs), reconcileActivitySyncQueueDispatches(nowMs + 1)]);
    expect(outcomes.map(result => result.dispatched).sort()).toEqual([0, 1]);
    expect(update).toHaveBeenCalledOnce();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
    expect(currentData.dispatchRecoveryGeneration).toBe(1);
  });

  it.each([
    { processed: true },
    { dateCreated: 102 },
    { dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, providerOperationStartedAt: 1_700_000_000_000 },
    { dispatchedToCloudTask: 1_700_000_060_000 },
    { dispatchRecoveryGeneration: 9 },
  ])('does not enqueue from a stale scan after the queue row changes: %j', async patch => {
    const nowMs = 1_700_000_000_000;
    const { doc, currentData, update } = recoveryRow(nowMs);
    const snapshot = { ...currentData };
    Object.assign(currentData, patch);
    mockQueueGet.mockResolvedValue({ empty: false, docs: [{ ...doc, data: () => snapshot }] });
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([false, true])('restores eligibility after a failed enqueue (provider claim: %s)', async claim => {
    const nowMs = 1_700_000_000_000;
    const marker = claim ? PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER : nowMs - 3 * 60 * 60 * 1000;
    const { currentData } = recoveryRow(nowMs, { dispatchedToCloudTask: marker, providerOperationStartedAt: claim ? nowMs - 3 * 60 * 60 * 1000 : null });
    mockEnqueueActivitySyncTask.mockRejectedValueOnce(new Error('enqueue unavailable'));
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(currentData).toMatchObject({ dispatchedToCloudTask: marker, dispatchRecoveryGeneration: 1, activitySyncRecoveryAttemptAt: null });
    await expect(reconcileActivitySyncQueueDispatches(nowMs + 30 * 60 * 1000)).resolves.toMatchObject({ dispatched: 1 });
    expect(mockEnqueueActivitySyncTask).toHaveBeenLastCalledWith('recovery-item', 101, undefined, { queueDateCreated: 101, dispatchRecoveryGeneration: 2 });
  });

  it('keeps an uncertain enqueue from rolling back a provider claim acquired by its worker', async () => {
    const nowMs = 1_700_000_000_000;
    const { currentData } = recoveryRow(nowMs);
    mockEnqueueActivitySyncTask.mockImplementationOnce(async () => {
      Object.assign(currentData, { dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, providerOperationStartedAt: nowMs });
      throw new Error('lost enqueue response');
    });
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 0 });
    expect(currentData).toMatchObject({ dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, providerOperationStartedAt: nowMs, dispatchRecoveryGeneration: 1 });
  });

  it('retains a reservation when a retried enqueue deduplicates against its live recovery task', async () => {
    const nowMs = 1_700_000_000_000;
    const { currentData } = recoveryRow(nowMs);
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);
    mockActivitySyncTaskExists.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 1 });
    expect(currentData).toMatchObject({ dispatchedToCloudTask: nowMs, dispatchRecoveryGeneration: 1 });
  });

  it('throttles redispatch of an already recovered stale provider claim', async () => {
    const nowMs = 1_700_000_000_000;
    recoveryRow(nowMs, { dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER, providerOperationStartedAt: nowMs - 3 * 60 * 60 * 1000 });
    await expect(reconcileActivitySyncQueueDispatches(nowMs)).resolves.toMatchObject({ dispatched: 1 });
    await expect(reconcileActivitySyncQueueDispatches(nowMs + 30 * 60 * 1000)).resolves.toMatchObject({ dispatched: 0, skippedRecent: 1 });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
  });

  it('does not write the dispatch marker when deletion starts after Cloud Task enqueue', async () => {
    const nowMs = 1_700_000_000_000;
    const updateUndispatched = vi.fn().mockResolvedValue(undefined);
    const itemRef = { update: updateUndispatched, path: 'activitySyncQueue/undispatched-item', parent: { id: 'activitySyncQueue' } };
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
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 301, userID: 'undispatched-user' }),
          ref: itemRef,
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 1,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('undispatched-item', 301);
    expect(mockRecursiveDelete).toHaveBeenCalledWith(itemRef);
    expect(updateUndispatched).not.toHaveBeenCalled();
  });

  it('paginates a stable queue window so older undispatched items outside the first page still dispatch', async () => {
    const nowMs = 1_700_000_000_000;
    const recentDispatchedAt = nowMs - (10 * 60 * 1000);

    const firstPageRecentDocs = Array.from({ length: 100 }, (_, index) => ({
      id: `recent-item-${index}`,
      data: () => ({ dispatchedToCloudTask: recentDispatchedAt, dateCreated: index, userID: `recent-user-${index}` }),
      ref: { update: vi.fn().mockResolvedValue(undefined) },
    }));

    const updateOlderUndispatched = vi.fn().mockResolvedValue(undefined);

    const olderUndispatchedDoc = {
      id: 'older-undispatched-item',
      data: () => ({ dispatchedToCloudTask: null, dateCreated: 999, userID: 'older-undispatched-user' }),
      ref: {
        update: updateOlderUndispatched,
        currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 999 },
      },
    };

    mockQueueGet
      .mockResolvedValueOnce({
        empty: false,
        docs: firstPageRecentDocs,
      })
      .mockResolvedValueOnce({
        empty: false,
        docs: [olderUndispatchedDoc],
      });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 101,
      dispatched: 1,
      skippedRecent: 100,
    });
    expect(mockQueueOrderBy).toHaveBeenCalledWith('dateCreated', 'asc');
    expect(mockQueueStartAfter).toHaveBeenCalled();
    expect(mockQueueGet).toHaveBeenCalledTimes(2);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('older-undispatched-item', 999);
    expect(updateOlderUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
  });

  it('pages past future COROS polls and Wahoo quota waits so they do not starve newer undispatched work', async () => {
    const nowMs = 1_700_000_000_000;

    const scheduledPollPages = Array.from({ length: 5 }, (_, pageIndex) => ({
      empty: false,
      docs: Array.from({ length: 100 }, (_, itemIndex) => {
        const index = (pageIndex * 100) + itemIndex;

        return {
          id: `scheduled-provider-poll-${index}`,
          data: () => ({
            dispatchedToCloudTask: nowMs + (15 * 60 * 1000),
            dateCreated: index,
            userID: `provider-user-${index}`,
            destinationServiceName: index % 2 === 0 ? 'corosAPI' : 'wahooAPI',
            ...(index % 6 !== 3 ? { destinationUploadID: `provider-upload-${index}` } : {}),
            ...(index % 2 === 0 ? { destinationProviderUserID: `coros-provider-user-${index}` } : {}),
          }),
          ref: { update: vi.fn().mockResolvedValue(undefined) },
        };
      }),
    }));

    const updateUndispatched = vi.fn().mockResolvedValue(undefined);

    const undispatchedDoc = {
      id: 'newer-undispatched-item',
      data: () => ({
        dispatchedToCloudTask: null,
        dateCreated: 999,
        userID: 'newer-user',
      }),
      ref: {
        update: updateUndispatched,
        currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 999 },
      },
    };

    mockQueueGet
      .mockResolvedValueOnce(scheduledPollPages[0])
      .mockResolvedValueOnce(scheduledPollPages[1])
      .mockResolvedValueOnce(scheduledPollPages[2])
      .mockResolvedValueOnce(scheduledPollPages[3])
      .mockResolvedValueOnce(scheduledPollPages[4])
      .mockResolvedValueOnce({ empty: false, docs: [undispatchedDoc] });

    try {
      const result = await reconcileActivitySyncQueueDispatches(nowMs);

      expect(result).toEqual({
        inspected: 501,
        dispatched: 1,
        skippedRecent: 500,
      });
      expect(mockQueueGet).toHaveBeenCalledTimes(6);
      expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('newer-undispatched-item', 999);
      expect(updateUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    } finally {
      mockQueueGet.mockReset();
    }
  });

  it('keeps full-size reads while paging past future polls near the candidate limit', async () => {
    const nowMs = 1_700_000_000_000;
    const recentDispatchedAt = nowMs - (10 * 60 * 1000);

    const recentPages = Array.from({ length: 4 }, (_, pageIndex) => ({
      empty: false,
      docs: Array.from({ length: 100 }, (_, itemIndex) => {
        const index = (pageIndex * 100) + itemIndex;

        return {
          id: `recent-item-${index}`,
          data: () => ({
            dispatchedToCloudTask: recentDispatchedAt,
            dateCreated: index,
            userID: `recent-user-${index}`,
          }),
          ref: { update: vi.fn().mockResolvedValue(undefined) },
        };
      }),
    }));

    const nearLimitPage = {
      empty: false,
      docs: [
        ...Array.from({ length: 99 }, (_, index) => ({
          id: `near-limit-recent-item-${index}`,
          data: () => ({
            dispatchedToCloudTask: recentDispatchedAt,
            dateCreated: 400 + index,
            userID: `near-limit-user-${index}`,
          }),
          ref: { update: vi.fn().mockResolvedValue(undefined) },
        })),
        {
          id: 'near-limit-future-poll',
          data: () => ({
            dispatchedToCloudTask: nowMs + (15 * 60 * 1000),
            dateCreated: 499,
            userID: 'near-limit-provider-user',
            destinationServiceName: 'wahooAPI',
            destinationUploadID: 'near-limit-upload',
          }),
          ref: { update: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    };

    const futurePollPage = {
      empty: false,
      docs: Array.from({ length: 100 }, (_, index) => ({
        id: `future-poll-${index}`,
        data: () => ({
          dispatchedToCloudTask: nowMs + (15 * 60 * 1000),
          dateCreated: 500 + index,
          userID: `provider-user-${index}`,
          destinationServiceName: index % 2 === 0 ? 'corosAPI' : 'wahooAPI',
          destinationUploadID: `provider-upload-${index}`,
          ...(index % 2 === 0 ? { destinationProviderUserID: `coros-provider-user-${index}` } : {}),
        }),
        ref: { update: vi.fn().mockResolvedValue(undefined) },
      })),
    };

    const updateUndispatched = vi.fn().mockResolvedValue(undefined);

    const undispatchedDocs = Array.from({ length: 100 }, (_, index) => ({
      id: `newer-undispatched-item-${index}`,
      data: () => ({
        dispatchedToCloudTask: null,
        dateCreated: 600 + index,
        userID: `newer-user-${index}`,
      }),
      ref: {
        update: index === 0 ? updateUndispatched : vi.fn().mockResolvedValue(undefined),
        currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 600 + index },
      },
    }));

    mockQueueGet
      .mockResolvedValueOnce(recentPages[0])
      .mockResolvedValueOnce(recentPages[1])
      .mockResolvedValueOnce(recentPages[2])
      .mockResolvedValueOnce(recentPages[3])
      .mockResolvedValueOnce(nearLimitPage)
      .mockResolvedValueOnce(futurePollPage)
      .mockResolvedValueOnce({ empty: false, docs: undispatchedDocs });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 700,
      dispatched: 1,
      skippedRecent: 600,
    });
    expect(mockQueueLimit).toHaveBeenCalledTimes(7);
    expect(mockQueueLimit.mock.calls.every(([limit]) => limit === 100)).toBe(true);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledTimes(1);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('newer-undispatched-item-0', 600);
    expect(updateUndispatched).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
  });

  it('deletes user-owned queue items instead of dispatching when account deletion is active', async () => {
    const nowMs = 1_700_000_000_000;
    const updateDeleted = vi.fn().mockResolvedValue(undefined);
    const deletedRef = { update: updateDeleted, path: 'activitySyncQueue/deleted-user-item' };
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
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 401, userID: 'deleted-user-id' }),
          ref: deletedRef,
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 1,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockGetUserDeletionGuardState).toHaveBeenCalledWith(expect.anything(), 'deleted-user-id');
    expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
      'activitySyncQueue',
      'deleted-user-item',
      'dispatcher_cleanup',
    );
    expect(mockRecursiveDelete).toHaveBeenCalledWith(deletedRef);
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(updateDeleted).not.toHaveBeenCalled();
  });

  it('deletes malformed queue items without a userID instead of dispatching them', async () => {
    const nowMs = 1_700_000_000_000;
    const updateMalformed = vi.fn().mockResolvedValue(undefined);
    const malformedRef = { update: updateMalformed, path: 'activitySyncQueue/malformed-item' };
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'malformed-item',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 601 }),
          ref: malformedRef,
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 1,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockGetUserDeletionGuardState).not.toHaveBeenCalled();
    expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
      'activitySyncQueue',
      'malformed-item',
      'dispatcher_cleanup',
    );
    expect(mockRecursiveDelete).toHaveBeenCalledWith(malformedRef);
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(updateMalformed).not.toHaveBeenCalled();
  });

  it('leaves an item in place when dispatcher cleanup tombstone write fails', async () => {
    const nowMs = 1_700_000_000_000;
    const updateMalformed = vi.fn().mockResolvedValue(undefined);
    const malformedRef = { update: updateMalformed, path: 'activitySyncQueue/tombstone-write-failed' };
    mockMarkQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);
    mockQueueGet.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'tombstone-write-failed',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 602 }),
          ref: malformedRef,
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 1,
      dispatched: 0,
      skippedRecent: 0,
    });
    expect(mockMarkQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
      'activitySyncQueue',
      'tombstone-write-failed',
      'dispatcher_cleanup',
    );
    expect(mockRecursiveDelete).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(updateMalformed).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[ActivitySyncDispatcher] Failed to write cleanup tombstone for tombstone-write-failed; leaving queue item in place to avoid missing-doc Cloud Task retries.',
    );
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
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 501, userID: 'guard-failure-user' }),
          ref: { update: updateGuardFailure },
        },
        {
          id: 'healthy-item',
          data: () => ({ dispatchedToCloudTask: null, dateCreated: 502, userID: 'healthy-user' }),
          ref: {
            update: updateHealthy,
            currentData: { processed: false, dispatchedToCloudTask: null, dateCreated: 502 },
          },
        },
      ],
    });

    const result = await reconcileActivitySyncQueueDispatches(nowMs);

    expect(result).toEqual({
      inspected: 2,
      dispatched: 1,
      skippedRecent: 0,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledTimes(1);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('healthy-item', 502);
    expect(updateGuardFailure).not.toHaveBeenCalled();
    expect(updateHealthy).toHaveBeenCalledWith({ dispatchedToCloudTask: nowMs });
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[ActivitySyncDispatcher] Failed to check deletion guard for queue item guard-failure-item and user guard-failure-user; leaving item undispatched for a future run.',
      expect.any(Error),
    );
  });
});
