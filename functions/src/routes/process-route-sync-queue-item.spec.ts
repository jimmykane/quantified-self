'use strict';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { withHistoryExecution } from '../connection-history/context';
import { HistoryLifecycleChangedError, type HistoryExecution } from '../connection-history/execution';

const routeDocuments = new Map<string, Record<string, unknown>>();

const queueUtilsMocks = {
  deferQueueItemForPendingDisconnect: vi.fn(),
  increaseRetryCountForQueueItem: vi.fn(),
  markQueueItemSkipped: vi.fn(),
  moveToDeadLetterQueue: vi.fn(),
  updateToProcessed: vi.fn(),
};

vi.mock('../queue-utils', () => ({
  QueueResult: {
    Processed: 'PROCESSED',
    Skipped: 'SKIPPED',
    Deferred: 'DEFERRED',
    MovedToDLQ: 'MOVED_TO_DLQ',
    RetryIncremented: 'RETRY_INCREMENTED',
    Failed: 'FAILED',
  },
  QUEUE_SKIPPED_REASONS: {
    UserDeletedOrDeleting: 'user_deleted_or_deleting',
  },
  deferQueueItemForPendingDisconnect: (...args: any[]) => queueUtilsMocks.deferQueueItemForPendingDisconnect(...args),
  increaseRetryCountForQueueItem: (...args: any[]) => queueUtilsMocks.increaseRetryCountForQueueItem(...args),
  markQueueItemSkipped: (...args: any[]) => queueUtilsMocks.markQueueItemSkipped(...args),
  moveToDeadLetterQueue: (...args: any[]) => queueUtilsMocks.moveToDeadLetterQueue(...args),
  updateToProcessed: (...args: any[]) => queueUtilsMocks.updateToProcessed(...args),
}));

const utilsMocks = {
  generateIDFromParts: vi.fn(),
};

vi.mock('../utils', () => ({
  generateIDFromParts: (...args: any[]) => utilsMocks.generateIDFromParts(...args),
}));

const routeProcessingMocks = {
  assignRouteSegmentIDs: vi.fn(),
  getRouteParsingFailureMessage: vi.fn(),
  parseRoutePayload: vi.fn(),
};

vi.mock('./route-processing', () => ({
  RouteProcessingHttpStatusError: class RouteProcessingHttpStatusError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
      this.name = 'RouteProcessingHttpStatusError';
    }
  },
  assignRouteSegmentIDs: (...args: any[]) => routeProcessingMocks.assignRouteSegmentIDs(...args),
  getRouteParsingFailureMessage: (...args: any[]) => routeProcessingMocks.getRouteParsingFailureMessage(...args),
  parseRoutePayload: (...args: any[]) => routeProcessingMocks.parseRoutePayload(...args),
}));

const suuntoRouteMocks = {
  createSuuntoRouteUploadContext: vi.fn(),
  exportSuuntoRouteAsGPX: vi.fn(),
  listSuuntoRoutes: vi.fn(),
};

vi.mock('../suunto/routes', () => ({
  createSuuntoRouteUploadContext: (...args: any[]) => suuntoRouteMocks.createSuuntoRouteUploadContext(...args),
  exportSuuntoRouteAsGPX: (...args: any[]) => suuntoRouteMocks.exportSuuntoRouteAsGPX(...args),
  listSuuntoRoutes: (...args: any[]) => suuntoRouteMocks.listSuuntoRoutes(...args),
}));

const sourceLifecycleMocks = {
  captureCurrentSuuntoRouteDeliverySourceLifecycle: vi.fn(),
  recheckSuuntoRouteDeliverySourceLifecycleInTransaction: vi.fn(),
};

vi.mock('../route-delivery-sync/source-lifecycle', () => ({
  captureCurrentSuuntoRouteDeliverySourceLifecycle: (...args: any[]) => (
    sourceLifecycleMocks.captureCurrentSuuntoRouteDeliverySourceLifecycle(...args)
  ),
  recheckSuuntoRouteDeliverySourceLifecycleInTransaction: (...args: any[]) => (
    sourceLifecycleMocks.recheckSuuntoRouteDeliverySourceLifecycleInTransaction(...args)
  ),
}));

const upsertSyncedRouteMocks = {
  upsertSyncedRoute: vi.fn(),
};

vi.mock('./upsert-synced-route', () => ({
  SyncedRouteLimitExceededError: class SyncedRouteLimitExceededError extends Error {},
  SyncedRouteProAccessRequiredError: class SyncedRouteProAccessRequiredError extends Error {},
  SyncedRouteSkippedForDeletedUserError: class SyncedRouteSkippedForDeletedUserError extends Error {},
  upsertSyncedRoute: (...args: any[]) => upsertSyncedRouteMocks.upsertSyncedRoute(...args),
}));

const routeDeliverySyncMocks = {
  buildRouteDeliverySourceRevisionKeyForRouteSource: vi.fn(),
  enqueueRouteDeliverySyncJobsForImportedRoute: vi.fn(),
};

vi.mock('../route-delivery-sync/enqueue-imported-route', () => ({
  enqueueRouteDeliverySyncJobsForImportedRoute: (...args: any[]) => routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute(...args),
}));

vi.mock('../route-delivery-sync/revision', () => ({
  buildRouteDeliverySourceRevisionKeyForRouteSource: (...args: any[]) => routeDeliverySyncMocks.buildRouteDeliverySourceRevisionKeyForRouteSource(...args),
}));

vi.mock('../shared/user-deletion-guard', () => ({
  UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
    readonly name = 'UserDeletionGuardReadError';
  },
}));

vi.mock('firebase-functions/v2/https', () => ({
  HttpsError: class HttpsError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
      this.name = 'HttpsError';
    }
  },
}));

const storedRouteOriginals = new Map<string, Buffer | Error>();

const storageDownloadMock = vi.fn(async (path: string) => {
  const storedValue = storedRouteOriginals.get(path);

  if (storedValue instanceof Error) {
    throw storedValue;
  }

  if (!storedValue) {
    const error = new Error('not found') as Error & { code?: number };
    error.code = 404;
    throw error;
  }

  return [storedValue];
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    doc: (path: string) => ({
      get: vi.fn().mockImplementation(async () => {
        const data = routeDocuments.get(path);
        return {
          exists: data !== undefined,
          data: () => data,
        };
      }),
    }),
  }),
  storage: () => ({
    bucket: () => ({
      file: (path: string) => ({
        download: () => storageDownloadMock(path),
      }),
    }),
  }),
}));

import { processRouteSyncQueueItem } from './process-route-sync-queue-item';
import { QueueResult } from '../queue-utils';

function createQueueItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'queue-1',
    ref: { update: vi.fn() },
    dateCreated: 1,
    processed: false,
    retryCount: 0,
    totalRetryCount: 0,
    errors: [],
    dispatchedToCloudTask: null,
    sourceServiceName: ServiceNames.SuuntoApp,
    providerUserId: 'suunto-user',
    providerRouteId: 'provider-route-1',
    providerRouteName: 'Morning Route',
    providerRouteCreatedAt: 1700000000000,
    providerRouteModifiedAt: 1700000005000,
    manual: false,
    firebaseUserID: 'user-1',
    ...overrides,
  } as any;
}

function createParsedRouteFile() {
  let id: string | null = null;
  const routes = [{ name: 'Imported segment' }];

  return {
    name: 'Imported route',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    hasRoutes: vi.fn(() => true),
    getRoutes: vi.fn(() => routes),
    setID: vi.fn((nextID: string) => { id = nextID; }),
    getID: vi.fn(() => id),
  };
}

function createTimestampLike(dateString: string) {
  const date = new Date(dateString);

  return {
    seconds: Math.floor(date.getTime() / 1000),
    nanoseconds: (date.getTime() % 1000) * 1_000_000,
    toDate: () => date,
  };
}

function createSuuntoGPXRoute(revision: number): string {
  return `<gpx xmlns="http://www.topografix.com/GPX/1/1" creator="Suunto app" version="1.1">
    <metadata><name>Morning Route</name><extensions>
      <route xmlns="http://www.suunto.com/xmlschemas/RouteExtension/v1">
        <id>provider-route-1</id><modified>${revision}</modified><revision>${revision}</revision>
        <activityId>1</activityId>
      </route>
    </extensions></metadata>
    <rte><rtept lat="0" lon="0"><ele>10</ele></rtept>
      <rtept lat="0.01" lon="0.01"><ele>20</ele></rtept></rte>
  </gpx>`;
}

describe('processRouteSyncQueueItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeDocuments.clear();
    storedRouteOriginals.clear();
    utilsMocks.generateIDFromParts.mockResolvedValue('route-doc-1');
    queueUtilsMocks.markQueueItemSkipped.mockResolvedValue(QueueResult.Processed);
    queueUtilsMocks.updateToProcessed.mockResolvedValue(QueueResult.Processed);
    queueUtilsMocks.deferQueueItemForPendingDisconnect.mockResolvedValue(QueueResult.Deferred);
    queueUtilsMocks.increaseRetryCountForQueueItem.mockResolvedValue(QueueResult.RetryIncremented);
    queueUtilsMocks.moveToDeadLetterQueue.mockResolvedValue(QueueResult.MovedToDLQ);
    routeProcessingMocks.parseRoutePayload.mockResolvedValue(createParsedRouteFile());
    routeProcessingMocks.getRouteParsingFailureMessage.mockReturnValue('Could not parse route.');
    sourceLifecycleMocks.captureCurrentSuuntoRouteDeliverySourceLifecycle.mockResolvedValue({
      status: 'active',
      fence: {
        connectionStateGeneration: 'connection-generation-1',
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
      },
    });
    sourceLifecycleMocks.recheckSuuntoRouteDeliverySourceLifecycleInTransaction.mockResolvedValue({
      status: 'active',
      fence: {
        connectionStateGeneration: 'connection-generation-1',
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
      },
    });
    suuntoRouteMocks.createSuuntoRouteUploadContext.mockResolvedValue({
      tokenRefs: [],
      userNames: ['suunto-user'],
    });
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockResolvedValue('<gpx />');
    suuntoRouteMocks.listSuuntoRoutes.mockResolvedValue({
      routes: [{
        providerUserId: 'suunto-user',
        providerSourceKey: 'suunto-user:1700000000000',
        id: 'provider-route-1',
        description: 'Morning Route',
      }],
      successfulProviderUserIds: ['suunto-user'],
      failedProviderUserIds: [],
      successfulProviderSourceKeys: ['suunto-user:1700000000000'],
      failedProviderSourceKeys: [],
    });
    upsertSyncedRouteMocks.upsertSyncedRoute.mockResolvedValue({
      status: 'created',
      routeID: 'route-doc-1',
      routeCountAfterWrite: 1,
    });
    routeDeliverySyncMocks.buildRouteDeliverySourceRevisionKeyForRouteSource.mockReturnValue('SuuntoApp:provider-route-1:1700000005000');
    routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute.mockResolvedValue({
      queued: 1,
      skippedByReason: {},
    });
  });

  it('skips provider routes that are already up to date', async () => {
    const savedModifiedAt = createTimestampLike('2026-02-01T12:00:09.000Z');
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      updatedAt: createTimestampLike('2026-02-01T12:00:10.000Z'),
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: savedModifiedAt,
        importedAt: createTimestampLike('2026-02-01T12:00:01.000Z'),
      },
    });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-01T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_route_up_to_date',
      expect.objectContaining({
        resultRouteId: 'route-doc-1',
        resultStatus: 'skipped',
      }),
    );
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).not.toHaveBeenCalled();
    expect(routeDeliverySyncMocks.buildRouteDeliverySourceRevisionKeyForRouteSource).toHaveBeenCalledWith(expect.objectContaining({
      sourceServiceName: ServiceNames.SuuntoApp,
      sourceSummary: expect.objectContaining({
        providerRouteId: 'provider-route-1',
        modifiedAt: savedModifiedAt,
      }),
      fallbackRouteID: 'route-doc-1',
    }));
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).toHaveBeenCalledWith(expect.objectContaining({
      userID: 'user-1',
      savedRouteID: 'route-doc-1',
      sourceServiceName: ServiceNames.SuuntoApp,
      sourceProviderRouteId: 'provider-route-1',
      sourceProviderUserId: 'suunto-user',
      sourceLifecycleFence: {
        connectionStateGeneration: 'connection-generation-1',
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
      },
      sourceRevisionKey: 'SuuntoApp:provider-route-1:1700000005000',
      manual: false,
    }));
    expect(suuntoRouteMocks.createSuuntoRouteUploadContext).toHaveBeenCalledTimes(2);
  });

  it('stops unchanged history routes before downstream delivery when the history authority changes', async () => {
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      sourceSummary: { sourceServiceName: ServiceNames.SuuntoApp, providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user', providerRouteName: 'Morning Route', modifiedAt: 2 },
    });
    const guard = vi.fn().mockRejectedValue(new HistoryLifecycleChangedError());
    await expect(withHistoryExecution({ beforeRequest: guard } as unknown as HistoryExecution,
      () => processRouteSyncQueueItem(createQueueItem({ manual: true, providerRouteModifiedAt: 1 }))))
      .rejects.toThrow('earlier connection');
    expect(guard).toHaveBeenCalledTimes(1);
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
    expect(queueUtilsMocks.markQueueItemSkipped).not.toHaveBeenCalled();
    expect(queueUtilsMocks.updateToProcessed).not.toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).not.toHaveBeenCalled();
  });

  it('propagates a history lifecycle change from downstream admission instead of marking the import successful', async () => {
    routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute.mockRejectedValueOnce(new HistoryLifecycleChangedError());
    await expect(processRouteSyncQueueItem(createQueueItem())).rejects.toThrow('earlier connection');
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalledTimes(1);
    expect(queueUtilsMocks.updateToProcessed).not.toHaveBeenCalled();
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('skips signed route notifications that are absent from the current Suunto account route listing', async () => {
    suuntoRouteMocks.listSuuntoRoutes.mockResolvedValueOnce({
      routes: [],
      successfulProviderUserIds: ['suunto-user'],
      failedProviderUserIds: [],
      successfulProviderSourceKeys: ['suunto-user:1700000000000'],
      failedProviderSourceKeys: [],
    });

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_route_not_listed',
      expect.objectContaining({ resultStatus: 'skipped' }),
    );
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).not.toHaveBeenCalled();
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
  });

  it('does not repeat the listing check for manual work already created from that listing', async () => {
    const result = await processRouteSyncQueueItem(createQueueItem({ manual: true }));

    expect(result).toBe(QueueResult.Processed);
    expect(suuntoRouteMocks.listSuuntoRoutes).not.toHaveBeenCalled();
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalled();
  });

  it('retries when the webhook source account route listing could not be confirmed', async () => {
    suuntoRouteMocks.listSuuntoRoutes.mockResolvedValueOnce({
      routes: [{
        providerUserId: 'another-suunto-user',
        providerSourceKey: 'another-suunto-user:1700000000000',
        id: 'provider-route-1',
      }],
      successfulProviderUserIds: ['another-suunto-user'],
      failedProviderUserIds: ['suunto-user'],
      successfulProviderSourceKeys: ['another-suunto-user:1700000000000'],
      failedProviderSourceKeys: ['suunto-user:1700000000000'],
    });

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      expect.objectContaining({
        message: 'Could not confirm the Suunto route against the current connected-account route listing.',
      }),
      1,
    );
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps the saved content revision for a timestamp-only notification (GPX revision changes: %s)', async changeGPXRevision => {
    const originalPath = 'users/user-1/routes/route-doc-1/uploads/provider-sync/original.gpx';
    const savedModifiedAt = createTimestampLike('2026-02-01T12:00:05.000Z');
    const incomingModifiedAt = new Date('2026-02-02T12:00:05.000Z').getTime();
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      originalFile: {
        path: originalPath,
        extension: 'gpx',
      },
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: savedModifiedAt,
        importedAt: createTimestampLike('2026-02-01T12:00:01.000Z'),
      },
    });
    const savedGPX = createSuuntoGPXRoute(savedModifiedAt.toDate().getTime());
    storedRouteOriginals.set(originalPath, Buffer.from(savedGPX));
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockResolvedValueOnce(changeGPXRevision
      ? createSuuntoGPXRoute(incomingModifiedAt)
      : savedGPX);

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: incomingModifiedAt,
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(storageDownloadMock).toHaveBeenCalledWith(originalPath);
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).not.toHaveBeenCalled();
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_route_content_unchanged',
      expect.objectContaining({
        resultRouteId: 'route-doc-1',
        resultStatus: 'skipped',
      }),
    );
    expect(routeDeliverySyncMocks.buildRouteDeliverySourceRevisionKeyForRouteSource).toHaveBeenCalledWith(expect.objectContaining({
      sourceSummary: expect.objectContaining({ modifiedAt: savedModifiedAt }),
    }));
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).toHaveBeenCalledTimes(1);
    expect(storedRouteOriginals.get(originalPath)).toEqual(Buffer.from(savedGPX));
  });

  it('delivers a geometry edit even when Suunto also updates its embedded revision fields', async () => {
    const originalPath = 'users/user-1/routes/route-doc-1/uploads/provider-sync/original.gpx';
    const savedModifiedAt = new Date('2026-02-01T12:00:05.000Z').getTime();
    const incomingModifiedAt = new Date('2026-02-02T12:00:05.000Z').getTime();
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      originalFiles: [{ path: originalPath, extension: 'gpx' }],
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:05.000Z'),
      },
    });
    storedRouteOriginals.set(originalPath, Buffer.from(createSuuntoGPXRoute(savedModifiedAt)));
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockResolvedValueOnce(
      createSuuntoGPXRoute(incomingModifiedAt).replace('lat="0.01"', 'lat="0.02"'),
    );

    const result = await processRouteSyncQueueItem(createQueueItem({ providerRouteModifiedAt: incomingModifiedAt }));

    expect(result).toBe(QueueResult.Processed);
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalledWith(expect.objectContaining({
      sourceMetadata: expect.objectContaining({ modifiedAt: new Date(incomingModifiedAt) }),
    }));
    expect(queueUtilsMocks.markQueueItemSkipped).not.toHaveBeenCalled();
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).toHaveBeenCalledTimes(1);
  });

  it('still persists a real provider route update when the exported GPX bytes changed', async () => {
    const originalPath = 'users/user-1/routes/route-doc-1/uploads/provider-sync/original.gpx';
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      originalFiles: [{ path: originalPath, extension: 'gpx' }],
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:05.000Z'),
      },
    });
    storedRouteOriginals.set(originalPath, Buffer.from('<gpx>old route</gpx>'));

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-02T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalledTimes(1);
    expect(queueUtilsMocks.updateToProcessed).toHaveBeenCalled();
  });

  it('still persists a provider rename even when the exported GPX bytes are unchanged', async () => {
    const originalPath = 'users/user-1/routes/route-doc-1/uploads/provider-sync/original.gpx';
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      originalFile: { path: originalPath, extension: 'gpx' },
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Old Route Name',
        modifiedAt: createTimestampLike('2026-02-01T12:00:05.000Z'),
      },
    });
    storedRouteOriginals.set(originalPath, Buffer.from('<gpx />'));

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteName: 'Renamed Route',
      providerRouteModifiedAt: new Date('2026-02-02T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(storageDownloadMock).not.toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalledTimes(1);
  });

  it('does not deliver an unchanged route after its Suunto source starts disconnecting', async () => {
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      sourceSummary: {
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:09.000Z'),
      },
    });
    sourceLifecycleMocks.captureCurrentSuuntoRouteDeliverySourceLifecycle.mockResolvedValueOnce({
      status: 'disconnect_pending',
    });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-01T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Deferred);
    expect(queueUtilsMocks.deferQueueItemForPendingDisconnect).toHaveBeenCalled();
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
  });

  it('rechecks the Suunto source before delivering an unchanged route', async () => {
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      sourceSummary: {
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:09.000Z'),
      },
    });
    sourceLifecycleMocks.captureCurrentSuuntoRouteDeliverySourceLifecycle
      .mockResolvedValueOnce({
        status: 'active',
        fence: {
          connectionStateGeneration: 'connection-generation-1',
          tokenCredentialGeneration: 'token-generation-1',
          rootOAuthCredentialGeneration: 'root-generation-1',
        },
      })
      .mockResolvedValueOnce({ status: 'disconnect_pending' });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-01T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Deferred);
    expect(suuntoRouteMocks.createSuuntoRouteUploadContext).toHaveBeenCalledTimes(1);
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
  });

  it('does not deliver an unchanged route when Suunto requires reconnect', async () => {
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      sourceSummary: {
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:09.000Z'),
      },
    });
    sourceLifecycleMocks.captureCurrentSuuntoRouteDeliverySourceLifecycle.mockResolvedValueOnce({
      status: 'inactive',
    });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-01T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_auth_required',
      expect.objectContaining({ resultStatus: 'skipped' }),
    );
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
  });

  it('does not process a route for a Suunto source account that is no longer connected', async () => {
    suuntoRouteMocks.createSuuntoRouteUploadContext.mockResolvedValueOnce({
      tokenRefs: [],
      userNames: ['another-suunto-user'],
    });

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_auth_required',
      expect.objectContaining({ resultStatus: 'skipped' }),
    );
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).not.toHaveBeenCalled();
  });

  it('does not require provider user id for unchanged legacy routes that were saved before sourceSummary stored it', async () => {
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      updatedAt: createTimestampLike('2026-02-01T12:00:10.000Z'),
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerRouteName: 'Morning Route',
        modifiedAt: createTimestampLike('2026-02-01T12:00:09.000Z'),
        importedAt: createTimestampLike('2026-02-01T12:00:01.000Z'),
      },
    });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: new Date('2026-02-01T12:00:05.000Z').getTime(),
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).not.toHaveBeenCalled();
    const deliveryParams = routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute.mock.calls.at(-1)?.[0];
    expect(deliveryParams).toEqual(expect.objectContaining({
      userID: 'user-1',
      savedRouteID: 'route-doc-1',
      sourceServiceName: ServiceNames.SuuntoApp,
      sourceProviderRouteId: 'provider-route-1',
      manual: false,
    }));
    expect(deliveryParams?.sourceProviderUserId).toBeUndefined();
  });

  it('uses source import timestamp, not mutable route updatedAt, for delivery revision fallback', async () => {
    const importedAt = createTimestampLike('2026-02-01T12:00:01.000Z');
    const routeUpdatedAt = createTimestampLike('2026-02-03T12:00:00.000Z');
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      updatedAt: routeUpdatedAt,
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerUserId: 'suunto-user',
        providerRouteName: 'Morning Route',
        importedAt,
      },
    });

    await processRouteSyncQueueItem(createQueueItem({
      providerRouteModifiedAt: null,
    }));

    const revisionInput = routeDeliverySyncMocks.buildRouteDeliverySourceRevisionKeyForRouteSource.mock.calls.at(-1)?.[0];
    expect(revisionInput).toEqual(expect.objectContaining({
      sourceSummary: expect.objectContaining({
        providerRouteId: 'provider-route-1',
      }),
    }));
    expect(revisionInput?.sourceSummary).not.toHaveProperty('updatedAt');
    expect((revisionInput?.sourceSummary?.importedAt as Date).getTime()).toBe(importedAt.toDate().getTime());
    expect((revisionInput?.routeImportedAt as Date).getTime()).not.toBe(routeUpdatedAt.toDate().getTime());
  });

  it('marks provider auth failures as skipped instead of retrying', async () => {
    const { HttpsError } = await import('firebase-functions/v2/https');
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockRejectedValueOnce(
      new HttpsError('unauthenticated', 'Reconnect Suunto.'),
    );

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_auth_required',
      expect.objectContaining({
        resultStatus: 'skipped',
      }),
    );
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('defers route sync items when Suunto token use is blocked by a pending disconnect', async () => {
    const pendingDisconnectError = new Error('Suunto disconnect is pending.');
    pendingDisconnectError.name = 'TokenUseSkippedForPendingDisconnectError';
    const queueItem = createQueueItem();
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockRejectedValueOnce(pendingDisconnectError);

    const result = await processRouteSyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(queueUtilsMocks.deferQueueItemForPendingDisconnect).toHaveBeenCalledWith(
      queueItem,
      undefined,
      { deferredServiceName: ServiceNames.SuuntoApp },
      {
        userID: queueItem.firebaseUserID,
        serviceName: ServiceNames.SuuntoApp,
      },
    );
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(queueUtilsMocks.moveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(queueUtilsMocks.markQueueItemSkipped).not.toHaveBeenCalled();
  });

  it('retries Suunto route export JSON 5xx payloads instead of treating them as GPX parse failures', async () => {
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockResolvedValueOnce(JSON.stringify({
      code: 500,
      data: null,
      message: 'connection timed out after 6000 ms: /10.224.2.183:60820',
    }));

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(routeProcessingMocks.parseRoutePayload).not.toHaveBeenCalled();
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      expect.objectContaining({
        message: 'Suunto route export returned provider error 500: connection timed out after 6000 ms: /10.224.2.183:60820',
        statusCode: 500,
      }),
      1,
    );
    expect(queueUtilsMocks.moveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('marks Suunto route export JSON auth payloads as provider auth required', async () => {
    suuntoRouteMocks.exportSuuntoRouteAsGPX.mockResolvedValueOnce(JSON.stringify({
      code: 401,
      message: 'token expired',
    }));

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(routeProcessingMocks.parseRoutePayload).not.toHaveBeenCalled();
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'provider_auth_required',
      expect.objectContaining({
        resultStatus: 'skipped',
      }),
    );
    expect(queueUtilsMocks.moveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('skips webhook route sync items when synced route writes require Pro access', async () => {
    const { SyncedRouteProAccessRequiredError } = await import('./upsert-synced-route');
    upsertSyncedRouteMocks.upsertSyncedRoute.mockRejectedValueOnce(
      new SyncedRouteProAccessRequiredError('user-1'),
    );

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(queueUtilsMocks.markQueueItemSkipped).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      'route_sync_pro_required',
      expect.objectContaining({
        resultStatus: 'skipped',
      }),
    );
    expect(queueUtilsMocks.increaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('preserves importedAt and unicode provider filenames when syncing updated routes', async () => {
    const originalImportedAt = new Date('2026-02-01T12:00:00.000Z');
    routeDocuments.set('users/user-1/routes/route-doc-1', {
      id: 'route-doc-1',
      userID: 'user-1',
      importedAt: { seconds: Math.floor(originalImportedAt.getTime() / 1000), nanoseconds: 0 },
      sourceSummary: {
        sourceType: 'service_sync',
        sourceServiceName: ServiceNames.SuuntoApp,
        providerRouteId: 'provider-route-1',
        providerRouteName: 'Παλιό όνομα',
        importedAt: createTimestampLike('2026-02-01T12:00:00.000Z'),
        modifiedAt: createTimestampLike('2023-11-14T22:13:20.000Z'),
      },
    });

    const result = await processRouteSyncQueueItem(createQueueItem({
      providerRouteName: 'Εγνατία Ποδηλασία δρόμου',
      providerRouteModifiedAt: 1700000010000,
    }));

    expect(result).toBe(QueueResult.Processed);
    expect(suuntoRouteMocks.exportSuuntoRouteAsGPX).toHaveBeenCalledWith(
      'user-1',
      'provider-route-1',
      {
        context: expect.objectContaining({ userNames: ['suunto-user'] }),
        providerUserId: 'suunto-user',
      },
    );
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalledWith(expect.objectContaining({
      routeID: 'route-doc-1',
      sourceMetadata: expect.objectContaining({
        importedAt: originalImportedAt,
        originalFilename: 'Εγνατία-Ποδηλασία-δρόμου.gpx',
        providerUserId: 'suunto-user',
        providerRouteName: 'Εγνατία Ποδηλασία δρόμου',
      }),
    }));
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).toHaveBeenCalledWith(expect.objectContaining({
      userID: 'user-1',
      savedRouteID: 'route-doc-1',
      sourceServiceName: ServiceNames.SuuntoApp,
      sourceProviderRouteId: 'provider-route-1',
      sourceProviderUserId: 'suunto-user',
      sourceRevisionKey: 'SuuntoApp:provider-route-1:1700000005000',
      manual: false,
    }));
  });

  it('defers an in-flight import when disconnect wins before the guarded route write', async () => {
    const transaction = { get: vi.fn(), set: vi.fn() };
    const db = { runTransaction: vi.fn() };
    sourceLifecycleMocks.recheckSuuntoRouteDeliverySourceLifecycleInTransaction.mockResolvedValueOnce({
      status: 'disconnect_pending',
    });
    upsertSyncedRouteMocks.upsertSyncedRoute.mockImplementationOnce(async (params) => {
      await params.assertSourceAuthorizedInTransaction(db, transaction);

      return {
        status: 'created',
        routeID: 'route-doc-1',
        routeCountAfterWrite: 1,
      };
    });

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Deferred);
    expect(sourceLifecycleMocks.recheckSuuntoRouteDeliverySourceLifecycleInTransaction).toHaveBeenCalledWith(
      db,
      transaction,
      'user-1',
      'suunto-user',
      {
        connectionStateGeneration: 'connection-generation-1',
        tokenCredentialGeneration: 'token-generation-1',
        rootOAuthCredentialGeneration: 'root-generation-1',
      },
    );
    expect(queueUtilsMocks.deferQueueItemForPendingDisconnect).toHaveBeenCalled();
    expect(queueUtilsMocks.updateToProcessed).not.toHaveBeenCalled();
    expect(routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute).not.toHaveBeenCalled();
  });

  it('keeps route import successful when route delivery sync enqueue fails', async () => {
    routeDeliverySyncMocks.enqueueRouteDeliverySyncJobsForImportedRoute.mockRejectedValueOnce(new Error('dispatch failed'));

    const result = await processRouteSyncQueueItem(createQueueItem());

    expect(result).toBe(QueueResult.Processed);
    expect(upsertSyncedRouteMocks.upsertSyncedRoute).toHaveBeenCalled();
    expect(queueUtilsMocks.updateToProcessed).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'queue-1' }),
      undefined,
      expect.objectContaining({
        resultRouteId: 'route-doc-1',
        resultStatus: 'success',
      }),
    );
  });
});
