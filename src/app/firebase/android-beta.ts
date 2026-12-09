import { initializeApp } from 'firebase/app';
import { CustomProvider, getToken, initializeAppCheck } from 'firebase/app-check';
import type { AppCheck } from 'firebase/app-check';
import { getAuth, GithubAuthProvider, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import { environment } from '../../environments/environment';
import { isAndroidBeta } from '../../environments/android-beta-profile';

export { isAndroidBeta } from '../../environments/android-beta-profile';

let androidAppCheck: AppCheck | undefined;
const startupAppCheckTimeoutMs = 20_000;

type NativeResult = Record<string, unknown>;
type ListenerHandle = { remove(): Promise<void> };
type AppLinkEvent = 'emailSignInLinkAvailable' | 'providerReturnLinkAvailable';
type NativeBridge = {
  getPlatform?: () => string;
  nativePromise?: (plugin: string, method: string, options: object) => Promise<NativeResult | undefined>;
  Plugins?: { HostedFirebase?: {
    addListener(event: AppLinkEvent, listener: () => void): ListenerHandle | Promise<ListenerHandle>;
  } };
};

function nativeBridge(): NativeBridge {
  const bridge = (globalThis as typeof globalThis & { Capacitor?: NativeBridge }).Capacitor;
  if (globalThis.location?.origin !== 'https://localhost'
      || bridge?.getPlatform?.() !== 'android' || !bridge.nativePromise) {
    throw new Error('Android Firebase setup required.');
  }
  return bridge;
}

async function callNative(method: string, options = {}): Promise<NativeResult> {
  return (await nativeBridge().nativePromise!('HostedFirebase', method, options)) ?? {};
}

export async function getAndroidPackageName(): Promise<string> {
  const { packageName } = await callNative('appPackageName');
  if (typeof packageName !== 'string' || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageName)) {
    throw new Error('Android Firebase returned an invalid application ID.');
  }
  return packageName;
}

export async function androidBetaAppCheckToken(forceRefresh = false): Promise<{ token: string; expireTimeMillis: number }> {
  const { token, expireTimeMillis } = await callNative('appCheckToken', { forceRefresh });
  if (typeof token !== 'string' || !token || typeof expireTimeMillis !== 'number'
      || !Number.isFinite(expireTimeMillis) || expireTimeMillis <= Date.now()) {
    throw new Error('Android Firebase App Check setup required.');
  }
  return { token, expireTimeMillis };
}

export function getAndroidBetaAppCheck(): AppCheck {
  if (!androidAppCheck) throw new Error('Android Firebase App Check setup required.');
  return androidAppCheck;
}

export async function prepareAndroidBeta(): Promise<void> {
  if (!isAndroidBeta) return;
  nativeBridge();
  const app = initializeApp(environment.firebase);
  let firstTokenRequest = true;
  const appCheck = initializeAppCheck(app, {
    provider: new CustomProvider({
      getToken: () => {
        const forceRefresh = !firstTokenRequest;
        firstTokenRequest = false;
        return androidBetaAppCheckToken(forceRefresh);
      },
    }),
    isTokenAutoRefreshEnabled: true,
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    performance.mark?.('qs-startup:device-check-start');
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Device verification timed out.')), startupAppCheckTimeoutMs);
    });
    await Promise.race([getToken(appCheck, true), deadline]);
    performance.mark?.('qs-startup:device-check-ready');
  } catch {
    throw Object.assign(new Error('Android device verification failed.'), { code: 'android-beta/app-check' });
  } finally {
    clearTimeout(timeout);
  }
  androidAppCheck = appCheck;

  // Auth revalidates the stored session at startup. Its requests need App Check immediately.
  await getAuth(app).authStateReady();
  performance.mark?.('qs-startup:session-ready');
}

export async function getAndroidGoogleCredential() {
  await androidBetaAppCheckToken();
  const { idToken } = await callNative('signInWithGoogle');
  if (typeof idToken !== 'string' || !idToken) throw new Error('Google sign-in returned an invalid credential.');
  return GoogleAuthProvider.credential(idToken);
}

export async function signInToAndroidBeta(auth: Auth) {
  return signInWithCredential(auth, await getAndroidGoogleCredential());
}

export async function getAndroidGitHubCredential(resumeOnly = false) {
  await androidBetaAppCheckToken();
  const { accessToken } = await callNative('signInWithGitHub', { resumeOnly });
  if (resumeOnly && accessToken === undefined) return null;
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('GitHub sign-in returned an invalid credential.');
  return GithubAuthProvider.credential(accessToken);
}

export async function signInWithAndroidGitHub(auth: Auth, resumeOnly = false) {
  const credential = await getAndroidGitHubCredential(resumeOnly);
  return credential ? signInWithCredential(auth, credential) : null;
}

export async function listenForAndroidAppLink(event: AppLinkEvent, listener: () => void): Promise<ListenerHandle> {
  const plugin = nativeBridge().Plugins?.HostedFirebase;
  if (!plugin) throw new Error('Android App Links are unavailable.');
  return plugin.addListener(event, listener);
}

export async function takeAndroidAppLink(method: 'takeEmailSignInLink' | 'takeProviderReturnLink'): Promise<string | null> {
  const { link } = await callNative(method);
  return typeof link === 'string' && link ? link : null;
}

export async function clearAndroidBetaGoogleSession(): Promise<void> {
  await callNative('clearGoogleSession');
}
