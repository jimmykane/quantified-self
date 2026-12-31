import { createHash } from 'node:crypto';
import { DecompressionStream as NodeDecompressionStream, ReadableStream as NodeReadableStream } from 'node:stream/web';
import { gzipSync } from 'node:zlib';
import { BehaviorSubject, finalize, of, Observable } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppFitUploadService, OBSERVE_MANUAL_UPLOAD } from './app.fit-upload.service';
import { FirebaseApp } from 'app/firebase/app';
import { Auth } from 'app/firebase/auth';
import { AppCheckReadinessService } from './app-check-readiness.service';
import { environment } from '../../environments/environment';
import { UploadError } from './upload-error';

type Documents = [object | undefined, object | undefined];

describe('AppFitUploadService', () => {
  let service: AppFitUploadService;
  let authMock: any;
  let appMock: any;
  let appCheckReadinessMock: Pick<AppCheckReadinessService, 'getToken'>;
  let fetchMock: any;
  const observeUpload = vi.fn<(uid: string, eventId: string) => Observable<Documents>>();
  const attemptId = '73c71147-c69b-4645-8f8a-7aa0673078dc';
  const receipt = { kind: 'manualUpload', version: 1, attemptId };
  let originalLocalhost: boolean;
  let originalUseFunctionsEmulator: boolean;

  beforeEach(() => {
    originalLocalhost = environment.localhost;
    originalUseFunctionsEmulator = environment.useFunctionsEmulator;
  });

  beforeEach(() => {
    fetchMock = vi.fn();
    observeUpload.mockReset().mockReturnValue(of([undefined, undefined]));
    (globalThis as any).fetch = fetchMock;

    authMock = {
      currentUser: {
        uid: 'upload-owner',
        getIdToken: vi.fn().mockResolvedValue('id-token'),
      },
    };
    appMock = {
      options: {
        projectId: 'quantified-self-io',
      },
    };
    appCheckReadinessMock = {
      getToken: vi.fn().mockResolvedValue('app-check-token'),
    };

    TestBed.configureTestingModule({
      providers: [
        AppFitUploadService,
        { provide: Auth, useValue: authMock },
        { provide: FirebaseApp, useValue: appMock },
        { provide: OBSERVE_MANUAL_UPLOAD, useValue: observeUpload },
        { provide: AppCheckReadinessService, useValue: appCheckReadinessMock },
      ]
    });

    service = TestBed.inject(AppFitUploadService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    environment.localhost = originalLocalhost;
    environment.useFunctionsEmulator = originalUseFunctionsEmulator;
  });

  it('should upload activity bytes with auth, app check, and extension headers', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        activitiesCount: 1,
        uploadLimit: 10,
        uploadCountAfterWrite: 1,
      }),
    });

    const payload = new Uint8Array([1, 2, 3]).buffer;
    const result = await service.uploadActivityFile(payload, 'gpx.gz', 'run.gpx');

    expect(authMock.currentUser.getIdToken).toHaveBeenCalledWith();
    expect(appCheckReadinessMock.getToken).toHaveBeenCalledWith();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:5001/quantified-self-io/europe-west3/uploadActivity',
      expect.objectContaining({
        method: 'POST',
        body: payload,
      }),
    );

    const fetchOptions = fetchMock.mock.calls[0][1];
    const headers = fetchOptions.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer id-token');
    expect(headers.get('X-Firebase-AppCheck')).toBe('app-check-token');
    expect(headers.get('X-File-Extension')).toBe('gpx.gz');
    expect(headers.get('X-Original-Filename')).toBe('run.gpx');
    expect(headers.get('X-Original-Filename-Encoded')).toBe('run.gpx');
    expect(result.eventId).toBe('event-1');
    expect(observeUpload).not.toHaveBeenCalled();
  });

  it.each(['fetch', 'response', 'auth', 'app-check', 'no-abort-controller'])(
    'bounds a stalled %s stage and prevents late upload work', async stage => {
      vi.useFakeTimers();

      if (stage === 'no-abort-controller') vi.stubGlobal('AbortController', undefined);
      let resume!: (value: unknown) => void;
      const stalled = new Promise(resolve => { resume = resolve; });
      const json = vi.fn().mockResolvedValue({ eventId: 'event-1' });
      fetchMock.mockResolvedValue({ ok: true, status: 200, json });

      if (stage === 'auth') authMock.currentUser.getIdToken.mockReturnValue(stalled);
      else if (stage === 'app-check') vi.mocked(appCheckReadinessMock.getToken).mockReturnValue(stalled as Promise<string>);
      else if (stage === 'response') json.mockReturnValue(stalled);
      else fetchMock.mockReturnValue(stalled);

      let error: unknown;
      const upload = service.uploadFitFile(new Uint8Array([1]).buffer).catch(reason => { error = reason; });
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1);
      expect(error).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(error).toMatchObject({ status: 408, code: 'upload_timeout' });
      expect((error as Error).message).toContain('Check your activities before uploading this file again');

      if (stage !== 'auth' && stage !== 'app-check' && stage !== 'no-abort-controller') {
        expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
      }

      resume(stage === 'auth' ? 'late-id-token' : stage === 'app-check' ? 'late-app-check-token' : { eventId: 'late-event' });
      await vi.advanceTimersByTimeAsync(0);
      await upload;

      if (stage === 'auth') expect(appCheckReadinessMock.getToken).not.toHaveBeenCalled();

      if (stage === 'auth' || stage === 'app-check') expect(fetchMock).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(['success', 'failure'])('clears the deadline after %s without retrying', async outcome => {
    vi.useFakeTimers();

    if (outcome === 'success') fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ eventId: 'event-1' }) });
    else fetchMock.mockRejectedValue(new Error('Network unavailable'));

    const upload = service.uploadFitFile(new Uint8Array([1]).buffer);

    if (outcome === 'success') await expect(upload).resolves.toMatchObject({ eventId: 'event-1' });
    else await expect(upload).rejects.toThrow('Network unavailable');
    expect(vi.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  function useWebCrypto() {
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn().mockReturnValue(attemptId),
      subtle: { digest: async (_algorithm: string, input: Uint8Array) =>
        Uint8Array.from(createHash('sha256').update(input).digest()).buffer },
    });
  }

  it('reports the saved activity when Safari loses the upload response before the receipt arrives', async () => {
    vi.useFakeTimers();
    useWebCrypto();
    fetchMock.mockRejectedValue(new TypeError('Load failed'));
    const documents = new BehaviorSubject<Documents>([undefined, undefined]);
    const unsubscribe = vi.fn();
    observeUpload.mockReturnValueOnce(documents.pipe(finalize(unsubscribe)));
    const payload = new Uint8Array([1, 2, 3]);
    const expectedID = createHash('sha256').update('fit:upload-owner:').update(payload).digest('hex');
    const onSaved = vi.fn();
    const upload = service.uploadFitFile(payload.buffer).then(onSaved);

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock.mock.calls[0][1].headers.get('X-Upload-Attempt-Id')).toBe(attemptId);
    documents.next([{}, undefined]);
    await vi.advanceTimersByTimeAsync(4_600);
    expect(onSaved).not.toHaveBeenCalled();
    documents.next([{}, receipt]);
    await upload;

    expect(onSaved).toHaveBeenCalledOnce();
    expect(onSaved).toHaveBeenCalledWith({ eventId: expectedID });
    expect(observeUpload).toHaveBeenCalledExactlyOnceWith('upload-owner', expectedID);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['.GPX.GZ', 'gpx'])('matches server upload identity for gzip data with the %s extension', async extension => {
    useWebCrypto();
    vi.stubGlobal('ReadableStream', NodeReadableStream);
    vi.stubGlobal('DecompressionStream', NodeDecompressionStream);
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new TypeError('Load failed'); } });
    observeUpload.mockReturnValueOnce(of([{}, receipt]));
    const plain = new TextEncoder().encode('<gpx/>');
    const compressed = Uint8Array.from(gzipSync(plain));
    const expectedID = createHash('sha256').update('gpx:upload-owner:').update(plain).digest('hex');

    await expect(service.uploadActivityFile(compressed.buffer, extension, 'example.gpx'))
      .resolves.toEqual({ eventId: expectedID });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('waits for the new receipt when the same file is uploaded twice', async () => {
    vi.useFakeTimers();
    useWebCrypto();
    const previousId = 'eba2aa6c-32a9-4b8c-82f6-172346a3e41f';
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(previousId);
    const bytes = new Uint8Array([1, 2, 3]);
    const eventId = createHash('sha256').update('fit:upload-owner:').update(bytes).digest('hex');
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ eventId }) })
      .mockRejectedValueOnce(new TypeError('Load failed'));
    await service.uploadFitFile(bytes.buffer);

    const documents = new BehaviorSubject<Documents>([{}, { ...receipt, attemptId: previousId }]);
    observeUpload.mockReturnValueOnce(documents);
    const onSaved = vi.fn();
    const upload = service.uploadFitFile(bytes.buffer).then(onSaved);
    await vi.advanceTimersByTimeAsync(0);
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map(([, options]) => options.headers.get('X-Upload-Attempt-Id')))
      .toEqual([previousId, attemptId]);
    documents.next([{}, receipt]);
    await upload;
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({ eventId });
  });

  it.each([{ eventId: '  \t ' }, { eventId: 123 }, {}])('checks the receipt for a malformed success %j', async payload => {
    useWebCrypto();
    fetchMock.mockResolvedValue({ ok: true, json: async () => payload });
    observeUpload.mockReturnValueOnce(of([{}, receipt]));
    const bytes = new Uint8Array([1]);
    const eventId = createHash('sha256').update('fit:upload-owner:').update(bytes).digest('hex');
    await expect(service.uploadFitFile(bytes.buffer)).resolves.toEqual({ eventId });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reports an unconfirmed save when a blank success ID has no matching receipt', async () => {
    useWebCrypto();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ eventId: '  ' }) });
    await expect(service.uploadFitFile(new Uint8Array([1]).buffer))
      .rejects.toMatchObject({ code: 'upload_confirmation_unavailable' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('still uploads without UUID support and never falls back to an old receipt', async () => {
    useWebCrypto();
    vi.mocked(crypto.randomUUID).mockImplementation(() => { throw new Error('Unavailable'); });
    const failure = new TypeError('Load failed');
    fetchMock.mockRejectedValue(failure);
    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toBe(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].headers.has('X-Upload-Attempt-Id')).toBe(false);
    expect(observeUpload).not.toHaveBeenCalled();
  });

  it('skips hashing and confirmation when gzip expands past 30 MiB', async () => {
    useWebCrypto();
    vi.stubGlobal('ReadableStream', NodeReadableStream);
    vi.stubGlobal('DecompressionStream', NodeDecompressionStream);
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const compressed = Uint8Array.from(gzipSync(new Uint8Array(30 * 1024 * 1024 + 1)));
    const failure = new TypeError('Load failed');
    fetchMock.mockRejectedValue(failure);
    await expect(service.uploadActivityFile(compressed.buffer, 'gpx.gz')).rejects.toBe(failure);
    expect(digest).not.toHaveBeenCalled();
    expect(observeUpload).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['no receipt', {}, undefined],
    ['orphaned receipt', undefined, receipt],
    ['legacy receipt', {}, { kind: 'manualUpload', version: 1 }],
    ['previous attempt', {}, { ...receipt, attemptId: 'eba2aa6c-32a9-4b8c-82f6-172346a3e41f' }],
    ['unrelated receipt', {}, { ...receipt, kind: 'other' }],
    ['unknown receipt version', {}, { ...receipt, version: 2 }],
  ])('preserves the original error for %s and bounds the confirmation wait', async (_label, saved, origin) => {
    vi.useFakeTimers();
    useWebCrypto();
    const failure = new TypeError('Load failed');
    fetchMock.mockRejectedValue(failure);
    const unsubscribe = vi.fn();
    const documents = new BehaviorSubject<Documents>([saved, origin]);
    observeUpload.mockReturnValueOnce(documents.pipe(finalize(unsubscribe)));

    const onSettled = vi.fn();

    const result = service.uploadFitFile(new Uint8Array([1]).buffer).catch(error => {
      onSettled();

      return error;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(onSettled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(result).resolves.toBe(failure);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not confirm an upload after the signed-in account changes', async () => {
    vi.useFakeTimers();
    useWebCrypto();
    const failure = new TypeError('Load failed');
    fetchMock.mockRejectedValue(failure);
    const documents = new BehaviorSubject<Documents>([{}, undefined]);
    observeUpload.mockReturnValueOnce(documents);
    const result = service.uploadFitFile(new Uint8Array([1]).buffer).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    authMock.currentUser = { uid: 'other-owner' };
    documents.next([{}, receipt]);

    await expect(result).resolves.toBe(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('preserves a definite upload rejection without checking for a receipt', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'Invalid FIT' }) });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toMatchObject({ status: 400 });
    expect(observeUpload).not.toHaveBeenCalled();
  });

  it('should normalize extension casing and omit blank original filename', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        activitiesCount: 1,
        uploadLimit: 10,
        uploadCountAfterWrite: 1,
      }),
    });

    const payload = new Uint8Array([1, 2, 3]).buffer;
    await service.uploadActivityFile(payload, '  GPX.GZ  ', '   ');

    const fetchOptions = fetchMock.mock.calls[0][1];
    const headers = fetchOptions.headers as Headers;
    expect(headers.get('X-File-Extension')).toBe('gpx.gz');
    expect(headers.get('X-Original-Filename')).toBeNull();
    expect(headers.get('X-Original-Filename-Encoded')).toBeNull();
  });

  it('should percent-encode unicode original filenames into a header-safe value', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        activitiesCount: 1,
        uploadLimit: 10,
        uploadCountAfterWrite: 1,
      }),
    });

    const payload = new Uint8Array([1, 2, 3]).buffer;
    const originalFilename = 'тренировка.fit';

    await service.uploadActivityFile(payload, 'fit', originalFilename);

    const fetchOptions = fetchMock.mock.calls[0][1];
    const headers = fetchOptions.headers as Headers;
    expect(headers.get('X-Original-Filename')).toBeNull();
    expect(headers.get('X-Original-Filename-Encoded')).toBe(encodeURIComponent(originalFilename));
  });

  it('should throw when user is not authenticated', async () => {
    authMock.currentUser = null;

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow('authenticated');
  });

  it('should surface backend error messages', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      json: vi.fn().mockResolvedValue({ error: 'Upload limit reached.' }),
    });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toMatchObject({
      message: 'Upload limit reached.',
      status: 429,
      code: 'quota_exceeded',
    } satisfies Partial<UploadError>);
  });

  it('should preserve backend upload error codes', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({
        error: 'Could not parse uploaded payload.',
        code: 'invalid_payload',
      }),
    });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toMatchObject({
      message: 'Could not parse uploaded payload.',
      status: 400,
      code: 'invalid_payload',
    } satisfies Partial<UploadError>);
  });

  it('should surface account-deletion upload conflicts with their stable code', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({
        error: 'Account deletion is in progress. Please sign in again.',
        code: 'user_deleted_or_deleting',
      }),
    });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toMatchObject({
      message: 'Account deletion is in progress. Please sign in again.',
      status: 409,
      code: 'user_deleted_or_deleting',
    } satisfies Partial<UploadError>);
  });

  it('should provide a friendly message when backend returns non-JSON 500 response', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: vi.fn().mockRejectedValue(new SyntaxError('Unexpected token < in JSON at position 0')),
    });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow(
      'Upload service is temporarily unavailable. Please try again shortly.',
    );
  });

  it('should provide friendly fallback messages for non-JSON 401/429/400 responses', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: vi.fn().mockRejectedValue(new SyntaxError('not json')),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: vi.fn().mockRejectedValue(new SyntaxError('not json')),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: vi.fn().mockRejectedValue(new SyntaxError('not json')),
      });

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow('sign in again');
    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow('Upload limit reached');
    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow('Could not process uploaded file');
  });

  it('should throw when app check token cannot be retrieved', async () => {
    appCheckReadinessMock.getToken = vi.fn().mockRejectedValueOnce(new Error('Could not retrieve App Check token.'));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AppFitUploadService,
        { provide: Auth, useValue: authMock },
        { provide: FirebaseApp, useValue: appMock },
        { provide: OBSERVE_MANUAL_UPLOAD, useValue: observeUpload },
        { provide: AppCheckReadinessService, useValue: appCheckReadinessMock },
      ],
    });
    service = TestBed.inject(AppFitUploadService);

    await expect(service.uploadFitFile(new Uint8Array([1]).buffer)).rejects.toThrow('App Check');
  });

  it('should throw when app check service is not configured', async () => {
    TestBed.resetTestingModule();

    const missingAppCheckReadiness = {
      getToken: vi.fn().mockRejectedValue(new Error('App Check is not configured for this app.')),
    };

    TestBed.configureTestingModule({
      providers: [
        AppFitUploadService,
        { provide: Auth, useValue: authMock },
        { provide: FirebaseApp, useValue: appMock },
        { provide: OBSERVE_MANUAL_UPLOAD, useValue: observeUpload },
        { provide: AppCheckReadinessService, useValue: missingAppCheckReadiness },
      ],
    });
    const serviceWithoutAppCheck = TestBed.inject(AppFitUploadService);

    await expect(serviceWithoutAppCheck.uploadFitFile(new Uint8Array([1]).buffer))
      .rejects
      .toThrow('App Check is not configured');
  });

  it('should throw when firebase project id is missing', async () => {
    appMock.options.projectId = '';
    await expect(service.uploadFitFile(new Uint8Array([1]).buffer))
      .rejects
      .toThrow('project ID');
  });

  it('should throw when extension is empty for uploadActivityFile', async () => {
    await expect(service.uploadActivityFile(new Uint8Array([1]).buffer, '')).rejects.toThrow('extension');
  });

  it('should use production upload URL when functions emulator is disabled', async () => {
    environment.useFunctionsEmulator = false;

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        eventId: 'event-1',
        activitiesCount: 1,
        uploadLimit: 10,
        uploadCountAfterWrite: 1,
      }),
    });

    await service.uploadActivityFile(new Uint8Array([1, 2, 3]).buffer, 'fit');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://europe-west3-quantified-self-io.cloudfunctions.net/uploadActivity',
      expect.any(Object),
    );
  });
});
