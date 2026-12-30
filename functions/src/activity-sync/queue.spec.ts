import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ACTIVITY_SYNC_ROUTE_IDS } from '../../../shared/activity-sync-routes';

const {
  mockGet,
  mockSet,
  mockUpdate,
  mockDoc,
  mockCollection,
  mockTransactionGet,
  mockTransactionSet,
  mockTransactionUpdate,
  mockRunTransaction,
  mockEnqueueActivitySyncTask,
  mockGenerateIDFromParts,
  mockGetExpireAtTimestamp,
  mockRecursiveDelete,
  mockGetUserDeletionGuardState,
  mockGetUserDeletionGuardStateInTransaction,
  mockMarkQueueItemDeletedForUserCleanup,
} = vi.hoisted(() => {
  const mockGet = vi.fn();
  const mockSet = vi.fn().mockResolvedValue(undefined);
  const mockUpdate = vi.fn().mockResolvedValue(undefined);
  const mockTransactionGet = vi.fn();
  const mockTransactionSet = vi.fn();
  const mockTransactionUpdate = vi.fn((ref: { update?: (data: unknown) => Promise<void> }, data: unknown) => ref.update?.(data));

  const mockRunTransaction = vi.fn(async (runner: (transaction: {
    get: typeof mockTransactionGet;
    set: typeof mockTransactionSet;
    update: typeof mockTransactionUpdate;
  }) => unknown) => runner({
    get: ((ref: { metadata?: boolean }) => ref.metadata
      ? Promise.resolve({ exists: false, data: () => undefined })
      : mockTransactionGet(ref)) as typeof mockTransactionGet,
    set: mockTransactionSet,
    update: mockTransactionUpdate,
  }));

  const mockDoc = vi.fn(() => ({
    parent: { id: 'activitySyncQueue' },
    get: mockGet,
    set: mockSet,
    update: mockUpdate,
  }));

  const mockCollection = vi.fn(() => ({
    doc: mockDoc,
  }));

  return {
    mockGet,
    mockSet,
    mockUpdate,
    mockDoc,
    mockCollection,
    mockTransactionGet,
    mockTransactionSet,
    mockTransactionUpdate,
    mockRunTransaction,
    mockEnqueueActivitySyncTask: vi.fn().mockResolvedValue(true),
    mockGenerateIDFromParts: vi.fn(async (parts: string[]) => parts.join('__')),
    mockGetExpireAtTimestamp: vi.fn(() => new Date('2026-01-01T00:00:00.000Z')),
    mockRecursiveDelete: vi.fn().mockResolvedValue(undefined),
    mockGetUserDeletionGuardState: vi.fn(),
    mockGetUserDeletionGuardStateInTransaction: vi.fn(),
    mockMarkQueueItemDeletedForUserCleanup: vi.fn(),
  };
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: mockCollection,
    doc: () => ({ metadata: true }),
    runTransaction: mockRunTransaction,
    recursiveDelete: mockRecursiveDelete,
  }),
}));

vi.mock('../utils', () => ({
  enqueueActivitySyncTask: mockEnqueueActivitySyncTask,
  generateIDFromParts: mockGenerateIDFromParts,
}));

vi.mock('../shared/ttl-config', () => ({
  getExpireAtTimestamp: mockGetExpireAtTimestamp,
  TTL_CONFIG: {
    QUEUE_ITEM_IN_DAYS: 14,
  },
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
    UserDeletionGuard: 'user_deletion_guard',
  },
}));

import { buildActivitySyncQueueItemId, enqueueActivitySyncQueueItem } from './queue';

describe('activity-sync/queue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockTransactionGet.mockReset();
    mockTransactionGet.mockResolvedValue({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
    });
    mockDoc.mockReturnValue({ parent: { id: 'activitySyncQueue' }, get: mockGet, set: mockSet, update: mockUpdate });
    mockRunTransaction.mockImplementation(async (runner: (transaction: {
      get: typeof mockTransactionGet;
      set: typeof mockTransactionSet;
      update: typeof mockTransactionUpdate;
    }) => unknown) => runner({
      get: ((ref: { metadata?: boolean }) => ref.metadata
        ? Promise.resolve({ exists: false, data: () => undefined })
        : mockTransactionGet(ref)) as typeof mockTransactionGet,
      set: mockTransactionSet,
      update: mockTransactionUpdate,
    }));
    mockGetUserDeletionGuardStateInTransaction.mockResolvedValue({
      userExists: true,
      deletionInProgress: false,
      shouldSkip: false,
    });
    mockGetUserDeletionGuardState.mockResolvedValue({
      userExists: true,
      deletionInProgress: false,
      shouldSkip: false,
    });
    mockMarkQueueItemDeletedForUserCleanup.mockResolvedValue(true);
    mockTransactionUpdate.mockClear();
  });

  it('builds deterministic queue item IDs', async () => {
    const id = await buildActivitySyncQueueItemId(
      ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      'user-1',
      'event-1',
    );

    expect(id).toBe('activitySync__GarminAPI_to_SuuntoApp__user-1__event-1');
    expect(mockGenerateIDFromParts).toHaveBeenCalledWith([
      'activitySync',
      ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      'user-1',
      'event-1',
    ]);
  });

  it('enqueues a new activity sync queue item and dispatches cloud task', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    mockTransactionGet
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000, dispatchRecoveryGeneration: 1 }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      sourceActivityID: 'activity-1',
      originalFile: {
        path: 'users/user-1/events/event-1/original.fit',
        extension: 'fit',
      },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: true,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
    });
    expect(mockTransactionSet).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      id: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      processed: false,
      dispatchRecoveryGeneration: 1,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      sourceActivityID: 'activity-1',
      manual: false,
      originalFile: expect.objectContaining({ path: 'users/user-1/events/event-1/original.fit' }),
    }));
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      1700000000000,
      undefined,
      { queueDateCreated: 1700000000000, dispatchRecoveryGeneration: 1 },
    );
    expect(mockUpdate).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
  });

  it('does not overwrite a provider-operation claim when the worker starts before the dispatch marker is written', async () => {
    mockTransactionGet
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          processed: false,
          dispatchedToCloudTask: Number.MAX_SAFE_INTEGER - 1,
        }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: true,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockTransactionGet).toHaveBeenCalledTimes(2);
  });

  it('does not stamp a dispatch marker after an initial task commits a retry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    mockTransactionGet
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000,
          dispatchRecoveryGeneration: 1, retryCount: 1, totalRetryCount: 1 }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result.enqueued).toBe(true);
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockTransactionGet).toHaveBeenCalledTimes(2);
  });

  it('returns already_pending when queue item exists and is not processed', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: 123, dateCreated: 1700000000000 }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_pending',
    });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([0, 2])('promotes an unaccepted automatic row with generation %s to a fresh historical task generation', async previousGeneration => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    mockTransactionGet
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          processed: false,
          dateCreated: 1700000000000,
          dispatchedToCloudTask: 123,
          dispatchRecoveryGeneration: previousGeneration,
          resultStatus: 'deferred',
          deferredReason: 'service_reconnect_required',
          routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
          userID: 'user-1',
          eventID: 'event-1',
          sourceServiceName: ServiceNames.GarminAPI,
          destinationServiceName: ServiceNames.SuuntoApp,
        }),
      })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dateCreated: 1700000000001, dispatchedToCloudTask: null, dispatchRecoveryGeneration: previousGeneration + 1 }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit', generation: '42' },
      manual: true,
      deliveryMode: 'historical',
    });

    expect(result.enqueued).toBe(true);
    const promoted = mockTransactionSet.mock.calls[0][1];
    expect(promoted).toMatchObject({
      dateCreated: 1700000000001,
      deliveryMode: 'historical',
      manual: true,
      originalFile: { generation: '42' },
      dispatchedToCloudTask: null,
      dispatchRecoveryGeneration: previousGeneration + 1,
    });
    expect(promoted).not.toHaveProperty('deferredReason');
    expect(promoted).not.toHaveProperty('resultStatus');
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      1700000000001,
      undefined,
      { queueDateCreated: 1700000000001, dispatchRecoveryGeneration: previousGeneration + 1 },
    );
    expect(mockUpdate).toHaveBeenCalledWith({ dispatchedToCloudTask: 1700000000001 });
  });

  it.each([
    { dispatchedToCloudTask: Number.MAX_SAFE_INTEGER - 1, providerOperationStartedAt: 123 },
    { destinationUploadID: 'accepted-upload' },
    { destinationUploadContinuation: { type: 'upload', uploadUrl: 'https://example.invalid' } },
    { resultStatus: 'manual_reconciliation_required' },
  ])('keeps pending provider state out of historical promotion: %j', async providerState => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        processed: false,
        dateCreated: 1700000000000,
        dispatchedToCloudTask: 123,
        routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
        userID: 'user-1',
        eventID: 'event-1',
        sourceServiceName: ServiceNames.GarminAPI,
        destinationServiceName: ServiceNames.SuuntoApp,
        ...providerState,
      }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: true,
      deliveryMode: 'historical',
    });

    expect(result).toMatchObject({ enqueued: false, reason: 'already_pending' });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it('re-dispatches an existing pending item when it was not dispatched to Cloud Tasks', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_pending',
      redispatched: true,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      1700000000000,
    );
    expect(mockUpdate).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
  });

  it.each([2, 3])('reuses the recovered generation without marking a newer generation (%s)', async currentGeneration => {
    mockTransactionGet
      .mockResolvedValueOnce({ exists: true, data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000, dispatchRecoveryGeneration: 2 }) })
      .mockResolvedValueOnce({ exists: true, data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000, dispatchRecoveryGeneration: currentGeneration }) });

    await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledExactlyOnceWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1', 1700000000000, undefined,
      { queueDateCreated: 1700000000000, dispatchRecoveryGeneration: 2 },
    );
    expect(mockUpdate).toHaveBeenCalledTimes(currentGeneration === 2 ? 1 : 0);
  });

  it('leaves a pending row with an active delayed task to guarded reconciliation', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: true, data: () => ({ processed: false, dispatchedToCloudTask: null,
      dateCreated: 1700000000000, dispatchRecoveryGeneration: 2, activitySyncActiveTaskTimestamp: 1700000010000 }) });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp, sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp, userID: 'user-1', eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' }, manual: false,
    });

    expect(result).toMatchObject({ enqueued: false, reason: 'already_pending' });
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('keeps a successful redispatch when a fast worker claims the item first', async () => {
    mockTransactionGet
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
      })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          processed: false,
          dispatchedToCloudTask: Number.MAX_SAFE_INTEGER - 1,
        }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_pending',
      redispatched: true,
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not attach an old redispatch marker to a replaced queue revision', async () => {
    mockTransactionGet
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
      })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000001 }),
      });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual(expect.objectContaining({
      enqueued: false,
      reason: 'already_pending',
    }));
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not mark existing pending item as redispatched when Cloud Task already exists', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_pending',
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      1700000000000,
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('keeps new queue item undispatched when Cloud Task enqueue returns false', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      sourceActivityID: 'activity-1',
      originalFile: {
        path: 'users/user-1/events/event-1/original.fit',
        extension: 'fit',
      },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: true,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
    });
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      expect.any(Number),
      undefined,
      { queueDateCreated: expect.any(Number), dispatchRecoveryGeneration: 1 },
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not write or dispatch queue items when user deletion is active inside the transaction', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockGetUserDeletionGuardStateInTransaction.mockResolvedValueOnce({
      userExists: true,
      deletionInProgress: true,
      shouldSkip: true,
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'user_deleted_or_deleting',
    });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('deletes a newly written item and skips dispatch when deletion starts after the transaction', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockGetUserDeletionGuardState.mockResolvedValueOnce({
      userExists: true,
      deletionInProgress: true,
      shouldSkip: true,
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'user_deleted_or_deleting',
    });
    expect(mockTransactionSet).toHaveBeenCalled();
    expect(mockRecursiveDelete).toHaveBeenCalledWith(expect.any(Object));
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('preserves a newly written item when deletion starts after the transaction but tombstone write fails', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockGetUserDeletionGuardState.mockResolvedValueOnce({
      userExists: true,
      deletionInProgress: true,
      shouldSkip: true,
    });
    mockMarkQueueItemDeletedForUserCleanup.mockResolvedValueOnce(false);

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'user_deleted_or_deleting',
    });
    expect(mockTransactionSet).toHaveBeenCalled();
    expect(mockRecursiveDelete).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not write the dispatch marker when deletion starts after Cloud Task enqueue', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockGetUserDeletionGuardState.mockResolvedValue({
      userExists: true,
      deletionInProgress: false,
      shouldSkip: false,
    });
    mockGetUserDeletionGuardStateInTransaction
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

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'user_deleted_or_deleting',
    });
    expect(mockTransactionSet).toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      expect.any(Number),
      undefined,
      { queueDateCreated: expect.any(Number), dispatchRecoveryGeneration: 1 },
    );
    expect(mockRecursiveDelete).toHaveBeenCalledWith(expect.any(Object));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('deletes and skips redispatching an existing pending item when deletion starts after the transaction', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
    });
    mockGetUserDeletionGuardState.mockResolvedValueOnce({
      userExists: false,
      deletionInProgress: false,
      shouldSkip: true,
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'user_deleted_or_deleting',
    });
    expect(mockRecursiveDelete).toHaveBeenCalledWith(expect.any(Object));
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('fails retryably without dispatch when the post-transaction deletion guard cannot be read', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockGetUserDeletionGuardState.mockRejectedValueOnce(new Error('guard unavailable'));

    await expect(enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    })).rejects.toMatchObject({
      name: 'UserDeletionGuardReadError',
      code: 'unavailable',
    });

    expect(mockTransactionSet).toHaveBeenCalled();
    expect(mockRecursiveDelete).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('returns already_processed for automatic enqueue when an item is already processed', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: true }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_processed',
    });
    expect(mockTransactionSet).not.toHaveBeenCalled();
  });

  it('re-enqueues processed items for manual backfill requests', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: true }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: true,
    });

    expect(result.enqueued).toBe(true);
    expect(mockTransactionSet).toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalled();
  });

  it('does not let a manual backfill overwrite a fail-closed reconciliation marker', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        processed: true,
        resultStatus: 'manual_reconciliation_required',
        destinationUploadID: 'accepted-upload-1',
      }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: true,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'activitySync__GarminAPI_to_SuuntoApp__user-1__event-1',
      reason: 'already_processed',
    });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it('does not re-enqueue a successful provider upload when success metadata is missing', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: true, resultStatus: 'success' }),
    });

    const result = await enqueueActivitySyncQueueItem({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
      userID: 'user-1',
      eventID: 'event-1',
      originalFile: { path: 'p.fit', extension: 'fit' },
      manual: true,
      deliveryMode: 'historical',
    });

    expect(result).toMatchObject({ enqueued: false, reason: 'already_processed' });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });
});
