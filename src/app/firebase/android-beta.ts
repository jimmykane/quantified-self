import { initializeApp } from 'firebase/app';
import { CustomProvider, getToken, initializeAppCheck } from 'firebase/app-check';
import type { AppCheck } from 'firebase/app-check';
import { beforeAuthStateChanged, getAuth, GoogleAuthProvider, signInWithCredential, signOut } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import { environment } from '../../environments/environment';
import { isAndroidBeta } from './android-beta-profile';

export { isAndroidBeta } from './android-beta-profile';

let expectedUid: string | undefined;
let androidAppCheck: AppCheck | undefined;

type NativeResult = Record<string, unknown>;
type NativeBridge = {
  getPlatform?: () => string;
  nativePromise?: (plugin: string, method: string, options: object) => Promise<NativeResult>;
};

async function callNative(method: string, options = {}): Promise<NativeResult> {
  const bridge = (globalThis as typeof globalThis & { Capacitor?: NativeBridge }).Capacitor;
  if (globalThis.location?.origin !== 'https://localhost'
      || bridge?.getPlatform?.() !== 'android' || !bridge.nativePromise) {
    throw new Error('Android Firebase setup required.');
  }
  return bridge.nativePromise('HostedFirebase', method, options);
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
  const { expectedFirebaseUid } = await callNative('getConfiguration');
  if (typeof expectedFirebaseUid !== 'string' || !/^[0-9A-Za-z_-]{1,128}$/.test(expectedFirebaseUid)) {
    throw new Error('Android Firebase setup required.');
  }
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
  try {
    await getToken(appCheck, true);
  } catch {
    throw Object.assign(new Error('Android Firebase App Check setup required.'), { code: 'android-beta/app-check' });
  }
  androidAppCheck = appCheck;

  // Auth revalidates the stored session at startup. Its requests need App Check immediately.
  const auth = getAuth(app);
  await auth.authStateReady();
  if (auth.currentUser?.uid && auth.currentUser.uid !== expectedFirebaseUid) await signOut(auth);
  expectedUid = expectedFirebaseUid;
  beforeAuthStateChanged(auth, next => {
    if (next && next.uid !== expectedUid) {
      throw new Error('Choose the Google account linked to this build.');
    }
  });
}

export async function signInToAndroidBeta(auth: Auth) {
  if (!expectedUid) throw new Error('Android Firebase setup required.');
  await androidBetaAppCheckToken();
  const { idToken } = await callNative('signInWithGoogle');
  if (typeof idToken !== 'string' || !idToken) throw new Error('Google sign-in returned an invalid credential.');
  return signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
}

export async function clearAndroidBetaGoogleSession(): Promise<void> {
  await callNative('clearGoogleSession');
}
