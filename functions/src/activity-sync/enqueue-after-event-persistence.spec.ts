import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';

const {
  mockEnqueueActivitySyncJobsForImportedEvent,
  mockShouldSkipQueueWorkForDeletedUser,
  mockLoggerError,
  mockLoggerInfo,
  mockIsActivitySyncOutboundEcho,
} = vi.hoisted(() => ({
  mockEnqueueActivitySyncJobsForImportedEvent: vi.fn(),
  mockShouldSkipQueueWorkForDeletedUser: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockIsActivitySyncOutboundEcho: vi.fn(),
}));

vi.mock('./enqueue-imported-event', () => ({
  enqueueActivitySyncJobsForImportedEvent: mockEnqueueActivitySyncJobsForImportedEvent,
}));

vi.mock('../queue/user-deletion-skip', () => ({
  shouldSkipQueueWorkForDeletedUser: mockShouldSkipQueueWorkForDeletedUser,
}));

vi.mock('./outbound-fingerprint', () => ({
  isActivitySyncOutboundEcho: mockIsActivitySyncOutboundEcho,
}));

vi.mock('firebase-functions/logger', () => ({
  error: mockLoggerError,
  info: mockLoggerInfo,
}));

import { enqueueActivitySyncAfterEventPersistence } from './enqueue-after-event-persistence';

describe('enqueueActivitySyncAfterEventPersistence', () => {
  const params = {
    userID: 'user-1',
    eventID: 'event-1',
    sourceServiceName: ServiceNames.WahooAPI,
    sourceActivityID: 'workout-1',
    setEventResult: {
      eventID: 'stored-event-1',
      savedOriginalFiles: [{
        path: 'users/user-1/events/stored-event-1/original.fit',
        startDate: new Date('2026-07-21T10:00:00.000Z'),
      }],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(false);
    mockIsActivitySyncOutboundEcho.mockResolvedValue(false);
    mockEnqueueActivitySyncJobsForImportedEvent.mockResolvedValue({ queued: 1, skippedByReason: {} });
  });

  const providers = [ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI];

  it.each(providers)('imports %s history without automatic delivery, including repeated processing', async sourceServiceName => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(enqueueActivitySyncAfterEventPersistence({
        ...params, sourceServiceName, fromHistory: true, sourceFileData: Buffer.from('history-fit'),
      })).resolves.toBe(false);
    }

    expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
    expect(mockIsActivitySyncOutboundEcho).not.toHaveBeenCalled();
  });

  it.each(providers.flatMap(sourceServiceName => [undefined, false].map(fromHistory => ({ sourceServiceName, fromHistory }))))(
    'still automatically sends delayed ordinary $sourceServiceName imports (fromHistory=$fromHistory)', async ({ sourceServiceName, fromHistory }) => {
      await expect(enqueueActivitySyncAfterEventPersistence({ ...params, sourceServiceName, fromHistory })).resolves.toBe(false);
      expect(mockEnqueueActivitySyncJobsForImportedEvent).toHaveBeenCalledExactlyOnceWith({
        userID: params.userID, eventID: params.setEventResult.eventID, sourceServiceName,
        sourceActivityID: params.sourceActivityID, originalFiles: params.setEventResult.savedOriginalFiles,
      });
    },
  );

  it('suppresses an imported provider echo before it can fan out again', async () => {
    const sourceFileData = Buffer.from('provider-echo');
    mockIsActivitySyncOutboundEcho.mockResolvedValueOnce(true);

    await expect(enqueueActivitySyncAfterEventPersistence({
      ...params,
      sourceServiceName: ServiceNames.COROSAPI,
      sourceFileData,
    })).resolves.toBe(false);

    expect(mockIsActivitySyncOutboundEcho).toHaveBeenCalledWith({
      userID: 'user-1',
      sourceServiceName: ServiceNames.COROSAPI,
      fileBuffer: sourceFileData,
    });
    expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.stringContaining('Suppressed a provider echo'),
      expect.objectContaining({ sourceServiceName: ServiceNames.COROSAPI }),
    );
  });

  it('uses the persisted event and retained original files for activity-sync delivery', async () => {
    await expect(enqueueActivitySyncAfterEventPersistence(params)).resolves.toBe(false);

    expect(mockShouldSkipQueueWorkForDeletedUser).toHaveBeenCalledWith(
      'user-1',
      ServiceNames.WahooAPI,
      'event-1',
      'before_activity_sync_enqueue',
    );
    expect(mockEnqueueActivitySyncJobsForImportedEvent).toHaveBeenCalledWith({
      userID: 'user-1',
      eventID: 'stored-event-1',
      sourceServiceName: ServiceNames.WahooAPI,
      sourceActivityID: 'workout-1',
      originalFiles: params.setEventResult.savedOriginalFiles,
    });
  });

  it.each([undefined, true])('preserves account deletion handling for history=%s', async fromHistory => {
    mockShouldSkipQueueWorkForDeletedUser.mockResolvedValue(true);

    await expect(enqueueActivitySyncAfterEventPersistence({ ...params, fromHistory })).resolves.toBe(true);
    expect(mockEnqueueActivitySyncJobsForImportedEvent).not.toHaveBeenCalled();
  });

  it('keeps a successfully imported activity when the follow-up queue write fails', async () => {
    const error = new Error('queue unavailable');
    mockEnqueueActivitySyncJobsForImportedEvent.mockRejectedValue(error);

    await expect(enqueueActivitySyncAfterEventPersistence(params)).resolves.toBe(false);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.stringContaining('Import remains successful.'),
      error,
    );
  });
});
