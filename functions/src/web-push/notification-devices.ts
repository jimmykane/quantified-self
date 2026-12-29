import type { Firestore, QueryDocumentSnapshot, Timestamp, Transaction } from 'firebase-admin/firestore';
import type { Message } from 'firebase-admin/messaging';
import { warn } from 'firebase-functions/logger';
import { ANDROID_ACTIVITY_SYNC_CHANNEL, ANDROID_ACTIVITY_SYNC_KIND,
  isAndroidActivityEventId, isAndroidPushRegistration, type AndroidPushRegistration } from '../../../shared/android-push';
import { ANDROID_CATEGORY_CHANNELS, ANDROID_CATEGORY_KIND, isAndroidCategoryPath } from '../../../shared/android-notification-routes';
import { isAutomaticPushOrigin, isPushId, isPushRegistration, WEB_PUSH_ORIGINS, type PushRegistration } from '../../../shared/web-push';
import type { NotificationCategoryId } from '../../../shared/notification-categories';
import { removeExpiredAndroidDevice, removeExpiredDevice } from './device-removal';
import { listAndroidDevices } from './android-devices';

export type PushOutcome = 'accepted' | 'expired' | 'failed' | 'cancelled' | 'limited';

export interface PushConfiguration {
  enabled: boolean;
  publicKey: string;
  androidEnabled?: boolean;
  browserKeyUnavailable?: boolean;
}

export interface PushDependencies {
  db: Firestore;
  now(): number;
  configuration(): Promise<PushConfiguration>;
  send(registration: PushRegistration, payload: string, ttlSeconds?: number): Promise<object | void>;
  sendAndroid?(message: Message): Promise<string | void>;
  outcome(value: PushOutcome): void;
}

// Older pending batches have browser targets without a transport or an origin.
export interface PushTarget { id: string; generation: string; transport?: 'android'; origin?: string; }

interface BrowserChoice { installationId: string; generation: string; origin: string; }

interface Selection {
  // Omitted for automatic fan-out, null when no browser was requested.
  browser?: BrowserChoice | null;
  // A null cutoff excludes automatic registrations while preserving an explicit browser choice.
  automaticBefore?: number | null;
}

interface AndroidTokenOwner { target: PushTarget; device: AndroidPushRegistration; updated: Timestamp; }

let lastAndroidListWarning = -Infinity;

function warnAndroidListUnavailable() {
  const now = Date.now();

  if (now - lastAndroidListWarning < 60_000) return;

  lastAndroidListWarning = now;
  warn('[AndroidNotificationDevices]', { outcome: 'list_unavailable' });
}

function androidTokenOwners(devices: QueryDocumentSnapshot[] | null | undefined): AndroidTokenOwner[] {
  if (devices === undefined) return [];

  if (!devices) {
    warnAndroidListUnavailable();

    return [];
  }

  // Only the newest opted-in installation for a token can handle its tap.
  const latest = new Map<string, AndroidTokenOwner>();

  for (const doc of devices) {
    const device = doc.data();

    if (!isPushId(doc.id) || !isAndroidPushRegistration(device) || !device.activitySync) continue;
    const previous = latest.get(device.token);

    if (previous && previous.updated >= doc.updateTime) continue;
    latest.set(device.token, {
      target: { id: doc.id, generation: device.generation, transport: 'android' }, device, updated: doc.updateTime,
    });
  }

  return [...latest.values()];
}

function eligibleBefore(updated: Timestamp, cutoff: Selection['automaticBefore']): boolean {
  return cutoff === undefined || cutoff !== null && updated.toMillis() < cutoff;
}

export function matchesSelection(target: PushTarget, origin: string, { browser, automaticBefore }: Selection) {
  if (target.transport === 'android') return automaticBefore !== null;

  return browser === undefined || !!browser && browser.installationId === target.id
    && browser.generation === target.generation && browser.origin === origin;
}

export function sameTarget(a: PushTarget, b: PushTarget) {
  return a.transport === b.transport && a.id === b.id && a.generation === b.generation;
}

export function isPushTarget(target: PushTarget, requireOrigin = false) {
  if (!target || !isPushId(target.id) || !isPushId(target.generation)) return false;

  if (target.transport === 'android') return true;

  return target.transport === undefined && (target.origin === undefined ? !requireOrigin : isAutomaticPushOrigin(target.origin));
}

export function targetEnabled(target: PushTarget, config: PushConfiguration, deps: PushDependencies) {
  return target.transport === 'android' ? (config.androidEnabled ?? config.enabled) && !!deps.sendAndroid : config.enabled;
}

export async function notificationTargets(db: Firestore, tx: Transaction, uid: string, config: PushConfiguration,
  limit: number, selection: Selection = {}): Promise<PushTarget[]> {
  const { browser, automaticBefore } = selection;
  const root = `users/${uid}`;

  const [web, native] = await Promise.all([
    !config.enabled || browser === null ? [] : browser
      ? tx.get(db.doc(`${root}/pushSubscriptions/${browser.installationId}`)).then(doc => [doc])
      : tx.get(db.collection(`${root}/pushSubscriptions`).where('origin', 'in', [...WEB_PUSH_ORIGINS]).limit(limit)).then(snap => snap.docs),
    (config.androidEnabled ?? config.enabled) && automaticBefore !== null
      ? listAndroidDevices(db, tx, uid).catch(() => null).then(androidTokenOwners) : [],
  ]);

  const browsers = web.flatMap(doc => {
    const device = doc.data();

    if (!isPushId(doc.id) || !isPushRegistration(device) || !isAutomaticPushOrigin(device.origin)
      || device.vapidPublicKey !== config.publicKey) return [];
    const target = { id: doc.id, generation: device.generation, origin: device.origin };

    return matchesSelection(target, device.origin, selection) ? [target] : [];
  });

  const android = native.flatMap(({ target, updated }) => eligibleBefore(updated, automaticBefore) ? [target] : []);

  // Keep the existing combined device cap and reserve room for each transport.
  return [...android.slice(0, 1), ...browsers, ...android.slice(1)].slice(0, limit);
}

interface Payload {
  notification: {
    title: string; body: string; tag: string;
    data: { onActionClick: { default: { url: string } } };
  };
}

interface Prepared {
  payload: Payload;
  eventId?: string;
  automaticBefore?: Selection['automaticBefore'];
  ttlSeconds?: () => number;
}

export function androidMessage(category: NotificationCategoryId, installationId: string, token: string,
  { payload, eventId }: Prepared, ttl: number): Message {
  const { title, body, tag, data } = payload.notification;
  const path = data.onActionClick.default.url;
  const activity = category === 'activity_sync';

  // Keep the installed APK's activity format. Never include the browser URL or account ID.
  if (activity ? eventId !== undefined && !isAndroidActivityEventId(eventId) : !isAndroidCategoryPath(category, path)) {
    throw new Error('Unsupported notification destination.');
  }

  const channelId = activity ? ANDROID_ACTIVITY_SYNC_CHANNEL : ANDROID_CATEGORY_CHANNELS[category];

  return { token, notification: { title, body },
    data: activity ? (eventId === undefined ? { kind: ANDROID_ACTIVITY_SYNC_KIND, installationId }
      : { kind: ANDROID_ACTIVITY_SYNC_KIND, installationId, eventId })
      : { kind: ANDROID_CATEGORY_KIND, installationId, category, path },
    android: { ttl: ttl * 1000, priority: 'high', notification: { channelId, tag } } };
}

export async function sendAndroid(message: Message) {
  const { getMessaging } = await import('firebase-admin/messaging');

  return getMessaging().send(message);
}

/** An unavailable browser key can be retried before a browser-only claim. Never replay a mixed claim. */
export function checkBrowserKey(config: PushConfiguration, targets: PushTarget[]) {
  if (config.browserKeyUnavailable && targets.length && !targets.some(target => target.transport === 'android')) {
    throw new Error('Notification key unavailable.');
  }
}

/** Each category owns its claim and rechecks its source in the same transaction as the device. */
export async function deliverNotifications(uid: string, category: NotificationCategoryId, targets: PushTarget[],
  deps: PushDependencies, config: PushConfiguration,
  prepare: (tx: Transaction, target: PushTarget, origin: string) => Promise<Prepared | null>): Promise<PushOutcome[]> {
  const destinations = new Set<string>();
  const outcomes: PushOutcome[] = [];
  let failed = false;

  const deliver = async (target: PushTarget): Promise<PushOutcome> => {
    const android = target.transport === 'android';

    if (!isPushTarget(target) || !targetEnabled(target, config, deps)) return 'cancelled';

    const ready = await deps.db.runTransaction(async tx => {
      if (android) {
        // An already selected Android target should have a device list.
        const owners = androidTokenOwners((await listAndroidDevices(deps.db, tx, uid)) ?? null);
        const owner = owners.find(({ target: current }) => sameTarget(current, target));

        if (!owner) return null;

        // Only the local default destination is copied to FCM.
        const prepared = await prepare(tx, target, WEB_PUSH_ORIGINS[0]);

        return prepared && eligibleBefore(owner.updated, prepared.automaticBefore)
          ? { android: true as const, device: owner.device, prepared } : null;
      }

      const device = (await tx.get(deps.db.doc(`users/${uid}/pushSubscriptions/${target.id}`))).data();

      if (!isPushRegistration(device) || device.generation !== target.generation || !isAutomaticPushOrigin(device.origin)
        || target.origin !== undefined && target.origin !== device.origin || device.vapidPublicKey !== config.publicKey) return null;
      const prepared = await prepare(tx, target, device.origin);

      return prepared ? { android: false as const, device, prepared } : null;
    });

    if (!ready) return 'cancelled';
    const { android: native, device, prepared } = ready;
    const ttl = prepared.ttlSeconds?.() ?? 600;
    const destination = native ? `fcm:${device.token}` : device.endpoint;

    if (ttl < 1 || destinations.has(destination)) return 'cancelled';
    destinations.add(destination);

    try {
      if (native) await deps.sendAndroid!(androidMessage(category, target.id, device.token, prepared, ttl));
      else if (config.browserKeyUnavailable) return 'failed';
      else if (prepared.ttlSeconds) await deps.send(device, JSON.stringify(prepared.payload), ttl);
      else await deps.send(device, JSON.stringify(prepared.payload));

      return 'accepted';
    } catch (error) {
      if (!(error instanceof Object)) return 'failed';

      if (native) {
        if (!('code' in error) || error.code !== 'messaging/registration-token-not-registered') return 'failed';
        await removeExpiredAndroidDevice(deps.db, uid, target.id, device, deps.now());
      } else {
        if (!('statusCode' in error) || (error.statusCode !== 404 && error.statusCode !== 410)) return 'failed';
        await removeExpiredDevice(deps.db, uid, target.id, target.generation, category, deps.now());
      }

      return 'expired';
    }
  };

  for (let offset = 0; offset < targets.length; offset += 5) {
    const results = await Promise.allSettled(targets.slice(offset, offset + 5).map(deliver));

    for (const result of results) {
      if (result.status === 'rejected') failed = true;
      else { deps.outcome(result.value); outcomes.push(result.value); }
    }
  }

  if (failed) throw new Error('Notification device processing failed.');

  return outcomes;
}
