import { initializeApp } from 'firebase/app';
import { beforeAuthStateChanged, getAuth, GoogleAuthProvider, signInWithCredential, signOut } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import { environment } from '../../environments/environment';

export const isAndroidBeta = 'androidBeta' in environment && environment.androidBeta === true;
let expectedUid: string | undefined;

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

export async function prepareAndroidBeta(): Promise<void> {
  if (!isAndroidBeta) return;
  const { expectedFirebaseUid } = await callNative('getConfiguration');
  if (typeof expectedFirebaseUid !== 'string' || !/^[0-9A-Za-z_-]{1,128}$/.test(expectedFirebaseUid)) {
    throw new Error('Android Firebase setup required.');
  }
  await androidBetaAppCheckToken();

  // Validate restored persistence before Angular starts any Firebase listeners.
  const auth = getAuth(initializeApp(environment.firebase));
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
