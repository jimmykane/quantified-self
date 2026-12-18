import { ANDROID_PUSH_ORIGIN } from '../../../shared/android-push';

// Other WebViews share the origin. Require the registered native App Check identity too.
const ANDROID_PUSH_APP_IDS: ReadonlySet<string> = new Set([
  '1:242713487388:android:3d0cce3aec93d3cd9917d9', // Debug beta
  '1:242713487388:android:dcc9364afa0be12c9917d9', // Signed distribution
]);

export function isAndroidNotificationApp(origin: string | undefined, appId: string | undefined): boolean {
  return origin === ANDROID_PUSH_ORIGIN && ANDROID_PUSH_APP_IDS.has(appId ?? '');
}
