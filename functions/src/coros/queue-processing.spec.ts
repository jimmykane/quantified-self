import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import type { COROSAPIWorkoutQueueItemInterface } from '../queue/queue-item.interface';
import { recordImportCompletion } from '../queue/import-monitoring';

vi.mock('../queue/import-monitoring', () => ({ recordImportCommit: vi.fn(), recordImportCompletion: vi.fn() }));

const mocks = vi.hoisted(() => {
  const state = { current: {} as Record<string, unknown> };
  const queueRef = { id: 'coros-queue-1', parent: { id: 'COROSAPIWorkoutQueue' } };
  const tokenRootRef = { id: 'firebase-1' };

  const transactionUpdate = vi.fn((_ref: unknown, update: Record<string, unknown>) => {
    for (const [field, value] of Object.entries(update)) {
      if (value === 'delete-sentinel') {
        delete state.current[field];
      } else {
        state.current[field] = value;
      }
    }
  });

  const transactionGet = vi.fn(async (ref: unknown) => (
    ref === tokenRootRef
      ? {
          exists: true,
          data: () => ({
            disconnectState: 'disconnect_pending',
            disconnectGeneration: 'pending-generation-1',
          }),
        }
      : {
          exists: true,
          data: () => ({ ...state.current }),
        }
  ));

  return {
    state,
    queueRef,
    tokenRootRef,
    transactionGet,
    transactionUpdate,
    runTransaction: vi.fn(async (runner: (transaction: {
      get: typeof transactionGet;
      update: typeof transactionUpdate;
    }) => unknown) => runner({
      get: transactionGet,
      update: transactionUpdate,
    })),
    deletionGuard: vi.fn().mockResolvedValue({
      userExists: true,
      deletionInProgress: false,
      shouldSkip: false,
    }),
  };
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({ runTransaction: mocks.runTransaction }),
}));

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { delete: () => 'delete-sentinel' },
  Timestamp: { fromDate: (date: Date) => date },
}));

vi.mock('../shared/user-deletion-guard', () => ({
  getUserDeletionGuardStateInTransaction: mocks.deletionGuard,
  UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {},
}));

vi.mock('../service-token-store', () => ({
  getServiceTokenRootDocumentRef: () => mocks.tokenRootRef,
}));

import {
  claimCOROSEventWriteRevision,
  completeCOROSEventWriteRevision,
  COROS_EVENT_WRITE_LEASE_MS,
  releaseCOROSEventWriteRevision,
} from './queue-processing';
import {
  deferQueueItemForPendingDisconnect,
  PENDING_DISCONNECT_QUEUE_DISPATCH_MARKER,
  QUEUE_DEFERRED_REASONS,
  QueueResult,
} from '../queue-utils';

function queueItem(queueRevision: string): COROSAPIWorkoutQueueItemInterface {
  return {
    id: 'coros-queue-1',
    ref: mocks.queueRef as unknown as NonNullable<COROSAPIWorkoutQueueItemInterface['ref']>,
    firebaseUserID: 'firebase-1',
    openId: 'coros-1',
    workoutID: 'workout-1',
    queueRevision,
    dateCreated: 1_777_000_000_000,
    retryCount: 0,
    processed: false,
    dispatchedToCloudTask: 123,
  };
}

describe('COROS event-write revision lease', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-15T12:00:00.000Z'));
    mocks.deletionGuard.mockResolvedValue({
      userExists: true,
      deletionInProgress: false,
      shouldSkip: false,
    });
    mocks.state.current = { ...queueItem('revision-1') };
    delete mocks.state.current.ref;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('serializes a replacement that arrives after R1 is claimed but before its event write', async () => {
    const firstRevision = queueItem('revision-1');
    const secondRevision = queueItem('revision-2');

    await expect(claimCOROSEventWriteRevision(firstRevision, 'firebase-1', 'worker-r1'))
      .resolves.toBe('claimed');

    // This is the history transaction racing between the claim and setEvent:
    // it advances the payload revision but preserves the active R1 lease.
    mocks.state.current = {
      ...secondRevision,
      processingOwner: mocks.state.current.processingOwner,
      processingRevision: mocks.state.current.processingRevision,
      processingLeaseExpiresAt: mocks.state.current.processingLeaseExpiresAt,
    };
    delete mocks.state.current.ref;

    await expect(claimCOROSEventWriteRevision(secondRevision, 'firebase-1', 'worker-r2'))
      .resolves.toBe('busy');
    await expect(completeCOROSEventWriteRevision(firstRevision, 'firebase-1', 'worker-r1'))
      .resolves.toBe('PROCESSED');

    expect(mocks.state.current).toEqual(expect.objectContaining({
      queueRevision: 'revision-2',
      processed: false,
      dispatchedToCloudTask: null,
    }));
    expect(mocks.state.current).not.toHaveProperty('processingOwner');
    expect(recordImportCompletion).not.toHaveBeenCalled();

    await expect(claimCOROSEventWriteRevision(secondRevision, 'firebase-1', 'worker-r2'))
      .resolves.toBe('claimed');
    await expect(completeCOROSEventWriteRevision(secondRevision, 'firebase-1', 'worker-r2'))
      .resolves.toBe('PROCESSED');
    expect(mocks.state.current).toEqual(expect.objectContaining({
      queueRevision: 'revision-2',
      processed: true,
    }));
    expect(recordImportCompletion).toHaveBeenCalledExactlyOnceWith('COROSAPIWorkoutQueue', {});
  });

  it.each(['current', 'replaced', 'expired'])('settles a duplicate only for the %s COROS lease', async scenario => {
    const item = queueItem('revision-1');
    const settle = vi.fn().mockResolvedValue(undefined);
    expect(await claimCOROSEventWriteRevision(item, 'firebase-1', 'worker-1')).toBe('claimed');

    if (scenario === 'replaced') mocks.state.current.queueRevision = 'revision-2';

    if (scenario === 'expired') vi.advanceTimersByTime(COROS_EVENT_WRITE_LEASE_MS + 1);
    await completeCOROSEventWriteRevision(item, 'firebase-1', 'worker-1', { resultStatus: 'skipped' }, settle);
    expect(settle).toHaveBeenCalledTimes(scenario === 'current' ? 1 : 0);
    expect(mocks.state.current.processed).toBe(scenario === 'current');
  });

  it('preserves pending-disconnect parking across claim, deferral, and final release', async () => {
    const item = queueItem('revision-1');

    await expect(claimCOROSEventWriteRevision(item, 'firebase-1', 'worker-r1'))
      .resolves.toBe('claimed');
    await expect(deferQueueItemForPendingDisconnect(item, undefined, {}, {
      userID: 'firebase-1',
      serviceName: ServiceNames.COROSAPI,
    }))
      .resolves.toBe(QueueResult.Deferred);
    await releaseCOROSEventWriteRevision(item, 'firebase-1', 'worker-r1');

    expect(mocks.transactionUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.state.current).toEqual(expect.objectContaining({
      processed: true,
      resultStatus: 'deferred',
      deferredReason: QUEUE_DEFERRED_REASONS.ServiceDisconnectPending,
      serviceDisconnectPendingGeneration: 'pending-generation-1',
      dispatchedToCloudTask: PENDING_DISCONNECT_QUEUE_DISPATCH_MARKER,
    }));
    expect(mocks.state.current).not.toHaveProperty('processingOwner');
    expect(mocks.state.current).not.toHaveProperty('processingRevision');
    expect(mocks.state.current).not.toHaveProperty('processingLeaseExpiresAt');
  });

  it('reclaims an expired lease after a crashed worker', async () => {
    mocks.state.current = {
      ...mocks.state.current,
      processingOwner: 'crashed-worker',
      processingRevision: 'revision:revision-1',
      processingLeaseExpiresAt: Date.now() - 1,
    };

    await expect(claimCOROSEventWriteRevision(queueItem('revision-1'), 'firebase-1', 'retry-worker'))
      .resolves.toBe('claimed');
    expect(mocks.state.current).toEqual(expect.objectContaining({
      processingOwner: 'retry-worker',
      processingRevision: 'revision:revision-1',
      processingLeaseExpiresAt: Date.now() + COROS_EVENT_WRITE_LEASE_MS,
    }));
  });

  it('does not claim a revision owned by another Firebase user', async () => {
    mocks.state.current.firebaseUserID = 'different-user';

    await expect(claimCOROSEventWriteRevision(queueItem('revision-1'), 'firebase-1', 'worker-1'))
      .resolves.toBe('superseded');
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it('distinguishes user deletion so the worker can run queue cleanup', async () => {
    mocks.deletionGuard.mockResolvedValueOnce({
      userExists: true,
      deletionInProgress: true,
      shouldSkip: true,
    });

    await expect(claimCOROSEventWriteRevision(queueItem('revision-1'), 'firebase-1', 'worker-1'))
      .resolves.toBe('deleted_user');
    expect(mocks.transactionGet).not.toHaveBeenCalled();
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it('releases a replacement left behind by an expired older-revision lease', async () => {
    mocks.state.current = {
      ...queueItem('revision-2'),
      processingOwner: 'crashed-r1-worker',
      processingRevision: 'revision:revision-1',
      processingLeaseExpiresAt: Date.now() - 1,
    };
    delete mocks.state.current.ref;

    await expect(claimCOROSEventWriteRevision(queueItem('revision-1'), 'firebase-1', 'r1-retry'))
      .resolves.toBe('superseded');
    expect(mocks.state.current).toEqual(expect.objectContaining({
      queueRevision: 'revision-2',
      processed: false,
      dispatchedToCloudTask: null,
    }));
    expect(mocks.state.current).not.toHaveProperty('processingOwner');
  });
});
