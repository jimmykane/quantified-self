import { beforeEach, describe, expect, it, vi } from 'vitest';

interface TaskRequestMock {
  data: {
    queueItemId: string;
  };
}

type TaskHandlerMock = (request: TaskRequestMock) => unknown;

type TaskCallableMock = (request: TaskRequestMock) => Promise<void>;

const {
  mockQueueGet,
  mockFailedJobsGet,
  mockIsQueueItemDeletedForUserCleanup,
  mockProcessRouteDeliverySyncQueueItem,
} = vi.hoisted(() => ({
  mockQueueGet: vi.fn(),
  mockFailedJobsGet: vi.fn(),
  mockIsQueueItemDeletedForUserCleanup: vi.fn(),
  mockProcessRouteDeliverySyncQueueItem: vi.fn(),
}));

vi.mock('firebase-functions/v2/tasks', () => ({
  onTaskDispatched: (_opts: unknown, handler: TaskHandlerMock) => handler,
}));

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: vi.fn((collectionName: string) => ({
      doc: vi.fn((id: string) => ({
        id,
        get: collectionName === 'routeDeliverySyncQueue' ? mockQueueGet : mockFailedJobsGet,
        ref: { id, path: `${collectionName}/${id}` },
      })),
    })),
  }),
}));

vi.mock('../route-delivery-sync/process-queue-item', () => ({
  processRouteDeliverySyncQueueItem: mockProcessRouteDeliverySyncQueueItem,
}));

vi.mock('../queue/cleanup-tombstone', () => ({
  isQueueItemDeletedForUserCleanup: mockIsQueueItemDeletedForUserCleanup,
}));

vi.mock('../queue-utils', () => ({
  QueueResult: {
    Processed: 'PROCESSED',
    Skipped: 'SKIPPED',
    Deferred: 'DEFERRED',
    RetryIncremented: 'RETRY_INCREMENTED',
    MovedToDLQ: 'MOVED_TO_DLQ',
    Failed: 'FAILED',
  },
}));

vi.mock('firebase-functions/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

import { processRouteDeliverySyncTask } from './route-delivery-sync-worker';
import * as logger from 'firebase-functions/logger';

const invokeWorker = (request: TaskRequestMock): Promise<void> =>
  (processRouteDeliverySyncTask as unknown as TaskCallableMock)(request);

describe('processRouteDeliverySyncTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsQueueItemDeletedForUserCleanup.mockResolvedValue(false);
  });

  it('processes a valid queue item', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'routeDeliverySyncQueue/queue-item-1' },
      data: () => ({
        processed: false,
        userID: 'user-1',
      }),
    });
    mockProcessRouteDeliverySyncQueueItem.mockResolvedValueOnce('PROCESSED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockProcessRouteDeliverySyncQueueItem).toHaveBeenCalledWith(expect.objectContaining({
      id: 'queue-item-1',
      processed: false,
      userID: 'user-1',
    }));
  });

  it('returns without processing when queue item is already processed', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'routeDeliverySyncQueue/queue-item-1' },
      data: () => ({ processed: true }),
    });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessRouteDeliverySyncQueueItem).not.toHaveBeenCalled();
  });

  it('stops retries when queue item is missing but exists in failed_jobs', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: true });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(mockProcessRouteDeliverySyncQueueItem).not.toHaveBeenCalled();
  });

  it('throws when queue item is missing and not in failed_jobs', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: false });

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('[RouteDeliverySyncTaskWorker] Queue item queue-item-1 not found in routeDeliverySyncQueue');
  });

  it('stops retries when queue item was deleted during queue cleanup', async () => {
    mockQueueGet.mockResolvedValueOnce({ exists: false });
    mockFailedJobsGet.mockResolvedValueOnce({ exists: false });
    mockIsQueueItemDeletedForUserCleanup.mockResolvedValueOnce(true);

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();

    expect(mockIsQueueItemDeletedForUserCleanup).toHaveBeenCalledWith('routeDeliverySyncQueue', 'queue-item-1');
    expect(mockProcessRouteDeliverySyncQueueItem).not.toHaveBeenCalled();
  });

  it('rethrows when processing signals retry', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'routeDeliverySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessRouteDeliverySyncQueueItem.mockResolvedValueOnce('RETRY_INCREMENTED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } }))
      .rejects
      .toThrow('Item queue-item-1 failed and was scheduled for retry.');
  });

  it('stops Cloud Task retries when processing defers the queue item', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'routeDeliverySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessRouteDeliverySyncQueueItem.mockResolvedValueOnce('DEFERRED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
  });

  it('stops Cloud Task retries when accepted provider work requires manual reconciliation', async () => {
    mockQueueGet.mockResolvedValueOnce({
      exists: true,
      id: 'queue-item-1',
      ref: { path: 'routeDeliverySyncQueue/queue-item-1' },
      data: () => ({ processed: false }),
    });
    mockProcessRouteDeliverySyncQueueItem.mockResolvedValueOnce('SKIPPED');

    await expect(invokeWorker({ data: { queueItemId: 'queue-item-1' } })).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      '[RouteDeliverySyncTaskWorker] Item queue-item-1 requires manual reconciliation; stopping automatic retries.',
    );
  });
});
