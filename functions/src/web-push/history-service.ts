import { checkBrowserKey, deliverNotifications, matchesSelection, notificationTargets, type PushDependencies, type PushOutcome } from './notification-devices';
import { historyRangeOptions } from '../../../shared/connection-history';
import { ACTIVITY_PUSH } from './activity-policy';
import { notificationExpiry } from './retention';
import type { Transaction } from 'firebase-admin/firestore';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import type { ConnectionHistoryRun } from '../connection-history/model';
import { isAutomaticPushOrigin } from '../../../shared/web-push';
import { buildHistoryNotificationPayload, isHistoryNotificationTarget, supportsHistoryNotification,
  type HistoryNotificationResult } from '../../../shared/history-import-notifications';
import { notificationPreferencePath, readNotificationCategoryPreference } from '../../../shared/notification-categories';

const DAY_MS = 86400000;

export type HistoryPushOutcome = PushOutcome;

export type HistoryPushDependencies = PushDependencies;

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

function browserConsent(run: ConnectionHistoryRun) {
  if (run.rangePreset !== 'custom' || !run.notification) return null;
  const { origin, categoryRevision, ...target } = run.notification;

  return isAutomaticPushOrigin(origin) && isHistoryNotificationTarget(target)
    && Number.isSafeInteger(categoryRevision) && categoryRevision >= 0 ? run.notification : null;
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

  const current = async (tx: Transaction, claimed = false) => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, expected.userID);

    if (guard.shouldSkip) return null;

    const [snapshot, metaSnapshot, preferenceSnapshot] = await Promise.all([
      tx.get(runRef), tx.get(metaRef),
      tx.get(db.doc(notificationPreferencePath(expected.userID, 'history_import'))),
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

    const browser = consent && live && live.origin === consent.origin && live.installationId === consent.installationId
      && live.generation === consent.generation && live.categoryRevision === consent.categoryRevision
      && preference.revision === consent.categoryRevision ? consent : null;

    // Compare Firestore commit times. A new registration, rotation or off/on toggle
    // after admission cannot opt an older run into automatic delivery.
    const started = snapshot.createTime?.toMillis() ?? -1;
    const unchanged = !preferenceSnapshot.exists || (preferenceSnapshot.updateTime?.toMillis() ?? Infinity) < started;

    return { result, browser, automaticBefore: unchanged && started >= 0 ? started : null };
  };

  const claim = await db.runTransaction(async tx => {
    const live = await current(tx);
    const state = (await tx.get(stateRef)).data() as HistoryPushState | undefined;

    if (!live) return null;
    const previous = state?.providers?.[expected.serviceName];

    if (previous && previous.createdAt >= expected.dateCreated) return null;
    const targets = await notificationTargets(db, tx, expected.userID, config, ACTIVITY_PUSH.deviceLimit, live);

    if (!targets.length) return null;
    checkBrowserKey(config, targets);
    const now = deps.now();
    const attempts = (state?.attempts ?? []).filter(at => at > now - DAY_MS);
    const limited = attempts.length >= 2;
    // Store suppression too: replaying the same run after the cap expires must not send it.
    const receipt: Receipt = { runId, createdAt: expected.dateCreated, attemptedAt: now, outcome: limited ? 'limited' : 'claimed' };
    // The provider watermark also fences older runs after their temporary receipts expire.
    tx.update(metaRef, { historyNotificationRunCreatedAtMs: expected.dateCreated });
    tx.set(stateRef, { expireAt: notificationExpiry(now), attempts: limited ? attempts : [...attempts, now],
      providers: { ...state?.providers, [expected.serviceName]: receipt } });

    return { targets, limited };
  });

  if (!claim) return;

  if (claim.limited) {
    deps.outcome('limited');

    return;
  }

  const outcomes = await deliverNotifications(expected.userID, 'history_import', claim.targets, deps, config, async (tx, target, origin) => {
    const live = await current(tx, true);
    const state = (await tx.get(stateRef)).data() as HistoryPushState | undefined;
    const receipt = state?.providers?.[expected.serviceName];

    if (!live || receipt?.runId !== runId || receipt.outcome !== 'claimed'
      || !matchesSelection(target, origin, live)) return null;

    return { payload: buildHistoryNotificationPayload(origin, expected.serviceName, live.result),
      automaticBefore: live.automaticBefore, ttlSeconds: () => 3600 };
  });

  const outcome = outcomes.includes('failed') ? 'failed' : outcomes.includes('accepted') ? 'accepted' : outcomes[0];
  await db.runTransaction(async tx => {
    if ((await getUserDeletionGuardStateInTransaction(db, tx, expected.userID)).shouldSkip) return;
    const state = (await tx.get(stateRef)).data();

    if (state?.providers?.[expected.serviceName]?.runId === runId) {
      tx.update(stateRef, { providers: { ...state.providers, [expected.serviceName]: { ...state.providers[expected.serviceName], outcome } } });
    }
  });
}
