import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const hoisted = vi.hoisted(() => {
  const capturedOnDocumentDeletedOptions = { value: undefined as unknown };

  const capturedHandler: CapturedRouteDeleteHandler = {};

  const mockOnDocumentDeleted = vi.fn((options: { document: string; region: string; retry: boolean }, handler: NonNullable<typeof capturedHandler.value>) => {
    capturedOnDocumentDeletedOptions.value = options;
    capturedHandler.value = handler;

    return handler;
  });

  const recursiveDeleteMock = vi.fn().mockResolvedValue(undefined);
  const routesCountGetMock = vi.fn();

  const collectionMock = vi.fn((path: string) => {
    if (path === 'users' || path === 'userDeletionTombstones') {
      return {
        path,
        doc: (id: string) => ({ path: `${path}/${id}` }),
      };
    }

    if (path.endsWith('/routes')) {
      return {
        path,
        count: () => ({ get: routesCountGetMock }),
      };
    }

    return { path };
  });

  const routeGetMock = vi.fn().mockResolvedValue({ exists: false });
  const docMock = vi.fn((path: string) => path === 'users/user-1/routes/route-1' ? { path, get: routeGetMock } : { path });
  const transactionGetMock = vi.fn();
  const markers = new Map<string, Record<string, string | number | boolean | null>>();

  const transactionSetMock = vi.fn((ref: { path: string }, value: Record<string, string | number | boolean | null>) => {
    if (ref.path.includes('/routeQuota/deletions/')) markers.set(ref.path, { ...markers.get(ref.path), ...value });
  });

  const get = async (ref: { path: string }) => {
    const stored = markers.get(ref.path);
    const snapshot = await transactionGetMock(ref);

    return stored ? { exists: true, data: () => ({ ...snapshot.data(), ...stored }) } : snapshot;
  };

  const runTransactionMock = vi.fn(async (handler: unknown) => (
    handler as (transaction: unknown) => Promise<unknown>
  )({
    get,
    set: transactionSetMock,
  }));

  const deleteFilesMock = vi.fn().mockResolvedValue(undefined);
  const serverTimestampMock = vi.fn(() => 'SERVER_TIMESTAMP');

  return {
    capturedOnDocumentDeletedOptions,
    capturedHandler,
    mockOnDocumentDeleted,
    recursiveDeleteMock,
    routesCountGetMock,
    collectionMock,
    docMock,
    routeGetMock,
    markers,
    get,
    transactionGetMock,
    transactionSetMock,
    runTransactionMock,
    deleteFilesMock,
    serverTimestampMock,
  };
});

vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentDeleted: hoisted.mockOnDocumentDeleted,
}));

vi.mock('firebase-functions/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    collection: hoisted.collectionMock,
    doc: hoisted.docMock,
    recursiveDelete: hoisted.recursiveDeleteMock,
    runTransaction: hoisted.runTransactionMock,
  }),
  storage: () => ({
    bucket: () => ({
      deleteFiles: hoisted.deleteFilesMock,
    }),
  }),
}));

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    serverTimestamp: hoisted.serverTimestampMock,
  },
}));

import { cleanupRouteFiles } from './cleanup';
import * as logger from 'firebase-functions/logger';

function activeUserGuardSnapshot(ref: { path: string }) {
  if (ref.path === 'users/user-1') {
    return {
      exists: true,
      data: () => ({}),
    };
  }

  if (ref.path === 'userDeletionTombstones/user-1') {
    return {
      exists: false,
      data: () => ({}),
    };
  }

  return null;
}

interface CapturedRouteDeleteHandler {
  value?: (event: RouteDeleteFixture) => Promise<void>;
}

interface RouteDeleteFixture {
  id: string;
  data: { updateTime?: { seconds: number; nanoseconds: number } };
  params: { userId: string; routeId: string };
}

async function runRouteDelete(event: RouteDeleteFixture): Promise<void> {
  const handler = hoisted.capturedHandler.value;

  if (!handler) throw new Error('Route delete handler was not registered.');
  await handler(event);
}

describe('cleanupRouteFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.markers.clear();
    hoisted.routeGetMock.mockResolvedValue({ exists: false });
    hoisted.routesCountGetMock.mockResolvedValue({ data: () => ({ count: 2 }) });
    hoisted.transactionGetMock.mockImplementation(async (ref: { path: string }) => {
      const guardSnapshot = activeUserGuardSnapshot(ref);

      if (guardSnapshot) {
        return guardSnapshot;
      }

      if (ref.path.endsWith('/metaData/routeQuota')) {
        return {
          exists: true,
          data: () => ({ routeCount: 3 }),
        };
      }

      return {
        exists: false,
        data: () => ({}),
      };
    });
    hoisted.runTransactionMock.mockImplementation(async (handler: unknown) => (
      handler as (transaction: unknown) => Promise<unknown>
    )({
      get: hoisted.get,
      set: hoisted.transactionSetMock,
    }));
  });

  function deleteMarkerPath(eventId: string): string {
    const markerId = createHash('sha256')
      .update(eventId)
      .digest('hex');

    return `users/user-1/metaData/routeQuota/deletions/${markerId}`;
  }

  it('configures the route cleanup trigger as retryable', () => {
    expect(hoisted.capturedOnDocumentDeletedOptions.value).toMatchObject({
      document: 'users/{userId}/routes/{routeId}',
      region: 'europe-west3',
      retry: true,
    });
  });

  it('reconciles route quota and deletes route metadata and original files by route prefix', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;

    await wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.docMock).toHaveBeenCalledWith('users/user-1/metaData/routeQuota');
    expect(hoisted.collectionMock).toHaveBeenCalledWith('users/user-1/routes');
    expect(hoisted.routesCountGetMock).toHaveBeenCalledOnce();
    expect(hoisted.transactionSetMock).toHaveBeenCalledWith(
      { path: 'users/user-1/metaData/routeQuota' },
      {
        routeCount: 2,
        updatedAt: 'SERVER_TIMESTAMP',
        lastDeletedRouteId: 'route-1',
        reconciledAfterDeleteAt: 'SERVER_TIMESTAMP',
      },
      { merge: true },
    );
    expect(hoisted.transactionSetMock).toHaveBeenCalledWith(
      { path: deleteMarkerPath('delete-event-1') },
      {
        routeId: 'route-1',
        eventId: 'delete-event-1',
        eventTime: '2026-06-07T07:00:00.000Z',
        processedAt: 'SERVER_TIMESTAMP',
      },
      { merge: true },
    );
    expect(hoisted.collectionMock).toHaveBeenCalledWith('users/user-1/routes/route-1/metaData');
    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/metaData' });
    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/deliveryLocks' });
    expect(hoisted.deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'users/user-1/routes/route-1/',
      force: true,
    });
  });

  it.each([[true, true], [false, true], [false, false]])('skips route quota writes with correct severity (user exists: %s, deleting: %s)', async (userExists, deletionInProgress) => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    hoisted.transactionGetMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'users/user-1') {
        return {
          exists: userExists,
          data: () => ({}),
        };
      }

      if (ref.path === 'userDeletionTombstones/user-1') {
        return {
          exists: deletionInProgress,
          data: () => ({}),
        };
      }

      return {
        exists: false,
        data: () => ({}),
      };
    });

    await wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.routesCountGetMock).not.toHaveBeenCalled();
    expect(hoisted.transactionSetMock).not.toHaveBeenCalled();
    const message = 'Skipping route quota reconciliation because user is missing or deletion is in progress';
    expect(deletionInProgress ? logger.info : logger.warn).toHaveBeenCalledWith(message, expect.objectContaining({
      userExists, deletionInProgress,
    }));
    expect(deletionInProgress ? logger.warn : logger.info).not.toHaveBeenCalledWith(message, expect.anything());
    expect(hoisted.recursiveDeleteMock).not.toHaveBeenCalled();
    expect(hoisted.deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'users/user-1/routes/route-1/',
      force: true,
    });
  });

  it('continues deleting route original files when metadata cleanup fails', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    const error = new Error('metadata cleanup failed');
    hoisted.recursiveDeleteMock.mockRejectedValueOnce(error);

    await expect(wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    })).rejects.toThrow('Route cleanup failed: metadata.');

    expect(hoisted.deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'users/user-1/routes/route-1/',
      force: true,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to clean up route metadata',
      { userId: 'user-1', routeId: 'route-1', error },
    );
  });

  it('continues route cleanup when original file deletion fails', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    const error = new Error('storage cleanup failed');
    hoisted.deleteFilesMock.mockRejectedValueOnce(error);

    await expect(wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    })).rejects.toThrow('Route cleanup failed: storage.');

    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/metaData' });
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to clean up route original files',
      {
        userId: 'user-1',
        routeId: 'route-1',
        storagePrefix: 'users/user-1/routes/route-1/',
        error,
      },
    );
  });

  it('continues route cleanup when quota counter reconciliation fails', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    const error = new Error('quota counter failed');
    hoisted.routesCountGetMock.mockRejectedValueOnce(error);

    await expect(wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    })).rejects.toThrow('Route cleanup failed: quota.');

    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/metaData' });
    expect(hoisted.deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'users/user-1/routes/route-1/',
      force: true,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to reconcile route quota counter after delete',
      { userId: 'user-1', routeId: 'route-1', eventId: 'delete-event-1', error },
    );
  });

  it('initializes a missing route quota counter from the aggregate count during deletion', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    hoisted.transactionGetMock.mockImplementation(async (ref: { path: string }) => {
      const guardSnapshot = activeUserGuardSnapshot(ref);

      if (guardSnapshot) {
        return guardSnapshot;
      }

      return {
        exists: false,
        data: () => ({}),
      };
    });

    await wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.transactionSetMock).toHaveBeenCalledWith(
      { path: 'users/user-1/metaData/routeQuota' },
      {
        routeCount: 2,
        updatedAt: 'SERVER_TIMESTAMP',
        lastDeletedRouteId: 'route-1',
        reconciledAfterDeleteAt: 'SERVER_TIMESTAMP',
        initializedAt: 'SERVER_TIMESTAMP',
      },
      { merge: true },
    );
    expect(hoisted.transactionSetMock).toHaveBeenCalledWith(
      { path: deleteMarkerPath('delete-event-1') },
      expect.objectContaining({
        routeId: 'route-1',
        eventId: 'delete-event-1',
      }),
      { merge: true },
    );
    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/metaData' });
  });

  it('repairs an invalid route quota counter from the aggregate count during deletion', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    hoisted.transactionGetMock.mockImplementation(async (ref: { path: string }) => {
      const guardSnapshot = activeUserGuardSnapshot(ref);

      if (guardSnapshot) {
        return guardSnapshot;
      }

      if (ref.path.endsWith('/metaData/routeQuota')) {
        return {
          exists: true,
          data: () => ({ routeCount: 'invalid' }),
        };
      }

      return {
        exists: false,
        data: () => ({}),
      };
    });

    await wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.transactionSetMock).toHaveBeenCalledWith(
      { path: 'users/user-1/metaData/routeQuota' },
      {
        routeCount: 2,
        updatedAt: 'SERVER_TIMESTAMP',
        lastDeletedRouteId: 'route-1',
        reconciledAfterDeleteAt: 'SERVER_TIMESTAMP',
        repairedAt: 'SERVER_TIMESTAMP',
      },
      { merge: true },
    );
  });

  it('finishes file cleanup when an older receipt already records quota reconciliation', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;
    hoisted.transactionGetMock.mockImplementation(async (ref: { path: string }) => {
      const guardSnapshot = activeUserGuardSnapshot(ref);

      if (guardSnapshot) {
        return guardSnapshot;
      }

      if (ref.path.endsWith('/metaData/routeQuota')) {
        return {
          exists: true,
          data: () => ({ routeCount: 3 }),
        };
      }

      return {
        exists: true,
        data: () => ({ routeId: 'route-1', processedAt: 'SERVER_TIMESTAMP' }),
      };
    });

    await wrapped({
      id: 'delete-event-1',
      time: '2026-06-07T07:00:00.000Z',
      data: { exists: false },
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.routesCountGetMock).not.toHaveBeenCalled();
    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledWith({ path: 'users/user-1/routes/route-1/metaData' });
    expect(hoisted.deleteFilesMock).toHaveBeenCalledWith({
      prefix: 'users/user-1/routes/route-1/',
      force: true,
    });
  });

  it('uses the deleted revision to serialize two event IDs and acknowledge completed duplicates', async () => {

    const event = { id: 'london-event', data: { updateTime: { seconds: 123, nanoseconds: 456 } },
      params: { userId: 'user-1', routeId: 'route-1' } };

    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    hoisted.deleteFilesMock.mockImplementationOnce(async () => { started(); await pending; });

    const original = runRouteDelete(event);
    await entered;
    const duplicate = { ...event, id: 'frankfurt-event' };

    try {
      await expect(runRouteDelete(duplicate)).rejects.toThrow('already in progress');
    } finally {
      release();
      await original;
    }

    await runRouteDelete(duplicate);

    expect(hoisted.routesCountGetMock).toHaveBeenCalledOnce();
    expect(hoisted.recursiveDeleteMock).toHaveBeenCalledTimes(2);
    expect(hoisted.deleteFilesMock).toHaveBeenCalledOnce();
  });

  it('preserves metadata and files when the route has already been created again', async () => {
    hoisted.routeGetMock.mockResolvedValueOnce({ exists: true });
    await runRouteDelete({ id: 'delete-event', data: {}, params: { userId: 'user-1', routeId: 'route-1' } });
    expect(hoisted.routesCountGetMock).toHaveBeenCalledOnce();
    expect(hoisted.recursiveDeleteMock).not.toHaveBeenCalled();
    expect(hoisted.deleteFilesMock).not.toHaveBeenCalled();
  });

  it('does nothing when trigger params are missing', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;

    await wrapped({
      data: { exists: false },
      params: {
        userId: '',
        routeId: 'route-1',
      },
    });

    expect(hoisted.recursiveDeleteMock).not.toHaveBeenCalled();
    expect(hoisted.deleteFilesMock).not.toHaveBeenCalled();
    expect(hoisted.runTransactionMock).not.toHaveBeenCalled();
  });

  it('does nothing when the delete event has no snapshot data', async () => {
    const wrapped = cleanupRouteFiles as unknown as (event: unknown) => Promise<void>;

    await wrapped({
      data: null,
      params: {
        userId: 'user-1',
        routeId: 'route-1',
      },
    });

    expect(hoisted.recursiveDeleteMock).not.toHaveBeenCalled();
    expect(hoisted.deleteFilesMock).not.toHaveBeenCalled();
    expect(hoisted.runTransactionMock).not.toHaveBeenCalled();
  });
});
