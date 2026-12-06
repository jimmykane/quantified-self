import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { androidBetaAppCheckToken, getAndroidBetaAppCheck, prepareAndroidBeta, signInToAndroidBeta } from './android-beta';

const sdk = vi.hoisted(() => ({
  app: {},
  appCheck: {},
  auth: { currentUser: null as null | { uid: string }, authStateReady: vi.fn() },
  initializeAppCheck: vi.fn(),
  getAppCheckToken: vi.fn(),
  beforeAuthStateChanged: vi.fn(),
  getAuth: vi.fn(),
  signOut: vi.fn(),
  signInWithCredential: vi.fn(),
  credential: vi.fn(),
}));
vi.mock('../../environments/environment', () => ({
  environment: { androidBeta: true, firebase: { projectId: 'test-android' } },
}));
vi.mock('firebase/app', () => ({ initializeApp: () => sdk.app }));
vi.mock('firebase/app-check', () => ({
  CustomProvider: class {
    constructor(readonly options: { getToken: () => Promise<unknown> }) {}
  },
  initializeAppCheck: sdk.initializeAppCheck,
  getToken: sdk.getAppCheckToken,
}));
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
    sdk.initializeAppCheck.mockReturnValue(sdk.appCheck);
    sdk.getAppCheckToken.mockImplementation(() => {
      const { provider } = sdk.initializeAppCheck.mock.lastCall![1];
      return provider.options.getToken();
    });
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
    await expect(prepareAndroidBeta()).rejects.toMatchObject({ code: 'android-beta/app-check' });
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('initializes App Check before Auth revalidates the stored session and reuses the provider', async () => {
    sdk.auth.currentUser = { uid: 'approved-user' };
    let provideToken!: (token: object) => void;
    const pendingToken = new Promise(resolve => { provideToken = resolve; });
    native.mockResolvedValueOnce({ expectedFirebaseUid: 'approved-user' }).mockReturnValueOnce(pendingToken);

    const bootstrap = prepareAndroidBeta();
    await vi.waitFor(() => expect(native).toHaveBeenCalledWith('HostedFirebase', 'appCheckToken', { forceRefresh: false }));
    expect(sdk.initializeAppCheck).toHaveBeenCalledWith(sdk.app, expect.objectContaining({ isTokenAutoRefreshEnabled: true }));
    expect(sdk.getAppCheckToken).toHaveBeenCalledWith(sdk.appCheck, true);
    expect(sdk.getAuth).not.toHaveBeenCalled();
    provideToken({ token: 'test-app-check', expireTimeMillis: Date.now() + 60_000 });
    await bootstrap;

    expect(sdk.getAuth).toHaveBeenCalledWith(sdk.app);
    expect(sdk.auth.authStateReady).toHaveBeenCalled();
    expect(sdk.signOut).not.toHaveBeenCalled();
    expect(getAndroidBetaAppCheck()).toBe(sdk.appCheck);
    await sdk.initializeAppCheck.mock.lastCall![1].provider.options.getToken();
    expect(native).toHaveBeenLastCalledWith('HostedFirebase', 'appCheckToken', { forceRefresh: true });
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
