'use strict';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';

const hoisted = vi.hoisted(() => {
  const queueCollectionName = 'routeSyncQueue';

  const state = {
    existingQueueData: null as Record<string, unknown> | null,
  };

  const queueDocRef = {
    path: `${queueCollectionName}/route-sync-queue-id`,
    parent: { id: queueCollectionName },
  };

  const transactionGet = vi.fn();
  const transactionSet = vi.fn();
  const transactionUpdate = vi.fn();
  const collectionDoc = vi.fn(() => queueDocRef);

  const collection = vi.fn(() => ({
    doc: collectionDoc,
  }));

  const collectionGroup = vi.fn(() => ({
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    get: vi.fn().mockResolvedValue({ docs: [] }),
  }));

  const runTransaction = vi.fn(async (handler: (transaction: unknown) => Promise<unknown>) => handler({
    get: transactionGet,
    set: transactionSet,
    update: transactionUpdate,
  }));

  return {
    state,
    queueDocRef,
    transactionGet,
    transactionSet,
    transactionUpdate,
    collection,
    collectionDoc,
    collectionGroup,
    runTransaction,
    recursiveDelete: vi.fn(),
    enqueueRouteSyncTask: vi.fn(),
    generateIDFromParts: vi.fn(),
    getUserDeletionGuardState: vi.fn(),
    getUserDeletionGuardStateInTransaction: vi.fn(),
    markQueueItemDispatchedIfUserActive: vi.fn(),
    markQueueItemDeletedForUserCleanup: vi.fn(),
    loggerInfo: vi.fn(),
    loggerWarn: vi.fn(),
    loggerError: vi.fn(),
  };
});

vi.mock('firebase-admin', () => {
  const firestore = () => ({
    collection: hoisted.collection,
    collectionGroup: hoisted.collectionGroup,
    runTransaction: hoisted.runTransaction,
    recursiveDelete: hoisted.recursiveDelete,
  });

  return {
    default: { firestore },
    firestore,
  };
});

vi.mock('firebase-functions/logger', () => ({
  info: hoisted.loggerInfo,
  warn: hoisted.loggerWarn,
  error: hoisted.loggerError,
}));

vi.mock('../utils', () => ({
  enqueueRouteSyncTask: (...args: unknown[]) => hoisted.enqueueRouteSyncTask(...args),
  generateIDFromParts: (...args: unknown[]) => hoisted.generateIDFromParts(...args),
}));

vi.mock('../shared/user-deletion-guard', () => ({
  getUserDeletionGuardState: (...args: unknown[]) => hoisted.getUserDeletionGuardState(...args),
  getUserDeletionGuardStateInTransaction: (...args: unknown[]) => hoisted.getUserDeletionGuardStateInTransaction(...args),
  UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
    readonly name = 'UserDeletionGuardReadError';
  },
}));

vi.mock('../queue/dispatch-marker', () => ({
  QueueDispatchMarkerResult: {
    Marked: 'marked',
    SkippedDeletedUser: 'skipped_deleted_user',
  },
  markQueueItemDispatchedIfUserActive: (...args: unknown[]) => hoisted.markQueueItemDispatchedIfUserActive(...args),
}));

vi.mock('../queue/cleanup-tombstone', () => ({
  QUEUE_CLEANUP_TOMBSTONE_REASONS: {
    UserDeletionGuard: 'user_deletion_guard',
  },
  markQueueItemDeletedForUserCleanup: (...args: unknown[]) => hoisted.markQueueItemDeletedForUserCleanup(...args),
}));

import { enqueueRouteSyncQueueItem } from './route-sync-queue';
import { withHistoryExecution } from '../connection-history/context';
import type { HistoryExecution } from '../connection-history/execution';
import { isRouteHistoryDispatchDue } from './route-sync.constants';

describe('enqueueRouteSyncQueueItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.state.existingQueueData = null;
    hoisted.generateIDFromParts.mockResolvedValue('route-sync-queue-id');
    hoisted.getUserDeletionGuardState.mockResolvedValue({
      shouldSkip: false,
      userExists: true,
      deletionInProgress: false,
    });
    hoisted.getUserDeletionGuardStateInTransaction.mockResolvedValue({
      shouldSkip: false,
      userExists: true,
      deletionInProgress: false,
    });
    hoisted.markQueueItemDispatchedIfUserActive.mockResolvedValue('marked');
    hoisted.enqueueRouteSyncTask.mockResolvedValue(true);
    hoisted.transactionGet.mockImplementation(async () => ({
      exists: hoisted.state.existingQueueData !== null,
      data: () => hoisted.state.existingQueueData,
    }));
  });

  it('fences and records history children under a run-specific queue identity', async () => {
    const execution = { runId: 'history-run', userID: 'owner', serviceName: ServiceNames.SuuntoApp, providerUserId: 'account', inTransaction: vi.fn(), onQueued: vi.fn() } as unknown as HistoryExecution;
    await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem({ sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'account', providerRouteId: 'route', manual: true, firebaseUserID: 'owner' }));
    expect(hoisted.generateIDFromParts).toHaveBeenCalledWith(['routeSync', ServiceNames.SuuntoApp, 'account', 'route', 'owner', 'connectionHistory', 'history-run']);
    expect(execution.inTransaction).toHaveBeenCalledTimes(1);
    expect(execution.onQueued).toHaveBeenCalledWith(hoisted.queueDocRef.path);
    expect(hoisted.transactionSet).toHaveBeenCalledWith(hoisted.queueDocRef, expect.objectContaining({ connectionHistoryRunId: 'history-run', queueRevision: expect.any(String) }));
    const admitted = hoisted.transactionSet.mock.calls[0][1];
    expect(hoisted.enqueueRouteSyncTask).toHaveBeenCalledWith('route-sync-queue-id', admitted.dateCreated, undefined,
      expect.objectContaining({ queueRevision: admitted.queueRevision, queueDateCreated: admitted.dateCreated }));
    const marker = hoisted.markQueueItemDispatchedIfUserActive.mock.calls[0][0];
    expect(marker.isCurrent(admitted)).toBe(true);
    expect(marker.isCurrent({ ...admitted, queueRevision: 'replacement' })).toBe(false);
    expect(marker.isCurrent({ ...admitted, retryCount: 1 })).toBe(false);
    expect(marker.isCurrent({ ...admitted, processed: true })).toBe(false);
  });
  it('preserves a completed history child when the coordinator replays an interrupted checkpoint', async () => {
    hoisted.state.existingQueueData = { processed: true, connectionHistoryRunId: 'history-run' };
    const execution = { runId: 'history-run', userID: 'owner', serviceName: ServiceNames.SuuntoApp, providerUserId: 'account', inTransaction: vi.fn(), onQueued: vi.fn() } as unknown as HistoryExecution;
    await withHistoryExecution(execution, () => enqueueRouteSyncQueueItem({ sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'account', providerRouteId: 'route', manual: true, firebaseUserID: 'owner' }));
    expect(hoisted.transactionSet).not.toHaveBeenCalled(); expect(hoisted.enqueueRouteSyncTask).not.toHaveBeenCalled();
    expect(execution.onQueued).toHaveBeenCalledWith(hoisted.queueDocRef.path);
  });
  it('rechecks old history dispatches while leaving live, completed and parked work alone', () => {
    const now = 2_000_000;
    expect(isRouteHistoryDispatchDue({ processed: false, dispatchedToCloudTask: null }, now)).toBe(true);
    expect(isRouteHistoryDispatchDue({ processed: false, dispatchedToCloudTask: now - 900_000 }, now)).toBe(true);
    expect(isRouteHistoryDispatchDue({ processed: false, dispatchedToCloudTask: now - 899_999 }, now)).toBe(false);
    expect(isRouteHistoryDispatchDue({ processed: true, dispatchedToCloudTask: null }, now)).toBe(false);
    expect(isRouteHistoryDispatchDue({ processed: false, dispatchedToCloudTask: Number.MAX_SAFE_INTEGER }, now)).toBe(false);
  });
  it('rejects stale history admission inside the queue transaction', async () => {
    const execution = { runId: 'history-run', userID: 'owner', serviceName: ServiceNames.SuuntoApp, providerUserId: 'account', inTransaction: vi.fn().mockRejectedValue(new Error('superseded')), onQueued: vi.fn() } as unknown as HistoryExecution;
    await expect(withHistoryExecution(execution, () => enqueueRouteSyncQueueItem({ sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'account', providerRouteId: 'route', manual: true, firebaseUserID: 'owner' }))).rejects.toThrow('superseded');
    expect(hoisted.transactionSet).not.toHaveBeenCalled(); expect(hoisted.enqueueRouteSyncTask).not.toHaveBeenCalled();
  });
  it('namespaces shared-account route queue identities by Firebase owner', async () => {
    await enqueueRouteSyncQueueItem({
      sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'shared-suunto-user',
      providerRouteId: 'route-1',
      manual: false,
      firebaseUserID: 'firebase-owner-2',
    });

    expect(hoisted.generateIDFromParts).toHaveBeenCalledWith([
      'routeSync',
      ServiceNames.SuuntoApp,
      'shared-suunto-user',
      'route-1',
      'firebase-owner-2',
    ]);
    expect(hoisted.transactionSet).toHaveBeenCalledWith(
      hoisted.queueDocRef,
      expect.objectContaining({
        firebaseUserID: 'firebase-owner-2',
        providerUserId: 'shared-suunto-user',
        providerRouteId: 'route-1',
      }),
    );
  });

  it.each(['new', 'existing'])('records %s dispatch errors without changing the error or marker', async kind => {
    if (kind === 'existing') hoisted.state.existingQueueData = { processed: false, dateCreated: 1, dispatchedToCloudTask: null };
    const error = new Error('PRIVATE_TRANSPORT');
    hoisted.enqueueRouteSyncTask.mockRejectedValueOnce(error);
    await expect(enqueueRouteSyncQueueItem({ sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'PRIVATE_ACCOUNT', providerRouteId: 'PRIVATE_ROUTE', manual: false, firebaseUserID: 'PRIVATE_UID' })).rejects.toBe(error);
    expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
    const events = hoisted.loggerInfo.mock.calls.filter(([message]) => message === '[RouteQueue]');
    expect(events).toHaveLength(1);
    expect(events[0][1]).toMatchObject({ lane: 'import', source: 'suunto', destination: 'qs', event: 'dispatch_failure', phase: 'enqueue' });
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });

  it('does not label a deterministic task duplicate as failed', async () => {
    hoisted.enqueueRouteSyncTask.mockResolvedValueOnce(false);
    expect(await enqueueRouteSyncQueueItem({ sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'suunto', providerRouteId: 'route', manual: false, firebaseUserID: 'qa' })).toMatchObject({ enqueued: true });
    expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
    expect(hoisted.loggerInfo.mock.calls.filter(([message]) => message === '[RouteQueue]')).toHaveLength(0);
  });

  it('keeps pending-disconnect deferred route items queued without redispatching', async () => {
    hoisted.state.existingQueueData = {
      id: 'route-sync-queue-id',
      dateCreated: 1_780_000_000_000,
      processed: true,
      resultStatus: 'deferred',
      deferredReason: 'service_disconnect_pending',
      dispatchedToCloudTask: Number.MAX_SAFE_INTEGER,
      sourceServiceName: ServiceNames.SuuntoApp,
      firebaseUserID: 'user-1',
      providerUserId: 'suunto-user',
      providerRouteId: 'route-1',
      providerRouteName: 'Old route name',
      providerRouteCreatedAt: 1_700_000_000_000,
      providerRouteModifiedAt: 1_700_000_005_000,
      manual: false,
    };

    const result = await enqueueRouteSyncQueueItem({
      sourceServiceName: ServiceNames.SuuntoApp,
      providerUserId: 'suunto-user',
      providerRouteId: 'route-1',
      providerRouteName: 'Updated route name',
      providerRouteCreatedAt: 1_700_000_000_000,
      providerRouteModifiedAt: 1_700_000_010_000,
      manual: false,
      firebaseUserID: 'user-1',
    });

    expect(result).toEqual({
      enqueued: false,
      queueItemId: 'route-sync-queue-id',
      reason: 'already_pending',
      redispatched: undefined,
    });
    expect(hoisted.transactionSet).toHaveBeenCalledWith(
      hoisted.queueDocRef,
      {
        providerRouteName: 'Updated route name',
        providerRouteCreatedAt: 1_700_000_000_000,
        providerRouteModifiedAt: 1_700_000_010_000,
        manual: false,
      },
      { merge: true },
    );
    expect(hoisted.enqueueRouteSyncTask).not.toHaveBeenCalled();
    expect(hoisted.markQueueItemDispatchedIfUserActive).not.toHaveBeenCalled();
  });
});
