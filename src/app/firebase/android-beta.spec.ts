import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { androidBetaAppCheckToken, prepareAndroidBeta, signInToAndroidBeta } from './android-beta';

const sdk = vi.hoisted(() => ({
  auth: { currentUser: null as null | { uid: string }, authStateReady: vi.fn() },
  beforeAuthStateChanged: vi.fn(),
  getAuth: vi.fn(),
  signOut: vi.fn(),
  signInWithCredential: vi.fn(),
  credential: vi.fn(),
}));
vi.mock('../../environments/environment', () => ({
  environment: { androidBeta: true, firebase: { projectId: 'test-android' } },
}));
vi.mock('firebase/app', () => ({ initializeApp: vi.fn() }));
vi.mock('firebase/auth', () => ({
  ...sdk,
  GoogleAuthProvider: { credential: sdk.credential },
}));

describe('Android beta sign-in boundary', () => {
  const native = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('location', { origin: 'https://localhost' });
    vi.stubGlobal('Capacitor', { getPlatform: () => 'android', nativePromise: native });
    sdk.auth.currentUser = null;
    sdk.getAuth.mockReturnValue(sdk.auth);
    native.mockImplementation((_plugin: string, method: string) => {
      switch (method) {
        case 'getConfiguration': return { expectedFirebaseUid: 'approved-user' };
        case 'appCheckToken': return { token: 'test-app-check', expireTimeMillis: Date.now() + 60_000 };
        case 'signInWithGoogle': return { idToken: 'test-google-token' };
        default: throw new Error('Unexpected native method');
      }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('requires the native Android origin before restoring Firebase Auth', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    await expect(prepareAndroidBeta()).rejects.toThrow('Android Firebase setup required');
    expect(native).not.toHaveBeenCalled();
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('waits for App Check before exposing the restored session', async () => {
    native.mockResolvedValueOnce({ expectedFirebaseUid: 'approved-user' }).mockRejectedValueOnce(new Error('App Check required'));
    await expect(prepareAndroidBeta()).rejects.toThrow('App Check required');
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('passes token refresh requests through to native App Check', async () => {
    await expect(androidBetaAppCheckToken(true)).resolves.toMatchObject({ token: 'test-app-check' });
    await androidBetaAppCheckToken();

    expect(native).toHaveBeenNthCalledWith(1, 'HostedFirebase', 'appCheckToken', { forceRefresh: true });
    expect(native).toHaveBeenNthCalledWith(2, 'HostedFirebase', 'appCheckToken', { forceRefresh: false });
  });

  it('signs out an unexpected restored account and rejects subsequent mismatches', async () => {
    const restored = { uid: 'other-user' };
    sdk.auth.currentUser = restored;
    await prepareAndroidBeta();
    expect(sdk.signOut).toHaveBeenCalledWith(sdk.auth);
    const guard = sdk.beforeAuthStateChanged.mock.calls[0][1] as (user: null | { uid: string }) => void;
    expect(() => guard(restored)).toThrow('Choose the Google account linked to this build');
    expect(() => guard({ uid: 'approved-user' })).not.toThrow();
    expect(() => guard(null)).not.toThrow();
  });

  it('refreshes App Check before opening Google and exchanges the native credential', async () => {
    await prepareAndroidBeta();
    const [auth] = sdk.beforeAuthStateChanged.mock.calls[0];
    native.mockClear();
    sdk.credential.mockReturnValue('credential');
    await signInToAndroidBeta(auth);
    expect(native.mock.calls.map(([, method]) => method)).toEqual(['appCheckToken', 'signInWithGoogle']);
    expect(sdk.credential).toHaveBeenCalledWith('test-google-token');
    expect(sdk.signInWithCredential).toHaveBeenCalledWith(auth, 'credential');
  });
});
