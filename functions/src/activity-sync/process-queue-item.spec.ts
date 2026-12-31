import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { HttpsError } from 'firebase-functions/v2/https';
import { gzipSync } from 'zlib';
import { createHash } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { ACTIVITY_SYNC_ROUTE_IDS, ACTIVITY_SYNC_ROUTES, HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS } from '../../../shared/activity-sync-routes';
import { ActivitySyncQueueItemInterface } from '../queue/queue-item.interface';
import { ProviderOperationError } from '../shared/provider-operation-error';
import { PROVIDER_MAX_RETRY_COUNT } from '../shared/queue-config';
import { createCOROSActivityFITFixture } from '../../test-utils/coros-activity-fit';
import { createCOROSGenericRetryFIT, prepareCOROSActivityFITUpload, readCOROSActivityFITCategory } from '../coros/activity-fit';
import { sessionlessFixture } from '../../test-utils/fit-activity-session';

type MockActivitySyncQueueItemRef = NonNullable<ActivitySyncQueueItemInterface['ref']>;

interface MockActivitySyncRetryParams {
  queueItem: ActivitySyncQueueItemInterface;
  error: Error;
  incrementBy?: number;
  bulkWriter?: unknown;
  maxRetryDlqContext?: string;
  retryDispatchMarkerAtMs?: (nextRetryCount: number) => number | null;
}

interface MockActivitySyncDlqParams {
  queueItem: ActivitySyncQueueItemInterface;
  error: Error;
  bulkWriter?: unknown;
  context?: string;
}

function createMockActivitySyncQueueItemRef(currentQueueItem?: Record<string, unknown>): MockActivitySyncQueueItemRef {
  return {
    parent: { id: 'activitySyncQueue' },
    get: vi.fn().mockResolvedValue({
      exists: currentQueueItem !== undefined,
      data: () => currentQueueItem,
    }),
  } as unknown as MockActivitySyncQueueItemRef;
}

const {
  mockTokenGet,
  mockEventGet,
  mockHistoricalEventGet,
  mockActivitySendGet,
  mockHistoricalMetaGet,
  mockFileMetadata,
  mockDownload,
  mockUpdateToProcessed,
  mockDeferQueueItemForPendingDisconnect,
  mockDeferQueueItemForPendingDisconnectIfCurrentUserActive,
  mockDeferQueueItemForReconnectRequiredIfCurrentUserActive,
  mockIncreaseRetryCountForQueueItem,
  mockIncreaseRetryCountIfCurrentParams,
  mockMoveToDeadLetterQueue,
  mockMoveToDeadLetterQueueIfCurrentParams,
  mockGetActivitySyncRouteAllowlistConfigError,
  mockIsActivitySyncRouteUserAllowlisted,
  mockIsActivitySyncRouteEnabledForUser,
  mockSetActivitySyncProcessingMetadata,
  mockSetActivitySyncSuccessMetadata,
  mockSetActivitySyncSkippedMetadata,
  mockSetActivitySyncRetryingMetadata,
  mockSetActivitySyncRetryingMetadataIfQueueItemDeferred,
  mockSetActivitySyncFailedMetadata,
  mockToActivitySyncMetadataError,
  mockUploadActivityFileToSuunto,
  mockGetSuuntoActivityUploadStatus,
  mockResumeSuuntoActivityBlobUpload,
  mockRecordSuccessfulSuuntoActivityUploadForQueueItem,
  mockUploadActivityFileToWahoo,
  mockGetWahooActivityUploadStatus,
  mockGetWahooRateLimitCooldownSeconds,
  mockUploadActivityFileToCOROS,
  mockGetCOROSActivityUploadStatus,
  mockGetActiveCOROSTokenSnapshot,
  mockHasProAccess,
  mockGetServiceConnectionMeta,
  mockShouldSkipQueueWorkForDeletedUser,
  mockMarkQueueItemSkipped,
  mockUpdateQueueItemIfUserActive,
  mockFieldValueDelete,
  mockRecordActivitySyncOutboundFingerprint,
  mockIsWahooReconnectRequiredError,
  mockFinalizeDisabledSyncRouteIfCurrent,
} = vi.hoisted(() => {
  const mockTokenGet = vi.fn();
  const mockDownload = vi.fn();

  return {
    mockTokenGet,
    mockEventGet: vi.fn(),
    mockHistoricalEventGet: vi.fn(),
    mockActivitySendGet: vi.fn(),
    mockHistoricalMetaGet: vi.fn(),
    mockFileMetadata: vi.fn(),
    mockDownload,
    mockUpdateToProcessed: vi.fn(),
    mockDeferQueueItemForPendingDisconnect: vi.fn(),
    mockDeferQueueItemForPendingDisconnectIfCurrentUserActive: vi.fn(),
    mockDeferQueueItemForReconnectRequiredIfCurrentUserActive: vi.fn(),
    mockIncreaseRetryCountForQueueItem: vi.fn(),
    mockIncreaseRetryCountIfCurrentParams: vi.fn(),
    mockMoveToDeadLetterQueue: vi.fn(),
    mockMoveToDeadLetterQueueIfCurrentParams: vi.fn(),
    mockGetActivitySyncRouteAllowlistConfigError: vi.fn(),
    mockIsActivitySyncRouteUserAllowlisted: vi.fn(),
    mockIsActivitySyncRouteEnabledForUser: vi.fn(),
    mockSetActivitySyncProcessingMetadata: vi.fn().mockResolvedValue(undefined),
    mockSetActivitySyncSuccessMetadata: vi.fn().mockResolvedValue(undefined),
    mockSetActivitySyncSkippedMetadata: vi.fn().mockResolvedValue(undefined),
    mockSetActivitySyncRetryingMetadata: vi.fn().mockResolvedValue(undefined),
    mockSetActivitySyncRetryingMetadataIfQueueItemDeferred: vi.fn().mockResolvedValue(true),
    mockSetActivitySyncFailedMetadata: vi.fn().mockResolvedValue(undefined),
    mockToActivitySyncMetadataError: vi.fn((error: unknown) => ({
      code: `${(error as { code?: unknown } | undefined)?.code || 'unknown'}`,
      message: `${(error as { message?: unknown } | undefined)?.message || error}`,
      normalizedMessage: `${(error as { message?: unknown } | undefined)?.message || error}`,
    })),
    mockUploadActivityFileToSuunto: vi.fn(),
    mockGetSuuntoActivityUploadStatus: vi.fn(),
    mockResumeSuuntoActivityBlobUpload: vi.fn(),
    mockRecordSuccessfulSuuntoActivityUploadForQueueItem: vi.fn(),
    mockUploadActivityFileToWahoo: vi.fn(),
    mockGetWahooActivityUploadStatus: vi.fn(),
    mockGetWahooRateLimitCooldownSeconds: vi.fn(),
    mockUploadActivityFileToCOROS: vi.fn(),
    mockGetCOROSActivityUploadStatus: vi.fn(),
    mockGetActiveCOROSTokenSnapshot: vi.fn(),
    mockHasProAccess: vi.fn(),
    mockGetServiceConnectionMeta: vi.fn(),
    mockShouldSkipQueueWorkForDeletedUser: vi.fn(),
    mockMarkQueueItemSkipped: vi.fn(),
    mockUpdateQueueItemIfUserActive: vi.fn(),
    mockFieldValueDelete: Symbol('FIELD_VALUE_DELETE'),
    mockRecordActivitySyncOutboundFingerprint: vi.fn(),
    mockIsWahooReconnectRequiredError: vi.fn(),
    mockFinalizeDisabledSyncRouteIfCurrent: vi.fn(),
  };
});

vi.mock('firebase-admin', () => ({
  firestore: () => ({
    doc: vi.fn((path: string) => ({
      get: path.includes('/activitySendOperations/') ? mockActivitySendGet : mockHistoricalEventGet,
      collection: vi.fn(() => ({ doc: vi.fn(() => ({ get: mockHistoricalMetaGet })) })),
    })),
    collection: vi.fn((collectionName: string) => ({
      doc: vi.fn(() => ({
        collection: vi.fn((nestedCollectionName: string) => (
          collectionName === 'users' && nestedCollectionName === 'events'
            ? { doc: vi.fn(() => ({ get: mockEventGet })) }
            : {
              limit: vi.fn(() => ({
                get: mockTokenGet,
              })),
            }
        )),
      })),
    })),
  }),
  storage: () => ({
    bucket: vi.fn(() => ({
      file: vi.fn(() => ({
        download: mockDownload,
        getMetadata: mockFileMetadata,
      })),
    })),
  }),
}));

vi.mock('firebase-admin/firestore', () => ({
  Timestamp: { fromDate: (date: Date) => date },
  FieldValue: {
    delete: vi.fn(() => mockFieldValueDelete),
  },
}));

vi.mock('../queue-utils', () => ({
  PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER: Number.MAX_SAFE_INTEGER - 1,
  ProviderOperationStillInFlightError: class ProviderOperationStillInFlightError extends Error {
    constructor(
      public readonly queueItemId: string,
      public readonly providerOperationStartedAt: number,
    ) {
      super(`Provider operation for queue item ${queueItemId} is still in flight.`);
    }
  },
  isProviderOperationInFlightLeaseActive: (queueItem: Pick<ActivitySyncQueueItemInterface, 'dispatchedToCloudTask' | 'providerOperationStartedAt'>) => (
    queueItem.dispatchedToCloudTask === Number.MAX_SAFE_INTEGER - 1
    && Number(queueItem.providerOperationStartedAt) > Date.now() - 12 * 60 * 1000
  ),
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
  updateToProcessed: mockUpdateToProcessed,
  deferQueueItemForPendingDisconnect: mockDeferQueueItemForPendingDisconnect,
  deferQueueItemForPendingDisconnectIfCurrentUserActive: mockDeferQueueItemForPendingDisconnectIfCurrentUserActive,
  deferQueueItemForReconnectRequiredIfCurrentUserActive: mockDeferQueueItemForReconnectRequiredIfCurrentUserActive,
  markQueueItemSkipped: mockMarkQueueItemSkipped,
  increaseRetryCountForQueueItem: mockIncreaseRetryCountForQueueItem,
  increaseRetryCountIfCurrentUserActive: async (params: MockActivitySyncRetryParams) => {
    mockIncreaseRetryCountIfCurrentParams(params);
    const args = [params.queueItem, params.error, params.incrementBy, params.bulkWriter];
    if (params.maxRetryDlqContext !== undefined) {
      args.push(params.maxRetryDlqContext);
    }
    const result = await mockIncreaseRetryCountForQueueItem(...args);
    if (result === 'RETRY_INCREMENTED') {
      const currentRetryCount = Number(params.queueItem.retryCount);
      const nextRetryCount = (Number.isFinite(currentRetryCount)
        ? Math.max(0, Math.floor(currentRetryCount))
        : 0) + (params.incrementBy || 1);
      params.queueItem.dispatchedToCloudTask = null;
      if (params.retryDispatchMarkerAtMs) {
        params.queueItem.dispatchedToCloudTask = params.retryDispatchMarkerAtMs(nextRetryCount);
      }
      params.queueItem.providerOperationStartedAt = null;
    }
    return result;
  },
  moveToDeadLetterQueue: mockMoveToDeadLetterQueue,
  moveToDeadLetterQueueIfCurrentUserActive: (params: MockActivitySyncDlqParams) => {
    mockMoveToDeadLetterQueueIfCurrentParams(params);
    return mockMoveToDeadLetterQueue(
      params.queueItem,
      params.error,
      params.bulkWriter,
      params.context,
    );
  },
  QUEUE_SKIPPED_REASONS: {
    UserDeletedOrDeleting: 'user_deleted_or_deleting',
    WorkerReturnedSkipped: 'worker_returned_skipped',
  },
  QUEUE_DEFERRED_REASONS: {
    ServiceDisconnectPending: 'service_disconnect_pending',
    ServiceReconnectRequired: 'service_reconnect_required',
  },
}));

vi.mock('../queue/sync-route-eligibility', () => ({
  DisabledSyncRouteTransitionResult: {
    Enabled: 'enabled',
    DeferredForRestore: 'deferred_for_restore',
    DisconnectPending: 'disconnect_pending',
    ReconnectRequired: 'reconnect_required',
    ProcessedAsDisabled: 'processed_as_disabled',
    NotCurrent: 'not_current',
    SkippedDeletedUser: 'skipped_deleted_user',
  },
  finalizeDisabledSyncRouteIfCurrent: mockFinalizeDisabledSyncRouteIfCurrent,
}));

vi.mock('./settings', () => ({
  isActivitySyncRouteEnabledForUser: mockIsActivitySyncRouteEnabledForUser,
}));

vi.mock('./allowlist', () => ({
  getActivitySyncRouteAllowlistConfigError: mockGetActivitySyncRouteAllowlistConfigError,
  isActivitySyncRouteUserAllowlisted: mockIsActivitySyncRouteUserAllowlisted,
}));

vi.mock('./metadata', () => ({
  setActivitySyncProcessingMetadata: mockSetActivitySyncProcessingMetadata,
  setActivitySyncSuccessMetadata: mockSetActivitySyncSuccessMetadata,
  setActivitySyncSkippedMetadata: mockSetActivitySyncSkippedMetadata,
  setActivitySyncRetryingMetadata: mockSetActivitySyncRetryingMetadata,
  setActivitySyncRetryingMetadataIfQueueItemDeferred: mockSetActivitySyncRetryingMetadataIfQueueItemDeferred,
  setActivitySyncFailedMetadata: mockSetActivitySyncFailedMetadata,
  toActivitySyncMetadataError: mockToActivitySyncMetadataError,
}));

vi.mock('../suunto/activities', () => ({
  uploadActivityFileToSuunto: mockUploadActivityFileToSuunto,
  getSuuntoActivityUploadStatus: mockGetSuuntoActivityUploadStatus,
  resumeSuuntoActivityBlobUpload: mockResumeSuuntoActivityBlobUpload,
  recordSuccessfulSuuntoActivityUploadForQueueItem: mockRecordSuccessfulSuuntoActivityUploadForQueueItem,
  SuuntoActivityUploadStatePersistenceSkippedError: class SuuntoActivityUploadStatePersistenceSkippedError extends Error {},
  SuuntoActivityUploadStatePersistenceError: class SuuntoActivityUploadStatePersistenceError extends Error {
    public readonly name = 'SuuntoActivityUploadStatePersistenceError';

    constructor(
      public readonly originalError: unknown,
      public readonly uploadId: string,
      public readonly providerUserId: string,
    ) {
      super('Could not persist Suunto activity upload state before sending the activity blob.');
    }
  },
}));

vi.mock('../wahoo/activities', () => ({
  uploadActivityFileToWahoo: mockUploadActivityFileToWahoo,
  getWahooActivityUploadStatus: mockGetWahooActivityUploadStatus,
}));

vi.mock('../wahoo/refresh-recovery', () => ({
  isWahooReconnectRequiredError: mockIsWahooReconnectRequiredError,
}));

vi.mock('../wahoo/rate-limit', () => ({
  WAHOO_RATE_LIMIT_MAX_RESET_SECONDS: 86400,
  getWahooRateLimitCooldownSeconds: mockGetWahooRateLimitCooldownSeconds,
}));

vi.mock('../coros/activities', () => ({
  uploadActivityFileToCOROS: mockUploadActivityFileToCOROS,
  getCOROSActivityUploadStatus: mockGetCOROSActivityUploadStatus,
}));

vi.mock('../coros/account', () => ({
  getActiveCOROSTokenSnapshot: mockGetActiveCOROSTokenSnapshot,
}));

vi.mock('./outbound-fingerprint', () => ({
  recordActivitySyncOutboundFingerprint: mockRecordActivitySyncOutboundFingerprint,
}));

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>();
  return {
    ...actual,
    hasProAccess: mockHasProAccess,
  };
});

vi.mock('../service-connection-meta', () => ({
  getServiceConnectionMeta: mockGetServiceConnectionMeta,
}));

vi.mock('../queue/user-deletion-skip', () => ({
  shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

vi.mock('../queue/dispatch-marker', () => ({
  QueueItemUserGuardedUpdateResult: {
    Updated: 'updated',
    SkippedDeletedUser: 'skipped_deleted_user',
    NotCurrent: 'not_current',
  },
  updateQueueItemIfUserActive: mockUpdateQueueItemIfUserActive,
}));

import { processActivitySyncQueueItem } from './process-queue-item';
import {
  PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
  QueueResult,
} from '../queue-utils';
import { SuuntoActivityUploadStatePersistenceError } from '../suunto/activities';

const baseQueueItem: ActivitySyncQueueItemInterface = {
  id: 'sync-item-1',
  dateCreated: Date.now(),
  processed: false as const,
  retryCount: 0,
  totalRetryCount: 0,
  errors: [],
  dispatchedToCloudTask: null,
  ref: createMockActivitySyncQueueItemRef(),
  routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
  sourceServiceName: ServiceNames.GarminAPI,
  destinationServiceName: ServiceNames.SuuntoApp,
  userID: 'user-1',
  eventID: 'event-1',
  sourceActivityID: 'activity-1',
  manual: false,
  originalFile: {
    path: 'users/user-1/events/event-1/original.fit',
    extension: 'fit',
  },
};

describe('activity-sync/process-queue-item', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetWahooRateLimitCooldownSeconds.mockReset().mockResolvedValue(0);
    mockActivitySendGet.mockResolvedValue({ exists: true, data: () => ({ state: 'confirmed', expiresAt: Date.now() + 60_000 }) });
    baseQueueItem.ref = createMockActivitySyncQueueItemRef();
    baseQueueItem.dispatchedToCloudTask = null;
    delete baseQueueItem.providerOperationStartedAt;
    delete baseQueueItem.dispatchRecoveryGeneration;
    delete baseQueueItem.destinationUploadID;
    delete baseQueueItem.destinationProviderUserID;
    delete baseQueueItem.destinationWorkoutKey;
    delete baseQueueItem.destinationInfoCode;
    delete baseQueueItem.destinationExpectedWorkoutTypeID;
    delete baseQueueItem.destinationUploadCountedID;
    delete baseQueueItem.destinationUploadCountedAt;
    delete baseQueueItem.destinationUploadContinuation;
    baseQueueItem.outboundFingerprintID = 'exact-v1-existing';
    mockGetActivitySyncRouteAllowlistConfigError.mockReturnValue(null);
    mockIsActivitySyncRouteUserAllowlisted.mockReturnValue(true);
    mockHasProAccess.mockResolvedValue(true);
    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(true);
    mockGetServiceConnectionMeta.mockResolvedValue(null);
    mockTokenGet.mockResolvedValue({ size: 1 });
    mockDownload.mockResolvedValue([Buffer.from('FITDATA')]);
    mockUploadActivityFileToSuunto.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: 'upload-1',
      providerUserId: 'suunto-user-1',
      workoutKey: 'workout-1',
    });
    mockGetSuuntoActivityUploadStatus.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: 'upload-1',
      providerUserId: 'suunto-user-1',
      workoutKey: 'workout-1',
    });
    mockResumeSuuntoActivityBlobUpload.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: 'upload-1',
      providerUserId: 'suunto-user-1',
      workoutKey: 'workout-1',
    });
    mockUploadActivityFileToWahoo.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: 'wahoo-upload-1',
      workoutKey: 'wahoo-workout-1',
    });
    mockGetWahooActivityUploadStatus.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: 'wahoo-upload-1',
      workoutKey: 'wahoo-workout-1',
    });
    mockUploadActivityFileToCOROS.mockResolvedValue({
      status: 'pending',
      message: 'processing',
      uploadId: '9223372036854775806',
      providerUserId: 'coros-user-1',
    });
    mockGetCOROSActivityUploadStatus.mockResolvedValue({
      status: 'success',
      message: 'ok',
      uploadId: '9223372036854775806',
      providerUserId: 'coros-user-1',
    });
    mockGetActiveCOROSTokenSnapshot.mockResolvedValue({ id: 'coros-user-1' });
    mockUpdateToProcessed.mockResolvedValue(QueueResult.Processed);
    mockRecordSuccessfulSuuntoActivityUploadForQueueItem.mockResolvedValue(undefined);
    mockDeferQueueItemForPendingDisconnect.mockResolvedValue(QueueResult.Deferred);
    mockDeferQueueItemForPendingDisconnectIfCurrentUserActive.mockResolvedValue(QueueResult.Deferred);
    mockDeferQueueItemForReconnectRequiredIfCurrentUserActive.mockResolvedValue(QueueResult.Deferred);
    mockIsWahooReconnectRequiredError.mockReturnValue(false);
    mockFinalizeDisabledSyncRouteIfCurrent.mockResolvedValue({ result: 'processed_as_disabled' });
    mockMarkQueueItemSkipped.mockResolvedValue(QueueResult.Processed);
    mockIncreaseRetryCountForQueueItem.mockResolvedValue(QueueResult.RetryIncremented);
    mockMoveToDeadLetterQueue.mockResolvedValue(QueueResult.MovedToDLQ);
    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
    mockUpdateQueueItemIfUserActive.mockReset().mockResolvedValue('updated');
    mockRecordActivitySyncOutboundFingerprint.mockResolvedValue({
      exactFingerprintId: 'exact-v1-new',
      fingerprintIds: ['exact-v1-new', 'semantic-v1-new'],
    });
    mockEventGet.mockResolvedValue({
      exists: true,
      data: () => ({ stats: { 'Activity Types': ['Hiking'] } }),
    });
    mockHistoricalEventGet.mockResolvedValue({
      exists: true,
      data: () => ({ originalFiles: [{ path: baseQueueItem.originalFile.path, generation: '42' }] }),
    });
    mockHistoricalMetaGet.mockResolvedValue({ exists: true, data: () => ({ kind: 'manualUpload', version: 1 }) });
    mockFileMetadata.mockResolvedValue([{ generation: '42', size: '14' }]);
  });

  it('delivers a retained provider import after its source disconnects', async () => {
    const fit = Buffer.alloc(14);
    fit[0] = 12;
    fit.write('.FIT', 8, 'ascii');
    mockDownload.mockResolvedValue([fit]);
    mockGetServiceConnectionMeta.mockImplementation(async (_userID: string, serviceName: ServiceNames) => (
      serviceName === ServiceNames.GarminAPI ? { connectionState: 'disconnect_pending' } : null
    ));

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      manual: true,
      deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    await processActivitySyncQueueItem(queueItem);

    expect(mockGetServiceConnectionMeta).not.toHaveBeenCalledWith('user-1', ServiceNames.GarminAPI);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledWith('user-1', fit, expect.anything());
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalled();
  });
  it.each([{ state: 'confirmed', expiresAt: 1 }, { state: 'confirmed', expiresAt: Number.MAX_SAFE_INTEGER, stopped: true }, undefined])('does not upload an unaccepted workspace activity with closed authority: %j', async operation => {
    mockActivitySendGet.mockResolvedValue({ exists: !!operation, data: () => operation });
    const queueItem = { ...baseQueueItem, manual: true, deliveryMode: 'historical' as const, sendBatchID: 'batch', sendRowID: 'row' };
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled(); expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ processed: true, resultStatus: 'skipped', skippedReason: operation?.stopped ? 'send_stopped' : 'send_source_expired' }) }));
  });
  it('rechecks workspace authority inside the provider-claim transaction', async () => {
    const fit = Buffer.alloc(14); fit[0] = 12; fit.write('.FIT', 8, 'ascii'); mockDownload.mockResolvedValue([fit]);
    await processActivitySyncQueueItem({ ...baseQueueItem, manual: true, deliveryMode: 'historical', sendBatchID: 'batch', sendRowID: 'row', originalFile: { ...baseQueueItem.originalFile, generation: '42' } });
    const claim = mockUpdateQueueItemIfUserActive.mock.calls.map(([params]) => params).find(params => params.phase === 'before_activity_sync_destination_provider_operation');
    expect(claim).toBeDefined();
    const doc = vi.fn(() => 'operation-ref'); const get = vi.fn(async () => ({ data: () => ({ state: 'confirmed', expiresAt: Date.now() + 60_000 }) }));
    expect(await claim.isAuthorizedInTransaction({ doc }, { get })).toBe(true);
    expect(doc).toHaveBeenCalledWith('users/user-1/activitySendOperations/batch');
    get.mockResolvedValue({ data: () => ({ state: 'confirmed', expiresAt: 1 }) });
    expect(await claim.isAuthorizedInTransaction({ doc }, { get })).toBe(false);
  });

  it('does not upload a historical original with missing Storage size metadata', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      manual: true,
      deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    mockFileMetadata.mockResolvedValue([{ generation: '42', size: undefined }]);

    await processActivitySyncQueueItem(queueItem);

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'missing_invalid_or_oversized_original', requireEventExists: true,
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('skips a historical send when its event was deleted before delivery', async () => {
    mockHistoricalEventGet.mockResolvedValue({ exists: false, data: () => undefined });

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, manual: true, deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'historical_event_missing', requireEventExists: true,
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({ processed: true, resultStatus: 'skipped', skippedReason: 'historical_event_missing' }),
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('skips a missing or replaced historical original without using the DLQ', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, manual: true, deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    mockFileMetadata.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 404 }));
    await processActivitySyncQueueItem(queueItem);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'missing_invalid_or_oversized_original',
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mockHistoricalEventGet.mockResolvedValue({
      exists: true,
      data: () => ({ originalFiles: [{ path: queueItem.originalFile.path, generation: '42' }] }),
    });
    mockHistoricalMetaGet.mockResolvedValue({ exists: true });
    mockFileMetadata.mockResolvedValue([{ generation: '43', size: '14' }]);
    mockUpdateQueueItemIfUserActive.mockResolvedValue('updated');
    await processActivitySyncQueueItem(queueItem);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'missing_invalid_or_oversized_original',
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('retries transient Storage failures when reading a historical original', async () => {
    mockFileMetadata.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 503 }));

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, manual: true, deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('retries a transient Storage connection reset before historical upload', async () => {
    mockFileMetadata.mockRejectedValueOnce(Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }));

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, manual: true, deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('retains reconciliation for a prior accepted upload even if its historical event disappears', async () => {
    mockHistoricalEventGet.mockResolvedValue({ exists: false, data: () => undefined });

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, manual: true, deliveryMode: 'historical',
      outboundFingerprintID: null,
      destinationUploadID: 'accepted-upload',
      destinationProviderUserID: 'suunto-user-1',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    await processActivitySyncQueueItem(queueItem);

    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalled();
  });

  it('skips a manual upload whose retained provenance changed before delivery', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS.SuuntoApp,
      sourceServiceName: 'manualUpload', manual: true, deliveryMode: 'historical',
      originalFile: { ...baseQueueItem.originalFile, generation: '42' },
    };

    mockHistoricalEventGet.mockResolvedValue({
      exists: true,
      data: () => ({ originalFiles: [{ path: 'users/user-1/events/event-1/replaced.fit', generation: '42' }] }),
    });

    await processActivitySyncQueueItem(queueItem);

    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'historical_provenance_changed',
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('expands a retained manual FIT.gz before uploading through the shared adapter', async () => {
    const fit = Buffer.alloc(14);
    fit[0] = 12;
    fit.write('.FIT', 8, 'ascii');
    const compressed = gzipSync(fit);
    mockDownload.mockResolvedValue([compressed]);
    mockFileMetadata.mockResolvedValue([{ generation: '42', size: `${compressed.length}` }]);
    const path = 'users/user-1/events/event-1/original.fit.gz';
    mockHistoricalEventGet.mockResolvedValue({
      exists: true,
      data: () => ({ originalFiles: [{ path, generation: '42' }] }),
    });

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS.SuuntoApp,
      sourceServiceName: 'manualUpload',
      manual: true,
      deliveryMode: 'historical',
      originalFile: { path, extension: 'fit.gz', generation: '42' },
    };

    await processActivitySyncQueueItem(queueItem);

    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledWith('user-1', fit, expect.anything());
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalled();
  });

  it('persists provider-echo fingerprints before starting a new destination upload', async () => {
    delete baseQueueItem.outboundFingerprintID;

    await processActivitySyncQueueItem(baseQueueItem);

    expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenCalledWith({
      userID: 'user-1',
      destinationServiceName: ServiceNames.SuuntoApp,
      fileBuffer: Buffer.from('FITDATA'),
    });

    const markerCall = mockUpdateQueueItemIfUserActive.mock.calls.find(
      ([params]) => params.phase === 'before_activity_sync_outbound_fingerprint_marker',
    );

    expect(markerCall?.[0]).toEqual(expect.objectContaining({
      updateData: { outboundFingerprintID: 'exact-v1-new' },
    }));
    expect(mockRecordActivitySyncOutboundFingerprint.mock.invocationCallOrder[0])
      .toBeLessThan(mockUploadActivityFileToSuunto.mock.invocationCallOrder[0]);
  });

  it('continues after the initial dispatch marker arrives behind a fast fingerprint write', async () => {
    delete baseQueueItem.outboundFingerprintID;
    const dispatchedAtMs = Date.now();

    const currentQueueItem = {
      ...baseQueueItem,
      processed: false,
      dispatchedToCloudTask: dispatchedAtMs,
    };

    baseQueueItem.ref = createMockActivitySyncQueueItemRef(currentQueueItem);
    mockUpdateQueueItemIfUserActive
      .mockImplementationOnce(async ({ isCurrent }) => {
        expect(isCurrent(currentQueueItem)).toBe(false);

        return 'not_current';
      })
      .mockImplementationOnce(async ({ isCurrent }) => {
        expect(isCurrent(currentQueueItem)).toBe(true);

        return 'updated';
      });

    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.Processed);

    const fingerprintGuard = mockUpdateQueueItemIfUserActive.mock.calls[0]?.[0];
    expect(fingerprintGuard.phase).toBe('before_activity_sync_outbound_fingerprint_marker');
    expect(fingerprintGuard.isCurrent({ ...baseQueueItem, dispatchedToCloudTask: dispatchedAtMs })).toBe(false);
    expect(baseQueueItem.dispatchedToCloudTask).toBe(PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('still retries when an initial dispatch marker arrives with another provider-state change', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dispatchedToCloudTask: Date.now(),
      outboundFingerprintID: 'another-worker-fingerprint',
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem))
      .rejects.toThrow('changed before provider upload but remains unclaimed; retrying the task');

    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('does not adopt an initial dispatch marker from a replaced queue revision', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dateCreated: baseQueueItem.dateCreated + 1,
      dispatchedToCloudTask: Date.now(),
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem))
      .rejects.toThrow('changed before provider upload but remains unclaimed; retrying the task');

    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('does not adopt a dispatch marker older than the queue revision', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dispatchedToCloudTask: baseQueueItem.dateCreated - 1,
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem))
      .rejects.toThrow('changed before provider upload but remains unclaimed; retrying the task');

    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('does not upload if another worker claims during the marker refresh', async () => {
    delete baseQueueItem.outboundFingerprintID;
    const dispatchedAtMs = Date.now();
    baseQueueItem.ref = {
      get: vi.fn()
        .mockResolvedValueOnce({
          exists: true,
          data: () => ({ ...baseQueueItem, dispatchedToCloudTask: dispatchedAtMs }),
        })
        .mockResolvedValueOnce({
          exists: true,
          data: () => ({
            ...baseQueueItem,
            dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
            providerOperationStartedAt: Date.now(),
          }),
        }),
    } as unknown as MockActivitySyncQueueItemRef;
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('not_current')
      .mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.AcknowledgedStale);

    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledTimes(2);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('acknowledges a stale fingerprint write only after another worker processed the item', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({ ...baseQueueItem, processed: true });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.AcknowledgedStale);

    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('acknowledges a stale fingerprint write after another worker durably claimed the upload', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: Date.now(),
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.AcknowledgedStale);

    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('acknowledges a worker superseded after its initial read without claiming or calling the provider', async () => {
    delete baseQueueItem.outboundFingerprintID;
    const current = { ...baseQueueItem, dispatchRecoveryGeneration: 1 };
    baseQueueItem.ref = createMockActivitySyncQueueItemRef(current);
    mockUpdateQueueItemIfUserActive.mockImplementationOnce(async params => params.isCurrent(current) ? 'updated' : 'not_current');
    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.AcknowledgedStale);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('does not commit an early skip from a superseded recovery dispatch', async () => {
    baseQueueItem.dispatchRecoveryGeneration = 1;
    const current = { ...baseQueueItem, dispatchRecoveryGeneration: 2 };
    baseQueueItem.ref = createMockActivitySyncQueueItemRef(current);
    mockGetActivitySyncRouteAllowlistConfigError.mockReturnValue('allowlist misconfigured');
    mockUpdateQueueItemIfUserActive.mockImplementationOnce(async params => params.isCurrent(current) ? 'updated' : 'not_current');
    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.AcknowledgedStale);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('does not treat an in-flight marker without a claim timestamp as a durable claim', async () => {
    delete baseQueueItem.outboundFingerprintID;
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: null,
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    await expect(processActivitySyncQueueItem(baseQueueItem))
      .rejects.toThrow('changed before provider upload but remains unclaimed; retrying the task');

    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it.each(['updated', 'not_current', 'skipped_deleted_user'])('records delivery only after a committed %s success finalization', async state => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, destinationUploadID: 'upload-1', destinationProviderUserID: 'suunto-user-1',
    };

    mockUpdateQueueItemIfUserActive.mockImplementation(async ({ phase }) => phase === 'before_activity_sync_success_finalize' ? state : 'updated');
    await expect(processActivitySyncQueueItem(queueItem)).resolves.toBe(QueueResult.Processed);
    const deliveries = vi.mocked(logger.info).mock.calls.filter(([message, fields]) => message === '[ActivityDelivery]' && fields.outcome === 'delivered');
    expect(deliveries).toHaveLength(state === 'updated' ? 1 : 0);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it.each([QueueResult.MovedToDLQ, QueueResult.Processed, QueueResult.Failed])('records a new DLQ only when its guarded transition returns %s', async result => {
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new Error('permanent failure'));
    mockMoveToDeadLetterQueue.mockResolvedValueOnce(result);
    await processActivitySyncQueueItem(baseQueueItem);
    expect(vi.mocked(logger.info).mock.calls.filter(([message, fields]) => message === '[ActivityDelivery]' && fields.outcome === 'dead_lettered'))
      .toHaveLength(result === QueueResult.MovedToDLQ ? 1 : 0);
  });

  it.each([
    { sendBatchID: undefined, days: 7 },
    { sendBatchID: 'batch', days: 30 },
  ])('restores a missing expiry on success for a $days-day delivery', async ({ sendBatchID, days }) => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    onTestFinished(() => clock.mockRestore());
    const result = await processActivitySyncQueueItem({ ...baseQueueItem, sendBatchID, sendRowID: sendBatchID && 'row' });
    expect(result).toBe(QueueResult.Processed);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({ expireAt: new Date(now + days * 86_400_000) }),
    }));
  });

  it('marks queue item processed and writes success metadata when upload succeeds', async () => {
    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(logger.info).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'delivered' }));
    expect(mockSetActivitySyncProcessingMetadata).toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledWith(
      'user-1',
      Buffer.from('FITDATA'),
      expect.objectContaining({ persistUploadStateBeforeBlob: expect.any(Function) }),
    );
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_suunto_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'upload-1',
        destinationProviderUserID: 'suunto-user-1',
      }),
    }));
    expect(mockUpdateQueueItemIfUserActive.mock.invocationCallOrder[0])
      .toBeLessThan(mockSetActivitySyncSuccessMetadata.mock.invocationCallOrder[0]);
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      destinationUploadID: 'upload-1',
      workoutKey: 'workout-1',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({
        processed: true,
        destinationUploadID: 'upload-1',
        destinationWorkoutKey: 'workout-1',
        resultStatus: 'success',
        successProcessedAt: expect.any(Number),
      }),
    }));
    expect(mockRecordSuccessfulSuuntoActivityUploadForQueueItem).toHaveBeenCalledWith(
      'user-1',
      baseQueueItem.ref,
      'upload-1',
    );

    const claim = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_destination_provider_operation');

    const receipt = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_suunto_upload_state_persist');

    const finalization = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_success_finalize');

    const providerOperationStartedAt = claim?.updateData.providerOperationStartedAt;
    expect(providerOperationStartedAt).toEqual(expect.any(Number));
    expect(claim?.isCurrent({
      ...baseQueueItem,
      processed: false,
      dispatchedToCloudTask: null,
      providerOperationStartedAt: undefined,
      destinationUploadID: undefined,
      destinationProviderUserID: undefined,
      destinationWorkoutKey: undefined,
      destinationInfoCode: undefined,
      destinationUploadContinuation: undefined,
    })).toBe(true);
    expect(claim?.isCurrent({
      ...baseQueueItem,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt,
    })).toBe(false);
    expect(claim?.isCurrent({
      ...baseQueueItem,
      dateCreated: baseQueueItem.dateCreated + 1,
      processed: false,
      dispatchedToCloudTask: null,
      providerOperationStartedAt: undefined,
      destinationUploadID: undefined,
      destinationProviderUserID: undefined,
      destinationWorkoutKey: undefined,
      destinationInfoCode: undefined,
      destinationUploadContinuation: undefined,
    })).toBe(false);
    expect(receipt?.isCurrent({
      ...baseQueueItem,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt,
      destinationUploadID: undefined,
      destinationProviderUserID: undefined,
      destinationWorkoutKey: undefined,
      destinationInfoCode: undefined,
      destinationUploadContinuation: undefined,
    })).toBe(true);
    expect(receipt?.isCurrent({
      ...baseQueueItem,
      eventID: 'replacement-event',
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt,
    })).toBe(false);
    expect(finalization?.isCurrent({
      ...baseQueueItem,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt,
      destinationUploadID: 'upload-1',
      destinationProviderUserID: 'suunto-user-1',
      destinationUploadContinuation: null,
    })).toBe(true);
    expect(finalization?.isCurrent({
      ...baseQueueItem,
      dateCreated: baseQueueItem.dateCreated + 1,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt,
      destinationUploadID: 'upload-1',
      destinationProviderUserID: 'suunto-user-1',
      destinationUploadContinuation: null,
    })).toBe(false);
  });

  it('does not call the provider when another worker already claimed this dispatch', async () => {
    baseQueueItem.ref = createMockActivitySyncQueueItemRef({
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: Date.now(),
    });
    mockUpdateQueueItemIfUserActive.mockResolvedValueOnce('not_current');

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.AcknowledgedStale);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).not.toHaveBeenCalled();
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
  });

  it('claims once when the initial dispatch marker arrives behind a fast provider claim', async () => {
    const dispatchedAtMs = Date.now();

    const currentQueueItem = {
      ...baseQueueItem,
      dispatchedToCloudTask: dispatchedAtMs,
    };

    baseQueueItem.ref = createMockActivitySyncQueueItemRef(currentQueueItem);
    mockUpdateQueueItemIfUserActive
      .mockImplementationOnce(async ({ isCurrent }) => {
        expect(isCurrent(currentQueueItem)).toBe(false);

        return 'not_current';
      })
      .mockImplementationOnce(async ({ isCurrent }) => {
        expect(isCurrent(currentQueueItem)).toBe(true);

        return 'updated';
      });

    await expect(processActivitySyncQueueItem(baseQueueItem)).resolves.toBe(QueueResult.Processed);

    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('persists a fresh Suunto upload ID through the guarded queue write before blob delivery continues', async () => {
    mockUploadActivityFileToSuunto.mockImplementationOnce(async (_userID, _fileBuffer, options) => {
      expect(baseQueueItem.destinationUploadID).toBeUndefined();

      const persisted = await options.persistUploadStateBeforeBlob({
        uploadId: 'pre-blob-upload',
        providerUserId: 'suunto-user-1',
        blobContinuation: {
          uploadUrl: 'https://storage.suunto.com/pre-blob-upload?signed=true',
          uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
        },
      });

      expect(persisted).toBe(true);
      expect(baseQueueItem.destinationUploadID).toBe('pre-blob-upload');

      return {
        status: 'success',
        message: 'ok',
        uploadId: 'pre-blob-upload',
        providerUserId: 'suunto-user-1',
        workoutKey: 'workout-1',
      };
    });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledTimes(3);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenNthCalledWith(1, expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
      updateData: expect.objectContaining({
        dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
        providerOperationStartedAt: expect.any(Number),
      }),
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({
        destinationUploadContinuation: {
          type: 'suunto_blob_put_v1',
          uploadUrl: 'https://storage.suunto.com/pre-blob-upload?signed=true',
          uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
        },
        dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      }),
    }));
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: 'pre-blob-upload',
    }));
  });

  it('replays the persisted Suunto signed PUT when a worker stops before blob delivery', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      destinationUploadID: 'persisted-upload-id',
      destinationProviderUserID: 'suunto-user-1',
      destinationUploadContinuation: {
        type: 'suunto_blob_put_v1',
        uploadUrl: 'https://storage.suunto.com/persisted-upload?signed=true',
        uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
      },
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockResumeSuuntoActivityBlobUpload.mockImplementationOnce(async (_userID, loadFile) => {
      expect(mockDownload).not.toHaveBeenCalled();
      await expect(loadFile()).resolves.toEqual(Buffer.from('FITDATA'));

      return {
        status: 'success',
        message: 'ok',
        uploadId: 'persisted-upload-id',
        providerUserId: 'suunto-user-1',
        workoutKey: 'workout-1',
      };
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockGetSuuntoActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockResumeSuuntoActivityBlobUpload).toHaveBeenCalledWith(
      'user-1',
      expect.any(Function),
      {
        uploadId: 'persisted-upload-id',
        providerUserId: 'suunto-user-1',
        blobContinuation: {
          uploadUrl: 'https://storage.suunto.com/persisted-upload?signed=true',
          uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
        },
      },
    );
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({ destinationUploadContinuation: null }),
    }));
  });

  it('finalizes an already-processed persisted Suunto upload without downloading its original file', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      destinationUploadID: 'processed-upload-id',
      destinationProviderUserID: 'suunto-user-1',
      destinationUploadContinuation: {
        type: 'suunto_blob_put_v1',
        uploadUrl: 'https://storage.suunto.com/processed-upload?signed=true',
        uploadHeaders: { 'x-ms-blob-type': 'BlockBlob' },
      },
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockResumeSuuntoActivityBlobUpload).toHaveBeenCalledWith(
      'user-1',
      expect.any(Function),
      expect.objectContaining({ uploadId: 'processed-upload-id' }),
    );
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('fails closed when a transient pre-blob state persistence failure follows provider initialization', async () => {
    const persistenceError = Object.assign(new Error('Firestore unavailable'), { code: 'unavailable' });
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(
      new SuuntoActivityUploadStatePersistenceError(
        persistenceError,
        'initialized-without-state',
        'suunto-user-1',
      ),
    );

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'initialized-without-state',
        destinationProviderUserID: 'suunto-user-1',
      }),
      expect.objectContaining({
        code: 'internal',
      }),
      undefined,
      'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
    );
    expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: {
        additionalData: expect.objectContaining({
          destinationUploadID: 'initialized-without-state',
          destinationProviderUserID: 'suunto-user-1',
          destinationUploadContinuation: null,
        }),
      },
    }));
  });

  it('moves a successful Suunto upload to DLQ when its resume identifiers cannot be persisted', async () => {
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncSuccessMetadata).not.toHaveBeenCalled();
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'upload-1',
        destinationProviderUserID: 'suunto-user-1',
      }),
      expect.objectContaining({ code: 'internal' }),
      undefined,
      'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
    );
  });

  it('resumes a successful Suunto job when success metadata persistence fails transiently', async () => {
    mockSetActivitySyncSuccessMetadata.mockRejectedValueOnce(Object.assign(
      new Error('Firestore unavailable'),
      { code: 'unavailable' },
    ));

    const firstResult = await processActivitySyncQueueItem(baseQueueItem);

    expect(firstResult).toBe(QueueResult.RetryIncremented);
    expect(baseQueueItem.destinationUploadID).toBe('upload-1');
    expect(baseQueueItem.destinationProviderUserID).toBe('suunto-user-1');
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledTimes(1);
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: {
        additionalData: expect.objectContaining({
          destinationUploadID: 'upload-1',
          destinationProviderUserID: 'suunto-user-1',
          destinationUploadContinuation: null,
        }),
      },
    }));

    const secondResult = await processActivitySyncQueueItem(baseQueueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(
      'user-1',
      'upload-1',
      'suunto-user-1',
    );
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledTimes(1);
  });

  it('retains successful Suunto resume identifiers when the final queue update fails', async () => {
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));

    const firstResult = await processActivitySyncQueueItem(baseQueueItem);

    expect(firstResult).toBe(QueueResult.Failed);
    expect(baseQueueItem.destinationUploadID).toBe('upload-1');
    expect(baseQueueItem.destinationProviderUserID).toBe('suunto-user-1');
    baseQueueItem.providerOperationStartedAt = Date.now() - 13 * 60 * 1000;

    const secondResult = await processActivitySyncQueueItem(baseQueueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(
      'user-1',
      'upload-1',
      'suunto-user-1',
    );
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledTimes(1);
  });

  it('persists a successful Wahoo upload token before post-provider writes', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith(
      queueItem.userID,
      Buffer.from('FITDATA'),
      expect.objectContaining({ expectedWorkoutTypeId: 9 }),
    );
    expect(mockEventGet.mock.invocationCallOrder[0])
      .toBeLessThan(mockUpdateQueueItemIfUserActive.mock.invocationCallOrder[0]);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
      updateData: expect.objectContaining({ destinationExpectedWorkoutTypeID: 9 }),
    }));
    expect(mockUpdateQueueItemIfUserActive.mock.invocationCallOrder[0])
      .toBeLessThan(mockUploadActivityFileToWahoo.mock.invocationCallOrder[0]);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_wahoo_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'wahoo-upload-1',
      }),
    }));
    expect(mockUpdateQueueItemIfUserActive.mock.invocationCallOrder[0])
      .toBeLessThan(mockSetActivitySyncSuccessMetadata.mock.invocationCallOrder[0]);
    expect(mockRecordSuccessfulSuuntoActivityUploadForQueueItem).not.toHaveBeenCalled();
  });

  it('parks Wahoo delivery before upload when its connection requires reconnecting', async () => {
    mockGetServiceConnectionMeta
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ connectionState: 'reconnect_required' });

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: {} as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockDeferQueueItemForReconnectRequiredIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'activity_sync_reconnect_required_transition',
      serviceName: ServiceNames.WahooAPI,
      additionalData: { deferredServiceName: ServiceNames.WahooAPI },
    }));
    expect(mockSetActivitySyncRetryingMetadataIfQueueItemDeferred).toHaveBeenCalledWith(expect.objectContaining({
      queueItemRef: queueItem.ref,
      deferredReason: 'service_reconnect_required',
    }));
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
  });

  it('parks a Wahoo reconnect-required error before generic authentication handling', async () => {
    const reconnectError = Object.assign(new Error('Reconnect Wahoo to resume sync.'), {
      name: 'WahooReconnectRequiredError',
      code: 'unauthenticated',
    });

    mockIsWahooReconnectRequiredError.mockReturnValue(true);
    mockUploadActivityFileToWahoo.mockRejectedValueOnce(reconnectError);

    const result = await processActivitySyncQueueItem({
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    });

    expect(result).toBe(QueueResult.Deferred);
    expect(mockDeferQueueItemForReconnectRequiredIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'activity_sync_reconnect_required_transition',
      serviceName: ServiceNames.WahooAPI,
    }));
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
  });

  it.each([
    ['Road Cycling', 0], ['Vertical Running', 4], ['Indoor Walking', 6],
    ['E-Enduro MTB', 64], ['LES MILLS RPM', 12], ['AMRAP', 43],
  ])('persists the approved Wahoo correction for %s before upload', async (sport, id) => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockEventGet.mockResolvedValueOnce({
      exists: true, data: () => ({ stats: { 'Activity Types': [sport] } }),
    });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith(
      queueItem.userID, Buffer.from('FITDATA'), expect.objectContaining({ expectedWorkoutTypeId: id }),
    );
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
      updateData: expect.objectContaining({ destinationExpectedWorkoutTypeID: id }),
    }));
    expect(mockUpdateQueueItemIfUserActive.mock.invocationCallOrder[0])
      .toBeLessThan(mockUploadActivityFileToWahoo.mock.invocationCallOrder[0]);
  });

  it('maps multiple persisted event activity types to Wahoo multisport', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockEventGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ stats: { 'Activity Types': ['Running', 'Cycling'] } }),
    });

    await processActivitySyncQueueItem(queueItem);

    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith(
      queueItem.userID,
      Buffer.from('FITDATA'),
      expect.objectContaining({ expectedWorkoutTypeId: 62 }),
    );
  });

  it('keeps Wahoo inference for an explicitly unmapped persisted event type', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockEventGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ stats: { 'Activity Types': ['Soccer'] } }),
    });

    await processActivitySyncQueueItem(queueItem);

    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith(
      queueItem.userID,
      Buffer.from('FITDATA'),
      expect.objectContaining({ expectedWorkoutTypeId: undefined }),
    );
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
      updateData: expect.objectContaining({ destinationExpectedWorkoutTypeID: null }),
    }));
  });

  it('moves an invalid durable Wahoo type to DLQ without calling the provider', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationExpectedWorkoutTypeID: 999,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockEventGet).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockGetWahooActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({ message: 'Activity sync contains an invalid persisted Wahoo workout type.' }),
      undefined,
      'WAHOO_ACTIVITY_TYPE_CORRECTION_INVALID_TYPE',
    );
  });

  it('retries an event activity-type read failure before claiming or calling Wahoo', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockEventGet.mockRejectedValueOnce(Object.assign(new Error('Firestore unavailable'), {
      code: 'unavailable',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();
  });

  it.each(['unavailable', 'resource-exhausted'])('persists a Wahoo type-correction resume ID on %s and never reposts the FIT', async code => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.WahooAPI,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'resume',
      code,
      retryAfterSeconds: code === 'resource-exhausted' ? 3600 : undefined,
      message: 'Wahoo could not update the workout type.',
      providerOperationId: 'wahoo-correction-resume',
      dlqContext: 'WAHOO_ACTIVITY_TYPE_CORRECTION_RETRY_EXHAUSTED',
    }));

    const firstResult = await processActivitySyncQueueItem(queueItem);

    expect(firstResult).toBe(QueueResult.RetryIncremented);
    expect(queueItem.destinationUploadID).toBe('wahoo-correction-resume');
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);

    if (code === 'resource-exhausted') {
      expect(queueItem.dispatchedToCloudTask).toBeGreaterThanOrEqual(Date.now() + 3_599_000);
      expect(queueItem.dispatchedToCloudTask).toBeLessThanOrEqual(Date.now() + 3_631_000);
      expect(logger.info).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'expected_contention' }));
    } else {
      expect(queueItem.dispatchedToCloudTask).toBeNull();
    }

    const secondResult = await processActivitySyncQueueItem(queueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'wahoo-correction-resume',
      9,
    );
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('defers a known Wahoo cooldown before expensive work without consuming retries (accepted: %s)', async accepted => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      retryCount: PROVIDER_MAX_RETRY_COUNT - 1, totalRetryCount: 34,
      errors: [{ error: 'previous real failure', date: 1 }],
      ...(accepted ? { destinationUploadID: 'accepted-1', destinationExpectedWorkoutTypeID: 9 } : {}),
    };

    mockGetWahooRateLimitCooldownSeconds.mockResolvedValueOnce(7200);
    const before = Date.now();
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderQuotaDeferred);
    expect(queueItem.dispatchedToCloudTask).toBeGreaterThanOrEqual(before + 7_201_000);
    expect(queueItem.dispatchedToCloudTask).toBeLessThanOrEqual(Date.now() + 7_230_000);
    expect(queueItem).toMatchObject({ retryCount: PROVIDER_MAX_RETRY_COUNT - 1, totalRetryCount: 34, errors: [{ error: 'previous real failure', date: 1 }] });
    expect(queueItem.destinationUploadID).toBe(accepted ? 'accepted-1' : undefined);
    expect(queueItem.destinationExpectedWorkoutTypeID).toBe(accepted ? 9 : undefined);
    expect(mockSetActivitySyncProcessingMetadata).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockRecordActivitySyncOutboundFingerprint).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockGetWahooActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: { dispatchedToCloudTask: queueItem.dispatchedToCloudTask },
    }));
  });

  it('keeps an unaccepted cooldown wait within its workspace send window', async () => {
    const expiresAt = Date.now() + 60_000;
    mockActivitySendGet.mockResolvedValueOnce({ data: () => ({ state: 'confirmed', expiresAt }) });
    mockGetWahooRateLimitCooldownSeconds.mockResolvedValueOnce(86400);

    const queueItem = { ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI, sendBatchID: 'batch' };

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderQuotaDeferred);
    expect(queueItem.dispatchedToCloudTask).toBe(expiresAt);
    const params = mockUpdateQueueItemIfUserActive.mock.calls[0][0];
    expect(params.isAuthorizedInTransaction).toBeTypeOf('function');
    expect(await params.isAuthorizedInTransaction({ doc: () => ({}) }, { get: async () => ({ data: () => ({ state: 'confirmed', expiresAt, stopped: true }) }) })).toBe(false);
  });

  it.each(['read', 'write'])('retries a failed cooldown %s without changing delivery state or business retries', async phase => {
    const queueItem = { ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI, destinationUploadID: 'accepted-1' };

    if (phase === 'read') mockGetWahooRateLimitCooldownSeconds.mockRejectedValueOnce(new Error('synthetic failure'));
    else {
      mockGetWahooRateLimitCooldownSeconds.mockResolvedValueOnce(300);
      mockUpdateQueueItemIfUserActive.mockRejectedValueOnce(new Error('synthetic failure'));
    }

    await expect(processActivitySyncQueueItem(queueItem)).rejects.toThrow('synthetic failure');
    expect(queueItem.destinationUploadID).toBe('accepted-1');
    expect(queueItem.dispatchedToCloudTask).toBeNull();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockGetWahooActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
  });

  it('leaves other destinations independent of the Wahoo cooldown', async () => {
    mockGetWahooRateLimitCooldownSeconds.mockRejectedValueOnce(new Error('must not read'));
    expect(await processActivitySyncQueueItem({ ...baseQueueItem })).toBe(QueueResult.Processed);
    expect(mockGetWahooRateLimitCooldownSeconds).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
  });

  it.each(['disconnect_pending', 'reconnect_required'])('honors Wahoo %s before considering the quota wait', async connectionState => {
    mockGetServiceConnectionMeta.mockResolvedValue({ connectionState });
    mockGetWahooRateLimitCooldownSeconds.mockResolvedValue(86400);

    const queueItem = { ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI };

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Deferred);
    expect(mockGetWahooRateLimitCooldownSeconds).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps an active Wahoo provider claim ahead of quota waits (accepted: %s)', async accepted => {
    const queueItem = { ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI, providerOperationStartedAt: Date.now(),
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      ...(accepted ? { destinationUploadID: 'accepted-1' } : {}) };

    await expect(processActivitySyncQueueItem(queueItem)).rejects.toThrow('still in flight');
    expect(mockGetWahooRateLimitCooldownSeconds).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it.each([false, true])('retains a delayed Wahoo quota retry (already accepted: %s)', async accepted => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ...(accepted ? { destinationUploadID: 'accepted-1', destinationExpectedWorkoutTypeID: 9 } : {}),
    };

    const error = new HttpsError('resource-exhausted', 'Wahoo API quota exceeded.', { retryAfterSeconds: 7200 });
    (accepted ? mockGetWahooActivityUploadStatus : mockUploadActivityFileToWahoo).mockRejectedValueOnce(error);
    const before = Date.now();
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    expect(queueItem.dispatchedToCloudTask).toBeGreaterThanOrEqual(before + 7_201_000);
    expect(queueItem.dispatchedToCloudTask).toBeLessThanOrEqual(Date.now() + 7_230_000);
    expect(queueItem.destinationUploadID).toBe(accepted ? 'accepted-1' : undefined);
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'expected_contention' }));

    if (accepted) {
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    }
  });

  it('keeps the existing terminal reconciliation path after Wahoo quota retries are exhausted', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI, destinationUploadID: 'accepted-1',
      retryCount: PROVIDER_MAX_RETRY_COUNT - 1,
    };

    mockGetWahooActivityUploadStatus.mockRejectedValueOnce(new HttpsError('resource-exhausted', 'Rate limited.', { retryAfterSeconds: 3600 }));
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.MovedToDLQ);
    expect(queueItem.destinationUploadID).toBe('accepted-1');
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'dead_lettered' }));
  });

  it('reuses the durable Wahoo type on resume without rereading a changed event', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationUploadID: 'wahoo-accepted-upload',
      destinationExpectedWorkoutTypeID: 9,
    };

    mockEventGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ stats: { 'Activity Types': ['Cycling'] } }),
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockEventGet).not.toHaveBeenCalled();
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'wahoo-accepted-upload',
      9,
    );
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
  });

  it('retains the accepted Wahoo upload ID when type correction cannot be reconciled', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.WahooAPI,
      operation: 'activity_upload_status',
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Wahoo completed without a workout ID.',
      providerOperationId: 'wahoo-complete-without-workout-id',
      dlqContext: 'WAHOO_ACTIVITY_TYPE_CORRECTION_MISSING_WORKOUT_ID',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(queueItem.destinationUploadID).toBe('wahoo-complete-without-workout-id');
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_wahoo_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'wahoo-complete-without-workout-id',
      }),
    }));
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'wahoo-complete-without-workout-id',
      }),
      expect.objectContaining({ providerOperationId: 'wahoo-complete-without-workout-id' }),
      undefined,
      'WAHOO_ACTIVITY_TYPE_CORRECTION_MISSING_WORKOUT_ID',
    );
  });

  it('keeps a terminal correction upload ID durable when its first DLQ write fails', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.WahooAPI,
      operation: 'activity_upload_status',
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Wahoo rejected the workout type correction.',
      providerOperationId: 'wahoo-terminal-correction',
      dlqContext: 'WAHOO_ACTIVITY_TYPE_CORRECTION_REJECTED',
    }));
    mockMoveToDeadLetterQueue.mockResolvedValueOnce(QueueResult.Failed);

    const firstResult = await processActivitySyncQueueItem(queueItem);

    expect(firstResult).toBe(QueueResult.Failed);
    expect(queueItem.destinationUploadID).toBe('wahoo-terminal-correction');
    queueItem.providerOperationStartedAt = Date.now() - 13 * 60 * 1000;

    const secondResult = await processActivitySyncQueueItem(queueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'wahoo-terminal-correction',
      9,
    );
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
  });

  it('repeats only Wahoo status and its idempotent correction after final queue persistence fails', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));

    const firstResult = await processActivitySyncQueueItem(queueItem);

    expect(firstResult).toBe(QueueResult.Failed);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toHaveLength(0);
    expect(queueItem.destinationUploadID).toBe('wahoo-upload-1');
    queueItem.providerOperationStartedAt = Date.now() - 13 * 60 * 1000;

    const secondResult = await processActivitySyncQueueItem(queueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'delivered' })],
    ]);
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'wahoo-upload-1',
      9,
    );
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
  });


  it('clears an irrelevant signed continuation while persisting Wahoo upload state', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationUploadContinuation: {
        type: 'suunto_blob_put_v1',
        uploadUrl: 'https://storage.suunto.com/stale-signed-url',
        uploadHeaders: { Authorization: 'stale-secret' },
      },
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_wahoo_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'wahoo-upload-1',
        destinationUploadContinuation: null,
      }),
    }));
    expect(queueItem.destinationUploadContinuation).toBeNull();
  });

  it('treats a persisted cleared provider state as a fresh upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      destinationUploadID: null,
      destinationProviderUserID: null,
      destinationWorkoutKey: null,
      destinationInfoCode: null,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledWith(
      'user-1',
      Buffer.from('FITDATA'),
      expect.objectContaining({ persistUploadStateBeforeBlob: expect.any(Function) }),
    );
    expect(mockGetSuuntoActivityUploadStatus).not.toHaveBeenCalled();
  });

  it('persists a pending Wahoo upload token and retries status checks without posting the FIT file again', async () => {
    const pollSchedulingStartedAtMs = 1_700_000_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(pollSchedulingStartedAtMs);

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-upload-1',
    });

    const firstResult = await processActivitySyncQueueItem(queueItem);

    dateNowSpy.mockRestore();

    expect(firstResult).toBe(QueueResult.ProviderStatusPending);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'provider_pending' })],
    ]);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith('user-1', Buffer.from('FITDATA'), expect.objectContaining({
      filename: 'original.fit',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      queueItemDocument: queueItem.ref,
      queueItemId: queueItem.id,
      userID: queueItem.userID,
      phase: 'before_activity_sync_wahoo_upload_state_persist',
      updateData: expect.objectContaining({ destinationUploadID: 'wahoo-upload-1' }),
    }));
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        name: 'ProviderOperationError',
        serviceName: ServiceNames.WahooAPI,
        operation: 'activity_upload_status',
        disposition: 'retryable',
        retryMode: 'resume',
        code: 'deadline-exceeded',
        providerOperationId: 'wahoo-upload-1',
      }),
      1,
      undefined,
      'WAHOO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    );
    const retryParams = mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0] as MockActivitySyncRetryParams | undefined;
    expect(retryParams?.retryDispatchMarkerAtMs?.(1)).toBe(
      pollSchedulingStartedAtMs + (15 * 60 * 1000),
    );
    expect(queueItem.dispatchedToCloudTask).toBe(
      pollSchedulingStartedAtMs + (15 * 60 * 1000),
    );
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();

    await processActivitySyncQueueItem(queueItem);

    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith('user-1', 'wahoo-upload-1', 9);
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
  });

  it('keeps exhausted Wahoo pending polling visible as a terminal failure', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-upload-1',
    });
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'dead_lettered' })],
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'manual_reconciliation' })],
    ]);
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationServiceName: ServiceNames.WahooAPI,
    }));
    expect(logger.error).toHaveBeenCalledWith(
      '[ActivitySync] Destination provider failure moved to DLQ.',
      expect.objectContaining({
        destinationServiceName: ServiceNames.WahooAPI,
        outcome: 'dlq',
      }),
    );
  });

  it('persists COROS async identifiers and resumes status without uploading the FIT file again', async () => {
    const pollSchedulingStartedAtMs = 1_700_000_000_000;
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(pollSchedulingStartedAtMs);

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const firstResult = await processActivitySyncQueueItem(queueItem);

    dateNowSpy.mockRestore();

    expect(firstResult).toBe(QueueResult.ProviderStatusPending);
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledWith('user-1', Buffer.from('FITDATA'));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_coros_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: '9223372036854775806',
        destinationProviderUserID: 'coros-user-1',
      }),
    }));
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        name: 'ProviderOperationError',
        disposition: 'retryable',
        retryMode: 'resume',
      }),
      1,
      undefined,
      'COROS_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    );
    const retryParams = mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0] as MockActivitySyncRetryParams | undefined;
    expect(retryParams?.retryDispatchMarkerAtMs?.(1)).toBe(
      pollSchedulingStartedAtMs + (15 * 60 * 1000),
    );
    expect(queueItem.dispatchedToCloudTask).toBe(
      pollSchedulingStartedAtMs + (15 * 60 * 1000),
    );
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[ActivitySync] Destination provider failure classified.',
      expect.anything(),
    );

    const secondResult = await processActivitySyncQueueItem(queueItem);

    expect(secondResult).toBe(QueueResult.Processed);
    expect(mockGetCOROSActivityUploadStatus).toHaveBeenCalledWith(
      'user-1',
      '9223372036854775806',
      'coros-user-1',
      { queueItemRef: queueItem.ref },
    );
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
  });

  it('retains an unmapped original sport for later status checks without changing the file or adding writes', async () => {
    const input = createCOROSActivityFITFixture({ sport: 51, withSubSport: true, subSport: 0 });
    mockDownload.mockResolvedValue([input]);

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI, outboundFingerprintID: null,
    };

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderStatusPending);
    expect(mockUploadActivityFileToCOROS.mock.calls[0][1]).toBe(input);
    expect(mockUpdateQueueItemIfUserActive.mock.calls.filter(([p]) => p.phase === 'before_activity_sync_outbound_fingerprint_marker'))
      .toHaveLength(1);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_outbound_fingerprint_marker',
      updateData: { outboundFingerprintID: 'exact-v1-new', corosSourceFIT: { sport: 51, subSport: 0 } },
    }));
    expect(await processActivitySyncQueueItem({ ...queueItem, corosSourceFIT: { ...queueItem.corosSourceFIT! } })).toBe(QueueResult.Processed);
    expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', '9223372036854775806', 'coros-user-1', {
      queueItemRef: queueItem.ref, sourceFIT: { sport: 51, subSport: 0 }, requireUniqueStatusResult: true,
    });
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
  });

  it('sends the shared Session-repaired copy once and keeps accepted work status-only', async () => {
    const input = sessionlessFixture({ bigEndian: true }), original = Buffer.from(input);
    mockDownload.mockResolvedValue([input]);

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
    };

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderStatusPending);
    const sent = mockUploadActivityFileToCOROS.mock.calls[0][1] as Buffer;
    expect(sent).toEqual(prepareCOROSActivityFITUpload(input));
    expect(sent).not.toEqual(input);
    expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenCalledWith({
      userID: 'user-1', destinationServiceName: ServiceNames.COROSAPI, fileBuffer: sent,
    });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(input).toEqual(original);
  });

  it.each([[82, true, false, true], [82, false, false, true], [32, true, false, true],
    [29, true, false, true], [29, true, false, false],
    [53, false, false, true], [53, false, false, false],
    [4, false, false, true], [4, false, false, false],
    [18, false, false, true], [18, false, false, false],
    [33, false, false, true], [33, false, false, false],
    [86, false, false, true], [86, false, false, false],
    [1, true, true, true], [1, true, true, false]] as const)(
    'queued sport %i refreshes the prepared receipt and then only polls (GPS=%s, empty fields=%s, restart=%s)', async (sport, withGPS, emptyFields, restart) => {
      const input = createCOROSActivityFITFixture({ sport, withGPS, subSport: sport === 4 ? 14 : undefined,
        withSubSport: sport === 4, emptyNativeFields: emptyFields ? 'zero' : undefined });

      const original = Buffer.from(input);
      mockDownload.mockResolvedValue([input]);

      const queueItem: ActivitySyncQueueItemInterface = {
        ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
        destinationServiceName: ServiceNames.COROSAPI, destinationRestartProviderUserID: restart ? 'coros-user-1' : undefined,
      };

      expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderStatusPending);
      const sent = mockUploadActivityFileToCOROS.mock.calls[0][1] as Buffer;
      expect(sent).toEqual(prepareCOROSActivityFITUpload(input));
      expect(sent).not.toEqual(input);
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenCalledExactlyOnceWith({
        userID: 'user-1', destinationServiceName: ServiceNames.COROSAPI, fileBuffer: sent,
      });
      expect(queueItem.outboundFingerprintID).toBe('exact-v1-new');
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'before_activity_sync_outbound_fingerprint_marker',
        updateData: { outboundFingerprintID: 'exact-v1-new', corosSourceFIT: { sport: emptyFields ? null : sport, subSport: sport === 4 ? 14 : null } },
      }));
      expect(mockRecordActivitySyncOutboundFingerprint.mock.invocationCallOrder[0])
        .toBeLessThan(mockUploadActivityFileToCOROS.mock.invocationCallOrder[0]);
      expect(input).toEqual(original);
      expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', '9223372036854775806', 'coros-user-1', {
        queueItemRef: queueItem.ref, sourceFIT: { sport: emptyFields ? null : sport, subSport: sport === 4 ? 14 : null },
      });
      expect(mockDownload).toHaveBeenCalledTimes(1);
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenCalledTimes(1);
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenCalledTimes(1);
    },
  );

  it.each([[82, false], [29, false], [53, false], [33, false], [1, true]] as const)(
    'does not prepare an accepted COROS sport %i upload while repairing its receipt (empty fields=%s)', async (sport, emptyFields) => {
      const input = createCOROSActivityFITFixture({ sport, emptyNativeFields: emptyFields ? 'zero' : undefined });
      mockDownload.mockResolvedValue([input]);

      const queueItem: ActivitySyncQueueItemInterface = {
        ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
        destinationServiceName: ServiceNames.COROSAPI, destinationUploadID: '9223372036854775806',
        destinationProviderUserID: 'coros-user-1', outboundFingerprintID: undefined,
      };

      expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenCalledWith(expect.objectContaining({ fileBuffer: input }));
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenCalledTimes(1);
    },
  );

  it('does not send a converted queue copy when its fingerprint marker loses ownership', async () => {
    mockDownload.mockResolvedValue([createCOROSActivityFITFixture()]);
    mockUpdateQueueItemIfUserActive.mockImplementation(async params => (
      params.phase === 'before_activity_sync_outbound_fingerprint_marker' ? 'not_current' : 'updated'
    ));

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
    };

    await expect(processActivitySyncQueueItem(queueItem)).rejects.toThrow('changed before provider upload but remains unclaimed');
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockGetCOROSActivityUploadStatus).not.toHaveBeenCalled();
    expect(queueItem.outboundFingerprintID).toBe('exact-v1-existing');
  });

  it.each([[ServiceNames.SuuntoApp, 82], [ServiceNames.WahooAPI, 82],
    [ServiceNames.SuuntoApp, 33], [ServiceNames.WahooAPI, 33]] as const)('leaves %s FIT sport %i unchanged', async (destinationServiceName, sport) => {
    const input = createCOROSActivityFITFixture({ sport, emptyNativeFields: 'zero' });
    mockDownload.mockResolvedValue([input]);

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, destinationServiceName,
      routeId: destinationServiceName === ServiceNames.SuuntoApp
        ? ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp : ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
    };

    await processActivitySyncQueueItem(queueItem);
    const upload = destinationServiceName === ServiceNames.SuuntoApp ? mockUploadActivityFileToSuunto : mockUploadActivityFileToWahoo;
    expect(upload.mock.calls[0][1]).toBe(input);
  });

  it('keeps exhausted COROS pending polling visible as a terminal failure', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationServiceName: ServiceNames.COROSAPI,
    }));
    expect(logger.error).toHaveBeenCalledWith(
      '[ActivitySync] Destination provider failure moved to DLQ.',
      expect.objectContaining({
        providerStatus: 1,
        outcome: 'dlq',
      }),
    );
  });

  describe('automatic COROS Generic fallback', () => {
    const original = createCOROSActivityFITFixture({ sport: 41, withGPS: false });
    const digest = createHash('sha256').update(original).digest('hex');
    const account = 'coros-user-1';
    const originalID = '9223372036854775806';
    const genericID = '9223372036854775807';

    const fallbackItem = (overrides: Partial<ActivitySyncQueueItemInterface> = {}): ActivitySyncQueueItemInterface => ({
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI, ...overrides,
    });

    const failure = (overrides: Partial<ConstructorParameters<typeof ProviderOperationError>[0]> = {}) =>
      new ProviderOperationError({ serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status',
        disposition: 'retryable', retryMode: 'restart', code: 'provider-processing-failed', message: 'Synthetic rejection',
        providerStatus: -1, providerUserId: account, providerOperationId: originalID,
        dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED', ...overrides });

    it('records original bytes at claim, atomically selects Generic after exact failure, and polls the replacement', async () => {
      mockDownload.mockResolvedValue([original]);
      const item = fallbackItem({ outboundFingerprintID: null });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.ProviderStatusPending);
      expect(mockUploadActivityFileToCOROS.mock.calls[0][1]).toBe(original);

      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'before_activity_sync_destination_provider_operation',
        updateData: expect.objectContaining({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest }),
      }));
      expect(item.corosUploadVariant).toBe('original_v1');
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).toMatchObject({
        additionalRetryData: { corosUploadVariant: 'generic_v1', destinationUploadID: null,
          destinationProviderUserID: null, destinationRestartProviderUserID: account },
      });
      expect(mockUpdateQueueItemIfUserActive.mock.calls.some(([p]) => p.phase === 'before_activity_sync_pending_upload_restart')).toBe(false);
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);

      mockUploadActivityFileToCOROS.mockResolvedValueOnce({ status: 'pending', uploadId: genericID, providerUserId: account });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.ProviderStatusPending);
      const sent = createCOROSGenericRetryFIT(original);
      expect(mockUploadActivityFileToCOROS).toHaveBeenLastCalledWith('user-1', sent,
        expect.objectContaining({ expectedProviderUserId: account }));
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenLastCalledWith(expect.objectContaining({ fileBuffer: sent }));
      mockGetCOROSActivityUploadStatus.mockResolvedValueOnce({ status: 'success', uploadId: genericID, providerUserId: account });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', genericID, account, expect.anything());
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(2);
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'before_activity_sync_success_finalize',
        updateData: expect.objectContaining({ processed: true, resultStatus: 'success', destinationUploadID: genericID }),
      }));
      expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[COROSActivityUpload] Generic fallback.'))
        .toEqual([
          ['[COROSActivityUpload] Generic fallback.', { telemetryVersion: 1, fit_sport: '41', fit_sub_sport: 'unknown',
            rejection_class: 'processing_failed', result: 'selected' }],
          ['[COROSActivityUpload] Generic fallback.', { telemetryVersion: 1, fit_sport: '41', fit_sub_sport: 'unknown',
            rejection_class: 'processing_failed', result: 'delivered' }],
        ]);
    });

    it('retains the terminal Generic receipt without restarting again', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account, destinationProviderUserID: account, destinationUploadID: genericID });

      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure({ providerOperationId: genericID }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
      expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
        queueItem: expect.objectContaining({ destinationUploadID: genericID, destinationProviderUserID: account }),
      }));
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
      expect(mockDownload).not.toHaveBeenCalled();
    });

    it('rechecks claim ownership immediately before Generic provider I/O', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account });

      mockDownload.mockResolvedValue([original]);
      const providerPost = vi.fn();
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, _fit, options) => {
        // The queue changed between the claim commit and the provider adapter's final guard.
        vi.mocked(item.ref!.get, { partial: true }).mockResolvedValue({ exists: true, data: () => ({ ...item, retryCount: item.retryCount + 1 }) });
        await options.beforeProviderRequest();
        providerPost();
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.AcknowledgedStale);
      expect(providerPost).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    });

    it('honors a source disconnect that starts after claiming the Generic send', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account });

      mockDownload.mockResolvedValue([original]);
      const providerPost = vi.fn();
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, _fit, options) => {
        mockGetServiceConnectionMeta.mockImplementation((_uid, service) => service === ServiceNames.GarminAPI
          ? { connectionState: 'disconnect_pending' } : null);
        await options.beforeProviderRequest();
        providerPost();
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Deferred);
      expect(providerPost).not.toHaveBeenCalled();
      expect(mockDeferQueueItemForPendingDisconnectIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
        serviceName: ServiceNames.GarminAPI,
      }));
    });

    it.each([{ providerOperationId: '44' }, { providerUserId: 'another-account' }, { providerStatus: 1 }])(
      'does not clear a known receipt for nonmatching terminal evidence: %j', async details => {
        const item = fallbackItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
          destinationProviderUserID: account, destinationUploadID: originalID });

        mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure(details));
        expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
        expect(item.destinationUploadID).toBe(originalID);
        expect(mockDownload).not.toHaveBeenCalled();
        expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      },
    );

    it.each([
      { manual: true }, { deliveryMode: 'historical' }, { deliveryMode: 'direct' }, { corosUploadVariant: undefined },
    ] as const)('leaves out-of-scope and legacy accepted rows on the old path: %j', async overrides => {
      const item = fallbackItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
        destinationProviderUserID: account, destinationUploadID: originalID, ...overrides });

      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).not.toHaveProperty('additionalRetryData');
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    });

    it('does not prepare a Generic copy when the last retry is already spent', async () => {
      const item = fallbackItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
        destinationProviderUserID: account, destinationUploadID: originalID, retryCount: PROVIDER_MAX_RETRY_COUNT - 1 });

      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).not.toHaveProperty('additionalRetryData');
    });

    it('does not clear the receipt if the retained bytes no longer match the original attempt', async () => {
      const item = fallbackItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
        destinationProviderUserID: account, destinationUploadID: originalID });

      mockDownload.mockResolvedValue([createCOROSActivityFITFixture({ sport: 1 })]);
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
    });

    it('uses the bounded retry transition without clearing an ID when original storage is temporarily unavailable', async () => {
      const item = fallbackItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
        destinationProviderUserID: account, destinationUploadID: originalID });

      mockDownload.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), { code: 503 }));
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).not.toHaveProperty('additionalRetryData');
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    });

    it('lets just one of two workers acquire the Generic POST claim', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account });

      mockDownload.mockResolvedValue([original]);
      const current: Record<string, unknown> = { ...item };
      vi.mocked(item.ref!.get, { partial: true }).mockResolvedValue({ exists: true, data: () => ({ ...current }) });
      mockUpdateQueueItemIfUserActive.mockImplementation(async ({ isCurrent, updateData }) => {
        if (!isCurrent(current)) return 'not_current';
        Object.assign(current, updateData);

        return 'updated';
      });
      const providerPost = vi.fn();
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, bytes, options) => {
        await options.beforeProviderRequest();
        providerPost(bytes);

        return { status: 'pending', uploadId: genericID, providerUserId: account };
      });
      expect(await Promise.all([processActivitySyncQueueItem({ ...item }), processActivitySyncQueueItem({ ...item })]))
        .toEqual(expect.arrayContaining([QueueResult.ProviderStatusPending, QueueResult.AcknowledgedStale]));
      expect(providerPost).toHaveBeenCalledExactlyOnceWith(createCOROSGenericRetryFIT(original));
      expect(current).toMatchObject({ destinationUploadID: genericID, destinationProviderUserID: account });
    });

    it('reconciles an unjournaled acceptance after a crash without POSTing again', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account });

      mockDownload.mockResolvedValue([original]);
      mockUploadActivityFileToCOROS.mockResolvedValueOnce({ status: 'pending', uploadId: genericID, providerUserId: account });
      mockUpdateQueueItemIfUserActive.mockImplementation(async ({ phase }) => {
        if (phase === 'before_activity_sync_coros_upload_state_persist' || phase === 'before_activity_sync_manual_reconciliation_persist') {
          throw new Error('Synthetic database outage');
        }

        return 'updated';
      });
      mockMoveToDeadLetterQueue.mockResolvedValueOnce(QueueResult.Failed);
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Failed);
      expect(item.dispatchedToCloudTask).toBe(PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER);
      expect(item.destinationUploadID).toBeUndefined();
      await expect(processActivitySyncQueueItem({ ...item })).rejects.toThrow('still in flight');
      expect(await processActivitySyncQueueItem({ ...item, providerOperationStartedAt: Date.now() - 13 * 60_000 }))
        .toBe(QueueResult.MovedToDLQ);
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
      expect(mockMoveToDeadLetterQueueIfCurrentParams.mock.calls.at(-1)?.[0]).toMatchObject({
        context: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN', manualReconciliation: expect.anything(),
      });
    });

    it('schedules a same-variant retry after a definitive rate limit, without clearing a receipt', async () => {
      const item = fallbackItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
        destinationRestartProviderUserID: account });

      mockDownload.mockResolvedValue([original]);
      mockUploadActivityFileToCOROS.mockRejectedValueOnce(failure({ operation: 'activity_upload_init',
        providerOperationId: undefined, providerStatus: undefined, statusCode: 429, code: 'resource-exhausted' }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(item.corosUploadVariant).toBe('generic_v1');
      expect(item.destinationRestartProviderUserID).toBe(account);
      expect(item.dispatchedToCloudTask).toBeGreaterThan(Date.now());
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).not.toHaveProperty('additionalRetryData');
    });
  });

  describe('historical COROS Generic fallback', () => {
    const racket = createCOROSActivityFITFixture({ sport: 64, withGPS: false });
    const digest = createHash('sha256').update(racket).digest('hex');
    const account = 'coros-user-1';
    const originalID = '9223372036854775806';
    const genericID = '9223372036854775807';

    const batchItem = (overrides: Partial<ActivitySyncQueueItemInterface> = {}): ActivitySyncQueueItemInterface => ({
      ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI,
      sourceServiceName: ServiceNames.SuuntoApp, destinationServiceName: ServiceNames.COROSAPI,
      manual: true, deliveryMode: 'historical', sendBatchID: 'batch', sendRowID: 'row',
      destinationPinnedProviderUserID: account, originalFile: { ...baseQueueItem.originalFile, generation: '42' },
      ...overrides,
    });

    const acceptedOriginal = () => batchItem({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest,
      destinationUploadID: originalID, destinationProviderUserID: account });

    const selectedGeneric = () => batchItem({ corosUploadVariant: 'generic_v1', corosOriginalFITSHA256: digest,
      destinationRestartProviderUserID: account });

    const failure = (overrides: Partial<ConstructorParameters<typeof ProviderOperationError>[0]> = {}) =>
      new ProviderOperationError({ serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status',
        disposition: 'retryable', retryMode: 'restart', code: 'provider-processing-failed', message: 'Synthetic rejection',
        providerStatus: -1, providerUserId: account, providerOperationId: originalID,
        dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED', ...overrides });

    const closeWindow = (stopped: boolean) => mockActivitySendGet.mockResolvedValue({
      exists: true, data: () => ({ state: 'confirmed', stopped, expiresAt: stopped ? Date.now() + 60_000 : 1 }),
    });

    beforeEach(() => {
      mockDownload.mockResolvedValue([racket]);
      mockFileMetadata.mockResolvedValue([{ generation: '42', size: `${racket.length}` }]);
    });

    it.each(['provider', 'saved manual FIT.gz'])('delivers Racket Sport after a confirmed rejection of a %s original', async source => {
      const item = batchItem({ outboundFingerprintID: null });

      if (source === 'saved manual FIT.gz') {
        item.sourceServiceName = 'manualUpload';
        item.routeId = HISTORICAL_MANUAL_ACTIVITY_ROUTE_IDS.COROSAPI;
        item.originalFile = { path: `${item.originalFile.path}.gz`, extension: 'fit.gz', generation: '42' };
        mockHistoricalEventGet.mockResolvedValue({ exists: true, data: () => ({ originalFiles: [item.originalFile] }) });
        mockDownload.mockResolvedValue([gzipSync(racket)]);
      }

      mockGetServiceConnectionMeta.mockImplementation((_uid, service) => service === ServiceNames.SuuntoApp
        ? { connectionState: 'disconnect_pending' } : null);
      expect(readCOROSActivityFITCategory(racket)).toMatchObject({ sport: 64 });
      expect(prepareCOROSActivityFITUpload(racket)).toBe(racket);
      expect(createCOROSGenericRetryFIT(racket)).toBeInstanceOf(Buffer);
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.ProviderStatusPending);
      expect(mockUploadActivityFileToCOROS).toHaveBeenLastCalledWith('user-1', racket, { expectedProviderUserId: account });
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenLastCalledWith(expect.objectContaining({ fileBuffer: racket }));
      expect(item).toMatchObject({ corosUploadVariant: 'original_v1', corosOriginalFITSHA256: digest });
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', originalID, account,
        expect.objectContaining({ requireUniqueStatusResult: true }));
      expect(item).toMatchObject({ corosUploadVariant: 'generic_v1', destinationUploadID: null,
        destinationProviderUserID: null, destinationRestartProviderUserID: account });
      expect(item.dispatchedToCloudTask).toBeGreaterThan(Date.now());
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).toMatchObject({
        additionalRetryData: { corosUploadVariant: 'generic_v1', destinationUploadID: null,
          destinationProviderUserID: null, destinationRestartProviderUserID: account },
      });
      // SAFETY: The callback reads only the document snapshot data supplied by this test.
      vi.mocked(item.ref!.get).mockImplementation(async () => ({ exists: true, data: () => ({ ...item }) }) as never);
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, _fit, options) => {
        await options.beforeProviderRequest();
        await options.beforeProviderDispatch();

        return { status: 'pending', uploadId: genericID, providerUserId: account };
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.ProviderStatusPending);
      expect(mockUploadActivityFileToCOROS).toHaveBeenLastCalledWith('user-1', createCOROSGenericRetryFIT(racket),
        expect.objectContaining({ expectedProviderUserId: account, reconcileUncertainPost: true }));
      expect(mockRecordActivitySyncOutboundFingerprint).toHaveBeenLastCalledWith(expect.objectContaining({
        fileBuffer: createCOROSGenericRetryFIT(racket),
      }));
      // Stop after COROS accepted the replacement. Its receipt remains pollable.
      closeWindow(true);
      mockGetCOROSActivityUploadStatus.mockResolvedValueOnce({ status: 'success', uploadId: genericID, providerUserId: account });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', genericID, account,
        expect.objectContaining({ requireUniqueStatusResult: true }));
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(2);
      expect(mockGetServiceConnectionMeta).not.toHaveBeenCalledWith('user-1', ServiceNames.SuuntoApp);
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'success', destinationUploadID: genericID, destinationProviderUserID: account,
      }) }));
    });

    it.each([true, false])('keeps the rejected original when the send is already closed (stopped=%s)', async stopped => {
      const item = acceptedOriginal();
      closeWindow(stopped);
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', sendConfirmedFailure: true,
      }) }));
    });

    it('rechecks the window before selecting after slow original storage I/O', async () => {
      const item = acceptedOriginal();
      mockDownload.mockImplementationOnce(async () => {
        closeWindow(true);

        return [racket];
      });
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
    });

    it('does not clear the failed receipt when Stop wins the retry transaction', async () => {
      const item = acceptedOriginal();
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      mockIncreaseRetryCountForQueueItem.mockImplementationOnce(async () => {
        closeWindow(true);
        const guard = mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0].isAuthorizedInTransaction;
        const doc = vi.fn(() => 'operation-ref');
        const get = vi.fn(async () => ({ data: () => ({ state: 'confirmed', stopped: true, expiresAt: Date.now() + 60_000 }) }));
        expect(await guard({ doc }, { get })).toBe(false);
        expect(doc).toHaveBeenCalledWith('users/user-1/activitySendOperations/batch');

        return QueueResult.Processed;
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(item).toMatchObject({ destinationUploadID: originalID, corosUploadVariant: 'original_v1' });
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', sendConfirmedFailure: true,
      }) }));
    });

    it.each([true, false])('does not send a scheduled replacement after its window closed (stopped=%s)', async stopped => {
      const item = selectedGeneric();
      closeWindow(stopped);
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
      expect(mockDownload).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', skippedReason: stopped ? 'send_stopped' : 'send_source_expired',
      }) }));
    });

    it.each([true, false])('checks historical authority again after claiming the replacement (stopped=%s)', async stopped => {
      const item = selectedGeneric();
      // SAFETY: The callback reads only the document snapshot data supplied by this test.
      vi.mocked(item.ref!.get).mockImplementation(async () => ({ exists: true, data: () => ({ ...item }) }) as never);
      const providerPost = vi.fn();
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, _fit, options) => {
        await options.beforeProviderRequest();
        // Stop/expiry wins while the adapter rechecks the credential after its initial callback.
        closeWindow(stopped);
        await options.beforeProviderDispatch();
        providerPost();
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(providerPost).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', skippedReason: stopped ? 'send_stopped' : 'send_source_expired', providerOperationStartedAt: null,
      }) }));
    });

    it('does not POST when another historical send replaces the Generic claim', async () => {
      const item = selectedGeneric();
      const providerPost = vi.fn();
      // SAFETY: The worker reads only snapshot existence and data from this stub.
      vi.mocked(item.ref!.get).mockImplementation(async () => ({ exists: true, data: () => ({ ...item }) }) as never);
      mockUploadActivityFileToCOROS.mockImplementationOnce(async (_user, _fit, options) => {
        await options.beforeProviderRequest();
        // SAFETY: The worker reads only snapshot existence and data from this stub.
        vi.mocked(item.ref!.get, { partial: true }).mockResolvedValue({ exists: true, data: () => ({ ...item, sendBatchID: 'new-batch' }) });
        await options.beforeProviderDispatch();
        providerPost();
      });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.AcknowledgedStale);
      expect(providerPost).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    });

    it('keeps a terminal Generic rejection as an explicit workspace retry with the exact receipt', async () => {
      const item = selectedGeneric();
      item.destinationUploadID = genericID;
      item.destinationProviderUserID = account;
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure({ providerOperationId: genericID }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(item.destinationUploadID).toBe(genericID);
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', sendConfirmedFailure: true,
      }) }));
      expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalledWith(expect.objectContaining({ requireEventExists: true }));
      expect(logger.info).toHaveBeenCalledWith('[COROSActivityUpload] Generic fallback.', expect.objectContaining({ result: 'rejected' }));
    });

    it.each([{ providerOperationId: 'other' }, { providerUserId: 'other-account' }, { providerStatus: 1 }])(
      'does not authorize an automatic or explicit retry on mismatched COROS evidence: %j', async overrides => {
        const item = acceptedOriginal();
        mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure(overrides));
        expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
        expect(item.destinationUploadID).toBe(originalID);
        expect(mockDownload).not.toHaveBeenCalled();
        expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
        expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
          resultStatus: 'manual_reconciliation_required', sendConfirmedFailure: false,
        }) }));
      },
    );

    it.each(['unclaimed', 'direct', 'no account pin', 'exhausted', 'predefined mapping', 'changed retained bytes', 'changed provenance'])('keeps explicit workspace failure handling for %s', async reason => {
      const item = acceptedOriginal();

      if (reason === 'unclaimed') delete item.corosUploadVariant;

      if (reason === 'direct') item.deliveryMode = 'direct';

      if (reason === 'no account pin') delete item.destinationPinnedProviderUserID;

      if (reason === 'exhausted') item.retryCount = PROVIDER_MAX_RETRY_COUNT - 1;

      if (reason === 'predefined mapping') {
        const mapped = createCOROSActivityFITFixture({ sport: 53 });
        item.corosOriginalFITSHA256 = createHash('sha256').update(mapped).digest('hex');
        mockDownload.mockResolvedValue([mapped]);
      }

      if (reason === 'changed retained bytes') mockDownload.mockResolvedValue([createCOROSActivityFITFixture({ sport: 1 })]);

      if (reason === 'changed provenance') mockHistoricalEventGet.mockResolvedValue({ exists: false, data: () => undefined });
      mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(failure());
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(item.destinationUploadID).toBe(originalID);
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'skipped', sendConfirmedFailure: true,
      }) }));
    });

    it('keeps a pending original status-only and never selects a Generic copy on 5096', async () => {
      const item = batchItem();
      mockUploadActivityFileToCOROS.mockRejectedValueOnce(failure({ operation: 'activity_upload_init', disposition: 'permanent',
        retryMode: 'none', providerOperationId: undefined, providerStatus: undefined, providerCode: '5096', code: 'invalid-argument' }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
      expect(item.corosUploadVariant).toBe('original_v1');
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      const pending = acceptedOriginal();
      mockGetCOROSActivityUploadStatus.mockResolvedValueOnce({ status: 'pending', uploadId: originalID, providerUserId: account });
      expect(await processActivitySyncQueueItem(pending)).toBe(QueueResult.ProviderStatusPending);
      expect(pending.corosUploadVariant).toBe('original_v1');
      expect(pending.destinationUploadID).toBe(originalID);
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
    });

    it('uses the same selected variant for a definitive quota rejection', async () => {
      const item = selectedGeneric();
      mockUploadActivityFileToCOROS.mockRejectedValueOnce(failure({ operation: 'activity_upload_init',
        providerOperationId: undefined, providerStatus: undefined, statusCode: 429, code: 'resource-exhausted' }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.RetryIncremented);
      expect(item).toMatchObject({ corosUploadVariant: 'generic_v1', destinationRestartProviderUserID: account });
      expect(item.dispatchedToCloudTask).toBeGreaterThan(Date.now());
      expect(mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0]).not.toHaveProperty('additionalRetryData');
    });

    it('keeps an uncertain Generic POST in reconciliation without another upload', async () => {
      const item = selectedGeneric();
      mockUploadActivityFileToCOROS.mockRejectedValueOnce(failure({ operation: 'activity_upload_init', disposition: 'permanent',
        retryMode: 'none', providerOperationId: undefined, providerStatus: undefined, code: 'provider-outcome-unknown',
        dlqContext: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN' }));
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.MovedToDLQ);
      expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
        context: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN', manualReconciliation: expect.anything(),
      }));
      expect(mockIncreaseRetryCountIfCurrentParams).not.toHaveBeenCalled();
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
    });

    it('honors a duplicate response for the replacement without starting a third attempt', async () => {
      const item = selectedGeneric();
      mockUploadActivityFileToCOROS.mockResolvedValueOnce({ status: 'duplicate', code: 'ALREADY_EXISTS', providerUserId: account });
      expect(await processActivitySyncQueueItem(item)).toBe(QueueResult.Processed);
      expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
      expect(mockGetCOROSActivityUploadStatus).not.toHaveBeenCalled();
      expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({
        resultStatus: 'success', destinationInfoCode: 'ALREADY_EXISTS',
      }) }));
    });
  });

  it('requires explicit workspace retry after provider-confirmed processing failure', async () => {
    const queueItem: ActivitySyncQueueItemInterface = { ...baseQueueItem, routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI, destinationServiceName: ServiceNames.COROSAPI, destinationUploadID: 'accepted-id', destinationProviderUserID: 'coros-user-1', sendBatchID: 'reviewed-batch', sendRowID: 'row', retryCount: 1, ref: {} as NonNullable<ActivitySyncQueueItemInterface['ref']> };
    mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({ serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status', disposition: 'retryable', retryMode: 'restart', code: 'provider-processing-failed', message: 'Synthetic failed processing.', providerStatus: -1, providerUserId: 'coros-user-1', providerOperationId: 'accepted-id' }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ resultStatus: 'skipped', sendConfirmedFailure: true }) }));
  });
  it('restarts a confirmed COROS processing failure on the original account, then polls the new upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '9223372036854775806',
      destinationProviderUserID: 'coros-user-1',
      retryCount: 1,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.COROSAPI,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'restart',
      code: 'provider-processing-failed',
      message: 'COROS could not process this activity file.',
      providerStatus: -1,
      providerUserId: 'coros-user-1',
      providerOperationId: '9223372036854775806',
      dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        code: 'provider-processing-failed',
        providerStatus: -1,
      }),
      1,
      undefined,
      'COROS_ACTIVITY_UPLOAD_FAILED',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      '[ActivitySync] Destination provider failure classified.',
      expect.objectContaining({
        providerStatus: -1,
        providerOperationId: '9223372036854775806',
        retryMode: 'restart',
        outcome: 'retry',
      }),
    );
    expect(queueItem.destinationUploadID).toBeNull();
    expect(queueItem.destinationProviderUserID).toBeNull();
    expect(queueItem.destinationRestartProviderUserID).toBe('coros-user-1');

    const restartUpdate = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_pending_upload_restart');

    expect(restartUpdate.updateData).toMatchObject({
      destinationUploadID: null,
      destinationProviderUserID: null,
      destinationRestartProviderUserID: 'coros-user-1',
    });

    const providerClaim = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_destination_provider_operation');

    const claimedState = {
      ...queueItem,
      destinationUploadID: '9223372036854775806',
      destinationProviderUserID: 'coros-user-1',
      destinationRestartProviderUserID: undefined,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: providerClaim.updateData.providerOperationStartedAt,
    };

    expect(restartUpdate.isCurrent(claimedState)).toBe(true);
    expect(restartUpdate.isCurrent({ ...claimedState, destinationRestartProviderUserID: 'coros-user-2' })).toBe(false);

    // Simulate the durable counter increment and the next task's normal backoff delivery.
    queueItem.retryCount = 2;
    mockUploadActivityFileToCOROS.mockResolvedValueOnce({
      status: 'pending', uploadId: '43', providerUserId: 'coros-user-1',
    });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.ProviderStatusPending);
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledExactlyOnceWith('user-1', Buffer.from('FITDATA'), {
      expectedProviderUserId: 'coros-user-1',
    });
    expect(queueItem.destinationUploadID).toBe('43');
    expect(mockGetCOROSActivityUploadStatus).toHaveBeenCalledTimes(1);

    queueItem.retryCount = 3;
    mockGetCOROSActivityUploadStatus.mockResolvedValueOnce({
      status: 'success', uploadId: '43', providerUserId: 'coros-user-1',
    });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockGetCOROSActivityUploadStatus).toHaveBeenLastCalledWith('user-1', '43', 'coros-user-1', {
      queueItemRef: queueItem.ref,
    });
    expect(mockUploadActivityFileToCOROS).toHaveBeenCalledTimes(1);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({ processed: true, resultStatus: 'success', destinationUploadID: '43' }),
    }));
  });

  it('retains the last failed COROS upload when the shared retry budget is exhausted', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '42',
      destinationProviderUserID: 'coros-user-1',
      retryCount: PROVIDER_MAX_RETRY_COUNT - 1,
    };

    mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.COROSAPI,
      operation: 'activity_upload_status',
      disposition: 'retryable', retryMode: 'restart', code: 'provider-processing-failed',
      message: 'COROS could not process this activity file.',
      providerStatus: -1, providerOperationId: '42', providerUserId: 'coros-user-1',
      dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED',
    }));
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.MovedToDLQ);
    expect(queueItem.destinationUploadID).toBe('42');
    expect(queueItem.destinationProviderUserID).toBe('coros-user-1');
    expect(mockUpdateQueueItemIfUserActive.mock.calls.some(
      ([params]) => params.phase === 'before_activity_sync_pending_upload_restart',
    )).toBe(false);
    const retryParams = mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0];
    expect(retryParams).toMatchObject({
      maxRetryDlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED',
      manualReconciliation: { additionalData: { destinationUploadID: '42', destinationProviderUserID: 'coros-user-1' } },
      queueItem: { destinationUploadID: '42', destinationProviderUserID: 'coros-user-1' },
    });
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalled();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
  });

  it.each(['not_current', 'skipped_deleted_user'])('does not schedule a COROS restart when clearing fails with %s', async outcome => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '42', destinationProviderUserID: 'coros-user-1',
    };

    mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status',
      disposition: 'retryable', retryMode: 'restart', code: 'provider-processing-failed',
      message: 'COROS could not process this activity file.', providerStatus: -1,
    }));
    mockUpdateQueueItemIfUserActive.mockImplementation(async params => (
      params.phase === 'before_activity_sync_pending_upload_restart' ? outcome : 'updated'
    ));

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(queueItem.destinationUploadID).toBe('42');
    expect(queueItem.destinationRestartProviderUserID).toBeUndefined();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'invalid-argument', providerCode: '5096' },
    { code: 'unexpected-provider-status', providerStatus: 99 },
  ])('does not restart permanent COROS status rejection $code', async failure => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '42', destinationProviderUserID: 'coros-user-1',
    };

    mockGetCOROSActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_status',
      disposition: 'permanent', message: 'COROS rejected the file or returned an unknown status.',
      ...failure,
    }));

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.MovedToDLQ);
    expect(queueItem.destinationUploadID).toBe('42');
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
  });

  it('retries COROS post-upload writes after the upload count marker is committed', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '9223372036854775806',
      destinationProviderUserID: 'coros-user-1',
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockSetActivitySyncSuccessMetadata.mockRejectedValueOnce(Object.assign(
      new Error('Firestore unavailable'),
      { code: 'unavailable' },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    const retryTransition = mockIncreaseRetryCountIfCurrentParams.mock.calls.at(-1)?.[0];
    expect(retryTransition?.isCurrent({
      ...queueItem,
      destinationUploadCountedID: '9223372036854775806',
      destinationUploadCountedAt: Date.now(),
    })).toBe(true);
    expect(mockGetCOROSActivityUploadStatus).toHaveBeenCalledOnce();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
  });

  it('treats a missing pinned COROS token as disconnected before provider upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockGetActiveCOROSTokenSnapshot.mockRejectedValueOnce(Object.assign(
      new Error('Reconnect COROS before sending data.'),
      { code: 'unauthenticated' },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_not_connected',
    }));
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockRecordActivitySyncOutboundFingerprint).not.toHaveBeenCalled();
  });

  it('rejects incomplete COROS resume identifiers without calling the provider', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      destinationUploadID: '42',
      destinationProviderUserID: null,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockGetCOROSActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({ dlqContext: 'DESTINATION_PROVIDER_INVALID_RESUME_STATE' }),
      undefined,
      'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    );
  });

  it('treats an identifier-less COROS duplicate as a completed delivery', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
      ref: {} as unknown as NonNullable<ActivitySyncQueueItemInterface['ref']>,
    };

    mockUploadActivityFileToCOROS.mockResolvedValueOnce({
      status: 'duplicate',
      code: 'ALREADY_EXISTS',
      message: 'Activity already exists in COROS.',
      providerUserId: 'coros-user-1',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: undefined,
      infoCode: 'ALREADY_EXISTS',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({
        processed: true,
        destinationUploadID: null,
        destinationProviderUserID: 'coros-user-1',
        destinationInfoCode: 'ALREADY_EXISTS',
        resultStatus: 'success',
      }),
    }));
  });

  it('persists a pending Suunto upload and polls the same provider job on retry', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending',
      message: 'Suunto is still processing the activity.',
      uploadId: 'suunto-pending-1',
      providerUserId: 'suunto-user-1',
    });

    const firstResult = await processActivitySyncQueueItem(queueItem);

    expect(firstResult).toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      queueItemDocument: queueItem.ref,
      queueItemId: queueItem.id,
      userID: queueItem.userID,
      phase: 'before_activity_sync_suunto_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'suunto-pending-1',
        destinationProviderUserID: 'suunto-user-1',
      }),
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledTimes(2);
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        name: 'ProviderOperationError',
        disposition: 'retryable',
        retryMode: 'resume',
      }),
      1,
      undefined,
      'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    );

    await processActivitySyncQueueItem(queueItem);

    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'suunto-pending-1',
      'suunto-user-1',
    );
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledTimes(1);
  });

  it.each(['NEW', 'PROCESSING', 'UNKNOWN', undefined, 'UNRECOGNIZED'])('observes Suunto status %s without changing retry scheduling or reposting the file', async providerStatus => {
    const queueItem = { ...baseQueueItem, ref: createMockActivitySyncQueueItemRef() };
    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending', providerStatus, uploadId: 'PRIVATE_UPLOAD', providerUserId: 'PRIVATE_ACCOUNT',
    });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    expect(queueItem.dispatchedToCloudTask).toBeNull();
    expect(queueItem.providerOperationStartedAt).toBeNull();
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({ retryDispatchMarkerAtMs: undefined }));
    const observations = vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]');
    expect(observations).toEqual([['[ActivityDelivery]', expect.objectContaining({
      event: 'committed', outcome: providerStatus === 'NEW' || providerStatus === 'PROCESSING' ? 'provider_pending' : 'retry',
    })]]);
    expect(JSON.stringify(observations)).not.toContain('PRIVATE');
    await processActivitySyncQueueItem(queueItem);
    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(queueItem.userID, 'PRIVATE_UPLOAD', 'PRIVATE_ACCOUNT');
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledTimes(1);
  });

  it('does not suppress a Suunto status transport deadline just because an upload was accepted', async () => {
    const queueItem = { ...baseQueueItem, ref: createMockActivitySyncQueueItemRef() };
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_status', disposition: 'retryable', retryMode: 'resume',
      code: 'deadline-exceeded', message: 'PRIVATE_TRANSPORT', providerOperationId: 'PRIVATE_UPLOAD', providerUserId: 'PRIVATE_ACCOUNT',
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'retry' })],
    ]);
  });

  it('keeps exhausted recognized Suunto pending work visible as a new permanent failure', async () => {
    const queueItem = { ...baseQueueItem, ref: createMockActivitySyncQueueItemRef() };
    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending', providerStatus: 'PROCESSING', uploadId: 'PRIVATE_UPLOAD', providerUserId: 'PRIVATE_ACCOUNT',
    });
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.MovedToDLQ);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'dead_lettered' })],
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'manual_reconciliation' })],
    ]);
  });

  it.each([QueueResult.Processed, QueueResult.Failed])('emits no pending commit when Suunto retry persistence returns %s', async result => {
    const queueItem = { ...baseQueueItem, ref: createMockActivitySyncQueueItemRef() };
    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending', providerStatus: 'PROCESSING', uploadId: 'PRIVATE_UPLOAD', providerUserId: 'PRIVATE_ACCOUNT',
    });
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(result);
    expect(await processActivitySyncQueueItem(queueItem)).toBe(result);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([]);
  });

  it('moves an accepted Suunto upload to DLQ with resume identifiers when state persistence fails', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending',
      message: 'Suunto is still processing the activity.',
      uploadId: 'suunto-pending-persist-failure',
      providerUserId: 'suunto-user-1',
    });
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'suunto-pending-persist-failure',
        destinationProviderUserID: 'suunto-user-1',
      }),
      expect.objectContaining({ code: 'internal' }),
      undefined,
      'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
    );
  });

  it('moves an accepted Wahoo upload to DLQ with its resume identifier when state persistence fails', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-pending-persist-failure',
    });
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'wahoo-pending-persist-failure',
      }),
      expect.objectContaining({ code: 'internal' }),
      undefined,
      'DESTINATION_PROVIDER_RESUME_STATE_PERSIST_FAILED',
    );
  });

  it('moves a malformed completed Wahoo response to DLQ instead of retrying the provider POST', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    const invalidResponseError = Object.assign(
      new Error('Wahoo completed the upload without a token.'),
      {
        code: 'failed-precondition',
        dlqContext: 'WAHOO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
      },
    );

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(invalidResponseError);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      invalidResponseError,
      undefined,
      'WAHOO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
    );
  });

  it('acknowledges an accepted Wahoo upload when both resume-state and DLQ persistence fail', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-accepted-without-durable-state',
    });
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'));
    mockMoveToDeadLetterQueue.mockResolvedValueOnce(QueueResult.Failed);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Skipped);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toEqual([
      ['[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'manual_reconciliation' })],
    ]);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledTimes(1);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledTimes(3);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_manual_reconciliation_persist',
      updateData: expect.objectContaining({
        processed: true,
        resultStatus: 'manual_reconciliation_required',
        expireAt: expect.any(Date),
        destinationUploadID: 'wahoo-accepted-without-durable-state',
      }),
    }));
  });

  it('retries only the durable claim transition when accepted Wahoo work cannot be recorded', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-accepted-without-any-state',
    });
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockRejectedValueOnce(new Error('Firestore unavailable'))
      .mockRejectedValueOnce(new Error('Firestore still unavailable'));
    mockMoveToDeadLetterQueue.mockResolvedValueOnce(QueueResult.Failed);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Failed);
    expect(vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[ActivityDelivery]')).toHaveLength(0);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledTimes(3);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('persists a resumable Suunto provider error before incrementing retry state', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'resume',
      code: 'unavailable',
      message: 'Suunto status is temporarily unavailable.',
      providerUserId: 'suunto-user-1',
      providerOperationId: 'suunto-resume-1',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({
        destinationUploadID: 'suunto-resume-1',
        destinationProviderUserID: 'suunto-user-1',
      }),
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('marks a normalized terminal Suunto auth failure as reconnect-required work instead of DLQ', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_init',
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message: 'Authentication failed. Please re-connect your Suunto account.',
      providerUserId: 'suunto-user-1',
      dlqContext: 'AUTH_RECONNECT_REQUIRED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'activity_sync_auth_skip_transition',
      updateData: expect.objectContaining({
        skippedReason: 'destination_auth_failed',
        destinationUploadContinuation: null,
        resultStatus: 'skipped',
      }),
    }));
    const guardedSkip = mockUpdateQueueItemIfUserActive.mock.calls.at(-1)?.[0];
    expect(guardedSkip.isCurrent({ ...queueItem })).toBe(true);
    expect(guardedSkip.isCurrent({
      ...queueItem,
      providerOperationStartedAt: Number(queueItem.providerOperationStartedAt) + 1,
    })).toBe(false);
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('fails closed when authentication is lost while polling an accepted upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'accepted-upload-1',
      destinationProviderUserID: 'suunto-user-1',
    };

    const authError = new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message: 'Authentication failed. Please re-connect your Suunto account.',
      providerUserId: 'suunto-user-1',
      providerOperationId: 'accepted-upload-1',
      dlqContext: 'SUUNTO_AUTH_REQUIRED',
    });

    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(authError);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'accepted-upload-1',
        destinationProviderUserID: 'suunto-user-1',
      }),
      authError,
      undefined,
      'SUUNTO_AUTH_REQUIRED',
    );
    expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: {
        additionalData: expect.objectContaining({
          destinationUploadID: 'accepted-upload-1',
          destinationProviderUserID: 'suunto-user-1',
          destinationUploadContinuation: null,
        }),
      },
    }));
  });

  it('fails closed on a legacy authentication error while polling an accepted upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'accepted-upload-legacy-auth',
      destinationProviderUserID: 'suunto-user-1',
    };

    const authError = Object.assign(new Error('No connected Suunto account found.'), {
      code: 'unauthenticated',
    });

    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(authError);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({ destinationUploadID: 'accepted-upload-legacy-auth' }),
      authError,
      undefined,
      'DESTINATION_PROVIDER_AUTH_RECONCILIATION_REQUIRED',
    );
    expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: expect.objectContaining({
        additionalData: expect.objectContaining({
          destinationUploadID: 'accepted-upload-legacy-auth',
        }),
      }),
    }));
  });

  it('moves partial persisted Suunto resume state to DLQ without downloading or reposting the FIT file', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'suunto-upload-without-user',
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockGetSuuntoActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        disposition: 'permanent',
        providerOperationId: 'suunto-upload-without-user',
      }),
      undefined,
      'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    );
  });

  it('moves a pending Suunto response without resumable identifiers directly to DLQ', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'pending',
      message: 'Suunto is still processing the activity.',
      uploadId: 'suunto-pending-without-user',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
    }));
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        disposition: 'permanent',
        providerOperationId: 'suunto-pending-without-user',
      }),
      undefined,
      'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    );
  });

  it('uses persisted Suunto identifiers when a resumable status error omits them', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'suunto-existing-upload',
      destinationProviderUserID: 'suunto-existing-user',
    };

    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'resume',
      code: 'unavailable',
      message: 'Suunto status is temporarily unavailable.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation',
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
  });

  it('preserves persisted Suunto identifiers when a successful status response omits them', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'suunto-existing-upload',
      destinationProviderUserID: 'suunto-existing-user',
      destinationWorkoutKey: 'suunto-existing-workout',
    };

    mockGetSuuntoActivityUploadStatus.mockResolvedValueOnce({
      status: 'success',
      message: 'Activity uploaded to Suunto',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: 'suunto-existing-upload',
      workoutKey: 'suunto-existing-workout',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'before_activity_sync_success_finalize',
        updateData: expect.objectContaining({
        destinationUploadID: 'suunto-existing-upload',
        destinationProviderUserID: 'suunto-existing-user',
        destinationWorkoutKey: 'suunto-existing-workout',
        }),
      }),
    );
  });

  it('does not carry stale job metadata into a fresh successful upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationWorkoutKey: 'stale-workout',
      destinationInfoCode: 'PROCESSING',
    };

    mockUploadActivityFileToSuunto.mockResolvedValueOnce({
      status: 'success',
      message: 'Activity uploaded to Suunto',
      uploadId: 'fresh-upload',
      providerUserId: 'suunto-user-1',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: 'fresh-upload',
      workoutKey: undefined,
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'before_activity_sync_success_finalize',
        updateData: expect.objectContaining({
        destinationUploadID: 'fresh-upload',
        destinationProviderUserID: 'suunto-user-1',
        destinationWorkoutKey: null,
        destinationInfoCode: null,
        }),
      }),
    );
  });

  it('moves a resumable Suunto error without current or persisted identifiers directly to DLQ', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'resume',
      code: 'unavailable',
      message: 'Suunto status is temporarily unavailable.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      baseQueueItem,
      expect.objectContaining({ disposition: 'permanent' }),
      undefined,
      'DESTINATION_PROVIDER_INVALID_RESUME_STATE',
    );
  });

  it('clears an errored Suunto upload before restarting it on the next retry', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'suunto-failed-1',
      destinationProviderUserID: 'suunto-user-1',
    };

    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'restart',
      code: 'unavailable',
      message: 'Suunto processing failed: Internal error',
      providerUserId: 'suunto-user-1',
      providerOperationId: 'suunto-failed-1',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_pending_upload_restart',
      updateData: expect.objectContaining({
        destinationUploadID: null,
        destinationProviderUserID: null,
        destinationWorkoutKey: null,
        destinationInfoCode: null,
        destinationUploadContinuation: null,
        dispatchedToCloudTask: null,
        providerOperationStartedAt: null,
      }),
    }));
    expect(queueItem.destinationUploadID).toBeNull();
    expect(queueItem.destinationProviderUserID).toBeNull();

    const restartUpdate = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_pending_upload_restart');

    const providerClaim = mockUpdateQueueItemIfUserActive.mock.calls
      .map(([params]) => params)
      .find(params => params.phase === 'before_activity_sync_destination_provider_operation');

    expect(restartUpdate?.isCurrent({
      ...queueItem,
      dateCreated: baseQueueItem.dateCreated,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: providerClaim.updateData.providerOperationStartedAt,
      destinationUploadID: 'suunto-failed-1',
      destinationProviderUserID: 'suunto-user-1',
      destinationWorkoutKey: null,
      destinationInfoCode: null,
      destinationUploadContinuation: null,
    })).toBe(true);
    expect(restartUpdate?.isCurrent({
      ...queueItem,
      dateCreated: baseQueueItem.dateCreated,
      processed: false,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: providerClaim.updateData.providerOperationStartedAt,
      destinationUploadID: 'replacement-upload',
      destinationProviderUserID: 'suunto-user-1',
      destinationWorkoutKey: null,
      destinationInfoCode: null,
      destinationUploadContinuation: null,
    })).toBe(false);
  });

  it.each([ServiceNames.COROSAPI, ServiceNames.WahooAPI])('retains the active %s task timestamp in the transaction clearing a transient poll retry deadline', async destinationServiceName => {
    const due = Date.now() - 60_000;
    const isCOROS = destinationServiceName === ServiceNames.COROSAPI;

    const item: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      routeId: isCOROS ? ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI : ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName, destinationUploadID: 'accepted-upload', destinationProviderUserID: 'provider-user',
      dispatchedToCloudTask: due, dispatchRecoveryGeneration: 2,
    };

    const status = isCOROS ? mockGetCOROSActivityUploadStatus : mockGetWahooActivityUploadStatus;
    status.mockRejectedValueOnce(new ProviderOperationError({ serviceName: destinationServiceName,
      operation: 'activity_upload_status', disposition: 'retryable', retryMode: 'resume', code: 'unavailable',
      message: 'Synthetic transient status failure', providerOperationId: 'accepted-upload', providerUserId: 'provider-user' }));

    await expect(processActivitySyncQueueItem(item, undefined, due)).resolves.toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_destination_provider_operation', updateData: expect.objectContaining({ activitySyncActiveTaskTimestamp: due }),
    }));
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      additionalRetryData: { activitySyncActiveTaskTimestamp: due },
    }));
    expect(item).toMatchObject({ dispatchedToCloudTask: null, activitySyncActiveTaskTimestamp: due, destinationUploadID: 'accepted-upload' });
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
  });

  it('restarts a provider-confirmed failed Wahoo upload instead of requiring manual reconciliation', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationUploadID: 'wahoo-definitively-failed-upload',
    };

    mockGetWahooActivityUploadStatus.mockRejectedValueOnce(Object.assign(
      new Error('Wahoo could not process this activity: FIT file is malformed'),
      {
        code: 'failed-precondition',
        details: {
          retryMode: 'restart',
          providerOperation: 'activity_upload_status',
        },
      },
    ));

    const retryResult = await processActivitySyncQueueItem(queueItem);

    expect(retryResult).toBe(QueueResult.RetryIncremented);
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'wahoo-definitively-failed-upload',
      9,
    );
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_pending_upload_restart',
      updateData: expect.objectContaining({
        destinationUploadID: null,
        destinationProviderUserID: null,
        destinationWorkoutKey: null,
        destinationInfoCode: null,
        destinationUploadContinuation: null,
        destinationExpectedWorkoutTypeID: mockFieldValueDelete,
      }),
    }));
    expect(queueItem.destinationUploadID).toBeNull();
    expect(queueItem.destinationExpectedWorkoutTypeID).toBeUndefined();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        operation: 'activity_upload_status',
        retryMode: 'restart',
        providerOperationId: 'wahoo-definitively-failed-upload',
      }),
      1,
      undefined,
      'WAHOO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    );

    const restartResult = await processActivitySyncQueueItem(queueItem);

    expect(restartResult).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith(
      queueItem.userID,
      Buffer.from('FITDATA'),
      expect.objectContaining({ expectedWorkoutTypeId: 9 }),
    );
  });

  it('does not restart a Wahoo status failure without the provider-confirmed restart signal', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationUploadID: 'wahoo-status-failure-without-restart-confirmation',
    };

    mockGetWahooActivityUploadStatus.mockRejectedValueOnce(Object.assign(
      new Error('Wahoo could not process this activity.'),
      { code: 'failed-precondition' },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(queueItem.destinationUploadID).toBe('wahoo-status-failure-without-restart-confirmation');
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({ message: 'Wahoo could not process this activity.' }),
      undefined,
      'ACTIVITY_SYNC_PERMANENT_FAILURE',
    );
  });

  it.each([
    [0, QueueResult.RetryIncremented],
    [PROVIDER_MAX_RETRY_COUNT - 1, QueueResult.MovedToDLQ],
  ])('handles malformed Suunto initialization within the existing retry budget (%i)', async (retryCount, expectedResult) => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      retryCount,
      ref: createMockActivitySyncQueueItemRef(),
    };

    const providerError = new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_init',
      disposition: 'retryable',
      retryMode: 'restart',
      code: 'unavailable',
      message: 'Invalid response from Suunto initialization.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
    });

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(providerError);
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(expectedResult);

    expect(await processActivitySyncQueueItem(queueItem)).toBe(expectedResult);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      queueItem,
      error: providerError,
      maxRetryDlqContext: 'SUUNTO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledOnce();
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).not.toHaveBeenCalled();
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();

    if (expectedResult === QueueResult.MovedToDLQ) {
      expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalled();
    } else {
      expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
      expect(queueItem.dispatchedToCloudTask).toBeNull();
      expect(queueItem.providerOperationStartedAt).toBeNull();
    }
  });

  it.each([401, 500, 504, undefined])('retries an unaccepted workspace Suunto initialization using the guarded retry budget (%s)', async statusCode => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row',
      destinationPinnedProviderUserID: 'reviewed-account', retryCount: 2,
    };

    const error = new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init',
      disposition: 'retryable', retryMode: 'restart', code: 'unavailable', statusCode,
      providerUserId: 'reviewed-account',
      message: 'Synthetic initialization failure.',
      dlqContext: statusCode ? 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED' : 'SUUNTO_ACTIVITY_UPLOAD_INVALID_RESPONSE',
    });

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(error);
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({ queueItem, error, incrementBy: 1 }));
    expect(queueItem).toMatchObject({ processed: false, dispatchedToCloudTask: null, providerOperationStartedAt: null, destinationPinnedProviderUserID: 'reviewed-account' });
    expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ processed: true }) }));
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('[ActivityDelivery]', expect.objectContaining({ event: 'committed', outcome: 'retry' }));
  });

  it('pins an automatic Suunto retry to the account that rejected initialization', async () => {
    const queueItem: ActivitySyncQueueItemInterface = { ...baseQueueItem };
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init',
      disposition: 'retryable', retryMode: 'restart', code: 'unavailable', statusCode: 401,
      providerUserId: 'suunto-user-1', message: 'Synthetic rejection after refresh.',
    }));

    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    expect(mockIncreaseRetryCountIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      destinationRestartProviderUserID: 'suunto-user-1',
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToSuunto).toHaveBeenNthCalledWith(2, queueItem.userID, expect.any(Buffer),
      expect.objectContaining({ expectedProviderUserId: 'suunto-user-1' }));
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({ destinationUploadID: 'upload-1' }));
  });

  it('retains terminal workspace review when Suunto initialization exhausts its existing attempt budget', async () => {
    const queueItem: ActivitySyncQueueItemInterface = { ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row', retryCount: PROVIDER_MAX_RETRY_COUNT - 1 };
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init', disposition: 'retryable',
      retryMode: 'restart', code: 'unavailable', statusCode: 401, message: 'Synthetic initialization failure.',
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ processed: true, resultStatus: 'manual_reconciliation_required', sendConfirmedFailure: false, manualReconciliationRequiredAt: expect.any(Number), expireAt: expect.any(Date) }) }));
  });

  it.each([
    { state: 'confirmed', expiresAt: Number.MAX_SAFE_INTEGER, stopped: true },
    { state: 'confirmed', expiresAt: 1 },
  ])('rechecks sending authority before retrying an unaccepted Suunto initialization: %j', async operation => {
    const queueItem: ActivitySyncQueueItemInterface = { ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row' };
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init', disposition: 'retryable',
      retryMode: 'restart', code: 'unavailable', statusCode: 401, providerUserId: 'suunto-user-1',
      message: 'Synthetic initialization failure.',
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.RetryIncremented);
    mockActivitySendGet.mockResolvedValueOnce({ exists: true, data: () => operation });
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledOnce();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ resultStatus: 'skipped', skippedReason: operation.stopped ? 'send_stopped' : 'send_source_expired' }) }));
  });

  it.each([
    [ServiceNames.SuuntoApp, 'activity_upload_blob'],
    [ServiceNames.WahooAPI, 'activity_upload_init'],
  ] as const)('does not extend initialization retry safety to %s %s', async (serviceName, operation) => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row', destinationServiceName: serviceName,
      routeId: serviceName === ServiceNames.SuuntoApp ? ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp : ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
    };

    const upload = serviceName === ServiceNames.SuuntoApp ? mockUploadActivityFileToSuunto : mockUploadActivityFileToWahoo;
    upload.mockRejectedValueOnce(new ProviderOperationError({ serviceName, operation, disposition: 'retryable', retryMode: 'restart', code: 'unavailable', message: 'Synthetic uncertain failure.' }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ resultStatus: 'manual_reconciliation_required' }) }));
  });

  it('never restarts an accepted workspace Suunto upload on an initialization-shaped error', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row',
      destinationUploadID: 'accepted-canary', destinationProviderUserID: 'reviewed-account',
    };

    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init', disposition: 'retryable',
      retryMode: 'restart', code: 'unavailable', statusCode: 401, message: 'Synthetic conflicting phase.', providerOperationId: 'accepted-canary',
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(queueItem.destinationUploadID).toBe('accepted-canary');
  });

  it.each(['providerOperationId', 'destinationWorkoutKey'] as const)('keeps workspace reconciliation when initialization errors carry %s evidence', async evidence => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem, sendBatchID: 'reviewed-batch', sendRowID: 'row',
      ...(evidence === 'destinationWorkoutKey' ? { destinationWorkoutKey: 'accepted-workout' } : {}),
    };

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp, operation: 'activity_upload_init', disposition: 'retryable',
      retryMode: 'restart', code: 'unavailable', message: 'Synthetic conflicting acceptance evidence.',
      ...(evidence === 'providerOperationId' ? { providerOperationId: 'accepted-operation' } : {}),
    }));
    expect(await processActivitySyncQueueItem(queueItem)).toBe(QueueResult.Processed);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({ updateData: expect.objectContaining({ resultStatus: 'manual_reconciliation_required' }) }));
  });

  it('clears stale job metadata before restart even when upload identifiers are absent', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationWorkoutKey: 'stale-workout',
      destinationInfoCode: 'PROCESSING',
    };

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_init',
      disposition: 'retryable',
      retryMode: 'restart',
      code: 'unavailable',
      message: 'Suunto is temporarily unavailable.',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_pending_upload_restart',
      updateData: expect.objectContaining({
        destinationUploadID: null,
        destinationProviderUserID: null,
        destinationWorkoutKey: null,
        destinationInfoCode: null,
        destinationUploadContinuation: null,
        dispatchedToCloudTask: null,
        providerOperationStartedAt: null,
      }),
    }));
    expect(queueItem.destinationWorkoutKey).toBeUndefined();
    expect(queueItem.destinationInfoCode).toBeUndefined();
  });

  it('moves an explicitly permanent Suunto provider failure directly to DLQ', async () => {
    const providerError = new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'permanent',
      code: 'failed-precondition',
      message: 'Suunto processing failed: Unsupported FIT file format',
      providerStatus: -1,
      providerUserId: 'suunto-user-1',
      providerOperationId: 'suunto-rejected-1',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_REJECTED',
    });

    mockUploadActivityFileToSuunto.mockRejectedValueOnce(providerError);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      baseQueueItem,
      expect.objectContaining({ disposition: 'permanent' }),
      undefined,
      'SUUNTO_ACTIVITY_UPLOAD_REJECTED',
    );
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      '[ActivitySync] Destination provider failure moved to DLQ.',
      expect.objectContaining({
        code: 'failed-precondition',
        providerStatus: -1,
        providerMessage: 'Suunto processing failed: Unsupported FIT file format',
      }),
    );

    const providerFailureLog = vi.mocked(logger.error).mock.calls.find(
      ([summary]) => summary === '[ActivitySync] Destination provider failure moved to DLQ.',
    );

    expect(providerFailureLog?.[1]).not.toHaveProperty('message');
  });

  it('moves an ambiguous Wahoo activity POST directly to DLQ without retrying it', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.WahooAPI,
      operation: 'activity_upload_init',
      disposition: 'permanent',
      retryMode: 'none',
      code: 'failed-precondition',
      message: 'Wahoo did not confirm whether the activity upload was accepted.',
      statusCode: 503,
      dlqContext: 'WAHOO_ACTIVITY_UPLOAD_AMBIGUOUS',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({ disposition: 'permanent' }),
      undefined,
      'WAHOO_ACTIVITY_UPLOAD_AMBIGUOUS',
    );
    expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: {
        additionalData: expect.objectContaining({
          destinationUploadContinuation: null,
        }),
      },
    }));
  });

  it('writes failed metadata when a retryable provider failure exhausts its queue budget', async () => {
    mockIncreaseRetryCountForQueueItem.mockResolvedValueOnce(QueueResult.MovedToDLQ);
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'retryable',
      retryMode: 'restart',
      code: 'unavailable',
      message: 'Suunto processing failed: Internal error',
      dlqContext: 'SUUNTO_ACTIVITY_UPLOAD_RETRY_EXHAUSTED',
    }));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalled();
  });

  it('does not persist a Wahoo upload token after account deletion begins', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'pending',
      message: 'processing',
      uploadId: 'wahoo-upload-1',
    });
    mockUpdateQueueItemIfUserActive
      .mockResolvedValueOnce('updated')
      .mockResolvedValueOnce('skipped_deleted_user');

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(queueItem.destinationUploadID).toBeUndefined();
    expect(mockMarkQueueItemSkipped).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('moves an unresolved provider operation to DLQ without calling the provider again', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      ref: createMockActivitySyncQueueItemRef(),
    };

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      queueItem,
      expect.objectContaining({
        disposition: 'permanent',
        retryMode: 'none',
        dlqContext: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN',
      }),
      undefined,
      'DESTINATION_PROVIDER_OUTCOME_UNKNOWN',
    );
  });

  it('retries a recently claimed provider operation without changing queue state', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: Date.now(),
      ref: createMockActivitySyncQueueItemRef(),
    };

    await expect(processActivitySyncQueueItem(queueItem)).rejects.toMatchObject({
      message: expect.stringContaining('still in flight'),
    });

    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();
  });

  it('does not let a duplicate worker poll a persisted upload while its lease is active', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      dispatchedToCloudTask: PROVIDER_OPERATION_IN_FLIGHT_QUEUE_DISPATCH_MARKER,
      providerOperationStartedAt: Date.now(),
      destinationUploadID: 'persisted-upload-1',
      destinationProviderUserID: 'suunto-user-1',
      ref: createMockActivitySyncQueueItemRef(),
    };

    await expect(processActivitySyncQueueItem(queueItem)).rejects.toMatchObject({
      message: expect.stringContaining('still in flight'),
    });

    expect(mockGetSuuntoActivityUploadStatus).not.toHaveBeenCalled();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('skips Wahoo delivery when the saved OAuth grant lacks workout write scope', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(Object.assign(
      new Error('Reconnect Wahoo and allow workout access.'),
      { name: 'WahooWorkoutWriteScopeRequiredError', code: 'failed-precondition' },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_write_scope_missing',
    }));
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('retries instead of DLQ when the deletion guard cannot be read', async () => {
    mockShouldSkipQueueWorkForDeletedUser.mockRejectedValueOnce(Object.assign(
      new Error('guard read failed'),
      {
        name: 'UserDeletionGuardReadError',
        code: 'unavailable',
        statusCode: 503,
      },
    ));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      baseQueueItem,
      expect.objectContaining({
        name: 'UserDeletionGuardReadError',
        code: 'unavailable',
      }),
      1,
      undefined,
    );
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('marks queue item skipped without metadata or upload when account deletion is active', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      destinationUploadContinuation: {
        uploadUrl: 'https://signed.example/upload',
        headers: { Authorization: 'signed-secret' },
      },
    };

    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(true);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      queueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
        destinationUploadContinuation: null,
      }),
    );
    expect(mockSetActivitySyncProcessingMetadata).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('rechecks account deletion before upload and skips queued work if deletion starts mid-run', async () => {
    mockShouldSkipQueueWorkForDeletedUser
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
      }),
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('rechecks account deletion after downloading and before destination upload', async () => {
    mockShouldSkipQueueWorkForDeletedUser
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockDownload).toHaveBeenCalled();
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
      }),
    );
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('skips and marks processed when user is not allowlisted for route', async () => {
    mockIsActivitySyncRouteUserAllowlisted.mockReturnValue(false);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncProcessingMetadata).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'user_not_allowlisted',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({ processed: true, skippedReason: 'user_not_allowlisted', resultStatus: 'skipped' }),
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('skips and marks processed when allowlist is misconfigured', async () => {
    mockGetActivitySyncRouteAllowlistConfigError.mockReturnValue('allowlist misconfigured');

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncProcessingMetadata).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'allowlist_misconfigured',
      detail: 'allowlist misconfigured',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({ processed: true, skippedReason: 'allowlist_misconfigured' }),
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('treats ALREADY_EXISTS destination response as success', async () => {
    mockUploadActivityFileToSuunto.mockResolvedValue({
      status: 'info',
      code: 'ALREADY_EXISTS',
      message: 'exists',
      uploadId: 'upload-existing',
      providerUserId: 'suunto-user-1',
    });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      infoCode: 'ALREADY_EXISTS',
      destinationUploadID: 'upload-existing',
    }));
  });

  it('does not repost an identifier-less Wahoo duplicate when success metadata persistence fails', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      ref: createMockActivitySyncQueueItemRef(),
    };

    mockUploadActivityFileToWahoo.mockResolvedValueOnce({
      status: 'duplicate',
      code: 'ALREADY_EXISTS',
      message: 'Activity already exists in Wahoo.',
    });
    mockSetActivitySyncSuccessMetadata.mockRejectedValueOnce(Object.assign(
      new Error('Firestore unavailable'),
      { code: 'unavailable' },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledOnce();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_success_finalize',
      updateData: expect.objectContaining({
        processed: true,
        destinationInfoCode: 'ALREADY_EXISTS',
        resultStatus: 'success',
      }),
    }));
  });

  it('skips and marks processed when original file extension is unsupported', async () => {
    const unsupportedOriginalFileQueueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      originalFile: { path: 'users/user-1/events/event-1/original.tcx', extension: 'tcx' },
    };

    const result = await processActivitySyncQueueItem(unsupportedOriginalFileQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'unsupported_original_file',
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('skips and marks processed when route is disabled at worker time', async () => {
    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('defers a disabled route while atomic route restoration remains pending', async () => {
    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockFinalizeDisabledSyncRouteIfCurrent.mockResolvedValueOnce({ result: 'deferred_for_restore' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('parks a route when reconnect-required wins after the earlier lifecycle read', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      sourceServiceName: ServiceNames.GarminAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockFinalizeDisabledSyncRouteIfCurrent.mockResolvedValueOnce({
      result: 'reconnect_required',
      serviceName: ServiceNames.WahooAPI,
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockDeferQueueItemForReconnectRequiredIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
      queueItem,
      serviceName: ServiceNames.WahooAPI,
    }));
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
  });

  it('skips and marks processed when destination service requires reconnect even if a token remains', async () => {
    mockGetServiceConnectionMeta.mockImplementation(async (_userID: string, serviceName: ServiceNames) => (
      serviceName === ServiceNames.SuuntoApp
        ? { connectionState: 'reconnect_required' }
        : null
    ));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockTokenGet).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_not_connected',
      detail: 'Destination account is not connected.',
    }));
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      updateData: expect.objectContaining({ processed: true, skippedReason: 'destination_not_connected', resultStatus: 'skipped' }),
    }));
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('fails closed instead of skipping an accepted upload when the destination now requires reconnect', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'accepted-upload-reconnect-required',
      destinationProviderUserID: 'suunto-user-1',
    };

    const authError = new ProviderOperationError({
      serviceName: ServiceNames.SuuntoApp,
      operation: 'activity_upload_status',
      disposition: 'auth_required',
      retryMode: 'none',
      code: 'unauthenticated',
      message: 'Authentication failed. Please re-connect your Suunto account.',
      providerUserId: 'suunto-user-1',
      providerOperationId: 'accepted-upload-reconnect-required',
      dlqContext: 'SUUNTO_AUTH_REQUIRED',
    });

    mockGetServiceConnectionMeta.mockImplementation(async (_userID: string, serviceName: ServiceNames) => (
      serviceName === ServiceNames.SuuntoApp
        ? { connectionState: 'reconnect_required' }
        : null
    ));
    mockGetSuuntoActivityUploadStatus.mockRejectedValueOnce(authError);

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      'accepted-upload-reconnect-required',
      'suunto-user-1',
    );
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_not_connected',
    }));
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUploadID: 'accepted-upload-reconnect-required',
        destinationProviderUserID: 'suunto-user-1',
      }),
      authError,
      undefined,
      'SUUNTO_AUTH_REQUIRED',
    );
    expect(mockMoveToDeadLetterQueueIfCurrentParams).toHaveBeenCalledWith(expect.objectContaining({
      manualReconciliation: {
        additionalData: expect.objectContaining({
          destinationUploadID: 'accepted-upload-reconnect-required',
          destinationProviderUserID: 'suunto-user-1',
          destinationUploadContinuation: null,
        }),
      },
    }));
  });

  it.each([
    ['allowlist misconfiguration', () => mockGetActivitySyncRouteAllowlistConfigError.mockReturnValue('allowlist misconfigured')],
    ['missing allowlist membership', () => mockIsActivitySyncRouteUserAllowlisted.mockReturnValue(false)],
    ['missing Pro access', () => mockHasProAccess.mockResolvedValue(false)],
    ['a disabled route', () => mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false)],
    ['a pending disconnect', () => mockGetServiceConnectionMeta.mockResolvedValue({ connectionState: 'disconnect_pending' })],
  ])('resumes an accepted Suunto upload before %s can skip it', async (_scenario, configureEligibilitySkip) => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      destinationUploadID: 'accepted-upload-before-eligibility-check',
      destinationProviderUserID: 'suunto-user-1',
    };

    configureEligibilitySkip();
    mockGetSuuntoActivityUploadStatus.mockResolvedValueOnce({
      status: 'success',
      message: 'Activity uploaded to Suunto.',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockGetSuuntoActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      queueItem.destinationUploadID,
      queueItem.destinationProviderUserID,
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: queueItem.destinationUploadID,
    }));
  });

  it('resumes an accepted Wahoo upload before a disabled route can skip it', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      ref: createMockActivitySyncQueueItemRef(),
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
      destinationUploadID: 'accepted-wahoo-upload-before-eligibility-check',
    };

    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockGetWahooActivityUploadStatus.mockResolvedValueOnce({
      status: 'success',
      message: 'Activity uploaded to Wahoo.',
    });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockGetWahooActivityUploadStatus).toHaveBeenCalledWith(
      queueItem.userID,
      queueItem.destinationUploadID,
      9,
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalled();
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalledWith(expect.objectContaining({
      destinationUploadID: queueItem.destinationUploadID,
    }));
  });

  it('defers instead of marking processed when destination service is pending disconnect', async () => {
    mockGetServiceConnectionMeta.mockImplementation(async (_userID: string, serviceName: ServiceNames) => (
      serviceName === ServiceNames.SuuntoApp
        ? { connectionState: 'disconnect_pending' }
        : null
    ));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockTokenGet).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_not_connected',
    }));
    expect(mockSetActivitySyncRetryingMetadataIfQueueItemDeferred).toHaveBeenCalledWith(expect.objectContaining({
      queueItemRef: baseQueueItem.ref,
      deferredReason: 'service_disconnect_pending',
    }));
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(mockDeferQueueItemForPendingDisconnect).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      expect.objectContaining({
        deferredServiceName: `${ServiceNames.SuuntoApp}`,
      }),
      {
        userID: baseQueueItem.userID,
        serviceName: ServiceNames.SuuntoApp,
      },
    );
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('defers COROS when disconnect starts between connection metadata and active-account lookup', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI,
      destinationServiceName: ServiceNames.COROSAPI,
    };

    mockGetActiveCOROSTokenSnapshot.mockRejectedValueOnce(Object.assign(
      new Error('COROS disconnect is pending.'),
      {
        name: 'TokenUseSkippedForPendingDisconnectError',
        code: 'failed-precondition',
      },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockRecordActivitySyncOutboundFingerprint).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToCOROS).not.toHaveBeenCalled();
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'destination_not_connected',
    }));
  });

  it('defers when Wahoo detects a pending disconnect inside the provider adapter', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(Object.assign(
      new Error('Wahoo disconnect is pending.'),
      {
        name: 'TokenUseSkippedForPendingDisconnectError',
        serviceName: ServiceNames.WahooAPI,
      },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockDeferQueueItemForPendingDisconnectIfCurrentUserActive).toHaveBeenCalledWith(
      expect.objectContaining({
        queueItem,
        additionalData: expect.objectContaining({
          deferredServiceName: `${ServiceNames.WahooAPI}`,
        }),
        phase: 'activity_sync_pending_disconnect_transition',
      }),
    );
    const guardedDeferral = mockDeferQueueItemForPendingDisconnectIfCurrentUserActive.mock.calls[0][0];
    expect(guardedDeferral.isCurrent({ ...queueItem })).toBe(true);
    expect(guardedDeferral.isCurrent({ ...queueItem, processed: true })).toBe(false);
    expect(mockSetActivitySyncRetryingMetadataIfQueueItemDeferred).toHaveBeenCalledWith(expect.objectContaining({
      queueItemRef: queueItem.ref,
      deferredReason: 'service_disconnect_pending',
    }));
    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('does not overwrite successful metadata when a stale pending-disconnect worker cannot park its row', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(Object.assign(
      new Error('Wahoo disconnect is pending.'),
      {
        name: 'TokenUseSkippedForPendingDisconnectError',
        serviceName: ServiceNames.WahooAPI,
      },
    ));
    mockDeferQueueItemForPendingDisconnectIfCurrentUserActive.mockResolvedValueOnce(QueueResult.Processed);

    await expect(processActivitySyncQueueItem(queueItem)).resolves.toBe(QueueResult.Processed);

    expect(mockSetActivitySyncRetryingMetadata).not.toHaveBeenCalled();
    expect(mockSetActivitySyncRetryingMetadataIfQueueItemDeferred).not.toHaveBeenCalled();
  });

  it('persists an accepted Wahoo upload before deferring post-acceptance disconnect work', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(Object.assign(
      new Error('Wahoo disconnect is pending.'),
      {
        name: 'TokenUseSkippedForPendingDisconnectError',
        serviceName: ServiceNames.WahooAPI,
        providerOperationId: 'wahoo-accepted-upload',
      },
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockUpdateQueueItemIfUserActive).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'before_activity_sync_wahoo_upload_state_persist',
      updateData: expect.objectContaining({
        destinationUploadID: 'wahoo-accepted-upload',
      }),
    }));
    expect(mockDeferQueueItemForPendingDisconnectIfCurrentUserActive).toHaveBeenCalledWith(
      expect.objectContaining({
        queueItem: expect.objectContaining({
          destinationUploadID: 'wahoo-accepted-upload',
        }),
      }),
    );
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledTimes(1);
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });


  it('defers an enabled Wahoo route when its source service is pending disconnect', async () => {
    const route = ACTIVITY_SYNC_ROUTES[ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI];

    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockGetServiceConnectionMeta.mockImplementation(async (_userID: string, serviceName: ServiceNames) => (
      serviceName === route.sourceServiceName
        ? { connectionState: 'disconnect_pending' }
        : null
    ));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(queueItem.userID, route.sourceServiceName);
    expect(result).toBe(QueueResult.Deferred);
    expect(mockDeferQueueItemForPendingDisconnect).toHaveBeenCalledWith(
      queueItem,
      undefined,
      expect.objectContaining({
        deferredServiceName: `${route.sourceServiceName}`,
      }),
      {
        userID: queueItem.userID,
        serviceName: route.sourceServiceName,
      },
    );
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
  });

  it('defers route-disabled work when route was disabled by pending disconnect', async () => {
    const route = ACTIVITY_SYNC_ROUTES[baseQueueItem.routeId];
    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockGetServiceConnectionMeta.mockResolvedValue({ connectionState: 'disconnect_pending' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Deferred);
    expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(baseQueueItem.userID, route.sourceServiceName);
    expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(baseQueueItem.userID, route.destinationServiceName);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockDeferQueueItemForPendingDisconnect).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      expect.objectContaining({
        deferredServiceName: `${route.sourceServiceName}`,
      }),
      {
        userID: baseQueueItem.userID,
        serviceName: route.sourceServiceName,
      },
    );
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('parks route-disabled Wahoo work when reconnect-required caused the disable', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockGetServiceConnectionMeta.mockResolvedValue({ connectionState: 'reconnect_required' });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(queueItem.userID, ServiceNames.WahooAPI);
    expect(mockDeferQueueItemForReconnectRequiredIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
      queueItem,
      serviceName: ServiceNames.WahooAPI,
      phase: 'activity_sync_reconnect_required_transition',
    }));
    expect(result).toBe(QueueResult.Deferred);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToWahoo).not.toHaveBeenCalled();
  });

  it('parks a route-disabled delivery when its Wahoo source requires reconnecting', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.WahooAPI_to_SuuntoApp,
      sourceServiceName: ServiceNames.WahooAPI,
      destinationServiceName: ServiceNames.SuuntoApp,
    };

    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);
    mockGetServiceConnectionMeta.mockResolvedValue({ connectionState: 'reconnect_required' });

    const result = await processActivitySyncQueueItem(queueItem);

    expect(mockGetServiceConnectionMeta).toHaveBeenCalledWith(queueItem.userID, ServiceNames.WahooAPI);
    expect(mockDeferQueueItemForReconnectRequiredIfCurrentUserActive).toHaveBeenCalledWith(expect.objectContaining({
      queueItem,
      serviceName: ServiceNames.WahooAPI,
      phase: 'activity_sync_reconnect_required_transition',
    }));
    expect(result).toBe(QueueResult.Deferred);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockUpdateToProcessed).not.toHaveBeenCalled();
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
  });

  it('processes manual queue items when route is disabled at worker time', async () => {
    mockIsActivitySyncRouteEnabledForUser.mockResolvedValue(false);

    const manualQueueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      manual: true,
    };

    const result = await processActivitySyncQueueItem(manualQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncSkippedMetadata).not.toHaveBeenCalledWith(expect.objectContaining({
      skippedReason: 'route_disabled',
    }));
    expect(mockUploadActivityFileToSuunto).toHaveBeenCalledWith(
      'user-1',
      Buffer.from('FITDATA'),
      expect.objectContaining({ persistUploadStateBeforeBlob: expect.any(Function) }),
    );
    expect(mockSetActivitySyncSuccessMetadata).toHaveBeenCalled();
  });

  it('increments retry for transient upload failures', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue({ statusCode: 503, message: 'temporarily unavailable' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
  });

  it('increments retry for Suunto upload status internal errors instead of moving directly to DLQ', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue(Object.assign(
      new Error('Suunto processing failed: Internal error'),
      { code: 'internal' },
    ));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalledWith(expect.objectContaining({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
      destinationServiceName: ServiceNames.SuuntoApp,
    }));
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      baseQueueItem,
      expect.objectContaining({
        message: 'Suunto processing failed: Internal error',
      }),
      1,
      undefined,
    );
    expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('marks processed as skipped when destination upload detects account deletion during token refresh', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(Object.assign(new Error('deleted'), {
      name: 'TokenRefreshSkippedForDeletedUserError',
    }));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
      }),
    );
  });

  it('marks processed as skipped when destination upload detects deletion before remote Suunto calls', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValueOnce(Object.assign(new Error('deleted before upload'), {
      name: 'SuuntoActivityUploadSkippedForDeletedUserError',
      code: 'user_deleted_or_deleting',
    }));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      baseQueueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
      }),
    );
  });

  it('marks processed as skipped when Wahoo detects deletion during destination upload', async () => {
    const queueItem: ActivitySyncQueueItemInterface = {
      ...baseQueueItem,
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_WahooAPI,
      destinationServiceName: ServiceNames.WahooAPI,
    };

    mockUploadActivityFileToWahoo.mockRejectedValueOnce(Object.assign(new Error('deleted during Wahoo upload'), {
      name: 'WahooActivityUploadSkippedForDeletedUserError',
      code: 'user_deleted_or_deleting',
    }));

    const result = await processActivitySyncQueueItem(queueItem);

    expect(result).toBe(QueueResult.Processed);
    expect(mockUploadActivityFileToWahoo).toHaveBeenCalledWith('user-1', Buffer.from('FITDATA'), expect.objectContaining({
      filename: 'original.fit',
    }));
    expect(mockSetActivitySyncFailedMetadata).not.toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
    expect(mockMarkQueueItemSkipped).toHaveBeenCalledWith(
      queueItem,
      undefined,
      'user_deleted_or_deleting',
      expect.objectContaining({
        skippedContext: 'USER_DELETION_GUARD',
      }),
    );
  });

  it('increments retry for transient upload failures with numeric gRPC code', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue({ code: 14, message: 'service unavailable' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
  });

  it('increments retry for Firestore resource exhaustion reported as numeric gRPC code', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue({ code: 8, message: 'quota temporarily exhausted' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
  });

  it('increments retry for transient pre-check failures with numeric gRPC status', async () => {
    mockHasProAccess.mockRejectedValue({ status: 4, message: 'deadline exceeded' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalledWith(expect.objectContaining({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
    }));
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
  });

  it('increments retry for transient pre-check failures before upload', async () => {
    mockHasProAccess.mockRejectedValue({ statusCode: 503, message: 'auth store unavailable' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockSetActivitySyncRetryingMetadata).toHaveBeenCalledWith(expect.objectContaining({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
    }));
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalled();
  });

  it('increments retry for an HTTP 408 before upload starts', async () => {
    const timeoutError = Object.assign(new Error('token request timed out'), { statusCode: 408 });
    mockHasProAccess.mockRejectedValue(timeoutError);

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.RetryIncremented);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).toHaveBeenCalledWith(
      baseQueueItem,
      timeoutError,
      1,
      undefined,
    );
    expect(mockMoveToDeadLetterQueue).not.toHaveBeenCalled();
  });

  it('moves to DLQ for non-transient numeric gRPC codes', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue({ code: 9, message: 'failed precondition' });

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalled();
  });

  it('moves to DLQ for permanent pre-check failures before upload', async () => {
    mockHasProAccess.mockRejectedValue(new Error('permission graph exploded'));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalledWith(expect.objectContaining({
      routeId: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
    }));
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalled();
  });

  it('does not apply the legacy Suunto message retry outside the provider upload phase', async () => {
    mockHasProAccess.mockRejectedValue(new Error('Suunto processing failed: Internal error'));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockUploadActivityFileToSuunto).not.toHaveBeenCalled();
    expect(mockIncreaseRetryCountForQueueItem).not.toHaveBeenCalled();
  });

  it('moves to DLQ for permanent failures', async () => {
    mockUploadActivityFileToSuunto.mockRejectedValue(new Error('permanent failure'));

    const result = await processActivitySyncQueueItem(baseQueueItem);

    expect(result).toBe(QueueResult.MovedToDLQ);
    expect(mockSetActivitySyncFailedMetadata).toHaveBeenCalled();
    expect(mockMoveToDeadLetterQueue).toHaveBeenCalled();
  });
});
