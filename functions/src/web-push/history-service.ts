import { removeExpiredAndroidDevice, removeExpiredDevice } from './device-removal';
import type { Message } from 'firebase-admin/messaging';
import { ANDROID_HISTORY_CHANNEL, ANDROID_HISTORY_KIND, ANDROID_PUSH_COLLECTION, isAndroidPushRegistration, type AndroidPushRegistration } from '../../../shared/android-push';
import { historyRangeOptions } from '../../../shared/connection-history';
import { ACTIVITY_PUSH } from './activity-policy';
import { notificationExpiry } from './retention';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import type { ConnectionHistoryRun } from '../connection-history/model';
import { isPushId, isPushRegistration, isAutomaticPushOrigin, type PushRegistration } from '../../../shared/web-push';
import { buildHistoryNotificationPayload, isHistoryNotificationTarget, supportsHistoryNotification,
  historyNotificationBody, type HistoryNotificationConsent, type HistoryNotificationResult } from '../../../shared/history-import-notifications';
import { notificationPreferencePath, readNotificationCategoryPreference } from '../../../shared/notification-categories';

const DAY_MS = 86400000;
export type HistoryPushOutcome = 'accepted' | 'expired' | 'failed' | 'cancelled' | 'limited';
export interface HistoryPushDependencies {
  db: Firestore;
  now(): number;
  configuration(): Promise<{ enabled: boolean; publicKey: string; browserKeyUnavailable?: boolean }>;
  sendAndroid(registration: AndroidPushRegistration, installationId: string, result: HistoryNotificationResult): Promise<void>;
  send(registration: PushRegistration, payload: string): Promise<unknown>;
  outcome(value: HistoryPushOutcome): void;
}
interface Receipt { runId: string; createdAt: number; attemptedAt: number; outcome: HistoryPushOutcome | 'claimed'; }
interface HistoryPushState { attempts: number[]; providers: Record<string, Receipt>; }

export function historyNotificationResult(run: ConnectionHistoryRun): HistoryNotificationResult | null {
  if (!run?.processed || !supportsHistoryNotification(run.serviceName) || !run.steps?.length
    || !run.steps.some(step => step.id === 'activities')) return null;

  if (run.rangePreset === 'custom') {
    const [step] = run.steps;

    if (run.steps.length !== 1 || step.resources.length !== 1 || step.resources[0] !== 'activities') return null;
  } else if (!historyRangeOptions(run.serviceName).some(option => option.value === run.rangePreset)) return null;

  let result: HistoryNotificationResult = 'finished';

  for (const step of run.steps) {
    if (!step.done) return null;

    if (step.status === 'processed') {
      if (step.childPaths.length || step.failedChildPaths?.length) return null;

      if (step.hadUnavailableRoutes && result === 'finished') result = 'issues';
    } else if (step.status === 'failed' || step.status === 'skipped') {
      if (step.nextStartMs <= run.endMs || step.childPaths.length) result = 'attention';
      else if (result === 'finished') result = 'issues';
    } else return null;
  }

  return result;
}

export function androidHistoryNotificationMessage(registration: AndroidPushRegistration, installationId: string,
  serviceName: string, result: HistoryNotificationResult): Message {
  return {
    token: registration.token,
    notification: { title: 'Quantified Self', body: historyNotificationBody(result) },
    data: { kind: ANDROID_HISTORY_KIND, installationId, serviceName },
    android: { ttl: 3_600_000, priority: 'high',
      notification: { channelId: ANDROID_HISTORY_CHANNEL, tag: ANDROID_HISTORY_CHANNEL } },
  };
}

function browserConsent(run: ConnectionHistoryRun) {
  if (run.rangePreset !== 'custom' || !run.notification) return null;
  const { origin, categoryRevision, ...target } = run.notification;

  return isAutomaticPushOrigin(origin) && isHistoryNotificationTarget(target)
    && Number.isSafeInteger(categoryRevision) && categoryRevision >= 0 ? run.notification : null;
}

interface BrowserTarget { registration: PushRegistration; consent: HistoryNotificationConsent; }

interface AndroidTarget { id: string; registration: AndroidPushRegistration; }

async function deliverBrowser(deps: HistoryPushDependencies, run: ConnectionHistoryRun,
  target: BrowserTarget, result: HistoryNotificationResult): Promise<HistoryPushOutcome> {
  const { registration, consent } = target;

  try {
    await deps.send(registration, JSON.stringify(buildHistoryNotificationPayload(consent.origin, run.serviceName, result)));

    return 'accepted';
  } catch (error) {
    if (!(error instanceof Object) || !('statusCode' in error) || (error.statusCode !== 404 && error.statusCode !== 410)) return 'failed';

    await removeExpiredDevice(deps.db, run.userID, consent.installationId, consent.generation, 'history_import', deps.now());

    return 'expired';
  }
}

async function deliverAndroid(deps: HistoryPushDependencies, uid: string,
  target: AndroidTarget, result: HistoryNotificationResult): Promise<HistoryPushOutcome> {
  try {
    await deps.sendAndroid(target.registration, target.id, result);

    return 'accepted';
  } catch (error) {
    if (!(error instanceof Object) || !('code' in error) || error.code !== 'messaging/registration-token-not-registered') return 'failed';

    await removeExpiredAndroidDevice(deps.db, uid, target.id, target.registration, deps.now());

    return 'expired';
  }
}

/** One bounded receipt per provider. Older runs never displace a newer receipt, even after explicit Retry.
 * Claim before external I/O: ambiguous sends (or a crash after claiming) are intentionally not replayed.
 */
export async function sendHistoryCompletion(runId: string, expected: ConnectionHistoryRun, deps: HistoryPushDependencies): Promise<void> {
  if (expected.id !== runId || !historyNotificationResult(expected)) return;
  const { db } = deps;
  const config = await deps.configuration();
  if (!config.enabled) return;
  const runRef = db.doc(`connectionHistoryImports/${runId}`);
  const stateRef = db.doc(`users/${expected.userID}/pushState/historyCompletion`);
  const metaRef = db.doc(`users/${expected.userID}/meta/${expected.serviceName}`);
  const consent = browserConsent(expected);
  const registrationRef = consent ? db.doc(`users/${expected.userID}/pushSubscriptions/${consent.installationId}`) : null;

  const devices = db.collection(`users/${expected.userID}/${ANDROID_PUSH_COLLECTION}`)
    .where('activitySync', '==', true).limit(ACTIVITY_PUSH.deviceLimit);
  const current = async (tx: Transaction, claimed = false) => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, expected.userID);

    if (guard.shouldSkip) return null;

    const [snapshot, registrationSnapshot, metaSnapshot, preferenceSnapshot, android] = await Promise.all([
      tx.get(runRef), registrationRef ? tx.get(registrationRef) : null, tx.get(metaRef),
      tx.get(db.doc(notificationPreferencePath(expected.userID, 'history_import'))), tx.get(devices),
    ]);
    const run = snapshot.data() as ConnectionHistoryRun | undefined;
    const meta = metaSnapshot.data();
    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());

    if (!run || run.userID !== expected.userID || run.id !== runId || !preference?.enabled
      || run.revision !== expected.revision || run.dateCreated !== expected.dateCreated
      || run.serviceName !== expected.serviceName || run.connectionGeneration !== expected.connectionGeneration
      || !Number.isFinite(run.updatedAtMs) || deps.now() - run.updatedAtMs > DAY_MS || run.updatedAtMs > deps.now()
      || meta?.connectionState !== 'connected' || meta.connectionStateGeneration !== run.connectionGeneration
      || meta.connectionHistoryImport?.runId !== runId || meta.connectionHistoryImport?.active !== false) return null;
    const result = historyNotificationResult(run);
    const lastCreatedAt = meta.historyNotificationRunCreatedAtMs ?? -1;

    if (!result || !Number.isSafeInteger(lastCreatedAt) || !Number.isSafeInteger(run.dateCreated)
      || (claimed ? lastCreatedAt !== run.dateCreated : lastCreatedAt >= run.dateCreated)) return null;

    // Browser consent stays bound to the exact manual request and site.
    const live = browserConsent(run);
    const registration = registrationSnapshot?.data();

    const browser = consent && live && live.origin === consent.origin && live.installationId === consent.installationId
      && live.generation === consent.generation && live.categoryRevision === consent.categoryRevision
      && preference.revision === consent.categoryRevision && isPushRegistration(registration)
      && registration.origin === consent.origin && registration.generation === consent.generation
      && registration.vapidPublicKey === config.publicKey ? { registration, consent } : null;

    // Compare Firestore commit times. A new registration, rotation or off/on toggle
    // after admission cannot opt an older run into automatic delivery.
    const started = snapshot.createTime?.toMillis() ?? -1;
    const unchanged = !preferenceSnapshot.exists || (preferenceSnapshot.updateTime?.toMillis() ?? Infinity) < started;

    const native = unchanged ? android.docs.flatMap(doc => {
      const device = doc.data();

      return doc.updateTime.toMillis() < started && isPushId(doc.id) && isAndroidPushRegistration(device) && device.activitySync
        ? [{ id: doc.id, registration: device }] : [];
    }) : [];

    if (!browser && !native.length) return null;

    if (browser && config.browserKeyUnavailable && !native.length && !claimed) throw new Error('Notification key unavailable.');

    return { result, browser, native };
  };
  const claim = await db.runTransaction(async tx => {
    const live = await current(tx);
    const state = (await tx.get(stateRef)).data() as HistoryPushState | undefined;
    if (!live) return null;
    const previous = state?.providers?.[expected.serviceName];
    if (previous && previous.createdAt >= expected.dateCreated) return null;
    const now = deps.now();
    const attempts = (state?.attempts ?? []).filter(at => at > now - DAY_MS);
    const limited = attempts.length >= 2;
    // Store suppression too: replaying the same run after the cap expires must not send it.
    const receipt: Receipt = { runId, createdAt: expected.dateCreated, attemptedAt: now, outcome: limited ? 'limited' : 'claimed' };
    // The provider watermark also fences older runs after their temporary receipts expire.
    tx.update(metaRef, { historyNotificationRunCreatedAtMs: expected.dateCreated });
    tx.set(stateRef, { expireAt: notificationExpiry(now), attempts: limited ? attempts : [...attempts, now],
      providers: { ...state?.providers, [expected.serviceName]: receipt } });
    return { ...live, limited };
  });
  if (!claim) return;
  if (claim.limited) { deps.outcome('limited'); return; }
  const ready = await db.runTransaction(async tx => {
    const live = await current(tx, true);
    const state = (await tx.get(stateRef)).data() as HistoryPushState | undefined;

    return state?.providers?.[expected.serviceName]?.runId === runId
      && state.providers[expected.serviceName].outcome === 'claimed' ? live : null;
  });

  // One claim covers the whole import. Revalidate each target and isolate transport failures.
  const deliveries: Promise<HistoryPushOutcome>[] = [];

  if (ready?.browser && claim.browser) {
    deliveries.push(config.browserKeyUnavailable ? Promise.resolve('failed')
      : deliverBrowser(deps, expected, ready.browser, ready.result));
  }

  const tokens = new Set<string>();

  for (const target of ready?.native ?? []) {
    const { id, registration } = target;

    if (tokens.has(registration.token) || !claim.native.some(previous => previous.id === id
      && previous.registration.generation === registration.generation && previous.registration.token === registration.token)) continue;

    tokens.add(registration.token);
    deliveries.push(deliverAndroid(deps, expected.userID, target, claim.result));
  }

  const outcomes = await Promise.all(deliveries.map(delivery => delivery.catch(() => 'failed' as const)));

  if (!outcomes.length) outcomes.push('cancelled');

  for (const status of outcomes) deps.outcome(status);
  const outcome = outcomes.includes('failed') ? 'failed' : outcomes.includes('accepted') ? 'accepted' : outcomes[0];
  await db.runTransaction(async tx => {
    if ((await getUserDeletionGuardStateInTransaction(db, tx, expected.userID)).shouldSkip) return;
    const state = (await tx.get(stateRef)).data();
    if (state?.providers?.[expected.serviceName]?.runId === runId) {
      tx.update(stateRef, { providers: { ...state.providers, [expected.serviceName]: { ...state.providers[expected.serviceName], outcome } } });
    }
  });
}
