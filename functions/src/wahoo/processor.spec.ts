import { ActivityIdentityConflictError, POSSIBLE_DUPLICATE_SUMMARY } from '../shared/activity-identity-conflict';
import { syntheticProviderFit } from '../../test-utils/provider-summary-recording';
import { ProviderImportDuplicateError, ProviderImportInProgressError } from '../shared/provider-import-duplicate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { ACTIVITY_SYNC_ROUTES, ACTIVITY_SYNC_ROUTE_IDS } from '../../../shared/activity-sync-routes';

const mocks = vi.hoisted(() => {
  return {
    parseFIT: vi.fn(),
    downloadFIT: vi.fn(),
    assertAllowedFileUrl: vi.fn(),
    getTokenData: vi.fn(),
    requestWahooAPI: vi.fn(),
    assertRecoveryCurrent: vi.fn(),
    upsertQueueItem: vi.fn(),
    deletionSkip: vi.fn(),
    disconnectPending: vi.fn(),
    resolveEventID: vi.fn(),
    setEvent: vi.fn(),
    hasProAccess: vi.fn(),
    markSkipped: vi.fn().mockResolvedValue('skipped'),
    deferPending: vi.fn().mockResolvedValue('deferred'),
    deferPendingGuarded: vi.fn().mockResolvedValue('deferred'),
    deferReconnectGuarded: vi.fn().mockResolvedValue('deferred'),
    getActiveWahooTokenSnapshot: vi.fn(),
    captureWahooActiveAccountGuard: vi.fn(),
    assertWahooActiveAccountGuardCurrent: vi.fn(),
    assertWahooActiveAccountGuardCurrentInTransaction: vi.fn(),
    retry: vi.fn().mockResolvedValue('retry'),
    processed: vi.fn().mockResolvedValue('processed'),
    claimRevision: vi.fn().mockResolvedValue('claimed'),
    claimedRevisionCurrent: vi.fn().mockResolvedValue(true),
    completeRevision: vi.fn().mockResolvedValue('processed'),
    failRevision: vi.fn().mockResolvedValue('retry'),
    enqueueActivitySyncAfterEventPersistence: vi.fn(),
    isActivitySyncOutboundEcho: vi.fn(),
    retainWahooTrainingCompletion: vi.fn(),
    fitActivityReferencesFromEvent: vi.fn(),
    firestore: { kind: 'firestore' },
  };
});

vi.mock('firebase-admin', () => ({ firestore: () => mocks.firestore }));

vi.mock('@sports-alliance/sports-lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sports-alliance/sports-lib')>();
  return {
    ...actual,
    EventImporterFIT: { getFromArrayBuffer: mocks.parseFIT },
  };
});

vi.mock('./file-download', () => ({ downloadWahooFITFile: mocks.downloadFIT }));

vi.mock('../queue/user-deletion-skip', () => ({ shouldSkipQueueWorkForDeletedUser: mocks.deletionSkip }));

vi.mock('../service-disconnect-pending', () => ({ isServiceDisconnectPendingForUser: mocks.disconnectPending }));

vi.mock('../queue/provider-event-id', () => ({ resolveProviderImportEventID: mocks.resolveEventID }));

vi.mock('../utils', () => ({
  hasProAccess: mocks.hasProAccess,
  setEvent: mocks.setEvent,
}));

vi.mock('../activity-sync/enqueue-after-event-persistence', () => ({
  enqueueActivitySyncAfterEventPersistence: mocks.enqueueActivitySyncAfterEventPersistence,
}));

vi.mock('../activity-sync/outbound-fingerprint', () => ({
  isActivitySyncOutboundEcho: mocks.isActivitySyncOutboundEcho,
}));

vi.mock('../suunto/guide-completion', () => ({
  fitActivityReferencesFromEvent: mocks.fitActivityReferencesFromEvent,
}));

vi.mock('./training-completion', () => ({
  retainWahooTrainingCompletion: mocks.retainWahooTrainingCompletion,
}));

vi.mock('../queue-utils', () => ({
  markQueueItemSkipped: mocks.markSkipped,
  deferQueueItemForPendingDisconnect: mocks.deferPending,
  deferQueueItemForPendingDisconnectIfCurrentUserActive: mocks.deferPendingGuarded,
  deferQueueItemForReconnectRequiredIfCurrentUserActive: mocks.deferReconnectGuarded,
  QueueResult: { Processed: 'processed' },
}));

vi.mock('./account', () => ({
  getActiveWahooTokenSnapshot: mocks.getActiveWahooTokenSnapshot,
  captureWahooActiveAccountGuard: mocks.captureWahooActiveAccountGuard,
  assertWahooActiveAccountGuardCurrent: mocks.assertWahooActiveAccountGuardCurrent,
  assertWahooActiveAccountGuardCurrentInTransaction: mocks.assertWahooActiveAccountGuardCurrentInTransaction,
}));

vi.mock('./refresh-recovery', () => ({
  isWahooReconnectRequiredError: (error: unknown) => (
    (error as { name?: unknown } | null)?.name === 'WahooReconnectRequiredError'
  ),
}));

vi.mock('./queue-store', () => ({
  claimWahooWorkoutQueueRevision: mocks.claimRevision,
  completeWahooWorkoutQueueRevision: mocks.completeRevision,
  failWahooWorkoutQueueRevision: mocks.failRevision,
  isClaimedWahooWorkoutQueueRevisionCurrent: mocks.claimedRevisionCurrent,
}));

import { processWahooWorkoutQueueItem as processWorkout } from './processor';

const processWahooWorkoutQueueItem = (item: Parameters<typeof processWorkout>[0]) => processWorkout(item, {
  getToken: mocks.getTokenData,
  requestAPI: mocks.requestWahooAPI,
  assertAllowedFileUrl: mocks.assertAllowedFileUrl,
  assertClaimedDownloadCurrent: mocks.assertRecoveryCurrent,
  upsert: mocks.upsertQueueItem,
});

const queueItem = {
  id: 'queue-1',
  firebaseUserID: 'firebase-1',
  wahooUserID: 'wahoo-1',
  workoutID: 'workout-1',
  workoutSummaryID: 'summary-1',
  summaryUpdatedAt: '2026-07-18T10:00:00.000Z',
  FITFileURI: 'https://cdn.wahooligan.com/one.fit',
  starts: '2026-07-18T09:00:00.000Z',
  manual: false,
  edited: true,
  fitnessAppID: 5,
  dateCreated: Date.now(),
  processed: false,
  retryCount: 0,
  dispatchedToCloudTask: null,
} as any;

describe('processWahooWorkoutQueueItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deletionSkip.mockResolvedValue(false);
    mocks.disconnectPending.mockResolvedValue(false);
    mocks.getActiveWahooTokenSnapshot.mockResolvedValue({
      exists: true,
      id: 'wahoo-1',
      data: () => ({ serviceName: ServiceNames.WahooAPI, wahooUserID: 'wahoo-1' }),
    });
    mocks.captureWahooActiveAccountGuard.mockResolvedValue({
      providerUserId: 'wahoo-1',
      connectionStateGeneration: 'connection-1',
      credential: null,
    });
    mocks.assertWahooActiveAccountGuardCurrent.mockResolvedValue(undefined);
    mocks.assertWahooActiveAccountGuardCurrentInTransaction.mockResolvedValue(undefined);
    mocks.downloadFIT.mockResolvedValue(Buffer.from('valid-fit'));
    mocks.getTokenData.mockResolvedValue({ wahooUserID: 'wahoo-1', accessToken: 'test-token' });
    mocks.requestWahooAPI.mockResolvedValue({ data: {
      id: queueItem.workoutID, starts: queueItem.starts,
      workout_summary: { id: queueItem.workoutSummaryID, updated_at: queueItem.summaryUpdatedAt,
        file: { url: 'https://cdn.wahooligan.com/recovered.fit' } },
    } });
    mocks.upsertQueueItem.mockResolvedValue({ queued: false });
    mocks.assertRecoveryCurrent.mockResolvedValue(undefined);
    mocks.assertAllowedFileUrl.mockReturnValue(new URL('https://cdn.wahooligan.com/recovered.fit'));
    mocks.parseFIT.mockResolvedValue({ startDate: new Date('2026-07-18T09:00:00.000Z'), name: '' });
    mocks.resolveEventID.mockResolvedValue('event-1');
    mocks.setEvent.mockResolvedValue({
      eventID: 'event-1',
      savedOriginalFiles: [{
        path: 'users/firebase-1/events/event-1/original.fit',
        startDate: new Date('2026-07-18T09:00:00.000Z'),
      }],
    });
    mocks.enqueueActivitySyncAfterEventPersistence.mockResolvedValue(false);
    mocks.isActivitySyncOutboundEcho.mockResolvedValue(false);
    mocks.fitActivityReferencesFromEvent.mockReturnValue([{ id: 'activity-1', startTimeMs: Date.parse('2026-07-18T09:00:00.000Z') }]);
    mocks.retainWahooTrainingCompletion.mockResolvedValue({ retained: true, linkedWorkoutIds: ['planned-workout'] });
    mocks.hasProAccess.mockResolvedValue(true);
    mocks.claimRevision.mockImplementation(async item => ({ status: 'claimed', retryCount: item.retryCount, lastError: item.errors?.slice(-1)[0] }));
    mocks.claimedRevisionCurrent.mockResolvedValue(true);
    mocks.completeRevision.mockResolvedValue('processed');
    mocks.failRevision.mockResolvedValue('retry');
  });

  const rejectedDownload = () => Object.assign(new Error('FIT download denied'), { statusCode: 403 });

  it('recovers a changed URL once and imports through the existing workout identity', async () => {
    const item = { ...queueItem, fromHistory: true, connectionHistoryRunId: 'run', queueRevision: 'revision' };
    const recoveredUrl = 'https://cdn.wahooligan.com/recovered.fit';
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());

    await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');

    expect(mocks.getTokenData).toHaveBeenCalledExactlyOnceWith(expect.anything(), ServiceNames.WahooAPI, false, { opaqueTelemetry: true });
    expect(mocks.requestWahooAPI).toHaveBeenCalledExactlyOnceWith('test-token', '/v1/workouts/workout-1');
    expect(mocks.assertAllowedFileUrl).toHaveBeenCalledExactlyOnceWith(recoveredUrl);
    expect(mocks.upsertQueueItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      workoutID: item.workoutID, workoutSummaryID: item.workoutSummaryID, FITFileURI: recoveredUrl,
      fromHistory: true, connectionHistoryRunId: 'run', queueRevision: 'revision',
    }), 'deferred', expect.any(Function), 'revision');
    const verify = mocks.upsertQueueItem.mock.calls[0][2];
    await verify({});
    expect(mocks.assertRecoveryCurrent).toHaveBeenCalledWith({}, item, expect.any(String));
    expect(mocks.assertWahooActiveAccountGuardCurrentInTransaction).toHaveBeenCalled();
    expect(mocks.downloadFIT.mock.calls).toEqual([[item.FITFileURI], [recoveredUrl]]);
    expect(mocks.resolveEventID).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerEventID: item.workoutID }));
    expect(mocks.setEvent).toHaveBeenCalledTimes(1);
    expect(mocks.completeRevision).toHaveBeenCalledWith({ ...item, FITFileURI: recoveredUrl }, expect.any(String), {}, true);
  });

  it('keeps a recovered URL available for the next retry if the new download also fails', async () => {
    mocks.downloadFIT.mockRejectedValue(rejectedDownload());

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.requestWahooAPI).toHaveBeenCalledTimes(1);
    expect(mocks.upsertQueueItem).toHaveBeenCalledTimes(1);
    expect(mocks.downloadFIT).toHaveBeenCalledTimes(2);
    expect(mocks.failRevision).toHaveBeenCalledWith(expect.objectContaining({
      FITFileURI: 'https://cdn.wahooligan.com/recovered.fit',
    }), expect.any(String), expect.any(Error));
    expect(mocks.setEvent).not.toHaveBeenCalled();
    mocks.downloadFIT.mockResolvedValue(Buffer.from('valid-fit'));
  });

  it.each([
    { fitnessAppID: 3373, summaryID: queueItem.workoutSummaryID, file: { url: 'https://cdn.wahooligan.com/recovered.fit' } },
    { fitnessAppID: '3373', summaryID: 'new-summary', file: null },
  ])('skips a previously native workout whose current summary is attributed to a third-party app', async ({ fitnessAppID, summaryID, file }) => {
    const item = { ...queueItem, fitnessAppID: 31, fromHistory: true, connectionHistoryRunId: 'run', queueRevision: 'revision' };
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data: {
      id: item.workoutID, starts: item.starts,
      workout_summary: { id: summaryID, updated_at: item.summaryUpdatedAt, fitness_app_id: fitnessAppID, file },
    } });

    await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');

    expect(mocks.completeRevision).toHaveBeenCalledExactlyOnceWith(item, expect.any(String), {
      resultStatus: 'skipped', skippedReason: 'wahoo_third_party_recording',
    }, false, expect.any(Function));
    await mocks.completeRevision.mock.calls[0][4]({});
    expect(mocks.assertRecoveryCurrent).toHaveBeenCalledWith({}, item, expect.any(String));
    expect(mocks.assertWahooActiveAccountGuardCurrentInTransaction).toHaveBeenCalled();
    expect(mocks.downloadFIT).toHaveBeenCalledExactlyOnceWith(item.FITFileURI);
    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.parseFIT).not.toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.failRevision).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'different-workout', workout_summary: { id: queueItem.workoutSummaryID, updated_at: queueItem.summaryUpdatedAt, fitness_app_id: 3373 } },
    { id: queueItem.workoutID, workout_summary: { id: queueItem.workoutSummaryID, updated_at: '2020-01-01T00:00:00Z', fitness_app_id: 3373 } },
    { id: queueItem.workoutID, workout_summary: { fitness_app_id: 3373 } },
    { id: queueItem.workoutID, workout_summary: { id: queueItem.workoutSummaryID, updated_at: queueItem.summaryUpdatedAt, fitness_app_id: [3373] } },
  ])('does not skip when a third-party classification is stale, incomplete or belongs to a different workout', async data => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.completeRevision).not.toHaveBeenCalled();
    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.downloadFIT).toHaveBeenCalledExactlyOnceWith(queueItem.FITFileURI);
  });

  it('retries the first explicitly absent summary through the normal retry path', async () => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data: { id: queueItem.workoutID, workout_summary: null } });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.failRevision).toHaveBeenCalledExactlyOnceWith(queueItem, expect.any(String),
      new Error('Wahoo workout summary is temporarily unavailable.'), undefined, 'record_confirmation');
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it('skips an exact workout with an explicitly absent summary on two consecutive attempts', async () => {
    const item = { ...queueItem, retryCount: 1, errors: [{ atRetryCount: 1, date: Date.now() - 900_000,
      error: 'Wahoo workout summary is temporarily unavailable.' }] };

    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data: { id: queueItem.workoutID, workout_summary: null } });

    await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');

    expect(mocks.completeRevision).toHaveBeenCalledExactlyOnceWith(item, expect.any(String), {
      resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable',
    }, false, expect.any(Function));
    await mocks.completeRevision.mock.calls[0][4]({});
    expect(mocks.assertRecoveryCurrent).toHaveBeenCalledWith({}, item, expect.any(String));
    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
  });

  it('preserves the final retry for an eligible missing-summary confirmation after early redispatch', async () => {
    const firstObservedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(firstObservedAt);
    const initial = { ...queueItem, retryCount: 18, totalRetryCount: 18 };
    const absentSummary = { data: { id: queueItem.workoutID, workout_summary: null } };

    try {
      mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
      mocks.requestWahooAPI.mockResolvedValueOnce(absentSummary);
      await expect(processWahooWorkoutQueueItem(initial)).resolves.toBe('retry');
      expect(mocks.failRevision).toHaveBeenLastCalledWith(initial, expect.any(String),
        new Error('Wahoo workout summary is temporarily unavailable.'), undefined, 'record_confirmation');

      const item = { ...initial, retryCount: 19, totalRetryCount: 19, errors: [{ atRetryCount: 19, date: firstObservedAt,
        error: 'Wahoo workout summary is temporarily unavailable.' }] };

      clock.mockReturnValue(firstObservedAt + 1_000);
      mocks.failRevision.mockResolvedValueOnce('deferred');
      await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('deferred');
      expect(mocks.failRevision).toHaveBeenLastCalledWith(item, expect.any(String),
        new Error('Wahoo workout summary is temporarily unavailable.'), undefined, 'defer_confirmation');
      expect(mocks.completeRevision).not.toHaveBeenCalled();
      expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
      expect(mocks.requestWahooAPI).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(firstObservedAt + 900_000);
      mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
      mocks.requestWahooAPI.mockResolvedValueOnce(absentSummary);
      await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');
      expect(mocks.failRevision).toHaveBeenCalledTimes(2);
      expect(mocks.completeRevision).toHaveBeenCalledExactlyOnceWith(item, expect.any(String), {
        resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable',
      }, false, expect.any(Function));
    } finally {
      clock.mockRestore();
    }
  });

  it('can confirm a first missing summary observed on the final retry after other provider errors', async () => {
    const firstObservedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(firstObservedAt);
    const previousError = { atRetryCount: 19, date: firstObservedAt - 900_000, error: 'Wahoo activity processing failed: Error (HTTP 403)' };
    const initial = { ...queueItem, retryCount: 19, totalRetryCount: 19, errors: [previousError] };
    const absentSummary = { data: { id: queueItem.workoutID, workout_summary: null } };

    try {
      mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
      mocks.requestWahooAPI.mockResolvedValueOnce(absentSummary);
      mocks.failRevision.mockResolvedValueOnce('deferred');
      await expect(processWahooWorkoutQueueItem(initial)).resolves.toBe('deferred');
      expect(mocks.failRevision).toHaveBeenLastCalledWith(initial, expect.any(String),
        new Error('Wahoo workout summary is temporarily unavailable.'), undefined, 'record_confirmation');

      const item = { ...initial, totalRetryCount: 20, errors: [previousError, { atRetryCount: 20, date: firstObservedAt,
        error: 'Wahoo workout summary is temporarily unavailable.' }] };

      clock.mockReturnValue(firstObservedAt + 900_000);
      mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
      mocks.requestWahooAPI.mockResolvedValueOnce(absentSummary);
      await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');
      expect(mocks.failRevision).toHaveBeenCalledTimes(1);
      expect(mocks.completeRevision).toHaveBeenCalledExactlyOnceWith(item, expect.any(String), {
        resultStatus: 'skipped', skippedReason: 'wahoo_recording_unavailable',
      }, false, expect.any(Function));
    } finally {
      clock.mockRestore();
    }
  });

  it('uses the observation from the claimed live row rather than a stale delivery snapshot', async () => {
    const lastError = { atRetryCount: 20, date: Date.now() - 1_000, error: 'Wahoo workout summary is temporarily unavailable.' };
    const stale = { ...queueItem, retryCount: 19, errors: [{ atRetryCount: 19, date: Date.now() - 900_000, error: 'HTTP 403' }] };

    mocks.claimRevision.mockResolvedValueOnce({ status: 'claimed', retryCount: 19, lastError });
    mocks.failRevision.mockResolvedValueOnce('deferred');

    await expect(processWahooWorkoutQueueItem(stale)).resolves.toBe('deferred');

    expect(mocks.failRevision).toHaveBeenCalledWith(stale, expect.any(String),
      new Error(lastError.error), undefined, 'defer_confirmation');
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.requestWahooAPI).not.toHaveBeenCalled();
  });

  it.each([{ id: 'different', workout_summary: null }, { id: queueItem.workoutID },
    { id: queueItem.workoutID, workout_summary: {} }, { id: queueItem.workoutID, starts: queueItem.starts,
      workout_summary: { id: queueItem.workoutSummaryID, updated_at: queueItem.summaryUpdatedAt, file: { url: queueItem.FITFileURI } } },
  ])('retries an inconclusive metadata response without changing the saved URL or skipping', async data => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 500])('retries when the metadata API itself returns %s', async statusCode => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockRejectedValueOnce(Object.assign(new Error('Metadata request failed'), { statusCode }));

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it('uses the pinned account and does not request metadata if token ownership changed', async () => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.getTokenData.mockResolvedValueOnce({ wahooUserID: 'other-account', accessToken: 'test-token' });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.requestWahooAPI).not.toHaveBeenCalled();
    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it('retries if recovery discovers an untrusted replacement URL', async () => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.assertAllowedFileUrl.mockImplementationOnce(() => { throw new Error('Unsafe Wahoo file URL'); });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.upsertQueueItem).not.toHaveBeenCalled();
    expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
  });

  it('retries without downloading a replacement when the claim changes during recovery', async () => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.upsertQueueItem.mockImplementationOnce(async (_input, _mode, assertCurrent) => {
      await assertCurrent({});
    });
    mocks.assertRecoveryCurrent.mockRejectedValueOnce(new Error('Wahoo workout download changed during recovery.'));

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
    expect(mocks.setEvent).not.toHaveBeenCalled();
  });

  it('lets the existing queue revision path process a newer summary instead of importing it as the old revision', async () => {
    mocks.downloadFIT.mockRejectedValueOnce(rejectedDownload());
    mocks.requestWahooAPI.mockResolvedValueOnce({ data: { id: queueItem.workoutID, starts: queueItem.starts,
      workout_summary: { id: queueItem.workoutSummaryID, updated_at: '2026-07-18T11:00:00.000Z',
        file: { url: 'https://cdn.wahooligan.com/recovered.fit' } } } });
    mocks.upsertQueueItem.mockResolvedValueOnce({ queued: true });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.upsertQueueItem).toHaveBeenCalledWith(expect.objectContaining({ summaryUpdatedAt: '2026-07-18T11:00:00.000Z' }), 'deferred', expect.any(Function), undefined);
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String));
    expect(mocks.downloadFIT).toHaveBeenCalledTimes(1);
    expect(mocks.setEvent).not.toHaveBeenCalled();
  });

  it('does not request new metadata on a successful download or ordinary CDN error', async () => {
    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    mocks.downloadFIT.mockRejectedValueOnce(Object.assign(new Error('CDN unavailable'), { statusCode: 500 }));
    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');

    expect(mocks.getTokenData).not.toHaveBeenCalled();
    expect(mocks.requestWahooAPI).not.toHaveBeenCalled();
  });

  it('completes a verified duplicate through the claimed revision without import or fan-out', async () => {
    mocks.setEvent.mockRejectedValueOnce(new ProviderImportDuplicateError('saved-event'));
    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped', skippedReason: 'cross_provider_duplicate', duplicateEventID: 'saved-event',
    }, false, expect.any(Function));
    expect(mocks.retainWahooTrainingCompletion).not.toHaveBeenCalled();
    expect(mocks.enqueueActivitySyncAfterEventPersistence).not.toHaveBeenCalled();
    expect(mocks.failRevision).not.toHaveBeenCalled();
  });

  it('releases the claimed revision through retry when duplicate settlement fails', async () => {
    const contention = new ProviderImportInProgressError();
    mocks.setEvent.mockRejectedValueOnce(new ProviderImportDuplicateError('saved-event'));
    mocks.completeRevision.mockRejectedValueOnce(contention);
    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');
    expect(mocks.failRevision).toHaveBeenCalledExactlyOnceWith(queueItem, expect.any(String), contention);
    expect(mocks.retainWahooTrainingCompletion).not.toHaveBeenCalled();
  });

  it('retains an exact Wahoo Training completion before activity fan-out', async () => {
    const trainingQueueItem = {
      ...queueItem,
      workoutToken: 'qs-workout-abcdefghijklmnopqrstuvwxyzABCDEFGH123456789',
      planID: '77123',
    };

    await expect(processWahooWorkoutQueueItem(trainingQueueItem)).resolves.toBe('processed');

    expect(mocks.retainWahooTrainingCompletion).toHaveBeenCalledWith(
      mocks.firestore,
      'firebase-1',
      'event-1',
      expect.objectContaining({ providerUserId: 'wahoo-1' }),
      'workout-1',
      '77123',
      'qs-workout-abcdefghijklmnopqrstuvwxyzABCDEFGH123456789',
      'summary-1',
      [{ id: 'activity-1', startTimeMs: Date.parse('2026-07-18T09:00:00.000Z') }],
      undefined,
      Buffer.from('valid-fit'),
    );
    expect(mocks.retainWahooTrainingCompletion.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.enqueueActivitySyncAfterEventPersistence.mock.invocationCallOrder[0]);
  });

  it.each([undefined, true])('persists and completes the workout while passing history=%s to automatic delivery', async fromHistory => {
    const item = { ...queueItem, fromHistory, retryCount: fromHistory ? 3 : 0 };
    await expect(processWahooWorkoutQueueItem(item)).resolves.toBe('processed');
    expect(mocks.retainWahooTrainingCompletion).toHaveBeenCalledWith(
      mocks.firestore, 'firebase-1', 'event-1', expect.any(Object), 'workout-1', undefined, undefined,
      'summary-1', expect.any(Array), undefined, Buffer.from('valid-fit'),
    );

    expect(mocks.deletionSkip).toHaveBeenNthCalledWith(1, 'firebase-1', ServiceNames.WahooAPI, 'queue-1', 'before_token_refresh');
    expect(mocks.deletionSkip).toHaveBeenNthCalledWith(2, 'firebase-1', ServiceNames.WahooAPI, 'queue-1', 'before_event_write');
    expect(mocks.resolveEventID).toHaveBeenCalledWith(expect.objectContaining({
      userID: 'firebase-1',
      startDate: new Date('2026-07-18T09:00:00.000Z'),
      serviceName: ServiceNames.WahooAPI,
      providerEventID: 'workout-1',
      providerEventIDField: 'serviceWorkoutID',
      providerEventSecondaryID: 'wahoo-1',
      providerEventSecondaryIDField: 'serviceUserID',
      preferProviderIdentityEventID: true,
      assertWriteAuthorizationInTransaction: expect.any(Function),
    }));
    expect(mocks.getActiveWahooTokenSnapshot).toHaveBeenCalledWith('firebase-1', 'wahoo-1');
    expect(mocks.setEvent).toHaveBeenCalledWith(
      'firebase-1',
      'event-1',
      expect.objectContaining({ name: '2026-07-18T09:00:00.000Z' }),
      expect.objectContaining({
        serviceName: ServiceNames.WahooAPI,
        serviceWorkoutID: 'workout-1',
        serviceWorkoutSummaryID: 'summary-1',
        serviceUserID: 'wahoo-1',
      }),
      expect.objectContaining({ extension: 'fit' }),
      undefined,
      undefined,
      undefined,
      expect.objectContaining({
        stageOriginalFilesUntilEventWrite: true,
        assertWriteAuthorizationInTransaction: expect.any(Function),
      }),
    );
    expect(mocks.claimedRevisionCurrent).toHaveBeenCalledWith(item, expect.any(String));
    expect(mocks.enqueueActivitySyncAfterEventPersistence).toHaveBeenCalledWith({
      userID: 'firebase-1',
      eventID: 'event-1',
      sourceServiceName: ACTIVITY_SYNC_ROUTES[ACTIVITY_SYNC_ROUTE_IDS.WahooAPI_to_SuuntoApp].sourceServiceName,
      sourceActivityID: 'workout-1',
      fromHistory: fromHistory === true,
      setEventResult: expect.objectContaining({
        eventID: 'event-1',
        savedOriginalFiles: [expect.objectContaining({
          path: 'users/firebase-1/events/event-1/original.fit',
        })],
      }),
      sourceFileData: Buffer.from('valid-fit'),
    });
    expect(mocks.completeRevision).toHaveBeenCalledWith(item, expect.any(String), {}, true);
  });

  it('skips an inbound row that belongs to a different retained Wahoo account', async () => {
    mocks.getActiveWahooTokenSnapshot.mockRejectedValueOnce(
      Object.assign(new Error('The selected Wahoo account changed.'), { code: 'unauthenticated' }),
    );

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'provider_not_connected',
    });
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
  });

  it('parks a claimed inbound row when Wahoo becomes reconnect-required', async () => {
    mocks.getActiveWahooTokenSnapshot.mockRejectedValueOnce(
      Object.assign(new Error('Reconnect Wahoo to resume sync.'), { name: 'WahooReconnectRequiredError' }),
    );

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('deferred');

    expect(mocks.deferReconnectGuarded).toHaveBeenCalledWith(expect.objectContaining({
      queueItem,
      userID: 'firebase-1',
      serviceName: ServiceNames.WahooAPI,
      phase: 'wahoo_workout_reconnect_required_transition',
      isCurrent: expect.any(Function),
    }));
    expect(mocks.failRevision).not.toHaveBeenCalled();
  });

  it('does not queue activity delivery when deletion starts after the activity was stored', async () => {
    mocks.enqueueActivitySyncAfterEventPersistence.mockResolvedValue(true);

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'user_deleted_or_deleting',
    });
  });

  it('acknowledges a provider-returned outbound echo without storing another event', async () => {
    mocks.isActivitySyncOutboundEcho.mockResolvedValueOnce(true);

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.isActivitySyncOutboundEcho).toHaveBeenCalledWith({
      userID: 'firebase-1',
      sourceServiceName: ServiceNames.WahooAPI,
      fileBuffer: Buffer.from('valid-fit'),
    });
    expect(mocks.resolveEventID).not.toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.enqueueActivitySyncAfterEventPersistence).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'outbound_provider_echo',
    });
  });

  it('does not write if deletion starts after the FIT file was parsed', async () => {
    mocks.deletionSkip.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'user_deleted_or_deleting',
    });
  });

  it('does not start event persistence after its processing lease is lost', async () => {
    mocks.claimedRevisionCurrent.mockResolvedValue(false);

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.resolveEventID).not.toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String));
  });

  it('does not reserve an event ID after the active Wahoo account changes', async () => {
    mocks.assertWahooActiveAccountGuardCurrent.mockRejectedValueOnce(
      Object.assign(new Error('account changed'), { code: 'unauthenticated' }),
    );

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.resolveEventID).not.toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'provider_not_connected',
    });
  });

  it('does not persist an inbound activity when the account changes after event-ID reservation', async () => {
    mocks.assertWahooActiveAccountGuardCurrent
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('account changed'), { code: 'unauthenticated' }));

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.resolveEventID).toHaveBeenCalled();
    expect(mocks.setEvent).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'provider_not_connected',
    });
  });

  it('rechecks the Wahoo account inside both event reservation and persistence transactions', async () => {
    const reservationTransaction = { id: 'reservation-transaction' };
    const eventTransaction = { id: 'event-transaction' };
    mocks.resolveEventID.mockImplementationOnce(async (input) => {
      await input.assertWriteAuthorizationInTransaction({}, reservationTransaction);

      return 'event-1';
    });
    mocks.setEvent.mockImplementationOnce(async (...args) => {
      const options = args[8];
      await options.assertWriteAuthorizationInTransaction({}, eventTransaction);

      return {
        eventID: 'event-1',
        savedOriginalFiles: [],
      };
    });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');

    expect(mocks.assertWahooActiveAccountGuardCurrentInTransaction).toHaveBeenNthCalledWith(
      1,
      reservationTransaction,
      'firebase-1',
      expect.objectContaining({ providerUserId: 'wahoo-1' }),
    );
    expect(mocks.assertWahooActiveAccountGuardCurrentInTransaction).toHaveBeenNthCalledWith(
      2,
      eventTransaction,
      'firebase-1',
      expect.objectContaining({ providerUserId: 'wahoo-1' }),
    );
  });

  it('skips work if the server-side Wahoo credential is no longer present', async () => {
    mocks.getActiveWahooTokenSnapshot.mockRejectedValueOnce(
      Object.assign(new Error('Reconnect Wahoo before sending data.'), { code: 'unauthenticated' }),
    );

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'provider_not_connected',
    });
  });

  it('does not import a queued workout after Pro access expires', async () => {
    mocks.hasProAccess.mockResolvedValue(false);

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.getActiveWahooTokenSnapshot).not.toHaveBeenCalled();
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.completeRevision).toHaveBeenCalledWith(queueItem, expect.any(String), {
      resultStatus: 'skipped',
      skippedReason: 'pro_access_required',
    });
  });

  it('releases the claimed revision through retry handling when the token read fails', async () => {
    mocks.getActiveWahooTokenSnapshot.mockRejectedValueOnce(new Error('firestore unavailable'));

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.failRevision).toHaveBeenCalledWith(
      queueItem,
      expect.any(String),
      expect.objectContaining({ message: 'Wahoo activity processing failed: Error' }),
    );
  });

  it('retains the typed source conflict for revision-aware terminal handling', async () => {
    const error = new ActivityIdentityConflictError();
    mocks.setEvent.mockRejectedValueOnce(error);
    await processWahooWorkoutQueueItem(queueItem);
    expect(mocks.failRevision).toHaveBeenCalledWith(queueItem, expect.any(String), error);
  });

  it('passes the original FIT and a review for the claimed Wahoo account to its failure transition', async () => {
    const bytes = syntheticProviderFit();
    const error = new ActivityIdentityConflictError(POSSIBLE_DUPLICATE_SUMMARY);
    mocks.downloadFIT.mockResolvedValueOnce(bytes);
    mocks.setEvent.mockRejectedValueOnce(error);
    await processWahooWorkoutQueueItem(queueItem);
    expect(mocks.setEvent.mock.calls[0][8]).toMatchObject({ identityConflictSource: { bytes, format: 'fit' } });
    expect(mocks.failRevision).toHaveBeenCalledExactlyOnceWith(queueItem, expect.any(String), error, expect.objectContaining({
      uid: queueItem.firebaseUserID, fields: expect.objectContaining({ reviewReason: POSSIBLE_DUPLICATE_SUMMARY, reviewCaptureFormat: 'fit' }),
    }));
    expect(mocks.completeRevision).not.toHaveBeenCalled();
    expect(mocks.retainWahooTrainingCompletion).not.toHaveBeenCalled();
  });

  it('sanitizes signed provider URLs before persisting retry errors', async () => {
    mocks.downloadFIT.mockRejectedValue(new Error(`request failed for ${queueItem.FITFileURI}?signature=secret-value`));

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('retry');
    expect(mocks.failRevision).toHaveBeenCalledWith(
      queueItem,
      expect.any(String),
      expect.objectContaining({ message: 'Wahoo activity processing failed: Error' }),
    );
    expect(mocks.failRevision.mock.calls[0][2].message).not.toContain('secret-value');
    expect(mocks.failRevision.mock.calls[0][2].message).not.toContain(queueItem.FITFileURI);
  });

  it('acks a superseded snapshot without downloading or completing the newer revision', async () => {
    mocks.claimRevision.mockResolvedValue({ status: 'superseded' });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it('acks a duplicate task while another worker owns the current revision', async () => {
    mocks.claimRevision.mockResolvedValue({ status: 'busy' });

    await expect(processWahooWorkoutQueueItem(queueItem)).resolves.toBe('processed');
    expect(mocks.downloadFIT).not.toHaveBeenCalled();
    expect(mocks.failRevision).not.toHaveBeenCalled();
  });
});
