import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '../../../shared/route-delivery-sync-routes';
import * as logger from 'firebase-functions/logger';
import { withHistoryExecution } from '../connection-history/context';
import { HistoryLifecycleChangedError, type HistoryExecution } from '../connection-history/execution';

vi.unmock('@sports-alliance/sports-lib');

const {
  mockGet,
  mockSet,
  mockUpdate,
  mockDoc,
  mockCollection,
  mockTransactionGet,
  mockTransactionSet,
  mockRunTransaction,
  mockEnqueueRouteDeliverySyncTask,
  mockGenerateIDFromParts,
  mockGetExpireAtTimestamp,
  mockRecursiveDelete,
  mockGetUserDeletionGuardState,
  mockGetUserDeletionGuardStateInTransaction,
  mockMarkQueueItemDeletedForUserCleanup,
  mockRecheckSourceLifecycleInTransaction,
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
    get: mockTransactionGet,
    set: mockTransactionSet,
    update: mockTransactionUpdate,
  }));

  const mockDoc = vi.fn(() => ({
    parent: { id: 'routeDeliverySyncQueue' },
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
    mockEnqueueRouteDeliverySyncTask: vi.fn().mockResolvedValue(true),
    mockGenerateIDFromParts: vi.fn(async (parts: string[]) => parts.join('__')),
    mockGetExpireAtTimestamp: vi.fn(() => new Date('2026-01-01T00:00:00.000Z')),
    mockRecursiveDelete: vi.fn().mockResolvedValue(undefined),
    mockGetUserDeletionGuardState: vi.fn(),
    mockGetUserDeletionGuardStateInTransaction: vi.fn(),
    mockMarkQueueItemDeletedForUserCleanup: vi.fn(),
    mockRecheckSourceLifecycleInTransaction: vi.fn(),
  };
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: mockCollection,
    runTransaction: mockRunTransaction,
    recursiveDelete: mockRecursiveDelete,
  }),
}));

vi.mock('../utils', () => ({
  enqueueRouteDeliverySyncTask: mockEnqueueRouteDeliverySyncTask,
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
  },
}));

vi.mock('../queue/cleanup-tombstone', () => ({
  markQueueItemDeletedForUserCleanup: mockMarkQueueItemDeletedForUserCleanup,
  QUEUE_CLEANUP_TOMBSTONE_REASONS: {
    UserDeletionGuard: 'user_deletion_guard',
  },
}));

vi.mock('./source-lifecycle', () => ({
  parseRouteDeliverySourceLifecycleFence: (value: Record<string, unknown>) => (
    value.connectionStateGeneration
      && value.tokenCredentialGeneration
      && value.rootOAuthCredentialGeneration
      ? value
      : null
  ),
  recheckSuuntoRouteDeliverySourceLifecycleInTransaction: (...args: any[]) => (
    mockRecheckSourceLifecycleInTransaction(...args)
  ),
}));

import { buildRouteDeliverySyncQueueItemId, enqueueRouteDeliverySyncQueueItem } from './queue';

describe('route-delivery-sync/queue', () => {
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
    mockDoc.mockReturnValue({ parent: { id: 'routeDeliverySyncQueue' }, get: mockGet, set: mockSet, update: mockUpdate });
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
    mockRecheckSourceLifecycleInTransaction.mockResolvedValue({ status: 'active' });
  });

  it('does not enqueue or redispatch a delivery after its history authority changes in the transaction', async () => {
    const guard = vi.fn().mockRejectedValue(new HistoryLifecycleChangedError());
    const execution = { inTransaction: guard } as unknown as HistoryExecution;
    await expect(withHistoryExecution(execution, () => enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp, destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1', savedRouteID: 'route-1', sourceRevisionKey: 'rev-1', manual: false,
    }))).rejects.toThrow('earlier connection');
    expect(guard).toHaveBeenCalledTimes(1);
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueRouteDeliverySyncTask).not.toHaveBeenCalled();
  });

  it('builds deterministic queue item IDs with the source revision key', async () => {
    const id = await buildRouteDeliverySyncQueueItemId(
      ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      'user-1',
      'route-1',
      'SuuntoApp:provider-route-1:1710000000000',
    );

    expect(id).toBe('routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__SuuntoApp:provider-route-1:1710000000000');
    expect(mockGenerateIDFromParts).toHaveBeenCalledWith([
      'routeDeliverySync',
      ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      'user-1',
      'route-1',
      'SuuntoApp:provider-route-1:1710000000000',
    ]);
  });

  it.each(['new', 'existing'])('observes %s enqueue failures without marking or replacing the original error', async kind => {
    if (kind === 'new') mockTransactionGet.mockResolvedValueOnce({ exists: false });
    const error = new Error('PRIVATE_TRANSPORT');
    mockEnqueueRouteDeliverySyncTask.mockRejectedValueOnce(error);
    await expect(enqueueRouteDeliverySyncQueueItem({ routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI,
      sourceServiceName: ServiceNames.SuuntoApp, destinationServiceName: ServiceNames.WahooAPI, userID: 'PRIVATE_UID',
      savedRouteID: 'PRIVATE_ROUTE', sourceRevisionKey: 'PRIVATE_REVISION', manual: false })).rejects.toBe(error);
    expect(mockUpdate).not.toHaveBeenCalled();
    const events = vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[RouteQueue]');
    expect(events).toHaveLength(1);
    expect(events[0][1]).toMatchObject({ event: 'dispatch_failure', lane: 'delivery', destination: 'wahoo', phase: 'enqueue' });
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });

  it('enqueues a new route delivery sync queue item and dispatches Cloud Task', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1700000000000);
    mockTransactionGet
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
      });

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      sourceProviderRouteId: 'provider-route-1',
      sourceProviderUserId: 'suunto-user',
      manual: false,
    });

    expect(result).toEqual({
      enqueued: true,
      queueItemId: 'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
    });
    expect(mockTransactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      sourceProviderRouteId: 'provider-route-1',
      sourceProviderUserId: 'suunto-user',
      expireAt: new Date('2026-01-01T00:00:00.000Z'),
    }));
    expect(mockEnqueueRouteDeliverySyncTask).toHaveBeenCalledWith(
      'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
      expect.any(Number),
    );
    expect(mockUpdate).toHaveBeenCalledWith({ dispatchedToCloudTask: expect.any(Number) });
  });

  it('persists a Suunto source fence only when it remains active in the queue transaction', async () => {
    mockTransactionGet
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
      });

    const sourceLifecycleFence = {
      connectionStateGeneration: 'connection-generation-1',
      tokenCredentialGeneration: 'token-generation-1',
      rootOAuthCredentialGeneration: 'root-generation-1',
    };

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      sourceProviderUserId: 'suunto-user',
      sourceLifecycleFence,
      manual: false,
    });

    expect(result.enqueued).toBe(true);
    expect(mockRecheckSourceLifecycleInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'user-1',
      'suunto-user',
      sourceLifecycleFence,
    );
    expect(mockTransactionSet).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      sourceConnectionStateGeneration: 'connection-generation-1',
      sourceTokenCredentialGeneration: 'token-generation-1',
      sourceRootOAuthCredentialGeneration: 'root-generation-1',
    }));
  });

  it('rejects queue admission when disconnect wins after the route worker source read', async () => {
    mockTransactionGet.mockResolvedValueOnce({ exists: false });
    mockRecheckSourceLifecycleInTransaction.mockResolvedValueOnce({ status: 'disconnect_pending' });

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      sourceProviderUserId: 'suunto-user',
      sourceLifecycleFence: {
        connectionStateGeneration: 'connection-generation-1',
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
      },
      manual: false,
    });

    expect(result).toEqual(expect.objectContaining({
      enqueued: false,
      reason: 'source_connection_changed',
    }));
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueRouteDeliverySyncTask).not.toHaveBeenCalled();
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

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      manual: false,
    });

    expect(result).toEqual({
      enqueued: true,
      queueItemId: 'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
    });
    expect(mockEnqueueRouteDeliverySyncTask).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not mark an existing pending item as redispatched when Cloud Task already exists', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ processed: false, dispatchedToCloudTask: null, dateCreated: 1700000000000 }),
    });
    mockEnqueueRouteDeliverySyncTask.mockResolvedValueOnce(false);

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      manual: false,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
      reason: 'already_pending',
    });
    expect(mockEnqueueRouteDeliverySyncTask).toHaveBeenCalledWith(
      'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
      1700000000000,
    );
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

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      manual: false,
    });

    expect(result).toEqual(expect.objectContaining({
      enqueued: false,
      reason: 'already_pending',
    }));
    expect(mockEnqueueRouteDeliverySyncTask).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not let a manual resend overwrite a fail-closed reconciliation marker', async () => {
    mockTransactionGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        processed: true,
        resultStatus: 'manual_reconciliation_required',
        destinationProviderRouteId: 'accepted-route-1',
      }),
    });

    const result = await enqueueRouteDeliverySyncQueueItem({
      routeId: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
      sourceServiceName: ServiceNames.SuuntoApp,
      destinationServiceName: ServiceNames.GarminAPI,
      userID: 'user-1',
      savedRouteID: 'route-1',
      sourceRevisionKey: 'rev-1',
      manual: true,
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'routeDeliverySync__SuuntoApp_to_GarminAPI__user-1__route-1__rev-1',
      reason: 'already_processed',
    });
    expect(mockTransactionSet).not.toHaveBeenCalled();
    expect(mockEnqueueRouteDeliverySyncTask).not.toHaveBeenCalled();
  });
});
