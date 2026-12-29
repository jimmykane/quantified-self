import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY, POSSIBLE_DUPLICATE_SUMMARY_MESSAGE } from '../shared/activity-identity-conflict';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import type { WahooAPIWorkoutQueueItemInterface } from '../queue/queue-item.interface';
import { withHistoryExecution } from '../connection-history/context';
import { HistoryLifecycleChangedError, type HistoryExecution } from '../connection-history/execution';
import { recordImportCommit, recordImportCompletion } from '../queue/import-monitoring';
import type { ProviderConflictReview } from '../queue/provider-conflict-capture';
import { QueueResult } from '../queue-utils';

vi.mock('../queue/import-monitoring', () => ({ recordImportCommit: vi.fn(), recordImportCompletion: vi.fn() }));

const mocks = vi.hoisted(() => {
  const transactionGet = vi.fn();
  const transactionSet = vi.fn();
  const transactionUpdate = vi.fn();
  const transactionDelete = vi.fn();
  const refGet = vi.fn();
  const ref = { id: 'queue-1', path: 'wahooAPIWorkoutQueue/queue-1', parent: { id: 'wahooAPIWorkoutQueue' }, get: refGet };
  const failedRef = { id: 'queue-1', path: 'failed_jobs/queue-1' };
  const activityQueryGet = vi.fn();

  return {
    transactionGet,
    transactionSet,
    transactionUpdate,
    transactionDelete,
    refGet,
    ref,
    failedRef,
    activityQueryGet,
    recursiveDelete: vi.fn().mockResolvedValue(undefined),
    runTransaction: vi.fn(async (runner: any) => runner({
      get: transactionGet,
      set: transactionSet,
      update: transactionUpdate,
      delete: transactionDelete,
    })),
    enqueueWorkoutTaskWithDispatchRecovery: vi.fn().mockResolvedValue(true),
    markWorkoutTaskDispatchedWithRetry: vi.fn(async ({ markDispatched }: { markDispatched: () => Promise<boolean> }) => markDispatched()),
    guardedUpdate: vi.fn().mockResolvedValue('updated'),
    deletionGuard: vi.fn().mockResolvedValue({ userExists: true, deletionInProgress: false, shouldSkip: false }),
    markQueueItemDeletedForUserCleanup: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: (name: string) => {
      if (name === 'users') {
        return {
          doc: () => ({
            collection: (childCollectionName: string) => {
              if (childCollectionName === 'events') return { doc: () => mocks.eventRef };
              if (childCollectionName === 'activities') {
                return {
                  where: () => ({ get: mocks.activityQueryGet }),
                };
              }
              return { doc: () => mocks.ref };
            },
          }),
        };
      }
      return { doc: () => {
        if (name === 'failed_jobs') return mocks.failedRef;
        return mocks.ref;
      } };
    },
    doc: () => mocks.ref,
    runTransaction: mocks.runTransaction,
    recursiveDelete: mocks.recursiveDelete,
  }),
}));

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { delete: () => 'delete-sentinel' },
}));

vi.mock('../shared/cloud-tasks', () => ({
  enqueueWorkoutTaskWithDispatchRecovery: mocks.enqueueWorkoutTaskWithDispatchRecovery,
  markWorkoutTaskDispatchedWithRetry: mocks.markWorkoutTaskDispatchedWithRetry,
}));

vi.mock('../shared/ttl-config', () => ({
  getExpireAtTimestamp: () => new Date('2026-08-01T00:00:00.000Z'),
  TTL_CONFIG: { QUEUE_ITEM_IN_DAYS: 7 },
}));

vi.mock('../shared/user-deletion-guard', () => ({
  getUserDeletionGuardStateInTransaction: mocks.deletionGuard,
  UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {},
}));

vi.mock('../queue/dispatch-marker', () => ({
  updateQueueItemIfUserActive: mocks.guardedUpdate,
  QueueItemUserGuardedUpdateResult: { Updated: 'updated' },
}));

vi.mock('../queue/cleanup-tombstone', () => ({
  markQueueItemDeletedForUserCleanup: mocks.markQueueItemDeletedForUserCleanup,
  QUEUE_CLEANUP_TOMBSTONE_REASONS: { UserDeletionGuard: 'user_deletion_guard' },
}));

import {
  assertClaimedWahooWorkoutDownloadCurrentInTransaction,
  claimWahooWorkoutQueueRevision,
  completeWahooWorkoutQueueRevision,
  failWahooWorkoutQueueRevision,
  isClaimedWahooWorkoutQueueRevisionCurrent,
  upsertWahooWorkoutQueueItem,
} from './queue-store';

const input = {
  id: 'queue-1',
  firebaseUserID: 'firebase-1',
  wahooUserID: 'wahoo-1',
  workoutID: 'workout-1',
  workoutSummaryID: 'summary-1',
  summaryUpdatedAt: '2026-07-18T10:00:00.000Z',
  FITFileURI: 'https://cdn.wahooligan.com/one.fit',
  starts: '2026-07-18T09:00:00.000Z',
};

describe('upsertWahooWorkoutQueueItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deletionGuard.mockResolvedValue({ userExists: true, deletionInProgress: false, shouldSkip: false });
    mocks.enqueueWorkoutTaskWithDispatchRecovery.mockResolvedValue(true);
    mocks.markWorkoutTaskDispatchedWithRetry.mockImplementation(async ({ markDispatched }) => markDispatched());
    mocks.guardedUpdate.mockResolvedValue('updated');
    mocks.recursiveDelete.mockResolvedValue(undefined);
    mocks.markQueueItemDeletedForUserCleanup.mockResolvedValue(true);
    mocks.activityQueryGet.mockResolvedValue({ docs: [] });
    mocks.refGet.mockResolvedValue({ exists: false });
  });

  it('does not commit a retry or dead letter after a history connection changes during Wahoo processing', async () => {
    const execution = { beforeRequest: vi.fn().mockRejectedValue(new HistoryLifecycleChangedError()) } as unknown as HistoryExecution;
    const item = { ...input, ref: mocks.ref, retryCount: 9, connectionHistoryRunId: 'run' } as WahooAPIWorkoutQueueItemInterface;
    await expect(withHistoryExecution(execution, () => failWahooWorkoutQueueRevision(item, 'worker-1', new Error('Safe provider failure'))))
      .rejects.toBeInstanceOf(HistoryLifecycleChangedError);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.transactionDelete).not.toHaveBeenCalled();
    expect(item.retryCount).toBe(9);
  });
  it('checks history ownership atomically before a Wahoo failure transition commits', async () => {
    const execution = { beforeRequest: vi.fn().mockResolvedValue(undefined), inTransaction: vi.fn().mockRejectedValue(new HistoryLifecycleChangedError()) } as unknown as HistoryExecution;
    const item = { ...input, ref: mocks.ref, retryCount: 9, connectionHistoryRunId: 'run' } as WahooAPIWorkoutQueueItemInterface;
    await expect(withHistoryExecution(execution, () => failWahooWorkoutQueueRevision(item, 'worker-1', new Error('Safe provider failure'))))
      .rejects.toBeInstanceOf(HistoryLifecycleChangedError);
    expect(execution.inTransaction).toHaveBeenCalledOnce();
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
    expect(mocks.transactionDelete).not.toHaveBeenCalled();
  });

  it('commits a permanent identity conflict once without consuming the transient retry budget', async () => {
    const item = { ...input, ref: mocks.ref, retryCount: 0, totalRetryCount: 0,
      processingOwner: 'worker-1' } as WahooAPIWorkoutQueueItemInterface;

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => item });
    await expect(failWahooWorkoutQueueRevision(item, 'worker-1', new ActivityIdentityConflictError()))
      .resolves.toBe(QueueResult.MovedToDLQ);
    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.failedRef, expect.objectContaining({ context: 'ACTIVITY_IDENTITY_CONFLICT' }));
    expect(mocks.transactionDelete).toHaveBeenCalledWith(mocks.ref);
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it.each(['current', 'stale revision', 'other worker', 'changed account', 'refreshed file URL', 'deletion'])(
    'fences the Wahoo summary review and committed observation for a %s job', async scenario => {
      const item = { ...input, ref: mocks.ref, queueRevision: 'review-revision', processed: false,
        processingOwner: 'worker-1', processingRevision: input.summaryUpdatedAt,
        processingLeaseExpiresAt: Date.now() + 60_000 } as WahooAPIWorkoutQueueItemInterface;

      const current = { ...item };

      if (scenario === 'stale revision') current.queueRevision = 'new-revision';

      if (scenario === 'other worker') current.processingOwner = 'worker-2';

      if (scenario === 'changed account') current.wahooUserID = 'other-account';

      if (scenario === 'refreshed file URL') current.FITFileURI = 'https://example.invalid/replacement';

      if (scenario === 'deletion') mocks.deletionGuard.mockResolvedValueOnce({ shouldSkip: true });
      mocks.transactionGet.mockResolvedValue({ exists: true, data: () => current });

      const review: ProviderConflictReview = {
        uid: item.firebaseUserID!,
        fields: { error: POSSIBLE_DUPLICATE_SUMMARY_MESSAGE, reviewReason: POSSIBLE_DUPLICATE_SUMMARY,
          reviewCaptureId: 'opaque-capture', reviewCaptureFormat: 'fit' },
        capture: vi.fn(async () => {
          expect(recordImportCommit).toHaveBeenCalledExactlyOnceWith('wahooAPIWorkoutQueue', 'dead_lettered');
        }),
      };

      const result = await failWahooWorkoutQueueRevision(item, 'worker-1', new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY), review);

      if (scenario === 'current') {
        expect(result).toBe(QueueResult.MovedToDLQ);
        expect(mocks.transactionSet).toHaveBeenCalledExactlyOnceWith(mocks.failedRef, expect.objectContaining({
          context: 'ACTIVITY_IDENTITY_CONFLICT', ...review.fields,
        }));
        expect(mocks.transactionDelete).toHaveBeenCalledExactlyOnceWith(mocks.ref);
        expect(review.capture).toHaveBeenCalledExactlyOnceWith(mocks.ref, mocks.failedRef);
      } else {
        expect(result).toBe(scenario === 'refreshed file URL' ? QueueResult.Failed : QueueResult.Processed);

        if (scenario === 'refreshed file URL') {
          expect(mocks.transactionUpdate).toHaveBeenCalledExactlyOnceWith(mocks.ref, {
            dispatchedToCloudTask: null, processingOwner: 'delete-sentinel', processingRevision: 'delete-sentinel', processingLeaseExpiresAt: 'delete-sentinel',
          });
        }

        expect(mocks.transactionSet).not.toHaveBeenCalled();
        expect(mocks.transactionDelete).not.toHaveBeenCalled();
        expect(recordImportCommit).not.toHaveBeenCalled();
        expect(review.capture).not.toHaveBeenCalled();
      }
    });

  it.each([9, 18, 19])('applies the 20-failure budget to the current claimed revision at %i', async retryCount => {
    const item = { ...input, ref: mocks.ref, retryCount, totalRetryCount: retryCount,
      processingOwner: 'worker-1' } as WahooAPIWorkoutQueueItemInterface;

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => item });

    const result = await failWahooWorkoutQueueRevision(item, 'worker-1', new Error('Temporary provider failure'));

    if (retryCount === 19) {
      expect(result).toBe(QueueResult.MovedToDLQ);
      expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.failedRef, expect.objectContaining({ context: 'MAX_RETRY_REACHED' }));
      expect(mocks.transactionDelete).toHaveBeenCalledWith(mocks.ref);
    } else {
      expect(result).toBe(QueueResult.RetryIncremented);
      expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
        retryCount: retryCount + 1, totalRetryCount: retryCount + 1, dispatchedToCloudTask: null,
      }));
      expect(mocks.transactionSet).not.toHaveBeenCalled();
      expect(mocks.transactionDelete).not.toHaveBeenCalled();
    }
  });

  it.each([18, 19])('records the first missing-summary observation at retry %i and reserves a final confirmation if needed', async retryCount => {
    const previousError = { error: 'HTTP 403', atRetryCount: retryCount, date: Date.now() - 900_000 };

    // SAFETY: the fixture supplies the claimed queue reference and its initial retry state.
    const item = { ...input, ref: mocks.ref, retryCount, totalRetryCount: retryCount, processingOwner: 'worker-1',
      errors: [previousError] } as WahooAPIWorkoutQueueItemInterface;

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => item });
    const error = new Error('Wahoo workout summary is temporarily unavailable.');

    await expect(failWahooWorkoutQueueRevision(item, 'worker-1', error, undefined, 'record_confirmation'))
      .resolves.toBe(retryCount === 19 ? QueueResult.Deferred : QueueResult.RetryIncremented);

    const written = mocks.transactionUpdate.mock.calls[0][1];
    expect(written).toMatchObject({ retryCount: 19, totalRetryCount: retryCount + 1, dispatchedToCloudTask: null,
      errors: [previousError, { error: error.message, atRetryCount: retryCount + 1, date: expect.any(Number) }] });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.transactionDelete).not.toHaveBeenCalled();
    expect(recordImportCommit).not.toHaveBeenCalled();

    // An ordinary failure on the reserved attempt still consumes the last slot.
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...item, ...written, processingOwner: 'worker-2' }) });
    await expect(failWahooWorkoutQueueRevision({ ...item, retryCount: 19 }, 'worker-2', new Error('Provider request failed')))
      .resolves.toBe(QueueResult.MovedToDLQ);
    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.failedRef, expect.objectContaining({ context: 'MAX_RETRY_REACHED' }));
  });

  it('defers an early confirmation at the final retry without replacing the first observation', async () => {
    // SAFETY: the fixture supplies the claimed queue reference and its initial retry state.
    const item = { ...input, ref: mocks.ref, retryCount: 19, totalRetryCount: 19, processingOwner: 'worker-1',
      errors: [{ error: 'Wahoo workout summary is temporarily unavailable.', atRetryCount: 19, date: Date.now() - 1_000 }] } as WahooAPIWorkoutQueueItemInterface;

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => item });

    await expect(failWahooWorkoutQueueRevision(item, 'worker-1', new Error(item.errors![0].error), undefined, 'defer_confirmation'))
      .resolves.toBe(QueueResult.Deferred);

    expect(mocks.transactionUpdate).toHaveBeenCalledExactlyOnceWith(mocks.ref, {
      dispatchedToCloudTask: null, processingOwner: 'delete-sentinel', processingRevision: 'delete-sentinel', processingLeaseExpiresAt: 'delete-sentinel',
    });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.transactionDelete).not.toHaveBeenCalled();
    expect(recordImportCommit).not.toHaveBeenCalled();
  });

  it('does not exhaust the retry budget when a newer URL arrived during a failed download', async () => {
    // SAFETY: the fixture supplies the claimed queue reference and its initial retry state.
    const item = { ...input, ref: mocks.ref, retryCount: 19 } as WahooAPIWorkoutQueueItemInterface;
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...item, processingOwner: 'worker-1',
      FITFileURI: 'https://cdn.wahooligan.com/recovered.fit' }) });

    await expect(failWahooWorkoutQueueRevision(item, 'worker-1', new Error('Old URL failed'))).resolves.toBe(QueueResult.Failed);

    expect(mocks.transactionUpdate).toHaveBeenCalledExactlyOnceWith(mocks.ref, {
      dispatchedToCloudTask: null, processingOwner: 'delete-sentinel', processingRevision: 'delete-sentinel', processingLeaseExpiresAt: 'delete-sentinel',
    });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.transactionDelete).not.toHaveBeenCalled();
  });

  it('queues a new revision and dispatches immediate webhook work', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: false });

    await expect(upsertWahooWorkoutQueueItem(input, 'immediate')).resolves.toEqual({ ref: mocks.ref, queued: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      workoutID: 'workout-1',
      processed: false,
      retryCount: 0,
      expireAt: new Date('2026-08-01T00:00:00.000Z'),
    }));
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).toHaveBeenCalledWith(expect.objectContaining({
      serviceName: ServiceNames.WahooAPI,
      queueItem: expect.objectContaining({
        id: 'queue-1',
        dateCreated: expect.any(Number),
      }),
      advanceDispatchRecoveryGeneration: expect.any(Function),
    }));
    const markerParams = mocks.guardedUpdate.mock.calls[0][0];
    expect(markerParams.isCurrent({ ...input, processed: false, dispatchedToCloudTask: null })).toBe(true);
    expect(markerParams.isCurrent({
      ...input,
      workoutSummaryID: 'summary-2',
      summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
      processed: false,
      dispatchedToCloudTask: null,
    })).toBe(false);
  });

  it('replaces unfinished work from an older connection without changing the provider revision', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, connectionHistoryRunId: 'old-run', processed: false }) });
    await expect(upsertWahooWorkoutQueueItem({ ...input, connectionHistoryRunId: 'new-run' }, 'deferred'))
      .resolves.toMatchObject({ queued: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({ connectionHistoryRunId: 'new-run', queueRevision: expect.any(String), processed: false }));
    const replacement = mocks.transactionSet.mock.calls[0][1];
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => replacement });
    await expect(claimWahooWorkoutQueueRevision({ ...input, ref: mocks.ref, connectionHistoryRunId: 'old-run' } as WahooAPIWorkoutQueueItemInterface, 'stale-worker'))
      .resolves.toEqual({ status: 'superseded' });
  });

  it('preserves completed history work for the same owner', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, connectionHistoryRunId: 'old-run', processed: true }) });
    await expect(upsertWahooWorkoutQueueItem({ ...input, connectionHistoryRunId: 'new-run' }, 'deferred')).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('reopens a previously unavailable recording when Wahoo reports a new URL or a fresh history run finds it', async () => {
    const unavailable = { ...input, processed: true, resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable' };
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => unavailable });
    await expect(upsertWahooWorkoutQueueItem(input, 'deferred')).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();

    const recovered = { ...input, FITFileURI: 'https://cdn.wahooligan.com/recovered.fit' };
    await expect(upsertWahooWorkoutQueueItem(recovered, 'deferred')).resolves.toMatchObject({ queued: true });
    expect(mocks.transactionSet).toHaveBeenLastCalledWith(mocks.ref, expect.objectContaining({
      FITFileURI: recovered.FITFileURI, processed: false, retryCount: 0,
    }));
    expect(mocks.transactionSet.mock.lastCall?.[1]).not.toHaveProperty('skippedReason');
    await expect(upsertWahooWorkoutQueueItem({ ...input, fromHistory: true, connectionHistoryRunId: 'new-run' }, 'deferred'))
      .resolves.toMatchObject({ queued: true });
    expect(mocks.transactionSet).toHaveBeenLastCalledWith(mocks.ref, expect.objectContaining({ fromHistory: true, connectionHistoryRunId: 'new-run' }));
  });

  it('does not reopen a different terminal outcome just because a Wahoo URL changes', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processed: true,
      resultStatus: 'skipped', skippedReason: 'provider_auth_required' }) });
    await expect(upsertWahooWorkoutQueueItem({ ...input, FITFileURI: 'https://cdn.wahooligan.com/recovered.fit' }, 'deferred'))
      .resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each(['success', 'cross_provider_duplicate'])('refetches completed %s recordings once per explicit manual run without persisting execution policy', async outcome => {
    const execution = { reimportCompletedActivities: true } as HistoryExecution;
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processed: true,
      ...(outcome === 'cross_provider_duplicate' ? { resultStatus: 'skipped', skippedReason: outcome, duplicateEventID: 'saved-event' }
        : { connectionHistoryRunId: 'old-run' }) }) });
    const incoming = { ...input, connectionHistoryRunId: 'new-run', fromHistory: true };
    await expect(withHistoryExecution(execution, () => upsertWahooWorkoutQueueItem(incoming, 'deferred'))).resolves.toMatchObject({ queued: true });
    const written = mocks.transactionSet.mock.calls[0][1];
    expect(written).toMatchObject({ processed: false, retryCount: 0, fromHistory: true, connectionHistoryRunId: 'new-run', queueRevision: expect.any(String) });
    expect(written).not.toHaveProperty('reimportCompletedActivities');

    for (const field of ['skippedReason', 'duplicateEventID', 'resultStatus']) expect(written).not.toHaveProperty(field);
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...written, processed: true }) });
    mocks.transactionSet.mockClear();
    await expect(withHistoryExecution(execution, () => upsertWahooWorkoutQueueItem(incoming, 'deferred'))).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each(['success', 'cross_provider_duplicate'])('refetches completed %s work once per legacy manual import using its lease as the existing queue revision', async outcome => {
    const incoming = { ...input, fromHistory: true };
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processed: true,
      ...(outcome === 'cross_provider_duplicate' ? { resultStatus: 'skipped', skippedReason: outcome } : {}) }) });
    await expect(upsertWahooWorkoutQueueItem(incoming, 'deferred', undefined, 'manual-lease')).resolves.toMatchObject({ queued: true });
    const written = mocks.transactionSet.mock.calls[0][1];
    expect(written).toMatchObject({ processed: false, retryCount: 0, fromHistory: true, queueRevision: 'manual-lease' });
    expect(written).not.toHaveProperty('connectionHistoryRunId');
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...written, processed: true }) });
    mocks.transactionSet.mockClear();
    await expect(upsertWahooWorkoutQueueItem(incoming, 'deferred', undefined, 'manual-lease')).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    await expect(upsertWahooWorkoutQueueItem(incoming, 'deferred', undefined, 'next-manual-lease')).resolves.toMatchObject({ queued: true });
    expect(mocks.transactionSet.mock.calls[0][1].queueRevision).toBe('next-manual-lease');
  });

  it.each([
    { processed: false, retryCount: 7, processingOwner: 'active', processingLeaseExpiresAt: Date.now() + 60000 },
    { processed: true, resultStatus: 'skipped', skippedReason: 'provider_auth_required' },
    { processed: true, resultStatus: 'skipped', skippedReason: 'outbound_provider_echo' },
    { processed: true, resultStatus: 'manual_reconciliation_required' },
    { processed: true, firebaseUserID: undefined },
  ])('preserves protected legacy manual work: %j', current => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, ...current }) });

    return expect(upsertWahooWorkoutQueueItem({ ...input, fromHistory: true }, 'deferred', undefined, 'manual-lease')).resolves.toMatchObject({ queued: false });
  });

  it('does not let a legacy history revision opt a webhook into restoration', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processed: true }) });
    await expect(upsertWahooWorkoutQueueItem(input, 'immediate', undefined, 'manual-lease')).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).not.toHaveBeenCalled();
  });

  it('does not let a legacy history revision opt automatic connection history into restoration', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processed: true }) });
    await expect(withHistoryExecution({ reimportCompletedActivities: false } as HistoryExecution, () =>
      upsertWahooWorkoutQueueItem({ ...input, fromHistory: true }, 'deferred', undefined, 'manual-lease'))).resolves.toMatchObject({ queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each(['coordinator', 'legacy'].flatMap(path => [false, true].map(processed => ({ path, processed }))))(
    'preserves a newer provider summary during $path restoration (processed=$processed)', async ({ path, processed }) => {
      const current = { ...input, summaryUpdatedAt: '2026-07-19T10:00:00.000Z', workoutSummaryID: 'new-summary',
        FITFileURI: 'https://cdn.wahooligan.com/new.fit', queueRevision: 'new-revision',
        connectionHistoryRunId: 'earlier-run', processed, retryCount: 7 };

      mocks.transactionGet.mockResolvedValue({ exists: true, data: () => current });
      const incoming = { ...input, fromHistory: true, ...(path === 'coordinator' ? { connectionHistoryRunId: 'manual-run' } : {}) };
      const restore = () => upsertWahooWorkoutQueueItem(incoming, 'deferred', undefined, path === 'legacy' ? 'legacy-lease' : undefined);

      const operation = path === 'coordinator'
        ? withHistoryExecution({ reimportCompletedActivities: true } as HistoryExecution, restore) : restore();

      await expect(operation).resolves.toMatchObject({ queued: false });
      expect(mocks.transactionSet).not.toHaveBeenCalled();
      expect(mocks.transactionUpdate).not.toHaveBeenCalled();
    });

  it('retries an ownership-transfer collision without overwriting the previous owner', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, firebaseUserID: 'another-owner', connectionHistoryRunId: 'old-run', processed: false }) });
    await expect(upsertWahooWorkoutQueueItem({ ...input, connectionHistoryRunId: 'new-run' }, 'deferred'))
      .rejects.toThrow('ownership is still changing');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('resets a processed item when Wahoo sends a newer summary revision', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({ processed: true, summaryUpdatedAt: '2026-07-18T09:00:00.000Z' }),
    });

    await upsertWahooWorkoutQueueItem(input, 'deferred');

    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      summaryUpdatedAt: input.summaryUpdatedAt,
      processed: false,
      dispatchedToCloudTask: null,
    }));
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves history origin when a newer webhook replaces processed=%s work', async processed => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({ ...input, fromHistory: true, processed, summaryUpdatedAt: '2026-07-18T09:00:00.000Z' }),
    });
    await upsertWahooWorkoutQueueItem(input, 'deferred');
    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      fromHistory: true, summaryUpdatedAt: input.summaryUpdatedAt, processed: false,
    }));
  });

  it('treats a different summary ID at the same timestamp as a newer revision', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        processed: true,
        workoutSummaryID: 'summary-previous',
        summaryUpdatedAt: input.summaryUpdatedAt,
      }),
    });

    await upsertWahooWorkoutQueueItem(input, 'deferred');

    expect(mocks.transactionSet).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      workoutSummaryID: input.workoutSummaryID,
      summaryUpdatedAt: input.summaryUpdatedAt,
      processed: false,
    }));
    expect(mocks.transactionUpdate).not.toHaveBeenCalledWith(mocks.ref, { FITFileURI: input.FITFileURI });
  });

  it('preserves an active older worker lease when a newer summary arrives', async () => {
    const processingLeaseExpiresAt = Date.now() + 60_000;
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        processed: false,
        summaryUpdatedAt: '2026-07-18T09:00:00.000Z',
        processingOwner: 'older-worker',
        processingRevision: '2026-07-18T09:00:00.000Z',
        processingLeaseExpiresAt,
      }),
    });

    await upsertWahooWorkoutQueueItem(input, 'deferred');

    const queuePayload = mocks.transactionSet.mock.calls[0][1];
    expect(queuePayload).toEqual(expect.objectContaining({
      summaryUpdatedAt: input.summaryUpdatedAt,
      processingOwner: 'older-worker',
      processingRevision: '2026-07-18T09:00:00.000Z',
      processingLeaseExpiresAt,
    }));
  });

  it('does not preserve an expired worker lease when a newer summary arrives', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        summaryUpdatedAt: '2026-07-18T09:00:00.000Z',
        processingOwner: 'expired-worker',
        processingRevision: '2026-07-18T09:00:00.000Z',
        processingLeaseExpiresAt: Date.now() - 1,
      }),
    });

    await upsertWahooWorkoutQueueItem(input, 'deferred');

    const queuePayload = mocks.transactionSet.mock.calls[0][1];
    expect(queuePayload).not.toHaveProperty('processingOwner');
    expect(queuePayload).not.toHaveProperty('processingRevision');
    expect(queuePayload).not.toHaveProperty('processingLeaseExpiresAt');
  });

  it('does not requeue a same-revision duplicate but refreshes its pending signed URL', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        processed: false,
        fromHistory: true,
        dateCreated: 123,
        summaryUpdatedAt: input.summaryUpdatedAt,
        FITFileURI: 'https://cdn.wahooligan.com/expired.fit',
      }),
    });

    await expect(upsertWahooWorkoutQueueItem(input, 'immediate')).resolves.toEqual({ ref: mocks.ref, queued: false });
    expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, { FITFileURI: input.FITFileURI });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).not.toHaveBeenCalled();
  });

  it('enriches a pending duplicate with exact Training identifiers', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        processed: false,
        dateCreated: 123,
      }),
    });

    await expect(upsertWahooWorkoutQueueItem({
      ...input,
      workoutToken: 'qs-workout-abcdefghijklmnopqrstuvwxyzABCDEFGH123456789',
      planID: '77123',
    }, 'immediate')).resolves.toEqual({ ref: mocks.ref, queued: false });

    expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, {
      workoutToken: 'qs-workout-abcdefghijklmnopqrstuvwxyzABCDEFGH123456789',
      planID: '77123',
    });
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).not.toHaveBeenCalled();
  });

  it('does not create queue state once account deletion has started', async () => {
    mocks.deletionGuard.mockResolvedValue({ userExists: true, deletionInProgress: true, shouldSkip: true });

    await expect(upsertWahooWorkoutQueueItem(input, 'immediate')).resolves.toEqual({ ref: mocks.ref, queued: false });
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(mocks.enqueueWorkoutTaskWithDispatchRecovery).not.toHaveBeenCalled();
  });

  it('recursively removes a queue item when deletion starts during dispatch recovery', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: false });

    await upsertWahooWorkoutQueueItem(input, 'immediate');

    const dispatchParams = mocks.enqueueWorkoutTaskWithDispatchRecovery.mock.calls[0][0] as {
      queueItem: WahooAPIWorkoutQueueItemInterface;
      advanceDispatchRecoveryGeneration: (queueItem: WahooAPIWorkoutQueueItemInterface) => Promise<WahooAPIWorkoutQueueItemInterface | null>;
    };

    mocks.deletionGuard.mockResolvedValueOnce({ userExists: true, deletionInProgress: true, shouldSkip: true });

    await expect(dispatchParams.advanceDispatchRecoveryGeneration(dispatchParams.queueItem)).resolves.toBeNull();
    expect(mocks.markQueueItemDeletedForUserCleanup).toHaveBeenCalledWith(
      'wahooAPIWorkoutQueue',
      'queue-1',
      'user_deletion_guard',
    );
    expect(mocks.recursiveDelete).toHaveBeenCalledWith(mocks.ref);
  });

  it('returns a normal busy outcome while the current revision lease is active', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        processingOwner: 'worker-1',
        processingLeaseExpiresAt: Date.now() + 60_000,
      }),
    });

    await expect(claimWahooWorkoutQueueRevision({ ...input, ref: mocks.ref } as any, 'worker-2'))
      .resolves.toEqual({ status: 'busy' });
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it('returns the live retry observation atomically with the claim and refuses completed rows', async () => {
    // SAFETY: the fixture supplies the claimed queue reference and its initial retry state.
    const stale = { ...input, ref: mocks.ref, retryCount: 18 } as WahooAPIWorkoutQueueItemInterface;
    const lastError = { error: 'Wahoo workout summary is temporarily unavailable.', atRetryCount: 20, date: Date.now() - 1_000 };
    const current = { ...stale, processed: false, retryCount: 19, totalRetryCount: 20, errors: [lastError] };

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => current });
    await expect(claimWahooWorkoutQueueRevision(stale, 'worker-1')).resolves.toEqual({ status: 'claimed', retryCount: 19, lastError });
    mocks.transactionUpdate.mockClear();
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...current, processed: true }) });
    await expect(claimWahooWorkoutQueueRevision(stale, 'worker-1')).resolves.toEqual({ status: 'superseded' });
    expect(mocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it('allows recovery only for the current unprocessed Wahoo workout, URL and worker lease', async () => {
    // SAFETY: synthetic queue reference provides the fields read by the recovery guard.
    const item = { ...input, ref: mocks.ref, queueRevision: 'revision', connectionHistoryRunId: 'run' } as WahooAPIWorkoutQueueItemInterface;

    const current = { ...item, processed: false, processingOwner: 'worker-1', processingRevision: input.summaryUpdatedAt,
      processingLeaseExpiresAt: Date.now() + 60_000 };

    // SAFETY: the recovery guard only reads through transaction.get.
    const transaction = { get: mocks.transactionGet } as Parameters<typeof assertClaimedWahooWorkoutDownloadCurrentInTransaction>[0];
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => current });
    await expect(assertClaimedWahooWorkoutDownloadCurrentInTransaction(transaction, item, 'worker-1')).resolves.toBeUndefined();

    for (const changed of [{ FITFileURI: 'https://cdn.wahooligan.com/recovered.fit' }, { firebaseUserID: 'other' },
      { wahooUserID: 'other' }, { workoutID: 'other' }, { workoutSummaryID: 'other' }, { queueRevision: 'other' },
      { connectionHistoryRunId: 'other' }, { processed: true }, { processingOwner: 'other' }, { processingLeaseExpiresAt: Date.now() - 1 }]) {
      mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...current, ...changed }) });
      await expect(assertClaimedWahooWorkoutDownloadCurrentInTransaction(transaction, item, 'worker-1'))
        .rejects.toThrow('Wahoo workout download changed during recovery.');
    }
  });

  it('keeps an older claimed revision current while a newer summary waits behind its lease', async () => {
    mocks.refGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        workoutSummaryID: 'summary-2',
        summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
        processingOwner: 'worker-1',
        processingRevision: input.summaryUpdatedAt,
        processingLeaseExpiresAt: Date.now() + 60_000,
      }),
    });

    await expect(isClaimedWahooWorkoutQueueRevisionCurrent(
      { ...input, ref: mocks.ref } as unknown as WahooAPIWorkoutQueueItemInterface,
      'worker-1',
    )).resolves.toBe(true);
    await expect(isClaimedWahooWorkoutQueueRevisionCurrent(
      { ...input, ref: mocks.ref } as unknown as WahooAPIWorkoutQueueItemInterface,
      'worker-2',
    )).resolves.toBe(false);

    mocks.refGet.mockResolvedValue({
      exists: true,
      data: () => ({
        processingOwner: 'worker-1',
        processingRevision: input.summaryUpdatedAt,
        processingLeaseExpiresAt: Date.now() - 1,
      }),
    });
    await expect(isClaimedWahooWorkoutQueueRevisionCurrent(
      { ...input, ref: mocks.ref } as unknown as WahooAPIWorkoutQueueItemInterface,
      'worker-1',
    )).resolves.toBe(false);
  });

  it('makes the latest revision wait until the older worker releases its lease', async () => {
    const latestRevision = {
      ...input,
      workoutSummaryID: 'summary-2',
      summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
    };

    const activeLeaseExpiresAt = Date.now() + 60_000;
    mocks.transactionGet
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          ...input,
          processed: false,
          processingOwner: 'older-worker',
          processingRevision: input.summaryUpdatedAt,
          processingLeaseExpiresAt: activeLeaseExpiresAt,
        }),
      })
      .mockResolvedValueOnce({
        exists: true,
        data: () => ({
          ...latestRevision,
          processed: false,
          dispatchedToCloudTask: null,
          processingOwner: 'older-worker',
          processingRevision: input.summaryUpdatedAt,
          processingLeaseExpiresAt: activeLeaseExpiresAt,
        }),
      });

    await upsertWahooWorkoutQueueItem(latestRevision, 'deferred');
    await expect(claimWahooWorkoutQueueRevision({ ...latestRevision, ref: mocks.ref } as any, 'latest-worker'))
      .resolves.toEqual({ status: 'busy' });

    const latestPayload = mocks.transactionSet.mock.calls[0][1];
    expect(latestPayload).toEqual(expect.objectContaining({
      processingOwner: 'older-worker',
      processingRevision: input.summaryUpdatedAt,
      processingLeaseExpiresAt: activeLeaseExpiresAt,
    }));
    expect(mocks.transactionUpdate).not.toHaveBeenCalledWith(
      mocks.ref,
      expect.objectContaining({ processingOwner: 'latest-worker' }),
    );
  });

  it('releases an older worker lease without completing a newer revision', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        workoutSummaryID: 'summary-2',
        summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
        processingOwner: 'worker-1',
      }),
    });

    await expect(completeWahooWorkoutQueueRevision({ ...input, ref: mocks.ref } as any, 'worker-1'))
      .resolves.toBe('PROCESSED');
    expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      processed: false,
      dispatchedToCloudTask: null,
      processingOwner: 'delete-sentinel',
    }));
    expect(mocks.transactionUpdate).not.toHaveBeenCalledWith(
      mocks.ref,
      expect.objectContaining({ processed: true }),
    );
    expect(recordImportCompletion).not.toHaveBeenCalled();
  });

  it('marks only the claimed current revision as processed', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({ ...input, processingOwner: 'worker-1' }),
    });

    await expect(completeWahooWorkoutQueueRevision({ ...input, ref: mocks.ref } as any, 'worker-1', {}, true))
      .resolves.toBe('PROCESSED');
    expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      processed: true,
      processedAt: expect.any(Number),
      processingOwner: 'delete-sentinel',
    }));
    expect(recordImportCompletion).toHaveBeenCalledExactlyOnceWith('wahooAPIWorkoutQueue', {});
  });

  it.each(['current', 'superseded', 'expired', 'changed account'])('settles a duplicate only under the claimed %s revision', async scenario => {
    const settle = vi.fn().mockResolvedValue(undefined);

    const current = { ...input, processingOwner: 'worker-1', processingRevision: input.summaryUpdatedAt,
      processingLeaseExpiresAt: Date.now() + 60_000 };

    if (scenario === 'superseded') current.workoutSummaryID = 'summary-2';

    if (scenario === 'expired') current.processingLeaseExpiresAt = Date.now() - 1;

    if (scenario === 'changed account') current.wahooUserID = 'other-account';

    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => current });
    // SAFETY: the fixture supplies the claimed row and its reference for the completion transaction.
    const item = { ...input, ref: mocks.ref } as WahooAPIWorkoutQueueItemInterface;
    await completeWahooWorkoutQueueRevision(item, 'worker-1', { resultStatus: 'skipped' }, false, settle);

    if (scenario === 'current') {
      expect(settle).toHaveBeenCalledOnce();
      expect(settle.mock.invocationCallOrder[0]).toBeLessThan(mocks.transactionUpdate.mock.invocationCallOrder[0]);
      expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({ processed: true }));
    } else {
      expect(settle).not.toHaveBeenCalled();
      expect(mocks.transactionUpdate).not.toHaveBeenCalledWith(mocks.ref, expect.objectContaining({ processed: true }));
    }
  });

  it('does not count a pre-persistence completion as a successful import', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: true, data: () => ({ ...input, processingOwner: 'worker-1' }) });
    await completeWahooWorkoutQueueRevision({ ...input, ref: mocks.ref } as unknown as WahooAPIWorkoutQueueItemInterface, 'worker-1');
    expect(recordImportCompletion).not.toHaveBeenCalled();
  });

  it('does not let an older worker retry overwrite a newer revision', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: true,
      data: () => ({
        ...input,
        workoutSummaryID: 'summary-2',
        summaryUpdatedAt: '2026-07-18T11:00:00.000Z',
        processingOwner: 'worker-1',
      }),
    });

    await expect(failWahooWorkoutQueueRevision(
      { ...input, ref: mocks.ref } as any,
      'worker-1',
      new Error('old revision failed'),
    )).resolves.toBe('PROCESSED');
    expect(mocks.transactionUpdate).toHaveBeenCalledWith(mocks.ref, expect.objectContaining({
      processed: false,
      dispatchedToCloudTask: null,
      processingOwner: 'delete-sentinel',
    }));
    expect(mocks.transactionSet).not.toHaveBeenCalledWith(mocks.failedRef, expect.anything());
  });
});
