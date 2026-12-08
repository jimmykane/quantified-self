import { removeExpiredDevice } from './device-removal';
import { notificationExpiry } from './retention';
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { buildPushTestPayload, isPushId, isPushOrigin, isPushRegistration, type PushRegistration, type PushTestResponse } from '../../../shared/web-push';

import { ANDROID_PUSH_COLLECTION, ANDROID_PUSH_ORIGIN, isAndroidPushRegistration,
  type AndroidPushRegistration } from '../../../shared/android-push';

// The APK origin is shared by other WebViews. Require an approved Firebase App Check identity.
const ANDROID_PUSH_APP_IDS: ReadonlySet<string> = new Set([
  '1:242713487388:android:3d0cce3aec93d3cd9917d9', // Debug beta
  '1:242713487388:android:dcc9364afa0be12c9917d9', // Signed distribution
]);

export interface PushServiceDependencies {
  db: Firestore;
  now: () => number;
  emulator: boolean;
  configuration: () => Promise<{ enabled: boolean; publicKey: string }>;
  send: (registration: PushRegistration, payload: string) => Promise<unknown>;
  android?: {
    enabled: () => Promise<boolean>;
    send: (registration: AndroidPushRegistration, installationId: string) => Promise<unknown>;
  };
  outcome: (outcome: 'accepted' | 'expired' | 'failed') => void;
}
export async function sendPushTest(
  input: { uid?: string; impersonatedBy?: unknown; origin?: string; appId?: string; data: unknown },
  deps: PushServiceDependencies,
): Promise<PushTestResponse> {
  if (!input.uid) throw new HttpsError('unauthenticated', 'Sign in to test notifications.');
  if (input.impersonatedBy) throw new HttpsError('permission-denied', 'Notifications are unavailable during impersonation.');
  const data = input.data as { installationId?: unknown; transport?: unknown } | null;
  const android = data?.transport === 'android';
  if (!data || typeof data !== 'object' || Object.keys(data).length !== (android ? 2 : 1)
    || !isPushId(data.installationId)) {
    throw new HttpsError('invalid-argument', 'Choose a registered installation.');
  }
  const { installationId } = data;
  if (android ? input.origin !== ANDROID_PUSH_ORIGIN || !ANDROID_PUSH_APP_IDS.has(input.appId ?? '')
    : !isPushOrigin(input.origin, deps.emulator)) {
    throw new HttpsError('permission-denied', 'Unsupported notification app or origin.');
  }
  const androidTransport = android ? deps.android : undefined;
  if (android && !androidTransport) throw new HttpsError('failed-precondition', 'Android notifications are unavailable.');
  const collection = android ? ANDROID_PUSH_COLLECTION : 'pushSubscriptions';
  const ref = deps.db.doc(`users/${input.uid}/${collection}/${installationId}`);
  const rate = deps.db.doc(`users/${input.uid}/pushState/testRateLimit`);
  const uid = input.uid;
  const registration = await deps.db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(deps.db, tx, uid);
    const [snapshot, rateSnapshot] = await Promise.all([tx.get(ref), tx.get(rate)]);
    if (guard.shouldSkip) throw new HttpsError('failed-precondition', 'Account unavailable.');
    const saved = snapshot.data();
    const registration = android
      ? isAndroidPushRegistration(saved) && { transport: 'android' as const, saved }
      : isPushRegistration(saved, deps.emulator) && saved.origin === input.origin && { transport: 'web' as const, saved };
    if (!registration) {
      throw new HttpsError('failed-precondition', 'Enable notifications on this device first.');
    }
    const now = deps.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const budget = rateSnapshot.data();
    const count = budget?.day === day ? Number(budget.count) : 0;
    if ((budget && now - Number(budget.lastAttemptAt) < 60_000) || count >= 10 || !Number.isFinite(count)) {
      throw new HttpsError('resource-exhausted', 'Please wait before sending another test notification.');
    }
    tx.set(rate, { expireAt: notificationExpiry(now), day, count: count + 1, lastAttemptAt: now });
    return registration;
  });
  const enabled = registration.transport === 'android' ? await androidTransport!.enabled()
    : await deps.configuration().then(config => config.enabled && config.publicKey === registration.saved.vapidPublicKey);
  if (!enabled) {
    throw new HttpsError('failed-precondition', 'Notifications are unavailable or the device key needs updating.');
  }
  // Re-read the registration and deletion fence immediately before the external side effect.
  await deps.db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(deps.db, tx, uid);
    const current = await tx.get(ref);
    if (guard.shouldSkip || !current.exists || current.get('generation') !== registration.saved.generation) {
      throw new HttpsError('failed-precondition', 'Notification registration changed.');
    }
  });
  try {
    if (registration.transport === 'android') await androidTransport!.send(registration.saved, installationId);
    else await deps.send(registration.saved, JSON.stringify(buildPushTestPayload(registration.saved.origin)));
    deps.outcome('accepted');
    return { status: 'accepted' };
  } catch (error: unknown) {
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    const code = (error as { code?: unknown } | null)?.code;
    if (registration.transport === 'android' && code === 'messaging/registration-token-not-registered') {
      await deps.db.runTransaction(async tx => {
        const guard = await getUserDeletionGuardStateInTransaction(deps.db, tx, uid);
        const current = await tx.get(ref);
        // Android registrations are leaves. An FCM error cannot remove a newer token.
        if (!guard.shouldSkip && current.get('generation') === registration.saved.generation
          && current.get('token') === registration.saved.token) tx.delete(ref);
      });
      deps.outcome('expired');
      return { status: 'subscription_expired' };
    }
    if (registration.transport === 'web' && (status === 404 || status === 410)) {
      await removeExpiredDevice(deps.db, uid, installationId, registration.saved.generation, 'test', deps.now());
      deps.outcome('expired');
      return { status: 'subscription_expired' };
    }
    deps.outcome('failed');
    throw new HttpsError('unavailable', 'The test could not be sent. Please try again later.');
  }
}
