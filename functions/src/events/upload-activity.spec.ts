import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { FitBaseType, FitEncoder } from 'fit-file-parser/encoder';
import type { Response } from 'express';
import type { Request } from 'firebase-functions/v2/https';
import { USAGE_LIMITS } from '../../../shared/limits';
import * as logger from 'firebase-functions/logger';
import { ACTIVITY_IDENTITY_CONFLICT_MESSAGE, ActivityIdentityConflictError } from '../shared/activity-identity-conflict';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const hoisted = vi.hoisted(() => {
  const capturedOnRequestOptions = { value: undefined as unknown };
  const capturedFirestoreAdapter = { value: undefined as unknown };
  const capturedStorageAdapter = { value: undefined as unknown };

  const mockOnRequest = vi.fn((options: unknown, handler: unknown) => {
    capturedOnRequestOptions.value = options;

    return handler;
  });

  const mockVerifyIdToken = vi.fn();
  const mockVerifyAppCheckToken = vi.fn();
  const mockEventsCountGet = vi.fn();
  const mockDocSet = vi.fn();
  const mockDocGet = vi.fn();
  const mockStorageSave = vi.fn();
  const mockStorageGetMetadata = vi.fn();
  const mockWriteAllEventData = vi.fn();
  const mockGenerateEventID = vi.fn();
  const mockGenerateActivityID = vi.fn();
  const mockHasProAccess = vi.fn();
  const mockHasBasicAccess = vi.fn();
  const mockAssertEventWriteUserActive = vi.fn();
  const mockSetEventDocumentIfUserActive = vi.fn();

  class MockEventWriteSkippedForDeletedUserError extends Error {
    public readonly name = 'EventWriteSkippedForDeletedUserError';
    public readonly code = 'user_deleted_or_deleting';

    constructor(
      public readonly userID: string,
      public readonly phase: string,
    ) {
      super(`Skipping event write for user ${userID} during ${phase} because the user is missing or deletion is in progress.`);
    }
  }

  const mockEnforceAppCheckFlag = { value: true };
  const mockFITImporter = { getFromArrayBuffer: vi.fn() };
  const mockGPXImporter = { getFromString: vi.fn() };
  const mockTCXImporter = { getFromXML: vi.fn() };
  const mockSuuntoJSONImporter = { getFromJSONString: vi.fn() };
  const mockSuuntoSMLImporter = { getFromXML: vi.fn(), getFromJSONString: vi.fn() };
  const mockServerTimestamp = vi.fn(() => 'SERVER_TIMESTAMP');
  const mockSportsLibVersionToCode = vi.fn(() => 9001004);
  const mockGunzipSync = vi.fn();
  const mockUploadDebugFile = vi.fn();
  const mockPrepareTrainingLoad = vi.fn();

  return {
    capturedOnRequestOptions,
    capturedFirestoreAdapter,
    capturedStorageAdapter,
    mockOnRequest,
    mockVerifyIdToken,
    mockVerifyAppCheckToken,
    mockEventsCountGet,
    mockDocSet,
    mockDocGet,
    mockStorageSave,
    mockStorageGetMetadata,
    mockWriteAllEventData,
    mockGenerateEventID,
    mockGenerateActivityID,
    mockHasProAccess,
    mockHasBasicAccess,
    mockAssertEventWriteUserActive,
    mockSetEventDocumentIfUserActive,
    MockEventWriteSkippedForDeletedUserError,
    mockEnforceAppCheckFlag,
    mockFITImporter,
    mockGPXImporter,
    mockTCXImporter,
    mockSuuntoJSONImporter,
    mockSuuntoSMLImporter,
    mockServerTimestamp,
    mockSportsLibVersionToCode,
    mockGunzipSync,
    mockUploadDebugFile,
    mockPrepareTrainingLoad,
  };
});

vi.mock('node:zlib', async () => {
  const actual = await vi.importActual<typeof import('node:zlib')>('node:zlib');
  hoisted.mockGunzipSync.mockImplementation(actual.gunzipSync as never);

  return {
    ...actual,
    gunzipSync: (...args: Parameters<typeof actual.gunzipSync>) => hoisted.mockGunzipSync(...args),
  };
});

vi.mock('firebase-functions/v2/https', () => ({
  onRequest: hoisted.mockOnRequest,
}));

vi.mock('firebase-admin', () => {
  const firestoreFn = vi.fn(() => ({
    collection: (path: string) => {
      if (path === 'users') {
        return {
          doc: () => ({
            collection: (name: string) => {
              if (name === 'events') {
                return {
                  count: () => ({ get: hoisted.mockEventsCountGet }),
                };
              }
              return {};
            },
          }),
        };
      }
      if (path === 'tmp') {
        return { doc: () => ({ id: 'tmp-generated-id' }) };
      }
      return { doc: () => ({}) };
    },
    doc: (path: string) => ({
      get: () => hoisted.mockDocGet(path),
      set: hoisted.mockDocSet,
    }),
  }));

  Object.assign(firestoreFn, {
    FieldValue: {
      serverTimestamp: hoisted.mockServerTimestamp,
    },
  });

  return {
    auth: () => ({
      verifyIdToken: hoisted.mockVerifyIdToken,
    }),
    appCheck: () => ({
      verifyToken: hoisted.mockVerifyAppCheckToken,
    }),
    firestore: firestoreFn,
    storage: () => ({
      bucket: () => ({
        name: 'test-bucket',
        file: () => ({
          save: hoisted.mockStorageSave,
          getMetadata: hoisted.mockStorageGetMetadata,
        }),
      }),
    }),
  };
});

vi.mock('../utils', async () => ({
  ALLOWED_CORS_ORIGINS: [],
  isFunctionsEmulator: (await import('../shared/callable-policy')).isFunctionsEmulator,
  get ENFORCE_APP_CHECK() {
    return hoisted.mockEnforceAppCheckFlag.value;
  },
  hasProAccess: (...args: unknown[]) => hoisted.mockHasProAccess(...args),
  hasBasicAccess: (...args: unknown[]) => hoisted.mockHasBasicAccess(...args),
  assertEventWriteUserActive: (...args: unknown[]) => hoisted.mockAssertEventWriteUserActive(...args),
  EventWriteSkippedForDeletedUserError: hoisted.MockEventWriteSkippedForDeletedUserError,
  setEventDocumentIfUserActive: (...args: unknown[]) => hoisted.mockSetEventDocumentIfUserActive(...args),
}));

vi.mock('../debug-utils', () => ({
  uploadDebugFile: hoisted.mockUploadDebugFile,
}));

vi.mock('../shared/import-preservation', async importOriginal => ({
  ...await importOriginal<typeof import('../shared/import-preservation')>(),
  prepareImportedEventWrite: hoisted.mockPrepareTrainingLoad,
}));

vi.mock('../shared/event-writer', () => ({
  EventWriter: vi.fn((firestoreAdapter: unknown, storageAdapter: unknown) => {
    hoisted.capturedFirestoreAdapter.value = firestoreAdapter;
    hoisted.capturedStorageAdapter.value = storageAdapter;
    return {
    writeAllEventData: (...args: unknown[]) => hoisted.mockWriteAllEventData(...args),
    };
  }),
}));

vi.mock('../shared/id-generator', () => ({
  generateEventID: (...args: unknown[]) => hoisted.mockGenerateEventID(...args),
  generateActivityID: (...args: unknown[]) => hoisted.mockGenerateActivityID(...args),
}));

vi.mock('@sports-alliance/sports-lib', async importOriginal => ({
  ...await importOriginal<typeof import('@sports-alliance/sports-lib')>(),
  EventImporterFIT: hoisted.mockFITImporter,
  EventImporterGPX: hoisted.mockGPXImporter,
  EventImporterTCX: hoisted.mockTCXImporter,
  EventImporterSuuntoJSON: hoisted.mockSuuntoJSONImporter,
  EventImporterSuuntoSML: hoisted.mockSuuntoSMLImporter,
  ActivityParsingOptions: class ActivityParsingOptions {
    constructor(options: unknown) {
      void options;
    }
  },
}));

vi.mock('../reparse/sports-lib-reparse.service', () => ({
  sportsLibVersionToCode: (...args: unknown[]) => hoisted.mockSportsLibVersionToCode(...args),
}));

vi.mock('../../../shared/functions-manifest', () => ({
  FUNCTIONS_MANIFEST: {
    uploadActivity: { name: 'uploadActivity', region: 'europe-west2' },
  },
}));

import { uploadActivity } from './upload-activity';

type UploadRequestDouble = Pick<Request, 'method' | 'rawBody' | 'header'>;

type UploadResponseDouble = Pick<Response, 'status' | 'json'>;

type MockUploadResponse = UploadResponseDouble & {
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
};

function makeRequest(overrides?: {
  method?: string;
  headers?: Record<string, string | undefined>;
  rawBody?: Buffer;
}): UploadRequestDouble {
  const mergedHeaders: Record<string, string | undefined> = {
    'X-File-Extension': 'fit',
    ...(overrides?.headers || {}),
  };

  const headers = Object.fromEntries(
    Object.entries(mergedHeaders).map(([key, value]) => [key.toLowerCase(), value]),
  );

  return {
    method: overrides?.method || 'POST',
    rawBody: overrides?.rawBody ?? Buffer.from([0x01, 0x02, 0x03]),
    header: (name: string) => headers[name.toLowerCase()],
  };
}

function makeResponse(): MockUploadResponse {
  const json = vi.fn();

  const response = {
    json,
    status: vi.fn(),
  } as MockUploadResponse;

  response.status.mockImplementation(() => response);

  return response;
}

async function invokeUploadActivity(
  request: UploadRequestDouble,
  response: UploadResponseDouble,
): Promise<void> {
  await uploadActivity(request as Request, response as Response);
}

function makeParsedEvent() {
  const activity = { getID: vi.fn(() => null), setID: vi.fn() };

  return {
    startDate: new Date('2026-01-10T10:00:00.000Z'),
    name: '',
    setID: vi.fn(),
    getActivities: vi.fn(() => [activity]),
  };
}

function arrayBufferToBuffer(data: ArrayBuffer): Buffer {
  return Buffer.from(new Uint8Array(data));
}

function expectedUploadEventID(userID: string, payload: Buffer, baseExtension: string): string {
  return createHash('sha256')
    .update(baseExtension)
    .update(':')
    .update(userID)
    .update(':')
    .update(payload)
    .digest('hex');
}

const ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE = 'This file looks like a route/course, not a workout activity. Use route upload for routes.';

describe('uploadActivity', () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.capturedFirestoreAdapter.value = undefined;
    hoisted.capturedStorageAdapter.value = undefined;

    hoisted.mockVerifyIdToken.mockResolvedValue({ uid: 'user-1' });
    hoisted.mockVerifyAppCheckToken.mockResolvedValue({ appId: 'app-id' });
    hoisted.mockEventsCountGet.mockResolvedValue({ data: () => ({ count: 0 }) });
    hoisted.mockWriteAllEventData.mockResolvedValue(undefined);
    hoisted.mockDocSet.mockResolvedValue(undefined);
    hoisted.mockDocGet.mockResolvedValue({ exists: false });
    hoisted.mockStorageSave.mockResolvedValue(undefined);
    hoisted.mockStorageGetMetadata.mockResolvedValue([{ generation: 'storage-generation-1' }]);
    hoisted.mockGenerateEventID.mockResolvedValue('event-1');
    hoisted.mockGenerateActivityID.mockResolvedValue('activity-1');
    hoisted.mockHasProAccess.mockResolvedValue(false);
    hoisted.mockHasBasicAccess.mockResolvedValue(false);
    hoisted.mockAssertEventWriteUserActive.mockResolvedValue(undefined);
    hoisted.mockSetEventDocumentIfUserActive.mockResolvedValue(undefined);
    hoisted.mockEnforceAppCheckFlag.value = true;
    hoisted.mockUploadDebugFile.mockReset().mockResolvedValue(undefined);
    hoisted.mockPrepareTrainingLoad.mockReset().mockResolvedValue(Object.assign(vi.fn(), { sourceWriteId: 'attempt' }));

    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValue(makeParsedEvent());
    hoisted.mockGPXImporter.getFromString.mockResolvedValue(makeParsedEvent());
    hoisted.mockTCXImporter.getFromXML.mockResolvedValue(makeParsedEvent());
    hoisted.mockSuuntoJSONImporter.getFromJSONString.mockResolvedValue(makeParsedEvent());
    hoisted.mockSuuntoSMLImporter.getFromXML.mockResolvedValue(makeParsedEvent());
    hoisted.mockSuuntoSMLImporter.getFromJSONString.mockResolvedValue(makeParsedEvent());
  });

  it('should register with memory and concurrency limits to avoid upload OOM', () => {
    expect(hoisted.capturedOnRequestOptions.value).toEqual(expect.objectContaining({
      memory: '4GiB',
      cpu: 2,
      concurrency: 1,
      timeoutSeconds: 3600,
    }));
  });

  it('should fail closed before parsing or writing when the user deletion guard cannot be verified', async () => {
    hoisted.mockAssertEventWriteUserActive.mockRejectedValueOnce(new Error('deletion guard unavailable'));
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not upload activity.' });
    expect(hoisted.mockFITImporter.getFromArrayBuffer).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockStorageSave).not.toHaveBeenCalled();
    expect(hoisted.mockSetEventDocumentIfUserActive).not.toHaveBeenCalled();
  });

  it('returns a deletion conflict before parsing or writing when the account is deleting', async () => {
    hoisted.mockAssertEventWriteUserActive.mockRejectedValueOnce(
      new hoisted.MockEventWriteSkippedForDeletedUserError('user-1', 'activity_upload_start'),
    );
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      error: 'Account deletion is in progress. Please sign in again.',
      code: 'user_deleted_or_deleting',
    });
    expect(hoisted.mockFITImporter.getFromArrayBuffer).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockStorageSave).not.toHaveBeenCalled();
    expect(hoisted.mockSetEventDocumentIfUserActive).not.toHaveBeenCalled();
  });

  it('returns a review conflict instead of a server failure when saved activity identities cannot be matched', async () => {
    hoisted.mockWriteAllEventData.mockRejectedValueOnce(new ActivityIdentityConflictError());
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({ headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' } }), response);
    expect(response.status).toHaveBeenCalledExactlyOnceWith(409);
    expect(response.json).toHaveBeenCalledExactlyOnceWith({ error: ACTIVITY_IDENTITY_CONFLICT_MESSAGE, code: 'ACTIVITY_IDENTITY_CONFLICT' });
    expect(hoisted.mockSetEventDocumentIfUserActive).not.toHaveBeenCalled();
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('returns a deletion conflict when deletion starts during event persistence', async () => {
    hoisted.mockWriteAllEventData.mockImplementationOnce(async () => {
      const firestoreAdapter = hoisted.capturedFirestoreAdapter.value as {
        setDoc: (path: string[], data: unknown) => Promise<void>;
      };

      await firestoreAdapter.setDoc(['users', 'user-1', 'events', 'event-1'], { name: 'blocked event' });
    });
    hoisted.mockSetEventDocumentIfUserActive.mockRejectedValueOnce(
      new hoisted.MockEventWriteSkippedForDeletedUserError(
        'user-1',
        'activity_upload_writer:users/user-1/events/event-1',
      ),
    );
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      error: 'Account deletion is in progress. Please sign in again.',
      code: 'user_deleted_or_deleting',
    });
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();
  });

  it('returns a deletion conflict when deletion starts during processing metadata persistence', async () => {
    hoisted.mockSetEventDocumentIfUserActive.mockRejectedValueOnce(
      new hoisted.MockEventWriteSkippedForDeletedUserError('user-1', 'activity_upload_processing_metadata'),
    );
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      error: 'Account deletion is in progress. Please sign in again.',
      code: 'user_deleted_or_deleting',
    });
  });

  it('should reject non-POST methods', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({ method: 'GET' }), response);

    expect(response.status).toHaveBeenCalledWith(405);
  });

  it('should reject missing auth header', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
  });

  it('should reject empty bearer token', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer   ',
        'X-Firebase-AppCheck': 'app-check',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ error: 'Missing Firebase ID token.' });
  });

  it('should reject invalid firebase auth tokens', async () => {
    hoisted.mockVerifyIdToken.mockRejectedValueOnce(new Error('invalid token'));
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ error: 'Unauthenticated request.' });
  });

  it('should reject revoked firebase auth tokens with a reauth message', async () => {
    hoisted.mockVerifyIdToken.mockRejectedValueOnce({ code: 'auth/id-token-revoked' });
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
      },
    }), response);

    expect(hoisted.mockVerifyIdToken).toHaveBeenCalledWith('token', true);
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ error: 'Session expired. Please sign in again.' });
  });

  it('should use the verified auth uid for all downstream writes', async () => {
    hoisted.mockVerifyIdToken.mockResolvedValueOnce({ uid: 'verified-user' });
    const response = makeResponse();
    const rawBody = Buffer.from([1, 2, 3, 4]);
    const expectedEventID = expectedUploadEventID('verified-user', rawBody, 'fit');

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename': 'run.fit',
        'X-User-Id': 'spoofed-user',
      },
      rawBody,
    }), response);

    expect(hoisted.mockVerifyIdToken).toHaveBeenCalledWith('token', true);
    expect(hoisted.mockEventsCountGet).toHaveBeenCalledTimes(1);
    expect(hoisted.mockGenerateEventID).not.toHaveBeenCalled();
    expect(hoisted.mockGenerateActivityID).toHaveBeenCalledWith(expectedEventID, 0);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'verified-user',
      expect.anything(),
      expect.objectContaining({
        originalFilename: 'run.fit',
      }),
    );
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
    }));
  });

  it('should reject missing app check header', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(401);
  });

  it.each([
    ['demo-qs-mobile', 'true', 200],
    ['demo-qs-mobile', '', 401],
    ['quantified-self-io', 'true', 401],
    ['quantified-self-io', '', 401],
  ])('scopes the header exemption for %s with FUNCTIONS_EMULATOR=%s to the Android demo', async (
    projectId, emulator, expectedStatus,
  ) => {
    vi.stubEnv('GCLOUD_PROJECT', projectId);
    vi.stubEnv('FUNCTIONS_EMULATOR', emulator);
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(expectedStatus);
    expect(hoisted.mockVerifyIdToken).toHaveBeenCalledWith('token', true);
  });

  it('should reject invalid app check token', async () => {
    hoisted.mockVerifyAppCheckToken.mockRejectedValueOnce(new Error('invalid app check'));
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({ error: 'Invalid App Check token.' });
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
  });

  it('should allow missing app check header when enforcement is disabled', async () => {
    hoisted.mockEnforceAppCheckFlag.value = false;
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockVerifyAppCheckToken).not.toHaveBeenCalled();
  });

  it('should reject unsupported extension', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'pdf',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
  });

  it('should reject requests when no extension can be resolved', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': undefined,
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'File extension is required.' });
  });

  it('should reject filenames without a supported extension when header is missing', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': undefined,
        'X-Original-Filename': 'run',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'File extension is required.' });
  });

  it('should reject unsupported extensions inferred from the filename', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': undefined,
        'X-Original-Filename': 'run.pdf',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Unsupported file extension: pdf. Supported: fit, gpx, tcx, json, sml.' });
  });

  it('should accept lowercase request headers for app check, filename, and extension', async () => {
    const response = makeResponse();

    const request: UploadRequestDouble = {
      method: 'POST',
      rawBody: Buffer.from([0x01, 0x02, 0x03]),
      header: (name: string) => ({
        authorization: 'Bearer token',
        'x-firebase-appcheck': 'app-check',
        'x-file-extension': 'fit',
        'x-original-filename': 'lowercase.fit',
      } as Record<string, string | undefined>)[name],
    };

    await invokeUploadActivity(request, response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockAssertEventWriteUserActive).toHaveBeenCalledWith('user-1', 'activity_upload_start');
    expect(hoisted.mockSetEventDocumentIfUserActive).toHaveBeenCalledWith(
      'user-1',
      'activity_upload_processing_metadata',
      expect.anything(),
      expect.objectContaining({
        processingEntity: 'event',
        sportsLibVersion: expect.any(String),
        sportsLibVersionCode: 9001004,
        processedAt: expect.anything(),
      }),
      { merge: true },
      undefined,
      expect.any(Function),
    );
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ name: 'lowercase' }),
      expect.objectContaining({
        extension: 'fit',
        originalFilename: 'lowercase.fit',
      }),
    );
  });

  it('should infer extension from filename when extension header is missing', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': undefined,
        'X-Original-Filename': 'run.fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockFITImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
  });

  it('should infer fit.gz from filename when extension header is missing', async () => {
    const response = makeResponse();
    const fitBytes = Buffer.from([0x0e, 0x10, 0x01, 0x02, 0x03]);
    const gzippedFit = gzipSync(fitBytes);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': undefined,
        'X-Original-Filename': 'run.fit.gz',
      },
      rawBody: gzippedFit,
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockFITImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.objectContaining({
        extension: 'fit.gz',
        originalFilename: 'run.fit.gz',
      }),
    );
  });

  it('should normalize dotted uppercase extension headers', async () => {
    const response = makeResponse();
    const payload = gzipSync(Buffer.from('<gpx><trk/></gpx>'));

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': '.GPX.GZ',
      },
      rawBody: payload,
    }), response);

    expect(hoisted.mockGPXImporter.getFromString).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should reject empty payload', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
      rawBody: Buffer.alloc(0),
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
  });

  it('should reject payloads larger than 30MB', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
      rawBody: Buffer.alloc((30 * 1024 * 1024) + 1),
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
  });

  it('should enforce free upload limits', async () => {
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: USAGE_LIMITS.free }) });
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(429);
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
    expect(hoisted.mockDocGet).toHaveBeenCalledTimes(1);
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
  });

  it('should allow idempotent overwrite when user is at upload limit', async () => {
    const rawBody = Buffer.from([0x55, 0x44, 0x33, 0x22]);
    const expectedEventID = expectedUploadEventID('user-1', rawBody, 'fit');
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: USAGE_LIMITS.free }) });
    hoisted.mockDocGet.mockResolvedValueOnce({ exists: true });

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check', 'X-File-Extension': 'fit' },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockDocGet).toHaveBeenCalledWith(`users/user-1/events/${expectedEventID}`);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
      uploadCountAfterWrite: USAGE_LIMITS.free,
    }));
  });

  it('should keep uploadCountAfterWrite unchanged when overwriting below upload limit', async () => {
    const rawBody = Buffer.from([0x12, 0x34, 0x56, 0x78]);
    const expectedEventID = expectedUploadEventID('user-1', rawBody, 'fit');
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: USAGE_LIMITS.free - 1 }) });
    hoisted.mockDocGet.mockResolvedValueOnce({ exists: true });

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check', 'X-File-Extension': 'fit' },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockDocGet).toHaveBeenCalledWith(`users/user-1/events/${expectedEventID}`);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
      uploadCountAfterWrite: USAGE_LIMITS.free - 1,
    }));
  });

  it('keeps stale Basic claims at the Starter limit', async () => {
    hoisted.mockHasBasicAccess.mockResolvedValueOnce(true);
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: USAGE_LIMITS.free - 1 }) });

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      uploadLimit: USAGE_LIMITS.free,
      uploadCountAfterWrite: USAGE_LIMITS.free,
    }));
  });

  it('should treat pro users as unlimited', async () => {
    hoisted.mockHasProAccess.mockResolvedValueOnce(true);
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: 250 }) });

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      uploadLimit: null,
      uploadCountAfterWrite: 251,
    }));
  });

  it('should keep uploadCountAfterWrite unchanged for pro overwrites', async () => {
    const rawBody = Buffer.from([0x0a, 0x0b, 0x0c]);
    const expectedEventID = expectedUploadEventID('user-1', rawBody, 'fit');
    hoisted.mockHasProAccess.mockResolvedValueOnce(true);
    hoisted.mockEventsCountGet.mockResolvedValueOnce({ data: () => ({ count: 250 }) });
    hoisted.mockDocGet.mockResolvedValueOnce({ exists: true });

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check', 'X-File-Extension': 'fit' },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockDocGet).toHaveBeenCalledWith(`users/user-1/events/${expectedEventID}`);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
      uploadLimit: null,
      uploadCountAfterWrite: 250,
    }));
  });

  it.each([
    [32, 'fit'], [44, 'fit'], [49, 'fit'], [35, 'fit'], [32, 'fit.gz'],
  ] as const)('explains non-activity FIT type %i in %s without a parser-failure warning or debug copy', async (fileType, extension) => {
    // Synthetic file declarations only; never retain private diagnostic payloads in fixtures.
    const payload = Buffer.from(new FitEncoder().writeMessage(0, [
      { number: 0, size: 1, baseType: FitBaseType.Enum, value: fileType },
    ]).close());

    const sportsLib = await vi.importActual<typeof import('@sports-alliance/sports-lib')>('@sports-alliance/sports-lib');

    const parserError: unknown = await sportsLib.EventImporterFIT.getFromArrayBuffer(
      payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) as ArrayBuffer,
    ).catch((error: unknown) => error);

    expect(parserError).toMatchObject({ code: 'PARSING_LIB_ERROR', message: 'FIT file is not an activity file' });
    hoisted.mockFITImporter.getFromArrayBuffer.mockRejectedValueOnce(parserError);
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': extension, 'X-Original-Filename': 'Private-place-name.fit',
      },
      rawBody: extension === 'fit.gz' ? gzipSync(payload) : payload,
    }), response);

    expect(response.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(response.json).toHaveBeenCalledExactlyOnceWith({
      error: 'This FIT file is not a recorded workout. Please select an activity FIT file instead of monitoring, settings or segment data.',
      code: 'fit_not_activity',
    });
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('[uploadActivity] Rejected non-activity FIT file', {
      userID: 'user-1', payloadSha256: createHash('sha256').update(payload).digest('hex'),
      resolvedExtension: extension, fitEnvelopeReason: 'valid', reason: 'fit_not_activity',
    });
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('Private-place-name');
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockSetEventDocumentIfUserActive).not.toHaveBeenCalled();
    expect(hoisted.mockStorageSave).not.toHaveBeenCalled();
  });

  it.each([
    ['fit', 'PARSING_LIB_ERROR', 'FIT file is not an activity file: private details'],
    ['fit', 'other_error', 'FIT file is not an activity file'],
    ['gpx', 'PARSING_LIB_ERROR', 'FIT file is not an activity file'],
  ])('keeps unexpected parser failures diagnostic: %s / %s / %s', async (extension, code, message) => {
    const error = Object.assign(new Error(message), { code });
    const importer = extension === 'fit' ? hoisted.mockFITImporter.getFromArrayBuffer : hoisted.mockGPXImporter.getFromString;
    importer.mockRejectedValueOnce(error);
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check', 'X-File-Extension': extension },
    }), response);

    expect(response.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(response.json).toHaveBeenCalledExactlyOnceWith({ error: 'Could not parse uploaded payload.' });
    expect(logger.warn).toHaveBeenCalledWith('[uploadActivity] Activity parsing failed', expect.any(Object));
    expect(logger.info).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('private details');
    expect(hoisted.mockUploadDebugFile).toHaveBeenCalledOnce();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
  });

  it('should map FIT parser failures to 400', async () => {
    hoisted.mockFITImporter.getFromArrayBuffer.mockRejectedValueOnce(new Error('bad fit'));
    const rawBody = Buffer.alloc(18);
    rawBody.writeUInt8(12, 0);
    rawBody.writeUInt32LE(4, 4);
    rawBody.write('.FIT', 8);
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename': 'Private-place-name.fit',
      },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(logger.warn).toHaveBeenCalledWith('[uploadActivity] Activity parsing failed', expect.objectContaining({
      format: 'fit', payloadBytes: rawBody.length, sportsLibVersion: expect.any(String),
      errorMessage: 'Unclassified parser error; message withheld.',
      userID: 'user-1',
      payloadSha256: createHash('sha256').update(rawBody).digest('hex'),
      fitEnvelopeReason: 'valid',
    }));
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('Private-place-name');
    expect(hoisted.mockUploadDebugFile).toHaveBeenCalledExactlyOnceWith(
      rawBody, 'fit', createHash('sha256').update(rawBody).digest('hex'), 'manualUpload', 'user-1',
    );
    expect(hoisted.mockAssertEventWriteUserActive).toHaveBeenCalledWith('user-1', 'activity_upload_debug_file');
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
  });

  it.each(['fit', 'fit.gz'])('retains original gzip bytes with the parser digest when the declared extension is %s', async extension => {
    const payload = Buffer.from('synthetic sessionless FIT');
    const rawBody = gzipSync(payload);
    hoisted.mockVerifyIdToken.mockResolvedValueOnce({ uid: 'verified-user' });
    hoisted.mockFITImporter.getFromArrayBuffer.mockRejectedValueOnce(
      Object.assign(new Error('No activities found'), { code: 'EVENT_EMPTY_ERROR' }),
    );
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': extension, 'X-Original-Filename': '../../Private-place-name.fit.gz',
        'X-User-Id': 'spoofed-user',
      },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not parse uploaded payload.' });
    expect(hoisted.mockUploadDebugFile).toHaveBeenCalledExactlyOnceWith(
      rawBody, 'fit.gz', createHash('sha256').update(payload).digest('hex'), 'manualUpload', 'verified-user',
    );
    expect(arrayBufferToBuffer(hoisted.mockFITImporter.getFromArrayBuffer.mock.calls[0][0])).toEqual(payload);
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('Private-place-name');
  });

  it('keeps the parser HTTP 400 when debug capture rejects without logging the raw storage error', async () => {
    hoisted.mockFITImporter.getFromArrayBuffer.mockRejectedValueOnce(new Error('bad fit'));
    hoisted.mockUploadDebugFile.mockRejectedValueOnce(new Error('Private storage details'));
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not parse uploaded payload.' });
    expect(logger.warn).toHaveBeenCalledWith(
      '[uploadActivity] Could not retain rejected upload for debugging',
      expect.objectContaining({ userID: 'user-1', payloadSha256: expect.any(String) }),
    );
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('Private storage details');
    expect(logger.error).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
  });

  it.each(['deleted', 'guard unavailable'])('skips debug capture if the account becomes %s during parsing', async reason => {
    hoisted.mockFITImporter.getFromArrayBuffer.mockRejectedValueOnce(new Error('bad fit'));
    hoisted.mockAssertEventWriteUserActive.mockResolvedValueOnce(undefined).mockRejectedValueOnce(
      reason === 'deleted'
        ? new hoisted.MockEventWriteSkippedForDeletedUserError('user-1', 'activity_upload_debug_file')
        : new Error('guard read failed'),
    );
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not parse uploaded payload.' });
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
  });

  it('should fingerprint the same rejected FIT bytes across account IDs', async () => {
    const rawBody = Buffer.from([0x01, 0x02, 0x03]);
    hoisted.mockVerifyIdToken
      .mockResolvedValueOnce({ uid: 'old-user' })
      .mockResolvedValueOnce({ uid: 'new-user' });
    hoisted.mockFITImporter.getFromArrayBuffer
      .mockRejectedValueOnce(new Error('bad fit'))
      .mockRejectedValueOnce(new Error('bad fit'));

    for (let attempt = 0; attempt < 2; attempt++) {
      const response = makeResponse();
      await invokeUploadActivity(makeRequest({
        headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
        rawBody,
      }), response);
      expect(response.status).toHaveBeenCalledWith(400);
    }

    const warnings = vi.mocked(logger.warn).mock.calls.map(([, details]) => details as {
      userID: string;
      payloadSha256: string;
    });

    expect(warnings.map(({ userID }) => userID)).toEqual(['old-user', 'new-user']);
    expect(warnings.map(({ payloadSha256 }) => payloadSha256)).toEqual([
      createHash('sha256').update(rawBody).digest('hex'),
      createHash('sha256').update(rawBody).digest('hex'),
    ]);
    expect(hoisted.mockUploadDebugFile).toHaveBeenNthCalledWith(
      1, rawBody, 'fit', createHash('sha256').update(rawBody).digest('hex'), 'manualUpload', 'old-user',
    );
    expect(hoisted.mockUploadDebugFile).toHaveBeenNthCalledWith(
      2, rawBody, 'fit', createHash('sha256').update(rawBody).digest('hex'), 'manualUpload', 'new-user',
    );
  });

  it('logs both failed JSON attempts in one warning while retaining the 400 response', async () => {
    const primary = new TypeError("Cannot read properties of undefined (reading 'Device')");
    primary.stack = 'TypeError\n at parse (/private/node_modules/@sports-alliance/sports-lib/lib/cjs/events/adapters/importers/suunto/importer.suunto.json.js:129:134)';
    const fallback = new TypeError("Cannot read properties of undefined (reading 'filter')");
    fallback.stack = 'TypeError\n at parse (/private/node_modules/@sports-alliance/sports-lib/lib/cjs/events/adapters/importers/suunto/importer.suunto.sml.js:81:36)';
    hoisted.mockSuuntoJSONImporter.getFromJSONString.mockRejectedValueOnce(primary);
    hoisted.mockSuuntoSMLImporter.getFromJSONString.mockRejectedValueOnce(fallback);
    const rawBody = Buffer.from('{"name":"Private-place-name"}');
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'json', 'X-Original-Filename': 'Private-place-name.json',
      },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not parse uploaded payload.' });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('[uploadActivity] Activity parsing failed', expect.objectContaining({
      userID: 'user-1', format: 'json', payloadBytes: rawBody.length,
      payloadSha256: createHash('sha256').update(rawBody).digest('hex'),
      jsonParserAttempts: [
        expect.objectContaining({ parser: 'suunto_json', stage: 'primary', reason: 'missing_device_log', errorMessageFingerprint: expect.any(String) }),
        expect.objectContaining({ parser: 'suunto_sml_json', stage: 'fallback', reason: 'missing_top_level_samples', errorMessageFingerprint: expect.any(String) }),
      ],
    }));
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('Private-place-name');
    expect(logger.error).not.toHaveBeenCalled();
    expect(hoisted.mockUploadDebugFile).toHaveBeenCalledExactlyOnceWith(
      rawBody, 'json', createHash('sha256').update(rawBody).digest('hex'), 'manualUpload', 'user-1',
    );
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockStorageSave).not.toHaveBeenCalled();
  });

  it('should reject route-only GPX files before writing event data', async () => {
    hoisted.mockGPXImporter.getFromString.mockRejectedValueOnce(
      new Error('No activities found in GPX; use importRoutesFromGPX for routes'),
    );

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'gpx',
      },
      rawBody: Buffer.from('<gpx><rte></rte></gpx>'),
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE, code: 'route_file_in_activity_upload' });
    expect(logger.warn).toHaveBeenCalledWith('[uploadActivity] Rejected route/course file submitted to activity upload', expect.objectContaining({
      userID: 'user-1',
      payloadSha256: createHash('sha256').update('<gpx><rte></rte></gpx>').digest('hex'),
      resolvedExtension: 'gpx',
      reason: 'route_only',
    }));
    expect(hoisted.mockGenerateActivityID).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();
    expect(hoisted.mockUploadDebugFile).not.toHaveBeenCalled();
  });

  it('should reject parsed route activities before assigning ids or writing event data', async () => {
    const routeActivity = {
      type: 'Route',
      getID: vi.fn(() => null),
      setID: vi.fn(),
    };

    const event = {
      startDate: new Date('2026-01-10T10:00:00.000Z'),
      name: '',
      setID: vi.fn(),
      getActivities: vi.fn(() => [routeActivity]),
    };

    hoisted.mockGPXImporter.getFromString.mockResolvedValueOnce(event);

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'gpx',
      },
      rawBody: Buffer.from('<gpx><trk></trk></gpx>'),
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE, code: 'route_file_in_activity_upload' });
    expect(event.setID).not.toHaveBeenCalled();
    expect(routeActivity.setID).not.toHaveBeenCalled();
    expect(hoisted.mockGenerateActivityID).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();
  });

  it('should reject parsed course activities from activity upload files', async () => {
    const courseActivity = {
      getID: vi.fn(() => null),
      setID: vi.fn(),
      toJSON: vi.fn(() => ({ activityType: 'Course' })),
    };

    const event = {
      startDate: new Date('2026-01-10T10:00:00.000Z'),
      name: '',
      setID: vi.fn(),
      getActivities: vi.fn(() => [courseActivity]),
    };

    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValueOnce(event);

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
      rawBody: Buffer.from([0x01, 0x02, 0x03]),
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: ROUTE_OR_COURSE_ACTIVITY_UPLOAD_ERROR_MESSAGE, code: 'route_file_in_activity_upload' });
    expect(courseActivity.setID).not.toHaveBeenCalled();
    expect(hoisted.mockWriteAllEventData).not.toHaveBeenCalled();
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();
  });

  it('should return 500 on persistence failures', async () => {
    hoisted.mockWriteAllEventData.mockRejectedValueOnce(new Error('write failed'));
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' },
    }), response);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(hoisted.mockSetEventDocumentIfUserActive).not.toHaveBeenCalled();
  });

  it.each([
    ['73c71147-c69b-4645-8f8a-7aa0673078dc', '73c71147-c69b-4645-8f8a-7aa0673078dc'],
    ['malformed', null],
  ])('records only a valid attempt ID when re-uploading an existing event (%s)', async (header, attemptId) => {
    hoisted.mockDocGet.mockResolvedValue({ exists: true });
    const response = makeResponse();
    const rawBody = Buffer.from([1, 2, 3]);
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'x-upload-attempt-id': header,
      },
      rawBody,
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedUploadEventID('user-1', rawBody, 'fit'),
      uploadCountAfterWrite: 0,
    }));
    expect(hoisted.mockSetEventDocumentIfUserActive).toHaveBeenLastCalledWith(
      'user-1', 'activity_upload_origin_metadata', expect.anything(),
      { kind: 'manualUpload', version: 1, attemptId }, { merge: true }, undefined, expect.any(Function),
    );
  });

  it('should persist parsed FIT and return response', async () => {
    const response = makeResponse();
    const rawBody = Buffer.from([1, 2, 3, 4]);
    const expectedEventID = expectedUploadEventID('user-1', rawBody, 'fit');

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename': 'run.fit',
        'X-File-Extension': 'fit',
      },
      rawBody,
    }), response);

    expect(hoisted.mockGenerateEventID).not.toHaveBeenCalled();
    expect(hoisted.mockGenerateActivityID).toHaveBeenCalledWith(expectedEventID, 0);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.objectContaining({
        extension: 'fit',
        originalFilename: 'run.fit',
      }),
    );
    expect(hoisted.mockSetEventDocumentIfUserActive).toHaveBeenCalledWith(
      'user-1',
      'activity_upload_origin_metadata',
      expect.anything(),
      { kind: 'manualUpload', version: 1, attemptId: null },
      { merge: true },
      undefined,
      expect.any(Function),
    );
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
      activitiesCount: 1,
      uploadLimit: USAGE_LIMITS.free,
      uploadCountAfterWrite: 1,
    }));
  });

  it('should preserve an existing event name when filename stem is empty', async () => {
    const response = makeResponse();
    const event = makeParsedEvent();
    event.name = 'keep-me';
    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValueOnce(event);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename': '   .fit',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(event.name).toBe('keep-me');
  });

  it('should preserve an existing event name when the filename is only whitespace', async () => {
    const response = makeResponse();
    const event = makeParsedEvent();
    event.name = 'keep-me';
    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValueOnce(event);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename': '   ',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(event.name).toBe('keep-me');
  });

  it('should decode percent-encoded original filenames from the request header', async () => {
    const response = makeResponse();
    const event = makeParsedEvent();
    event.name = 'keep-me';
    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValueOnce(event);
    const originalFilename = 'тренировка.fit';

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-Original-Filename-Encoded': encodeURIComponent(originalFilename),
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(event.name).toBe('тренировка');
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.objectContaining({
        originalFilename,
      }),
    );
  });

  it('should not regenerate activity ids when the parser already provided them', async () => {
    const response = makeResponse();
    const activity = { getID: vi.fn(() => 'existing-activity-id'), setID: vi.fn() };

    const event = {
      startDate: new Date('2026-01-10T10:00:00.000Z'),
      name: '',
      setID: vi.fn(),
      getActivities: vi.fn(() => [activity]),
    };

    hoisted.mockFITImporter.getFromArrayBuffer.mockResolvedValueOnce(event);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(hoisted.mockGenerateActivityID).not.toHaveBeenCalled();
    expect(activity.setID).not.toHaveBeenCalled();
  });

  it('should parse gzip GPX payload and persist compressed extension', async () => {
    const response = makeResponse();
    const payload = gzipSync(Buffer.from('<gpx><trk/></gpx>'));

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'gpx.gz',
        'X-Original-Filename': 'morning.gpx',
      },
      rawBody: payload,
    }), response);

    expect(hoisted.mockGPXImporter.getFromString).toHaveBeenCalledTimes(1);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.objectContaining({
        extension: 'gpx.gz',
        originalFilename: 'morning.gpx',
      }),
    );
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should parse TCX payloads through TCX importer', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'tcx',
      },
      rawBody: Buffer.from('<TrainingCenterDatabase></TrainingCenterDatabase>'),
    }), response);

    expect(hoisted.mockTCXImporter.getFromXML).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should parse Suunto JSON payloads without fallback when primary parser succeeds', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'json',
      },
      rawBody: Buffer.from('{"activity":"ok"}'),
    }), response);

    expect(hoisted.mockSuuntoJSONImporter.getFromJSONString).toHaveBeenCalledTimes(1);
    expect(hoisted.mockSuuntoSMLImporter.getFromJSONString).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should parse SML payloads through SML importer', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'sml',
      },
      rawBody: Buffer.from('<sml><entry/></sml>'),
    }), response);

    expect(hoisted.mockSuuntoSMLImporter.getFromXML).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should decompress gzip FIT payload even when extension is fit (no .gz suffix)', async () => {
    const response = makeResponse();
    const fitBytes = Buffer.from([0x0e, 0x10, 0x01, 0x02, 0x03]);
    const gzippedFit = gzipSync(fitBytes);
    const expectedEventID = expectedUploadEventID('user-1', fitBytes, 'fit');

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
        'X-Original-Filename': 'run.fit',
      },
      rawBody: gzippedFit,
    }), response);

    expect(hoisted.mockFITImporter.getFromArrayBuffer).toHaveBeenCalledTimes(1);
    const parsedPayload = hoisted.mockFITImporter.getFromArrayBuffer.mock.calls[0][0] as ArrayBuffer;
    expect(arrayBufferToBuffer(parsedPayload)).toEqual(fitBytes);
    expect(hoisted.mockWriteAllEventData).toHaveBeenCalledWith(
      'user-1',
      expect.anything(),
      expect.objectContaining({
        extension: 'fit.gz',
        originalFilename: 'run.fit',
      }),
    );
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: expectedEventID,
    }));
  });

  it('should derive different event ids for the same payload across verified users', async () => {
    const rawBody = Buffer.from([0x09, 0x08, 0x07, 0x06]);
    const firstResponse = makeResponse();
    const secondResponse = makeResponse();
    hoisted.mockVerifyIdToken
      .mockResolvedValueOnce({ uid: 'user-a' })
      .mockResolvedValueOnce({ uid: 'user-b' });

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token-a',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
        'X-Original-Filename': 'shared.fit',
      },
      rawBody,
    }), firstResponse);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token-b',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
        'X-Original-Filename': 'shared.fit',
      },
      rawBody,
    }), secondResponse);

    const firstEventID = expectedUploadEventID('user-a', rawBody, 'fit');
    const secondEventID = expectedUploadEventID('user-b', rawBody, 'fit');

    expect(firstEventID).not.toBe(secondEventID);
    expect(firstResponse.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: firstEventID,
    }));
    expect(secondResponse.json).toHaveBeenCalledWith(expect.objectContaining({
      eventId: secondEventID,
    }));
  });

  it('should return 400 when fit payload has gzip magic but is not valid gzip data', async () => {
    const response = makeResponse();

    const invalidGzipLikeFit = Buffer.from([
      0x1f, 0x8b, // gzip magic
      0x08, 0x00, 0x00, 0x00, 0x00, 0x00, // looks like gzip header start
      0xff, 0xff, 0x00, 0x01, // invalid/truncated payload
    ]);

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
      rawBody: invalidGzipLikeFit,
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({ error: 'Could not decompress uploaded payload.' });
    expect(hoisted.mockFITImporter.getFromArrayBuffer).not.toHaveBeenCalled();
  });

  it('should return 400 when gzip payload expands beyond decompression safety limit', async () => {
    const response = makeResponse();
    const compressedBomb = gzipSync(Buffer.from('compressed payload'));
    const tooLargeError = new Error('too large') as Error & { code: string };
    tooLargeError.code = 'ERR_BUFFER_TOO_LARGE';
    hoisted.mockGunzipSync.mockImplementationOnce(() => {
      throw tooLargeError;
    });

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
      rawBody: compressedBomb,
    }), response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      error: 'File is too large after decompression. Maximum decompressed size is 512MB.',
    });
    expect(hoisted.mockGunzipSync).toHaveBeenCalledWith(compressedBomb, {
      maxOutputLength: 512 * 1024 * 1024,
    });
    expect(hoisted.mockFITImporter.getFromArrayBuffer).not.toHaveBeenCalled();
  });

  it('should fallback to SML parser when Suunto JSON parser fails', async () => {
    hoisted.mockSuuntoJSONImporter.getFromJSONString.mockRejectedValueOnce(new Error('bad json'));

    const response = makeResponse();
    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'json',
      },
      rawBody: Buffer.from('{"foo":"bar"}'),
    }), response);

    expect(hoisted.mockSuuntoJSONImporter.getFromJSONString).toHaveBeenCalledTimes(1);
    expect(hoisted.mockSuuntoSMLImporter.getFromJSONString).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('should expose working adapters to EventWriter', async () => {
    const response = makeResponse();

    await invokeUploadActivity(makeRequest({
      headers: {
        Authorization: 'Bearer token',
        'X-Firebase-AppCheck': 'app-check',
        'X-File-Extension': 'fit',
      },
    }), response);

    expect(response.status).toHaveBeenCalledWith(200);

    const firestoreAdapter = hoisted.capturedFirestoreAdapter.value as {
      setDoc(path: string[], data: unknown): Promise<void>;
      createBlob(data: Uint8Array): unknown;
      generateID(): string;
    };

    const storageAdapter = hoisted.capturedStorageAdapter.value as {
      uploadFile(path: string, data: unknown): Promise<void>;
      getBucketName(): string;
    };

    expect(firestoreAdapter).toBeTruthy();
    expect(storageAdapter).toBeTruthy();

    await firestoreAdapter.setDoc(['users', 'user-1', 'events', 'adapter-test'], { ok: true });
    expect(hoisted.mockSetEventDocumentIfUserActive).toHaveBeenCalledWith(
      'user-1',
      'activity_upload_writer:users/user-1/events/adapter-test',
      expect.anything(),
      { ok: true },
      undefined,
      expect.any(Function),
      expect.any(Function),
    );

    await firestoreAdapter.setDoc(['users', 'user-1', 'activities', 'activity-test'], { ok: true });
    expect(hoisted.mockSetEventDocumentIfUserActive).toHaveBeenCalledWith(
      'user-1',
      'activity_upload_writer:users/user-1/activities/activity-test',
      expect.anything(),
      { ok: true },
      undefined,
      expect.any(Function),
      expect.any(Function),
    );
    expect(hoisted.mockDocSet).not.toHaveBeenCalled();

    expect(firestoreAdapter.createBlob(Uint8Array.from([7, 8, 9]))).toEqual(Buffer.from([7, 8, 9]));
    expect(firestoreAdapter.generateID()).toBe('tmp-generated-id');

    await expect(storageAdapter.uploadFile('users/user-1/events/adapter-test/original.fit', Buffer.from([0xaa])))
      .resolves.toEqual({
        path: expect.stringMatching(/^users\/user-1\/events\/adapter-test\/sources\/[a-f0-9]{64}\/original\.fit$/),
        generation: 'storage-generation-1',
      });
    expect(hoisted.mockAssertEventWriteUserActive).toHaveBeenCalledWith(
      'user-1',
      'activity_upload_original_file:users/user-1/events/adapter-test/original.fit',
    );
    expect(hoisted.mockStorageSave).toHaveBeenCalledWith(Buffer.from([0xaa]), {
      validation: 'crc32c',
      metadata: { crc32c: expect.any(String) },
    });
    expect(hoisted.mockStorageGetMetadata).toHaveBeenCalled();
    expect(storageAdapter.getBucketName()).toBe('test-bucket');

    hoisted.mockStorageSave.mockClear();
    hoisted.mockAssertEventWriteUserActive.mockRejectedValueOnce(new Error('deletion in progress'));
    await expect(storageAdapter.uploadFile(
      'users/user-1/events/adapter-test/original.fit',
      Buffer.from([0xbb]),
    )).rejects.toThrow('deletion in progress');
    expect(hoisted.mockStorageSave).not.toHaveBeenCalled();
  });

  it('uses atomic import preparation and applies live edit preservation to both document kinds', async () => {
    const response = makeResponse();
    await invokeUploadActivity(makeRequest({ headers: { Authorization: 'Bearer token', 'X-Firebase-AppCheck': 'app-check' } }), response);

    const adapter = hoisted.capturedFirestoreAdapter.value as {
      prepareTrainingLoad: (event: unknown) => Promise<unknown>;
      setDoc: (path: string[], data: unknown) => Promise<void>;
    };

    const parsed = { ...makeParsedEvent(), getID: () => 'saved' };
    await adapter.prepareTrainingLoad(parsed);
    expect(hoisted.mockPrepareTrainingLoad).toHaveBeenCalledWith('user-1', parsed);

    for (const kind of ['events', 'activities']) {
      await adapter.setDoc(['users', 'user-1', kind, 'saved'], { creator: { name: 'Parsed' } });
      const transform = hoisted.mockSetEventDocumentIfUserActive.mock.calls.at(-1)![5] as (incoming: object, saved: object) => object;
      expect(transform(kind === 'events' ? { name: 'File' } : { type: 'Yoga', creator: { name: 'Parsed' } },
        kind === 'events' ? { name: 'Edited', description: 'Saved', tags: ['Tag'] } : { type: 'Stretching', creator: { name: 'Edited watch' } }))
        .toMatchObject(kind === 'events' ? { name: 'Edited', description: 'Saved', tags: ['Tag'] } : { type: 'Yoga', creator: { name: 'Edited watch' } });
    }

    hoisted.mockPrepareTrainingLoad.mockRejectedValueOnce(new Error('deleted or superseded'));
    await expect(adapter.prepareTrainingLoad(parsed)).rejects.toThrow('deleted or superseded');
  });


});
