import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';

interface TaskRequestMock {
  id?: string;
  data: {
    queueItemId: string;
    queueDateCreated?: number;
    dispatchRecoveryGeneration?: number;
  };
}

type TaskHandlerMock = (request: TaskRequestMock) => unknown;

type TaskCallableMock = (request: TaskRequestMock) => Promise<void>;

const {
  mockQueueGet,
  mockFailedJobsGet,
  mockIsQueueItemDeletedForUserCleanup,
  mockProcessActivitySyncQueueItem,
  mockEnqueueActivitySyncTask,
  mockShouldSkipQueueWorkForDeletedUser,
  mockLoggerInfo,
  mockLoggerWarn,
  mockLoggerError,
  capturedTaskOptions,
} = vi.hoisted(() => ({
  mockQueueGet: vi.fn(),
  mockFailedJobsGet: vi.fn(),
  mockIsQueueItemDeletedForUserCleanup: vi.fn(),
  mockProcessActivitySyncQueueItem: vi.fn(),
  mockEnqueueActivitySyncTask: vi.fn(),
  mockShouldSkipQueueWorkForDeletedUser: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
  capturedTaskOptions: [] as unknown[],
}));

vi.mock('firebase-functions/v2/tasks', () => ({
  onTaskDispatched: (opts: unknown, handler: TaskHandlerMock) => {
    capturedTaskOptions.push(opts);
    return handler;
  },
}));

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: vi.fn((collectionName: string) => ({
      doc: vi.fn((id: string) => ({
        id,
        get: collectionName === 'activitySyncQueue' ? mockQueueGet : mockFailedJobsGet,
        ref: { id, path: `${collectionName}/${id}` },
      })),
    })),
  }),
}));

vi.mock('../activity-sync/process-queue-item', () => ({
  processActivitySyncQueueItem: mockProcessActivitySyncQueueItem,
}));

vi.mock('../shared/cloud-tasks', async original => ({
  getActivitySyncTaskId: (await original<typeof import('../shared/cloud-tasks')>()).getActivitySyncTaskId,
  enqueueActivitySyncTask: mockEnqueueActivitySyncTask,
}));

vi.mock('../queue/cleanup-tombstone', () => ({
  isQueueItemDeletedForUserCleanup: mockIsQueueItemDeletedForUserCleanup,
}));

vi.mock('../queue/user-deletion-skip', () => ({
  shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

vi.mock('../queue-utils', () => ({
  QueueResult: {
    Processed: 'PROCESSED',
    AcknowledgedStale: 'ACKNOWLEDGED_STALE',
    Skipped: 'SKIPPED',
    Deferred: 'DEFERRED',
    ProviderStatusPending: 'PROVIDER_STATUS_PENDING',
    ProviderQuotaDeferred: 'PROVIDER_QUOTA_DEFERRED',
    RetryIncremented: 'RETRY_INCREMENTED',
    MovedToDLQ: 'MOVED_TO_DLQ',
    Failed: 'FAILED',
  },
}));

vi.mock('firebase-functions/logger', () => ({
  info: mockLoggerInfo,
  warn: mockLoggerWarn,
  error: mockLoggerError,
}));

import { processActivitySyncTask } from './activity-sync-worker';

const invokeWorker = (request: TaskRequestMock): Promise<void> =>
  (processActivitySyncTask as unknown as TaskCallableMock)(request);

describe('processActivitySyncTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnqueueActivitySyncTask.mockReset();
    mockIsQueueItemDeletedForUserCleanup.mockResolvedValue(false);
    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
  });

  it.each([
    ['PROCESSED', 'acknowledged'], ['ACKNOWLEDGED_STALE', 'stale'], ['SKIPPED', 'manual_reconciliation'],
    ['MOVED_TO_DLQ', 'dead_lettered'], ['DEFERRED', 'deferred'], ['RETRY_INCREMENTED', 'retry'], ['FAILED', 'failed'],
  ])('records %s as an attempt, never as confirmed provider delivery', async (result, outcome) => {
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'PRIVATE', ref: { path: 'activitySyncQueue/PRIVATE' }, data: () => ({ processed: false, userID: 'PRIVATE' }) });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce(result);
    await invokeWorker({ data: { queueItemId: 'PRIVATE' } }).catch(() => undefined);
    const calls = mockLoggerInfo.mock.calls.filter(([message]) => message === '[ActivityDelivery]');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ event: 'worker_attempt', outcome, durationMs: expect.any(Number) });
    expect(JSON.stringify(calls)).not.toContain('PRIVATE');
  });

  it('records an initial queue read failure and expected provider claim contention separately', async () => {
    mockQueueGet.mockRejectedValueOnce(new Error('PRIVATE'));
    await expect(invokeWorker({ data: { queueItemId: 'PRIVATE' } })).rejects.toThrow();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'failed' }));
    mockQueueGet.mockResolvedValueOnce({ exists: true, data: () => ({ processed: false }) });
    mockProcessActivitySyncQueueItem.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), { name: 'ProviderOperationStillInFlightError' }));
    await expect(invokeWorker({ data: { queueItemId: 'PRIVATE' } })).rejects.toThrow();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'expected_contention' }));
  });

  it('caps concurrent activity uploads without changing the dispatch rate or retry backoff', () => {
    expect(capturedTaskOptions[0]).toMatchObject({
      rateLimits: {
        maxConcurrentDispatches: 10,
        maxDispatchesPerSecond: 250,
      },
      retryConfig: { maxAttempts: 20, minBackoffSeconds: 900, maxBackoffSeconds: 14400, maxDoublings: 4 },
    });
  });

  it('processes a valid queue item', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        userID: 'user-1',
      }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROCESSED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
      id: 'queue-item-1',
      processed: false,
      userID: 'user-1',
    }));
  });

  it('acknowledges a stale delivery without claiming it was processed', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false, userID: 'user-1' }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('ACKNOWLEDGED_STALE');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Acknowledged stale delivery for item queue-item-1; this worker did not mark it processed.',
    );
    expect(mockLoggerInfo).not.toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Successfully processed item queue-item-1',
    );
  });

  it('returns without processing when queue item is already processed', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: true }),
    });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
  });

  it('fails clearly when an existing queue document has no payload', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => undefined,
    });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('[ActivitySyncTaskWorker] Queue item queue-item-1 has no data.');
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
  });

  it('stops retries when queue item is missing but exists in failed_jobs', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: true });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
  });

  it('throws when queue item is missing and not in failed_jobs', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: false });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('[ActivitySyncTaskWorker] Queue item queue-item-1 not found in activitySyncQueue');
  });

  it('stops retries when queue item was deleted during queue cleanup', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: false });
    mockIsQueueItemDeletedForUserCleanup.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockIsQueueItemDeletedForUserCleanup).toHaveBeenCalledWith('activitySyncQueue', 'queue-item-1');
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
  });

  it('rethrows when processing signals retry', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('RETRY_INCREMENTED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('Item queue-item-1 failed and was scheduled for retry.');
  });

  it('redacts the current retry reason in logs and Cloud Task errors', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async (processingQueueItem: ActivitySyncQueueItemInterface) => {
      processingQueueItem.errors = [{
        error: 'Provider request failed. Bearer sensitive-token token=another-secret https://api.example.test/status?x-sig=secret',
        atRetryCount: 1,
        date: 1,
      }];

      return 'RETRY_INCREMENTED';
    });

    const error = await invokeWorker({ data: { queueItemId: 'queue-item-1' } }).catch((caughtError) => caughtError as Error);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(
      'Item queue-item-1 failed and was scheduled for retry: Provider request failed. Bearer [redacted] token=[redacted] [url]',
    );
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Item queue-item-1 failed and retry count was incremented.',
      { retryReason: 'Provider request failed. Bearer [redacted] token=[redacted] [url]' },
    );
  });

  it.each([undefined, 'COROS is processing the activity.'])(
    'reports the current retry failure rather than the original snapshot (%s)',
    async (previousError) => {
      const originalErrors = previousError
        ? [{ error: previousError, atRetryCount: 8, date: 1 }]
        : undefined;

      const queueItem = { processed: false, errors: originalErrors };
      mockQueueGet.mockResolvedValueOnce({
        exists: true,
        id: 'queue-item-1',
        ref: { path: 'activitySyncQueue/queue-item-1' },
        data: () => queueItem,
      });
      mockProcessActivitySyncQueueItem.mockImplementationOnce(async (processingQueueItem: ActivitySyncQueueItemInterface) => {
        // The guarded retry transition replaces the processor's error array.
        processingQueueItem.errors = [
          ...(processingQueueItem.errors || []),
          { error: 'COROS could not process this activity file.', atRetryCount: 9, date: 2 },
        ];

        return 'RETRY_INCREMENTED';
      });

      await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).rejects.toThrow(
        'Item queue-item-1 failed and was scheduled for retry: COROS could not process this activity file.',
      );
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        '[ActivitySyncTaskWorker] Item queue-item-1 failed and retry count was incremented.',
        { retryReason: 'COROS could not process this activity file.' },
      );
      expect(queueItem.errors).toBe(originalErrors);
      expect(mockQueueGet).toHaveBeenCalledTimes(1);
      expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    },
  );

  it('stops Cloud Task retries when processing defers the queue item', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('DEFERRED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
  });

  it('hands off the committed Generic restart to the same delayed task on redelivery', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);

    try {
      const due = now + 900_000;

      const row = { processed: false, userID: 'user-1', destinationServiceName: 'corosAPI',
        destinationRestartProviderUserID: 'pinned', corosUploadVariant: 'generic_v1', dispatchedToCloudTask: due,
        destinationUploadID: null, destinationProviderUserID: null };

      mockProcessActivitySyncQueueItem.mockImplementationOnce(async item => {
        Object.assign(item, row);

        return 'RETRY_INCREMENTED';
      });
      mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
        ...row, destinationUploadID: '42', destinationProviderUserID: 'pinned',
        corosUploadVariant: 'original_v1', dispatchedToCloudTask: null,
      }) }).mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({ ...row }) });
      mockEnqueueActivitySyncTask.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await invokeWorker({ id: 'old-task', data: { queueItemId: 'queue-item-1' } });
      await invokeWorker({ id: 'old-task', data: { queueItemId: 'queue-item-1' } });
      expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledTimes(1);
      expect(mockEnqueueActivitySyncTask.mock.calls).toEqual(Array(2).fill(['queue-item-1', due, 900]));
      expect(mockLoggerInfo).not.toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'provider_pending' }));
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  });

  it.each([
    {},
    { queueDateCreated: 101, dispatchRecoveryGeneration: 1 },
    { queueDateCreated: 100, dispatchRecoveryGeneration: 2 },
    { dispatchRecoveryGeneration: 2 },
  ])('acknowledges superseded tasks before any provider or poll work: %j', async payload => {
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
      processed: false, dateCreated: 101, dispatchRecoveryGeneration: 2,
      destinationServiceName: 'wahooAPI', destinationUploadID: 'accepted', dispatchedToCloudTask: Date.now() + 60_000,
    }) });
    await invokeWorker({ data: { queueItemId: 'queue-item-1', ...payload } });
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'stale' }));
  });

  it.each(['corosAPI', 'wahooAPI'])('keeps the generation and original due time when restoring a %s poll', async destinationServiceName => {
    const nowMs = 1_700_000_000_000;
    const due = nowMs + 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(nowMs);

    try {
      mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
        processed: false, dateCreated: 101, dispatchRecoveryGeneration: 2, userID: 'user-1',
        destinationServiceName, destinationUploadID: 'accepted', destinationProviderUserID: 'pinned', dispatchedToCloudTask: due,
      }) });
      mockEnqueueActivitySyncTask.mockResolvedValueOnce(true);
      await invokeWorker({ id: 'activity-sync-queue-item-1-101-recovery-2', data: { queueItemId: 'queue-item-1', queueDateCreated: 101, dispatchRecoveryGeneration: 2 } });
      expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
      expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('queue-item-1', due, 60, { queueDateCreated: 101, dispatchRecoveryGeneration: 2 });
    } finally { clock.mockRestore(); }
  });

  it.each(['corosAPI', 'wahooAPI'])('the current %s scheduled recovery task performs its due poll and schedules the next generation-bound poll', async destinationServiceName => {
    const nowMs = 1_700_000_000_000;
    const due = nowMs + 2_000;
    const nextDue = nowMs + 15 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(nowMs);

    try {
      mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
        processed: false, dateCreated: 101, dispatchRecoveryGeneration: 2, userID: 'user-1', activitySyncActiveTaskTimestamp: due - 15 * 60_000,
        destinationServiceName, destinationUploadID: 'accepted', destinationProviderUserID: 'pinned', dispatchedToCloudTask: due,
      }) });
      mockProcessActivitySyncQueueItem.mockImplementationOnce(async item => {
        item.dispatchedToCloudTask = nextDue;

        return 'PROVIDER_STATUS_PENDING';
      });
      mockEnqueueActivitySyncTask.mockResolvedValueOnce(true);
      await invokeWorker({ id: `activity-sync-queue-item-1-${due}-recovery-2`, data: { queueItemId: 'queue-item-1', queueDateCreated: 101, dispatchRecoveryGeneration: 2 } });
      expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledOnce();
      expect(mockEnqueueActivitySyncTask).toHaveBeenCalledExactlyOnceWith('queue-item-1', nextDue, 900, { queueDateCreated: 101, dispatchRecoveryGeneration: 2 });
    } finally { clock.mockRestore(); }
  });

  it.each(['corosAPI', 'wahooAPI'])('passes the current recovered %s delayed task identity even when its deadline was cleared', async destinationServiceName => {
    const due = Date.now() - 15 * 60_000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
      processed: false, dateCreated: 101, dispatchRecoveryGeneration: 2, activitySyncActiveTaskTimestamp: due,
      destinationServiceName, destinationUploadID: 'accepted', destinationProviderUserID: 'pinned', dispatchedToCloudTask: null,
    }) });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('RETRY_INCREMENTED');
    const payload = { queueItemId: 'queue-item-1', queueDateCreated: 101, dispatchRecoveryGeneration: 2 };

    await expect(invokeWorker({ id: `activity-sync-queue-item-1-${due}-recovery-2`, data: payload })).rejects.toThrow('scheduled for retry');
    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ activitySyncActiveTaskTimestamp: due }), undefined, due);
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([199, 300])('cannot let a generation-zero poll (%s) claim a reopened row before its new task runs', async oldDue => {
    const reopenedAt = 200;

    const row = { processed: false, dateCreated: reopenedAt, dispatchRecoveryGeneration: 1, activitySyncActiveTaskTimestamp: null,
      dispatchedToCloudTask: null, destinationServiceName: 'wahooAPI', destinationUploadID: 'accepted' };

    const snapshot = { exists: true, id: 'queue-item-1', data: () => ({ ...row }) };
    mockQueueGet.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot);
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROCESSED');

    await invokeWorker({ id: `activity-sync-queue-item-1-${oldDue}`, data: { queueItemId: 'queue-item-1' } });
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'stale' }));

    await invokeWorker({ id: `activity-sync-queue-item-1-${reopenedAt}-recovery-1`, data: {
      queueItemId: 'queue-item-1', queueDateCreated: reopenedAt, dispatchRecoveryGeneration: 1,
    } });
    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(row));
  });

  it('does not process a canonical legacy task timestamp older than an existing generation-zero row', async () => {
    const dateCreated = 200;
    const snapshot = { exists: true, id: 'queue-item-1', data: () => ({ processed: false, dateCreated, dispatchedToCloudTask: null }) };
    mockQueueGet.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot);
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROCESSED');
    await invokeWorker({ id: 'activity-sync-queue-item-1-199', data: { queueItemId: 'queue-item-1' } });
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    await invokeWorker({ id: 'activity-sync-queue-item-1-200', data: { queueItemId: 'queue-item-1' } });
    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledOnce();
  });

  it('acknowledges an older same-generation task while the delayed task owns native retry backoff', async () => {
    const due = Date.now() - 60_000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({
      processed: false, dateCreated: 101, dispatchRecoveryGeneration: 2, activitySyncActiveTaskTimestamp: due,
      destinationServiceName: 'wahooAPI', destinationUploadID: 'accepted', dispatchedToCloudTask: null,
    }) });
    await invokeWorker({ id: 'activity-sync-queue-item-1-101-recovery-2', data: { queueItemId: 'queue-item-1', queueDateCreated: 101, dispatchRecoveryGeneration: 2 } });
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'stale' }));
  });

  it('schedules a pending COROS status poll and completes at info level', async () => {
    const nowMs = 1_700_000_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 1,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
      }),
    });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async (queueItem: {
      retryCount?: number;
      dispatchedToCloudTask?: number | null;
    }) => {
      queueItem.retryCount = 2;
      // Use a due time below the 30-minute retry fallback so this verifies that
      // the worker honors the durable transaction marker.
      queueItem.dispatchedToCloudTask = nowMs + (25 * 60 * 1000);

      return 'PROVIDER_STATUS_PENDING';
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'queue-item-1',
      nowMs + (25 * 60 * 1000),
      1500,
    );
    expect(mockShouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
      'user-1',
      'corosAPI',
      'queue-item-1',
      'before_activity_sync_pending_status_poll_enqueue',
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] COROS activity upload is still processing; status poll is scheduled.',
      expect.objectContaining({
        queueItemId: 'queue-item-1',
        providerState: 'pending',
        providerStatus: 1,
        pollDelaySeconds: 1500,
        retryCount: 2,
        taskEnqueued: true,
      }),
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it('schedules a pending Wahoo status poll and completes at info level', async () => {
    const nowMs = 1_700_000_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 0,
        userID: 'user-1',
        destinationServiceName: 'wahooAPI',
      }),
    });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async (queueItem: {
      retryCount?: number;
      dispatchedToCloudTask?: number | null;
      destinationUploadID?: string;
    }) => {
      queueItem.retryCount = 1;
      queueItem.destinationUploadID = 'wahoo-upload-1';
      queueItem.dispatchedToCloudTask = nowMs + (15 * 60 * 1000);

      return 'PROVIDER_STATUS_PENDING';
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'queue-item-1',
      nowMs + (15 * 60 * 1000),
      900,
    );
    expect(mockShouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
      'user-1',
      'wahooAPI',
      'queue-item-1',
      'before_activity_sync_pending_status_poll_enqueue',
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Wahoo activity work is deferred; retry is scheduled.',
      expect.objectContaining({
        queueItemId: 'queue-item-1',
        providerState: 'pending',
        pollDelaySeconds: 900,
        retryCount: 1,
        taskEnqueued: true,
      }),
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it.each([false, true])('schedules a Wahoo quota wait without a failed HTTP response (accepted: %s)', async accepted => {
    const nowMs = Date.now();
    const scheduledAtMs = nowMs + 8 * 60 * 60 * 1000;
    mockQueueGet.mockResolvedValueOnce({
      exists: true, id: 'queue-item-1', ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI',
        ...(accepted ? { destinationUploadID: 'accepted-1' } : {}) }),
    });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async queueItem => {
      queueItem.dispatchedToCloudTask = scheduledAtMs;

      return 'RETRY_INCREMENTED';
    });
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('queue-item-1', scheduledAtMs, 28800);
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'deferred' }));
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it.each([true, false])('confirms a known cooldown handoff before ACK (new task: %s)', async taskEnqueued => {
    const scheduledAtMs = Date.now() + 3600_000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1',
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI', retryCount: 19 }) });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async item => {
      item.dispatchedToCloudTask = scheduledAtMs;

      return 'PROVIDER_QUOTA_DEFERRED';
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(taskEnqueued);
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('queue-item-1', scheduledAtMs, 3600);
    expect(mockLoggerInfo).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ outcome: 'deferred' }));
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it('recovers a failed known-cooldown handoff using the same durable deadline', async () => {
    const scheduledAtMs = Date.now() + 3600_000;
    const item = { processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI', dispatchedToCloudTask: null as number | null };
    mockQueueGet.mockImplementation(async () => ({ exists: true, id: 'queue-item-1', data: () => ({ ...item }) }));
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async processingItem => {
      item.dispatchedToCloudTask = processingItem.dispatchedToCloudTask = scheduledAtMs;

      return 'PROVIDER_QUOTA_DEFERRED';
    });
    mockEnqueueActivitySyncTask.mockRejectedValueOnce(new Error('enqueue unavailable')).mockResolvedValueOnce(false);
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).rejects.toThrow('enqueue unavailable');
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledOnce();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledTimes(2);
    expect(mockEnqueueActivitySyncTask.mock.calls.every(([, deadline]) => deadline === scheduledAtMs)).toBe(true);
  });

  it.each(['PROVIDER_QUOTA_DEFERRED', 'RETRY_INCREMENTED', 'PROVIDER_STATUS_PENDING'])('does not acknowledge %s when the duplicate is the currently running task', async result => {
    const scheduledAtMs = Date.now() + 2000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1',
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI' }) });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async item => {
      item.dispatchedToCloudTask = scheduledAtMs;

      return result;
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);
    await expect(invokeWorker({ id: `activity-sync-queue-item-1-${scheduledAtMs}`, data: { queueItemId: 'queue-item-1' } }))
      .rejects.toThrow('own active task');
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it('reuses a near-due Wahoo task for a different delivery without restarting processing', async () => {
    const scheduledAtMs = Date.now() + 2000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1',
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI', dispatchedToCloudTask: scheduledAtMs }) });
    await invokeWorker({ id: 'activity-sync-queue-item-1-original', data: { queueItemId: 'queue-item-1' } });
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('queue-item-1', scheduledAtMs, expect.any(Number));
  });

  it('processes its own Wahoo scheduled task despite an early local clock', async () => {
    const scheduledAtMs = Date.now() + 60_000;
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1',
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI', dispatchedToCloudTask: scheduledAtMs }) });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROCESSED');
    await invokeWorker({ id: `activity-sync-queue-item-1-${scheduledAtMs}`, data: { queueItemId: 'queue-item-1' } });
    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledOnce();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([undefined, null, -1, Number.MAX_SAFE_INTEGER - 1])('rejects a cooldown without a valid saved deadline: %s', async deadline => {
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1', data: () => ({ processed: false, destinationServiceName: 'wahooAPI' }) });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async item => {
      item.dispatchedToCloudTask = deadline;

      return 'PROVIDER_QUOTA_DEFERRED';
    });
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).rejects.toThrow('valid delayed-task deadline');
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it.each([false, true])('honors an existing Wahoo daily-quota wait without early processing (accepted: %s)', async accepted => {
    const scheduledAtMs = Date.now() + 20 * 60 * 60 * 1000;
    mockQueueGet.mockResolvedValueOnce({
      exists: true, id: 'queue-item-1', ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI',
        dispatchedToCloudTask: scheduledAtMs, ...(accepted ? { destinationUploadID: 'accepted-1' } : {}) }),
    });
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith('queue-item-1', scheduledAtMs, 72000);
  });

  it('fails for transport recovery when enqueueing a committed Wahoo quota wait fails', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: true, id: 'queue-item-1',
      data: () => ({ processed: false, userID: 'user-1', destinationServiceName: 'wahooAPI' }) });
    mockProcessActivitySyncQueueItem.mockImplementationOnce(async queueItem => {
      queueItem.dispatchedToCloudTask = Date.now() + 3600_000;

      return 'RETRY_INCREMENTED';
    });
    mockEnqueueActivitySyncTask.mockRejectedValueOnce(new Error('enqueue unavailable'));
    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).rejects.toThrow('enqueue unavailable');
  });

  it('re-enqueues an already planned COROS status poll without polling early', async () => {
    const nowMs = 1_700_000_000_000;
    const scheduledAtMs = nowMs + (25 * 60 * 1000);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 2,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
        destinationUploadID: 'coros-upload-1',
        destinationProviderUserID: 'coros-user-1',
        dispatchedToCloudTask: scheduledAtMs,
      }),
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockShouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
      'user-1',
      'corosAPI',
      'queue-item-1',
      'before_activity_sync_pending_status_poll_enqueue',
    );
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'queue-item-1',
      scheduledAtMs,
      1500,
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] COROS activity upload is still processing; status poll is scheduled.',
      expect.objectContaining({
        taskEnqueued: false,
        reschedulingExistingPoll: true,
      }),
    );
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it('re-enqueues an already planned Wahoo status poll without polling early', async () => {
    const nowMs = 1_700_000_000_000;
    const scheduledAtMs = nowMs + (15 * 60 * 1000);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 1,
        userID: 'user-1',
        destinationServiceName: 'wahooAPI',
        destinationUploadID: 'wahoo-upload-1',
        dispatchedToCloudTask: scheduledAtMs,
      }),
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(false);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'queue-item-1',
      scheduledAtMs,
      900,
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Wahoo activity work is deferred; retry is scheduled.',
      expect.objectContaining({
        providerState: 'pending',
        taskEnqueued: false,
        reschedulingExistingPoll: true,
      }),
    );
    expect(mockLoggerError).not.toHaveBeenCalled();
  });

  it('keeps the original COROS poll schedule when the deletion guard spans its due time', async () => {
    const nowMs = 1_700_000_000_000;
    const scheduledAtMs = nowMs + (6 * 1000);
    let currentNowMs = nowMs;
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentNowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 2,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
        destinationUploadID: 'coros-upload-1',
        destinationProviderUserID: 'coros-user-1',
        dispatchedToCloudTask: scheduledAtMs,
      }),
    });
    mockShouldSkipQueueWorkForDeletedUser.mockImplementationOnce(async () => {
      currentNowMs = scheduledAtMs + 1;

      return false;
    });
    mockEnqueueActivitySyncTask.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockProcessActivitySyncQueueItem).not.toHaveBeenCalled();
    expect(mockEnqueueActivitySyncTask).toHaveBeenCalledWith(
      'queue-item-1',
      scheduledAtMs,
      1,
    );
  });

  it('processes a COROS status poll once it is within the scheduling grace window', async () => {
    const nowMs = 1_700_000_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        retryCount: 2,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
        destinationUploadID: 'coros-upload-1',
        destinationProviderUserID: 'coros-user-1',
        dispatchedToCloudTask: nowMs + (5 * 1000),
      }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROCESSED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    dateNowSpy.mockRestore();

    expect(mockProcessActivitySyncQueueItem).toHaveBeenCalledOnce();
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
  });

  it('does not enqueue a pending COROS status poll after account deletion starts', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
      }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROVIDER_STATUS_PENDING');
    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockShouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
      'user-1',
      'corosAPI',
      'queue-item-1',
      'before_activity_sync_pending_status_poll_enqueue',
    );
    expect(mockEnqueueActivitySyncTask).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Skipping pending COROS status poll for item queue-item-1 because the account is deleted or deleting.',
    );
  });

  it('rethrows a pending-poll scheduling failure so Cloud Tasks retries it', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        userID: 'user-1',
        destinationServiceName: 'corosAPI',
      }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('PROVIDER_STATUS_PENDING');
    const schedulingError = new Error('Cloud Tasks unavailable');
    mockEnqueueActivitySyncTask.mockRejectedValueOnce(schedulingError);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('Cloud Tasks unavailable');
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[ActivitySyncTaskWorker] Error processing item queue-item-1:',
      schedulingError,
    );
  });

  it('stops Cloud Task retries when accepted provider work requires manual reconciliation', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'activitySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessActivitySyncQueueItem.mockResolvedValueOnce('SKIPPED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
  });
});
