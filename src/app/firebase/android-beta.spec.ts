import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForAndroidStartup } from './android-startup';
import { androidBetaAppCheckToken, getAndroidBetaAppCheck, getAndroidPackageName, prepareAndroidBeta, signInToAndroidBeta, signInWithAndroidGitHub } from './android-beta';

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
  githubCredential: vi.fn(),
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
  GithubAuthProvider: { credential: sdk.githubCredential },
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
        case 'appCheckToken': return { token: 'test-app-check', expireTimeMillis: Date.now() + 60_000 };
        case 'signInWithGoogle': return { idToken: 'test-google-token' };
        case 'signInWithGitHub': return { accessToken: 'test-github-token' };
        default: throw new Error('Unexpected native method');
      }
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('requires the native Android origin before restoring Firebase Auth', async () => {
    vi.stubGlobal('location', { origin: 'https://example.test' });
    await expect(prepareAndroidBeta()).rejects.toThrow('Android Firebase setup required');
    expect(native).not.toHaveBeenCalled();
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('uses the installed application ID for Android email links', async () => {
    native.mockResolvedValueOnce({ packageName: 'io.quantifiedself.distributionfixture' });
    await expect(getAndroidPackageName()).resolves.toBe('io.quantifiedself.distributionfixture');
    expect(native).toHaveBeenCalledWith('HostedFirebase', 'appPackageName', {});
    native.mockResolvedValueOnce({ packageName: 'io.quantifiedself/app' });
    await expect(getAndroidPackageName()).rejects.toThrow('invalid application ID');
  });

  it('waits for App Check before exposing the restored session', async () => {
    native.mockRejectedValueOnce(new Error('App Check required'));
    await expect(prepareAndroidBeta()).rejects.toMatchObject({ code: 'android-beta/app-check' });
    expect(sdk.getAuth).not.toHaveBeenCalled();
  });

  it('rejects a stalled startup and leaves the App Check gate intact until a token arrives', async () => {
    vi.useFakeTimers();
    let provideToken!: (token: object) => void;
    native.mockReturnValueOnce(new Promise(resolve => { provideToken = resolve; }));
    const failed = expect(waitForAndroidStartup(prepareAndroidBeta())).rejects.toMatchObject({ code: 'android-beta/startup-timeout' });

    await vi.advanceTimersByTimeAsync(20_000);
    await failed;
    expect(sdk.getAuth).not.toHaveBeenCalled();
    provideToken({ token: 'test-app-check', expireTimeMillis: Date.now() + 60_000 });
    await vi.advanceTimersByTimeAsync(0);

    expect(sdk.getAuth).toHaveBeenCalledOnce();
  });

  it('initializes App Check before Auth revalidates the stored session and reuses the provider', async () => {
    const restored = { uid: 'existing-account' };
    sdk.auth.currentUser = restored;
    let provideToken!: (token: object) => void;
    const pendingToken = new Promise(resolve => { provideToken = resolve; });
    native.mockReturnValueOnce(pendingToken);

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
    expect(sdk.beforeAuthStateChanged).not.toHaveBeenCalled();
    expect(sdk.auth.currentUser).toBe(restored);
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

  it('refreshes App Check before opening Google and exchanges the native credential', async () => {
    await prepareAndroidBeta();
    const auth = sdk.getAuth();
    native.mockClear();
    sdk.credential.mockReturnValue('credential');
    await signInToAndroidBeta(auth);
    expect(native.mock.calls.map(([, method]) => method)).toEqual(['appCheckToken', 'signInWithGoogle']);
    expect(sdk.credential).toHaveBeenCalledWith('test-google-token');
    expect(sdk.signInWithCredential).toHaveBeenCalledWith(auth, 'credential');
  });

  it('verifies App Check before exchanging the native GitHub credential', async () => {
    sdk.githubCredential.mockReturnValue('github-credential');
    await signInWithAndroidGitHub(sdk.getAuth());

    expect(native.mock.calls).toEqual([
      ['HostedFirebase', 'appCheckToken', { forceRefresh: false }],
      ['HostedFirebase', 'signInWithGitHub', { resumeOnly: false }],
    ]);
    expect(sdk.githubCredential).toHaveBeenCalledWith('test-github-token');
    expect(sdk.signInWithCredential).toHaveBeenCalledWith(sdk.auth, 'github-credential');
  });

  it('checks for a pending GitHub result without starting sign-in', async () => {
    native.mockResolvedValueOnce({ token: 'test-app-check', expireTimeMillis: Date.now() + 60_000 })
      .mockResolvedValueOnce(undefined);

    await expect(signInWithAndroidGitHub(sdk.getAuth(), true)).resolves.toBeNull();
    expect(native).toHaveBeenLastCalledWith('HostedFirebase', 'signInWithGitHub', { resumeOnly: true });
    expect(sdk.signInWithCredential).not.toHaveBeenCalled();
  });
});
