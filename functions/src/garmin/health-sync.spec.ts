import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as admin from 'firebase-admin';

const hoisted = vi.hoisted(() => ({
  getTokenData: vi.fn(),
  requestGet: vi.fn(),
  mapGarminHealthSummaries: vi.fn(),
  captureGuards: vi.fn(),
  guardsContinuous: vi.fn(),
  tokenMatchesGuard: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('firebase-functions/logger', () => ({ warn: hoisted.loggerWarn }));

vi.mock('../tokens', () => ({
  getTokenData: hoisted.getTokenData,
}));

vi.mock('../request-helper', async importOriginal => ({
  ...(await importOriginal<typeof import('../request-helper')>()),
  get: hoisted.requestGet,
}));

vi.mock('./health', async importOriginal => ({
  ...(await importOriginal<typeof import('./health')>()),
  mapGarminHealthSummaries: hoisted.mapGarminHealthSummaries,
}));

vi.mock('./health-lifecycle', () => ({
  captureActiveGarminHealthWriteLifecycleGuards: hoisted.captureGuards,
  areGarminHealthWriteLifecycleGuardsContinuous: hoisted.guardsContinuous,
  doesGarminHealthTokenDataMatchGuard: hoisted.tokenMatchesGuard,
  GarminHealthAccountValidationError: class GarminHealthAccountValidationError extends Error {
    readonly name = 'GarminHealthAccountValidationError';
    readonly code = 'garmin_health_account_invalid';
  },
}));

import {
  GARMIN_HEALTH_MAX_RESPONSE_BYTES,
  GARMIN_HEALTH_REQUEST_TIMEOUT_MS,
  GarminHealthPermissionError,
  GarminHealthRequestError,
  getGarminHealthFailureTelemetry,
  processGarminHealthQueueItem,
} from './health-sync';
import { ResponseBodyTooLargeError } from '../request-helper';
import { GarminHealthAccountValidationError } from './health-lifecycle';
import { validateHealthSourceRecordInput } from '../health/validation';

function lifecycleGuards(providerIdentityPinned = true) {
  return {
    requiredExistingDocumentRef: { path: 'garmin-token' },
    requiredExistingTokenCredential: {
      accessToken: 'garmin-access-token',
      refreshToken: 'garmin-refresh-token',
      credentialGeneration: 'token-generation-1',
    },
    providerUserId: 'garmin-user-1',
    providerIdentityPinned,
    tokenCredentialGeneration: 'token-generation-1',
    rootOAuthCredentialGeneration: 'root-generation-1',
    connectionStateGeneration: 'connection-generation-1',
  };
}

function tokenSnapshot(): admin.firestore.DocumentSnapshot {
  const get = vi.fn();

  const snapshot = {
    id: 'garmin-token-1',
    exists: true,
    data: () => ({
      serviceName: 'GarminAPI',
      userID: 'garmin-user-1',
      accessToken: 'garmin-access-token',
    }),
    ref: {
      get,
    },
  } as unknown as admin.firestore.DocumentSnapshot;

  get.mockResolvedValue(snapshot);

  return snapshot;
}

function queueItem() {
  return {
    id: 'garmin-health-queue-item',
    dateCreated: 1_700_000_000_000,
    processed: false,
    retryCount: 0,
    type: 'garmin_ping' as const,
    provider: 'GarminAPI' as const,
    userID: 'test-user',
    providerUserId: 'garmin-user-1',
    garminSummaryType: 'dailies' as const,
    callbackURL: 'https://apis.garmin.com/wellness-api/rest/dailies?uploadStartTimeInSeconds=1777424400&uploadEndTimeInSeconds=1777424460&token=garmin-pull-token',
  };
}

describe('Garmin Health callback synchronization', () => {
  it('distinguishes HTTP, transport, response-limit and internal errors without raw details', () => {
    expect(getGarminHealthFailureTelemetry(new GarminHealthRequestError(503), 'callback_request', 12))
      .toMatchObject({ errorCode: 'garmin_health_request_failed', providerStatusCode: 503,
        failureCategory: 'provider_http_error', failureStage: 'callback_request', processingElapsedMs: 12 });
    expect(getGarminHealthFailureTelemetry(new GarminHealthRequestError(null, 'ETIMEDOUT'), 'identity_request', 12))
      .toMatchObject({ transportCode: 'ETIMEDOUT', failureCategory: 'transport_error' });
    expect(getGarminHealthFailureTelemetry(new GarminHealthRequestError(null, undefined, true), 'callback_request', 12))
      .toMatchObject({ failureCategory: 'response_byte_limit' });
    const error = Object.assign(new Error('private-token/private-health'), { code: 10, details: 'private-path' });
    expect(getGarminHealthFailureTelemetry(error, 'health_write', 12)).toMatchObject({
      errorCode: 'garmin_health_processing_failed', failureCategory: 'rpc_error', rpcStatusCode: 10,
    });
    expect(JSON.stringify(getGarminHealthFailureTelemetry(error, 'health_write', 12))).not.toContain('private');
    expect(getGarminHealthFailureTelemetry(new GarminHealthRequestError(700, 'private-token'), 'callback_request', 12))
      .not.toHaveProperty('providerStatusCode');
    expect(JSON.stringify(getGarminHealthFailureTelemetry(new GarminHealthRequestError(700, 'private-token'), 'callback_request', 12)))
      .not.toContain('private');

    const hostile = Object.defineProperty(new GarminHealthRequestError(), 'statusCode', {
      get() { throw new Error('private-getter'); },
    });

    expect(getGarminHealthFailureTelemetry(hostile, 'callback_request', 12))
      .toMatchObject({ failureCategory: 'unclassified' });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getTokenData.mockResolvedValue({
      accessToken: 'garmin-access-token',
      refreshToken: 'garmin-refresh-token',
      permissions: ['HEALTH_EXPORT'],
    });
    hoisted.captureGuards.mockResolvedValue(lifecycleGuards());
    hoisted.guardsContinuous.mockReturnValue(true);
    hoisted.tokenMatchesGuard.mockReturnValue(true);
    hoisted.requestGet.mockResolvedValue([{ summaryId: 'summary-1' }]);
    hoisted.mapGarminHealthSummaries.mockReturnValue([]);
  });

  it('preserves the original refresh failure and classifies its safe SDK code before any provider data request', async () => {
    const error = Object.assign(new Error('private-token/private-health'), {
      name: 'FirebaseError', code: 'unavailable', response: { body: 'private-provider-body' },
    });

    hoisted.getTokenData.mockRejectedValueOnce(error);
    const onStage = vi.fn();
    await expect(processGarminHealthQueueItem(
      queueItem(), tokenSnapshot(), 'test-user', lifecycleGuards(), undefined, onStage,
    )).rejects.toBe(error);
    expect(onStage.mock.calls.map(([stage]) => stage)).toEqual(['token_refresh']);
    expect(hoisted.getTokenData).toHaveBeenCalledOnce();
    expect(hoisted.requestGet).not.toHaveBeenCalled();
    expect(hoisted.mapGarminHealthSummaries).not.toHaveBeenCalled();
    expect(getGarminHealthFailureTelemetry(error, 'token_refresh', 42)).toEqual({
      errorName: 'FirebaseError', errorCode: 'garmin_health_processing_failed',
      failureCategory: 'rpc_error', rpcStatusCode: 14, failureStage: 'token_refresh', processingElapsedMs: 42,
    });
  });

  it('bounds the authenticated callback and uses upload end as the revision order', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-29T06:00:00.000Z'));

    try {
      const initialGuards = lifecycleGuards();

      const result = await processGarminHealthQueueItem(
        queueItem(),
        tokenSnapshot(),
        'test-user',
        initialGuards,
      );

      expect(hoisted.getTokenData).toHaveBeenCalledWith(
        expect.anything(),
        'garminAPI',
        false,
        {
          opaqueTelemetry: true,
          expectedActiveOAuthCredentialGeneration: 'root-generation-1',
        },
      );
      expect(hoisted.requestGet).toHaveBeenCalledWith({
        headers: { Authorization: 'Bearer garmin-access-token' },
        json: true,
        maxResponseBytes: GARMIN_HEALTH_MAX_RESPONSE_BYTES,
        timeout: GARMIN_HEALTH_REQUEST_TIMEOUT_MS,
        url: queueItem().callbackURL,
      });
      expect(hoisted.mapGarminHealthSummaries).toHaveBeenCalledWith(
        'dailies',
        [{ summaryId: 'summary-1' }],
        'garmin-user-1',
        1_777_424_460_000,
        Date.now(),
        expect.any(Function),
      );
      expect(result.lifecycleGuards).toMatchObject({
        connectionStateGeneration: 'connection-generation-1',
      });
      expect(result.continuation).toMatchObject({
        receivedAtMs: Date.now(),
        startIndex: 0,
        recordsWritten: 0,
        recordsUnchanged: 0,
        recordsStale: 0,
      });
      expect(result.continuation.payloadDigest).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resumes a digest-bound callback with its stable receipt time and counters', async () => {
    const mappedResults = [
      {
        input: {
          sourceRecordType: 'garmin_daily',
          sourceRecordKey: 'daily-1',
          revision: { order: 1_777_424_460_000, token: 'a'.repeat(64) },
        },
        observedAtMs: 1_777_424_400_000,
      },
      {
        input: {
          sourceRecordType: 'garmin_daily',
          sourceRecordKey: 'daily-2',
          revision: { order: 1_777_424_460_000, token: 'b'.repeat(64) },
        },
        observedAtMs: 1_777_424_460_000,
      },
    ];

    hoisted.mapGarminHealthSummaries.mockReturnValue(mappedResults);

    const first = await processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
    );

    const receivedAtMs = first.continuation.receivedAtMs;

    const resumedQueueItem = {
      ...queueItem(),
      garminHealthWriteCursor: 1,
      garminHealthPayloadDigest: first.continuation.payloadDigest,
      garminHealthReceivedAtMs: receivedAtMs,
      garminHealthRecordsWritten: 1,
      garminHealthRecordsUnchanged: 0,
      garminHealthRecordsStale: 0,
    };

    const resumed = await processGarminHealthQueueItem(
      resumedQueueItem,
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
    );

    expect(hoisted.mapGarminHealthSummaries).toHaveBeenLastCalledWith(
      'dailies',
      [{ summaryId: 'summary-1' }],
      'garmin-user-1',
      1_777_424_460_000,
      receivedAtMs,
      expect.any(Function),
    );
    expect(resumed.continuation).toEqual({
      payloadDigest: first.continuation.payloadDigest,
      receivedAtMs,
      startIndex: 1,
      recordsWritten: 1,
      recordsUnchanged: 0,
      recordsStale: 0,
    });
  });

  it('provider-verifies legacy account identity before following its callback', async () => {
    hoisted.captureGuards.mockResolvedValue(lifecycleGuards(false));
    hoisted.requestGet
      .mockResolvedValueOnce({ userId: 'garmin-user-1' })
      .mockResolvedValueOnce([]);

    await processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(false),
    );

    expect(hoisted.requestGet).toHaveBeenNthCalledWith(1, {
      headers: { Authorization: 'Bearer garmin-access-token' },
      json: true,
      maxResponseBytes: 16 * 1024,
      timeout: GARMIN_HEALTH_REQUEST_TIMEOUT_MS,
      url: 'https://apis.garmin.com/wellness-api/rest/user/id',
    });
    expect(hoisted.requestGet).toHaveBeenNthCalledWith(2, expect.objectContaining({
      url: queueItem().callbackURL,
    }));
  });

  it.each([false, true])('imports valid Daily content with private bounds diagnostics (logger fails: %s)', async loggerFails => {
    const actual = await vi.importActual<typeof import('./health')>('./health');
    hoisted.mapGarminHealthSummaries.mockImplementation(actual.mapGarminHealthSummaries);
    hoisted.requestGet.mockResolvedValue([{
      summaryId: 'private-provider-summary', userId: 'garmin-user-1', calendarDate: '2025-10-09',
      startTimeInSeconds: 1_760_000_000, durationInSeconds: 60, steps: 123,
      timeOffsetHeartRateSamples: { 15: 70, 60: 72, 72: 80 },
    }]);

    if (loggerFails) hoisted.loggerWarn.mockImplementationOnce(() => { throw new Error('synthetic logging outage'); });

    const result = await processGarminHealthQueueItem(queueItem(), tokenSnapshot(), 'test-user', lifecycleGuards());

    expect(result.healthResults).toHaveLength(1);
    expect(result.healthResults[0].input.sampleSeries[0].offsetMs).toEqual([15_000, 60_000]);
    validateHealthSourceRecordInput(result.healthResults[0].input);
    expect(result.lifecycleGuards).toEqual(lifecycleGuards());
    expect(hoisted.captureGuards).toHaveBeenCalledTimes(2);
    expect(hoisted.loggerWarn).toHaveBeenCalledExactlyOnceWith(
      '[HealthSync][Garmin] Discarded out-of-interval Daily heart-rate samples.',
      { summaryType: 'dailies', field: 'timeOffsetHeartRateSamples', reason: 'samples_outside_summary_interval',
        affectedSummaryCount: 1, discardedSampleCount: 1 },
    );
    const logs = JSON.stringify(hoisted.loggerWarn.mock.calls);

    for (const privateValue of ['private-provider-summary', 'garmin-user-1', 'test-user', 'garmin-access-token',
      'garmin-pull-token', '2025-10-09', '1760000000']) expect(logs).not.toContain(privateValue);
  });

  it('resumes unchanged normalized content and restarts when the monitoring interval grows', async () => {
    const actual = await vi.importActual<typeof import('./health')>('./health');
    hoisted.mapGarminHealthSummaries.mockImplementation(actual.mapGarminHealthSummaries);

    const summary = { summaryId: 'synthetic-summary', calendarDate: '2025-10-09',
      startTimeInSeconds: 1_760_000_000, durationInSeconds: 60, steps: 123,
      timeOffsetHeartRateSamples: { 15: 70, 61: 80 } };

    hoisted.requestGet.mockResolvedValueOnce([summary]);
    const first = await processGarminHealthQueueItem(queueItem(), tokenSnapshot(), 'test-user', lifecycleGuards());

    const resumedItem = { ...queueItem(), garminHealthWriteCursor: 1,
      garminHealthPayloadDigest: first.continuation.payloadDigest,
      garminHealthReceivedAtMs: first.continuation.receivedAtMs, garminHealthRecordsWritten: 1 };

    const changedTail = { ...summary, timeOffsetHeartRateSamples: { 15: 70, 90: 90 } };
    hoisted.requestGet.mockResolvedValueOnce([changedTail]);

    const resumed = await processGarminHealthQueueItem(resumedItem, tokenSnapshot(), 'test-user', lifecycleGuards());
    expect(resumed.continuation).toMatchObject({ payloadDigest: first.continuation.payloadDigest,
      startIndex: 1, recordsWritten: 1 });

    hoisted.requestGet.mockResolvedValueOnce([{ ...changedTail, durationInSeconds: 90 }]);
    const expanded = await processGarminHealthQueueItem(resumedItem, tokenSnapshot(), 'test-user', lifecycleGuards());
    expect(expanded.continuation.payloadDigest).not.toBe(first.continuation.payloadDigest);
    expect(expanded.continuation).toMatchObject({ startIndex: 0, recordsWritten: 0 });
    expect(expanded.healthResults[0].input.sampleSeries[0].offsetMs).toEqual([15_000, 90_000]);
  });

  it('rejects a legacy identity mismatch before requesting callback data', async () => {
    hoisted.captureGuards.mockResolvedValue(lifecycleGuards(false));
    hoisted.requestGet.mockResolvedValueOnce({ userId: 'replacement-account' });

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(false),
    )).rejects.toBeInstanceOf(GarminHealthAccountValidationError);
    expect(hoisted.requestGet).toHaveBeenCalledTimes(1);
  });

  it('keeps a legacy identity lookup failure opaque and retryable', async () => {
    hoisted.captureGuards.mockResolvedValue(lifecycleGuards(false));
    hoisted.requestGet.mockRejectedValueOnce(Object.assign(new Error('secret provider body'), {
      statusCode: 503,
    }));

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(false),
    )).rejects.toMatchObject({
      name: 'GarminHealthRequestError',
      message: 'Garmin Health callback request failed.',
      statusCode: 503,
    });
  });

  it.each([true, false])('retains safe request diagnostics and stages (identity pinned: %s)', async pinned => {
    hoisted.captureGuards.mockResolvedValue(lifecycleGuards(pinned));

    for (const error of [Object.assign(new Error('private-response'), { statusCode: 503 }),
      Object.assign(new Error('private-token'), { code: 'ETIMEDOUT' }), new ResponseBodyTooLargeError(10, 11),
      new DOMException('private-deadline', 'AbortError')]) {
      hoisted.requestGet.mockRejectedValueOnce(error);
      const onStage = vi.fn();

      const failure = await processGarminHealthQueueItem(
        queueItem(), tokenSnapshot(), 'test-user', lifecycleGuards(pinned), undefined, onStage,
      ).catch(caught => caught);

      expect(failure).toBeInstanceOf(GarminHealthRequestError);
      expect(onStage.mock.calls.map(([stage]) => stage)).toEqual(['token_refresh', pinned ? 'callback_request' : 'identity_request']);
      const telemetry = getGarminHealthFailureTelemetry(failure, onStage.mock.lastCall![0], 10);
      expect(telemetry.failureCategory).toBe(error instanceof ResponseBodyTooLargeError ? 'response_byte_limit'
        : 'statusCode' in error ? 'provider_http_error' : 'transport_error');
      expect(JSON.stringify(failure)).not.toContain('private');
      expect(JSON.stringify(telemetry)).not.toContain('private');
    }
  });

  it('keeps successful processing unchanged when a diagnostic observer throws', async () => {
    const onStage = vi.fn((stage: string) => { throw new Error('diagnostic failure at ' + stage); });
    await expect(processGarminHealthQueueItem(
      queueItem(), tokenSnapshot(), 'test-user', lifecycleGuards(), undefined, onStage,
    )).resolves.toMatchObject({ healthResults: [] });
    expect(onStage.mock.calls.map(([stage]) => stage)).toEqual([
      'token_refresh', 'callback_request', 'callback_mapping', 'result_assembly',
    ]);
    expect(hoisted.requestGet).toHaveBeenCalledOnce();
  });

  it('maps Garmin 412 callback responses to a non-retryable permission state', async () => {
    hoisted.requestGet.mockRejectedValueOnce(Object.assign(new Error('provider body'), {
      statusCode: 412,
    }));

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
    )).rejects.toBeInstanceOf(GarminHealthPermissionError);
  });

  it('rejects an explicit empty Garmin permission set before fetching Health data', async () => {
    hoisted.getTokenData.mockResolvedValue({
      accessToken: 'garmin-access-token',
      refreshToken: 'garmin-refresh-token',
      permissions: [],
    });

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
    )).rejects.toBeInstanceOf(GarminHealthPermissionError);

    expect(hoisted.requestGet).not.toHaveBeenCalled();
  });

  it('publishes refreshed lifecycle guards before a callback request can fail', async () => {
    const refreshedGuards = lifecycleGuards();
    refreshedGuards.requiredExistingTokenCredential = {
      ...refreshedGuards.requiredExistingTokenCredential,
      accessToken: 'refreshed-garmin-access-token',
    };
    hoisted.captureGuards.mockResolvedValueOnce(refreshedGuards);
    hoisted.requestGet.mockRejectedValueOnce(Object.assign(new Error('provider body'), {
      statusCode: 412,
    }));
    const onLifecycleGuardsCaptured = vi.fn();

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
      onLifecycleGuardsCaptured,
    )).rejects.toBeInstanceOf(GarminHealthPermissionError);

    expect(onLifecycleGuardsCaptured).toHaveBeenCalledWith(refreshedGuards);
  });

  it('rejects a lifecycle change observed after provider I/O', async () => {
    hoisted.guardsContinuous.mockReturnValueOnce(true).mockReturnValueOnce(false);

    await expect(processGarminHealthQueueItem(
      queueItem(),
      tokenSnapshot(),
      'test-user',
      lifecycleGuards(),
    )).rejects.toBeInstanceOf(GarminHealthAccountValidationError);
  });
});
