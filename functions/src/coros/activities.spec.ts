'use strict';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceNames } from '@sports-alliance/sports-lib';
import * as logger from 'firebase-functions/logger';
import { PRO_REQUIRED_MESSAGE } from '../utils';
import { COROS_API_REQUEST_TIMEOUT_MS } from './constants';
import { createCOROSActivityFITFixture } from '../../test-utils/coros-activity-fit';
import { prepareCOROSActivityFITUpload } from './activity-fit';
import { sessionlessFixture } from '../../test-utils/fit-activity-session';
import { isSendWindowOpen } from '../activity-send/policy';
import { ProviderOperationError } from '../shared/provider-operation-error';

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  getTokenData: vi.fn(),
  hasProAccess: vi.fn(),
  getActiveCOROSTokenSnapshot: vi.fn(),
  getUserDeletionGuardState: vi.fn(),
  isServiceDisconnectPendingForUser: vi.fn(),
  recordSuccessfulActivityUpload: vi.fn(),
  recordActivitySyncOutboundFingerprint: vi.fn(),
}));

vi.mock('../request-helper', () => ({
  default: {
    post: (...args: unknown[]) => mocks.post(...args),
    get: (...args: unknown[]) => mocks.get(...args),
  },
  post: (...args: unknown[]) => mocks.post(...args),
  get: (...args: unknown[]) => mocks.get(...args),
}));

vi.mock('../tokens', () => ({
  getTokenData: (...args: unknown[]) => mocks.getTokenData(...args),
}));

vi.mock('./account', () => ({
  getActiveCOROSTokenSnapshot: (...args: unknown[]) => mocks.getActiveCOROSTokenSnapshot(...args),
  normalizeCOROSOpenId: (value: unknown) => {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    const hasControlCharacter = [...normalized].some(character => {
      const codePoint = character.codePointAt(0);
      return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
    });
    return normalized && normalized.length <= 200 && !normalized.includes('/') && !hasControlCharacter
      ? normalized
      : null;
  },
}));

vi.mock('../activity-sync/upload-count', () => ({
  recordSuccessfulActivityUpload: (...args: unknown[]) => mocks.recordSuccessfulActivityUpload(...args),
}));

vi.mock('../activity-sync/outbound-fingerprint', () => ({
  recordActivitySyncOutboundFingerprint: (...args: unknown[]) => mocks.recordActivitySyncOutboundFingerprint(...args),
  ActivitySyncOutboundFingerprintSkippedForDeletedUserError: class ActivitySyncOutboundFingerprintSkippedForDeletedUserError extends Error {},
}));

vi.mock('../service-disconnect-pending', () => ({
  isServiceDisconnectPendingForUser: (...args: unknown[]) => mocks.isServiceDisconnectPendingForUser(...args),
}));

vi.mock('../shared/user-deletion-guard', () => ({
  getUserDeletionGuardState: (...args: unknown[]) => mocks.getUserDeletionGuardState(...args),
  UserDeletionGuardReadError: class UserDeletionGuardReadError extends Error {
    readonly name = 'UserDeletionGuardReadError';
  },
}));

vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils')>();
  return {
    ...actual,
    hasProAccess: (...args: unknown[]) => mocks.hasProAccess(...args),
  };
});

vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class HttpsError extends Error {
    constructor(
      public readonly code: string,
      message: string,
      public readonly details?: unknown,
    ) {
      super(message);
      this.name = 'HttpsError';
    }
  },
}));

vi.mock('firebase-admin', () => ({
  firestore: () => ({}),
}));

import {
  getCOROSActivityUploadStatus,
  getCOROSAPIWorkoutFileUploadStatus,
  importActivityToCOROSAPI,
  uploadActivityFileToCOROS,
} from './activities';

type ActivityCallableRequest = Parameters<typeof importActivityToCOROSAPI>[0];

type ActivityStatusCallableRequest = Parameters<typeof getCOROSAPIWorkoutFileUploadStatus>[0];

type ActivityUploadCountOptions = NonNullable<Parameters<typeof getCOROSActivityUploadStatus>[3]>;

const activeUserGuard = {
  userExists: true,
  deletionState: null,
  deletionCompleted: false,
  shouldSkip: false,
};

function tokenSnapshot(openId = 'open-id-1') {
  const snapshot = {
    id: openId,
    exists: true,
    data: () => ({ openId }),
  };

  return {
    ...snapshot,
    ref: { get: vi.fn().mockResolvedValue(snapshot) },
  };
}

function createMockRequest(overrides: Partial<{
  auth: { uid: string } | null;
  app: object | null;
  data: Record<string, unknown>;
}> = {}) {
  return {
    auth: overrides.auth !== undefined ? overrides.auth : { uid: 'test-user-id' },
    app: overrides.app !== undefined ? overrides.app : { appId: 'test-app' },
    data: overrides.data ?? {},
  };
}

function toActivityCallableRequest(request: ReturnType<typeof createMockRequest>): ActivityCallableRequest {
  return request as unknown as ActivityCallableRequest;
}

function toActivityStatusCallableRequest(request: ReturnType<typeof createMockRequest>): ActivityStatusCallableRequest {
  return request as unknown as ActivityStatusCallableRequest;
}

function activityRequest(file = Buffer.from('fit-data')): ActivityCallableRequest {
  return toActivityCallableRequest(createMockRequest({ data: { file: file.toString('base64') } }));
}

describe('COROS asynchronous activity uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasProAccess.mockResolvedValue(true);
    mocks.getUserDeletionGuardState.mockResolvedValue(activeUserGuard);
    mocks.isServiceDisconnectPendingForUser.mockResolvedValue(false);
    mocks.getActiveCOROSTokenSnapshot.mockResolvedValue(tokenSnapshot());
    mocks.getTokenData.mockResolvedValue({ accessToken: 'coros-token', openId: 'open-id-1' });
    mocks.recordSuccessfulActivityUpload.mockResolvedValue(true);
    mocks.recordActivitySyncOutboundFingerprint.mockResolvedValue({
      exactFingerprintId: 'exact-v1-test',
      fingerprintIds: ['exact-v1-test'],
    });
    mocks.post.mockResolvedValue('{"result":"0000","message":"OK","data":[{"uploadId":9223372036854775806}]}');
    mocks.get.mockResolvedValue('{"result":"0000","message":"OK","data":[{"uploadId":9223372036854775806,"status":1}]}');
  });

  it('starts a multipart upload and preserves an unquoted 64-bit upload id', async () => {
    const result = await importActivityToCOROSAPI(activityRequest());

    expect(result).toEqual({
      status: 'pending',
      message: 'COROS is processing the activity.',
      uploadId: '9223372036854775806',
      providerUserId: 'open-id-1',
    });
    expect(mocks.post).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('/coros/file/upload'),
      headers: expect.objectContaining({
        token: 'coros-token',
        'Content-Type': expect.stringContaining('multipart/form-data; boundary='),
      }),
      json: false,
      body: expect.any(Buffer),
      timeout: COROS_API_REQUEST_TIMEOUT_MS,
    }));
    const requestBody = mocks.post.mock.calls[0][0].body as Buffer;
    expect(requestBody.toString('latin1')).toContain('name="fileType"\r\n\r\n4');
    expect(requestBody.toString('latin1')).toContain('filename="activity.fit"');
    expect(mocks.recordActivitySyncOutboundFingerprint).toHaveBeenCalledWith({
      userID: 'test-user-id',
      destinationServiceName: ServiceNames.COROSAPI,
      fileBuffer: Buffer.from('fit-data'),
    });
    expect(mocks.recordActivitySyncOutboundFingerprint.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.post.mock.invocationCallOrder[0]);
  });

  it('does not persist an echo receipt when no active COROS account is connected', async () => {
    mocks.getActiveCOROSTokenSnapshot.mockRejectedValueOnce(Object.assign(
      new Error('Reconnect COROS before sending data.'),
      { code: 'unauthenticated' },
    ));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'unauthenticated',
      message: 'Reconnect COROS before sending activities.',
    });
    expect(mocks.recordActivitySyncOutboundFingerprint).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([[82, true, false], [82, false, false], [32, true, false], [29, true, false],
    [53, false, false], [4, false, false], [18, false, false],
    [33, false, false], [33, true, false], [86, false, false], [1, true, true]] as const)(
    'direct sport %i fingerprints and posts the same prepared FIT (GPS=%s, empty fields=%s)', async (sport, withGPS, emptyFields) => {
      const input = createCOROSActivityFITFixture({ sport, withGPS, subSport: sport === 4 ? 14 : undefined,
        withSubSport: sport === 4, emptyNativeFields: emptyFields ? 'zero' : undefined });

      const original = Buffer.from(input);
      const converted = prepareCOROSActivityFITUpload(input);
      await importActivityToCOROSAPI(activityRequest(input));
      const sent = mocks.recordActivitySyncOutboundFingerprint.mock.calls[0][0].fileBuffer as Buffer;
      expect(sent).toEqual(converted);
      expect(sent).not.toEqual(input);
      expect(mocks.post.mock.calls[0][0].body.includes(sent)).toBe(true);
      expect(mocks.post.mock.calls[0][0].body.includes(input)).toBe(false);
      expect(input).toEqual(original);
      expect(mocks.recordActivitySyncOutboundFingerprint.mock.invocationCallOrder[0])
        .toBeLessThan(mocks.post.mock.invocationCallOrder[0]);
    },
  );

  it('does not send a converted direct FIT when its echo receipt fails', async () => {
    mocks.recordActivitySyncOutboundFingerprint.mockRejectedValueOnce(new Error('receipt unavailable'));
    await expect(importActivityToCOROSAPI(activityRequest(createCOROSActivityFITFixture())))
      .rejects.toBeDefined();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('fingerprints and sends the shared missing-Session repair in a direct upload', async () => {
    const input = sessionlessFixture({ bigEndian: true }), original = Buffer.from(input);
    await importActivityToCOROSAPI(activityRequest(input));
    const sent = mocks.recordActivitySyncOutboundFingerprint.mock.calls[0][0].fileBuffer as Buffer;
    expect(sent).toEqual(prepareCOROSActivityFITUpload(input));
    expect(sent).not.toEqual(input);
    expect(mocks.post.mock.calls[0][0].body.includes(sent)).toBe(true);
    expect(input).toEqual(original);
  });

  it('accepts a provider duplicate without starting another operation', async () => {
    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: '5082', message: 'Already uploaded' }));

    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).resolves.toEqual({
      status: 'duplicate',
      code: 'ALREADY_EXISTS',
      message: 'Activity already exists in COROS.',
      providerUserId: 'open-id-1',
    });
  });

  it('maps missing provider entitlement to permission-denied', async () => {
    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: '30009', message: 'No permission' }));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'permission-denied',
      message: expect.stringContaining('upload permission'),
    });
  });

  it('force-refreshes once when COROS reports an expired access token', async () => {
    mocks.post
      .mockResolvedValueOnce(JSON.stringify({ result: '5006', message: 'Invalid authorization' }))
      .mockResolvedValueOnce(JSON.stringify({ result: '0000', data: [{ uploadId: '42' }] }));

    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).resolves.toMatchObject({
      status: 'pending',
      uploadId: '42',
    });
    expect(mocks.getTokenData).toHaveBeenNthCalledWith(1, expect.anything(), expect.anything(), false);
    expect(mocks.getTokenData).toHaveBeenNthCalledWith(2, expect.anything(), expect.anything(), true);
  });

  it('maps unsupported files to invalid-argument', async () => {
    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: '5096', message: 'Unsupported' }));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'invalid-argument',
      message: 'COROS does not support this activity file.',
    });
  });

  it('classifies rate limiting as a retryable restart', async () => {
    mocks.post.mockRejectedValueOnce({ statusCode: 429 });

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'resource-exhausted',
      details: expect.objectContaining({ retryMode: 'restart' }),
    });
  });

  it('rejects a success response without a usable upload id', async () => {
    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: '0000', data: [{}] }));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('identifier required to reconcile'),
    });
  });

  it('returns pending while COROS is processing', async () => {
    await expect(getCOROSActivityUploadStatus(
      'test-user-id',
      '9223372036854775806',
      'open-id-1',
    )).resolves.toMatchObject({
      status: 'pending',
      uploadId: '9223372036854775806',
      providerUserId: 'open-id-1',
    });
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('uploadId=9223372036854775806'),
      headers: { token: 'coros-token' },
      json: false,
      timeout: COROS_API_REQUEST_TIMEOUT_MS,
    }));
    expect(mocks.recordSuccessfulActivityUpload).not.toHaveBeenCalled();
  });

  it('rejects upload resume identifiers outside signed 64-bit range', async () => {
    await expect(getCOROSActivityUploadStatus(
      'test-user-id',
      '9223372036854775808',
      'open-id-1',
    )).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('records a completed upload idempotently with its queue reference', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '42', status: 2 }],
    }));
    const queueItemRef = { id: 'queue-1' } as unknown as NonNullable<ActivityUploadCountOptions['queueItemRef']>;

    await expect(getCOROSActivityUploadStatus(
      'test-user-id',
      '42',
      'open-id-1',
      { queueItemRef },
    )).resolves.toMatchObject({ status: 'success', uploadId: '42' });
    expect(mocks.recordSuccessfulActivityUpload).toHaveBeenCalledWith({
      userID: 'test-user-id',
      serviceName: expect.anything(),
      uploadId: '42',
      queueItemRef,
    });
  });

  it('does not turn a provider-confirmed success into a failure when accounting is unavailable', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '42', status: 2 }],
    }));
    mocks.recordSuccessfulActivityUpload.mockRejectedValueOnce(new Error('Firestore unavailable'));

    await expect(getCOROSActivityUploadStatus(
      'test-user-id',
      '42',
      'open-id-1',
    )).resolves.toMatchObject({ status: 'success', uploadId: '42' });
  });

  it('fails closed when a status response references another upload', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '43', status: 2 }],
    }));

    await expect(getCOROSAPIWorkoutFileUploadStatus(toActivityStatusCallableRequest(createMockRequest({
      data: { uploadId: '42', providerUserId: 'open-id-1' },
    })))).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('different operation'),
    });
  });

  it('allows a fresh direct retry only after COROS confirms processing failed', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '42', status: -1 }],
    }));

    await expect(getCOROSAPIWorkoutFileUploadStatus(toActivityStatusCallableRequest(createMockRequest({
      data: { uploadId: '42', providerUserId: 'open-id-1' },
    })))).rejects.toMatchObject({
      code: 'failed-precondition',
      details: expect.objectContaining({
        retryMode: 'restart',
        providerOperation: 'activity_upload_status',
        resumeUploadId: '42',
      }),
    });
  });

  it('classifies confirmed processing failure for a bounded restart with original diagnostics', async () => {
    vi.mocked(logger.warn).mockClear();
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '42', status: -1 }],
    }));

    await expect(getCOROSActivityUploadStatus(
      'test-user-id',
      '42',
      'open-id-1',
      { sourceFIT: { sport: 4, subSport: 14 } },
    )).rejects.toMatchObject({
      code: 'provider-processing-failed',
      disposition: 'retryable',
      retryMode: 'restart',
      providerStatus: -1,
      providerOperationId: '42',
      providerUserId: 'open-id-1',
      dlqContext: 'COROS_ACTIVITY_UPLOAD_FAILED',
    });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[COROSActivityUpload] Processing failed.', {
      telemetryVersion: 1, fit_sport: '4', fit_sub_sport: '14',
    });
  });

  it('does not confirm a terminal failure from a non-scalar success result', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({ result: ['0000'], data: [{ uploadId: '42', status: -1 }] }));
    await expect(getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1', { requireUniqueStatusResult: true })).rejects.toMatchObject({
      disposition: 'permanent', retryMode: 'none', code: 'invalid-provider-response', providerOperationId: '42',
    });
    expect(logger.warn).not.toHaveBeenCalledWith('[COROSActivityUpload] Processing failed.', expect.anything());
  });

  it('does not confirm a terminal failure from an ambiguous multi-result status response', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({ result: '0000', data: [
      { uploadId: '42', status: -1 }, { uploadId: '42', status: 2 },
    ] }));
    await expect(getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1', { requireUniqueStatusResult: true })).rejects.toMatchObject({
      disposition: 'permanent', retryMode: 'none', code: 'invalid-provider-response', providerOperationId: '42',
    });
    expect(logger.warn).not.toHaveBeenCalledWith('[COROSActivityUpload] Processing failed.', expect.anything());
  });

  it.each([{ code: 'ETIMEDOUT' }, { statusCode: 408 }, { statusCode: 503 }])(
    'does not authorize replay after an uncertain Generic multipart POST: %j', async details => {
      mocks.post.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), details));
      await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
        expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true,
      })).rejects.toMatchObject({ disposition: 'permanent', retryMode: 'none',
        dlqContext: 'DESTINATION_PROVIDER_OUTCOME_UNKNOWN' });
      expect(mocks.post).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a definite HTTP 429 as a bounded same-account retry for Generic', async () => {
    mocks.post.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), { statusCode: 429 }));
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true,
    })).rejects.toMatchObject({ disposition: 'retryable', retryMode: 'restart',
      statusCode: 429, providerUserId: 'open-id-1' });
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('treats a malformed Generic upload reply as uncertain, not as a definite rejection', async () => {
    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: ['0000'], data: [{ uploadId: '42' }] }));
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true,
    })).rejects.toMatchObject({ disposition: 'permanent', retryMode: 'none',
      dlqContext: 'COROS_ACTIVITY_UPLOAD_INVALID_RESPONSE' });
  });

  it.each([1, 2, 99, 'PRIVATE', [-1]])('does not emit a sport-failure alert for non-failed or malformed status %s', async status => {
    vi.mocked(logger.warn).mockClear();
    mocks.get.mockResolvedValueOnce(JSON.stringify({ result: '0000', data: [{ uploadId: '42', status }] }));

    try { await getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1'); } catch { /* Existing status policy is unchanged. */ }

    expect(logger.warn).not.toHaveBeenCalledWith('[COROSActivityUpload] Processing failed.', expect.anything());
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each(['init', 'status'])('keeps explicit unsupported-file result 5096 permanent during %s', async phase => {
    const response = JSON.stringify({ result: '5096', message: 'Unsupported workout data' });

    if (phase === 'init') mocks.post.mockResolvedValueOnce(response);
    else mocks.get.mockResolvedValueOnce(response);

    await expect(phase === 'init'
      ? uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))
      : getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1')).rejects.toMatchObject({
      disposition: 'permanent',
      retryMode: 'none',
      providerCode: '5096',
      dlqContext: 'COROS_ACTIVITY_UPLOAD_REJECTED',
    });
  });

  it('does not restart an upload on a different selected COROS account', async () => {
    mocks.getActiveCOROSTokenSnapshot.mockResolvedValueOnce(tokenSnapshot('open-id-2'));

    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1',
    })).rejects.toMatchObject({ disposition: 'auth_required', providerUserId: 'open-id-1' });
    expect(mocks.getActiveCOROSTokenSnapshot).toHaveBeenCalledWith('test-user-id', 'open-id-1');
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('does not send Generic with a stale credential generation after same-account reconnect', async () => {
    const snapshot = (generation: string) => ({ ...tokenSnapshot(), data: () => ({ tokenCredentialGeneration: generation }) });
    mocks.getActiveCOROSTokenSnapshot.mockResolvedValue(snapshot('original-generation'));

    const beforeProviderRequest = vi.fn(async () => {
      mocks.getActiveCOROSTokenSnapshot.mockResolvedValue(snapshot('changed-generation'));
    });

    const beforeProviderDispatch = vi.fn();
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true, beforeProviderRequest, beforeProviderDispatch,
    })).rejects.toMatchObject({ disposition: 'auth_required', providerUserId: 'open-id-1' });
    expect(beforeProviderRequest).toHaveBeenCalledTimes(1);
    expect(beforeProviderDispatch).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each(['stop', 'expiry'])('rechecks the Send window after the post-callback credential lookup (%s)', async closure => {
    const operation = { state: 'confirmed', stopped: false, expiresAt: Date.now() + 60_000 };
    const closedCode = closure === 'stop' ? 'send_stopped' : 'send_source_expired';

    const assertSendOpen = vi.fn(async () => {
      if (!isSendWindowOpen(operation)) {
        throw new ProviderOperationError({ serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init',
          disposition: 'permanent', code: closedCode, message: 'Send window closed.' });
      }
    });

    const beforeProviderRequest = vi.fn(async () => {
      await assertSendOpen();
      mocks.getActiveCOROSTokenSnapshot.mockImplementationOnce(async () => {
        if (closure === 'stop') operation.stopped = true;
        else operation.expiresAt = Date.now() - 1;

        return tokenSnapshot();
      });
    });

    const beforeProviderDispatch = vi.fn(assertSendOpen);
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true, beforeProviderRequest, beforeProviderDispatch,
    })).rejects.toMatchObject({ disposition: 'permanent', code: closedCode });
    expect(mocks.getActiveCOROSTokenSnapshot).toHaveBeenCalledTimes(4);
    expect(beforeProviderRequest).toHaveBeenCalledOnce();
    expect(beforeProviderDispatch).toHaveBeenCalledOnce();
    expect(assertSendOpen).toHaveBeenCalledTimes(2);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('runs the final dispatch guard after every definitive token refresh before another POST', async () => {
    const beforeProviderDispatch = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ProviderOperationError({
      serviceName: ServiceNames.COROSAPI, operation: 'activity_upload_init', disposition: 'permanent',
      code: 'send_stopped', message: 'Send window closed.',
    }));

    mocks.post.mockResolvedValueOnce(JSON.stringify({ result: '5006', message: 'Invalid authorization' }));
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'), {
      expectedProviderUserId: 'open-id-1', reconcileUncertainPost: true, beforeProviderDispatch,
    })).rejects.toMatchObject({ code: 'send_stopped' });
    expect(beforeProviderDispatch).toHaveBeenCalledTimes(2);
    expect(mocks.getTokenData).toHaveBeenCalledTimes(2);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('retains the upload operation when COROS returns an unknown status', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000',
      data: [{ uploadId: '42', status: 99 }],
    }));

    await expect(getCOROSAPIWorkoutFileUploadStatus(toActivityStatusCallableRequest(createMockRequest({
      data: { uploadId: '42', providerUserId: 'open-id-1' },
    })))).rejects.toMatchObject({
      code: 'failed-precondition',
      details: expect.objectContaining({
        retryMode: 'none',
        resumeUploadId: '42',
      }),
    });
  });

  it.each([
    { label: 'failure array', status: [-1] },
    { label: 'string failure array', status: ['-1'] },
    { label: 'success array', status: [2] },
    { label: 'boolean', status: true },
  ])('rejects non-scalar status $label without authorizing restart or recording success', async ({ status }) => {
    mocks.get.mockResolvedValue(JSON.stringify({
      result: '0000', data: [{ uploadId: '42', status }],
    }));

    await expect(getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1')).rejects.toMatchObject({
      disposition: 'permanent', retryMode: 'none', code: 'unexpected-provider-status',
      providerOperationId: '42', providerUserId: 'open-id-1',
    });
    await expect(getCOROSAPIWorkoutFileUploadStatus(toActivityStatusCallableRequest(createMockRequest({
      data: { uploadId: '42', providerUserId: 'open-id-1' },
    })))).rejects.toMatchObject({
      code: 'failed-precondition',
      details: expect.objectContaining({ retryMode: 'none', resumeUploadId: '42' }),
    });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.recordSuccessfulActivityUpload).not.toHaveBeenCalled();
  });

  it('preserves numeric-string failure status compatibility', async () => {
    mocks.get.mockResolvedValueOnce(JSON.stringify({
      result: '0000', data: [{ uploadId: '42', status: '-1' }],
    }));

    await expect(getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1')).rejects.toMatchObject({
      disposition: 'retryable', retryMode: 'restart', providerStatus: -1,
    });
  });

  it('requires the same active COROS account when resuming', async () => {
    mocks.getActiveCOROSTokenSnapshot.mockResolvedValueOnce(tokenSnapshot('open-id-2'));
    mocks.getTokenData.mockResolvedValueOnce({ accessToken: 'coros-token', openId: 'open-id-2' });

    await expect(getCOROSActivityUploadStatus('test-user-id', '42', 'open-id-1')).rejects.toMatchObject({
      disposition: 'auth_required',
      providerOperationId: '42',
    });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('revalidates the active account immediately before starting an upload', async () => {
    mocks.getActiveCOROSTokenSnapshot
      .mockResolvedValueOnce(tokenSnapshot('open-id-1'))
      .mockResolvedValueOnce(tokenSnapshot('open-id-1'))
      .mockResolvedValueOnce(tokenSnapshot('open-id-2'));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    expect(mocks.recordActivitySyncOutboundFingerprint).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('revalidates lifecycle and account state after recording the echo receipt', async () => {
    mocks.getActiveCOROSTokenSnapshot
      .mockResolvedValueOnce(tokenSnapshot('open-id-1'))
      .mockResolvedValueOnce(tokenSnapshot('open-id-1'))
      .mockResolvedValueOnce(tokenSnapshot('open-id-1'))
      .mockResolvedValueOnce(tokenSnapshot('open-id-2'));

    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    expect(mocks.recordActivitySyncOutboundFingerprint).toHaveBeenCalledTimes(1);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('labels malformed initialization responses with the initialization operation', async () => {
    mocks.post.mockResolvedValueOnce('not-json');

    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).rejects.toMatchObject({
      operation: 'activity_upload_init',
      code: 'invalid-provider-response',
    });
  });

  it('rejects unsafe provider identifiers before building multipart content', async () => {
    mocks.getTokenData.mockResolvedValueOnce({ accessToken: 'coros-token', openId: 'open-id-1\r\ninjected' });

    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).rejects.toMatchObject({
      disposition: 'auth_required',
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('blocks deleted users and pending disconnects before provider access', async () => {
    mocks.getUserDeletionGuardState.mockResolvedValueOnce({ ...activeUserGuard, shouldSkip: true });
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).rejects.toMatchObject({
      name: 'COROSActivityUploadSkippedForDeletedUserError',
    });
    expect(mocks.getActiveCOROSTokenSnapshot).not.toHaveBeenCalled();

    mocks.getUserDeletionGuardState.mockResolvedValue(activeUserGuard);
    mocks.isServiceDisconnectPendingForUser.mockResolvedValueOnce(true);
    await expect(uploadActivityFileToCOROS('test-user-id', Buffer.from('fit-data'))).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(mocks.getActiveCOROSTokenSnapshot).not.toHaveBeenCalled();
  });

  it('enforces authentication, App Check, and Pro access', async () => {
    await expect(importActivityToCOROSAPI(toActivityCallableRequest(createMockRequest({ auth: null })))).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    await expect(importActivityToCOROSAPI(toActivityCallableRequest(createMockRequest({ app: null })))).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    mocks.hasProAccess.mockResolvedValueOnce(false);
    await expect(importActivityToCOROSAPI(activityRequest())).rejects.toMatchObject({
      code: 'permission-denied',
      message: PRO_REQUIRED_MESSAGE,
    });
  });

  it('strictly validates base64 and upload size before provider access', async () => {
    await expect(importActivityToCOROSAPI(toActivityCallableRequest(createMockRequest({ data: { file: 'not_base64' } })))).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(importActivityToCOROSAPI(toActivityCallableRequest(createMockRequest({ data: {} })))).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(importActivityToCOROSAPI(activityRequest(Buffer.alloc((20 * 1024 * 1024) + 1)))).rejects.toMatchObject({
      code: 'invalid-argument',
      message: expect.stringContaining('20MB'),
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
