import { checkBrowserKey, deliverNotifications, matchesSelection, notificationTargets, sameTarget,
  type PushDependencies, type PushTarget } from './notification-devices';
import { notificationExpiry } from './retention';
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { notificationPreferencePath, readNotificationCategoryPreference } from '../../../shared/notification-categories';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';

import { DELIVERY_PUSH, currentDeliveryEntry, type DeliveryCandidate, type DeliveryEntry } from './delivery-policy';
import { deliveryNotificationPayload } from '../../../shared/activity-delivery-notifications';

export type DeliveryPushOutcome = 'accepted' | 'expired' | 'failed' | 'cancelled' | 'limited';

export type DeliveryPushDependencies = PushDependencies;

interface Batch { id: string; deliveryDueAt: number; categoryRevision: number; entries: DeliveryEntry[]; targets: PushTarget[]; }

interface State { attempts: number[]; seen: { id: string; expiresAt: number; claimId?: string }[]; pending?: Batch; dueAt?: number; deliveryDueAt?: number; lastClaimId?: string; }

const statePath = (uid: string) => `users/${uid}/pushState/activityDelivery`;
const documentId = (value: string) => typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('/');
const currentAttempts = (state: State, now: number) => state.attempts.filter(at => at > now - DELIVERY_PUSH.dayMs);

const limited = (attempts: number[], now: number) => attempts.length >= DELIVERY_PUSH.dailyLimit
  || attempts.some(at => at > now - DELIVERY_PUSH.cooldownMs);

function readState(value: State | undefined): State {
  if (!value) return { attempts: [], seen: [] };

  if (!Array.isArray(value.attempts) || value.attempts.length > DELIVERY_PUSH.dailyLimit || !value.attempts.every(Number.isFinite)
    || !Array.isArray(value.seen) || value.seen.length > DELIVERY_PUSH.seenLimit
    || value.seen.some(row => !documentId(row.id) || !Number.isFinite(row.expiresAt))) throw new Error('Invalid activity delivery notification state.');

  return value;
}

interface Claim { batch: Batch; outcome: 'cancelled' | 'limited' | null; direct?: boolean; }

/** Deferred automatic failures use the shared queue; kept compatible with older queued manual batches. */
export async function admitDeliveryNotification(uid: string, candidate: DeliveryCandidate,
  deps: Pick<DeliveryPushDependencies, 'db' | 'now' | 'configuration'>): Promise<void> {
  await prepareDelivery(uid, candidate, deps, false);
}

/** The completed manual-send trigger already knows the final result; send it without a scheduled job. */
export async function sendManualDeliveryNotification(uid: string, candidate: DeliveryCandidate, deps: DeliveryPushDependencies): Promise<void> {
  if (candidate.kind !== 'manual') return;
  const claim = await prepareDelivery(uid, candidate, deps, true);

  if (claim) await deliverClaim(uid, claim, deps);
}

async function prepareDelivery(uid: string, candidate: DeliveryCandidate,
  deps: Pick<DeliveryPushDependencies, 'db' | 'now' | 'configuration'>, direct: boolean): Promise<Claim | undefined> {
  if (![uid, candidate.id].every(documentId)) return;
  const config = await deps.configuration();

  if (!config.enabled) return;
  const { db } = deps; const now = deps.now(); const ref = db.doc(statePath(uid));

  return db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, now);

    const [preferenceSnapshot, stateSnapshot, entry] = await Promise.all([
      tx.get(db.doc(notificationPreferencePath(uid, 'activity_delivery'))), tx.get(ref),
      currentDeliveryEntry(db, tx, uid, candidate, now),
    ]);

    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());

    if (guard.shouldSkip || !preference?.enabled || !entry) return;
    const targets = await notificationTargets(db, tx, uid, config, DELIVERY_PUSH.deviceLimit, { browser: entry.target });

    if (direct) checkBrowserKey(config, targets);

    if (!targets.length || entry.categoryRevision !== undefined && entry.categoryRevision !== preference.revision) return;
    const state = readState(stateSnapshot.data() as State | undefined);
    state.attempts = currentAttempts(state, now);
    state.seen = state.seen.filter(row => row.expiresAt >= now);

    if (state.seen.some(row => row.id === `${entry.kind}:${entry.id}`) || state.seen.length >= DELIVERY_PUSH.seenLimit) return;
    // Manual batch retries keep one receipt for the result-retention window. Automatic failures
    // cease eligibility after one day, so keeping every failed file for a month would crowd out new results.
    state.seen.push({ id: `${entry.kind}:${entry.id}`, expiresAt: entry.kind === 'manual'
      ? now + DELIVERY_PUSH.receiptMs : entry.completedAt + DELIVERY_PUSH.dayMs });

    if (direct) {
      const batch: Batch = { id: randomUUID(), deliveryDueAt: now, categoryRevision: preference.revision,
        entries: [{ ...entry, targets }], targets };

      const allowed = !limited(state.attempts, now);

      if (allowed) {
        state.attempts.push(now);
        state.seen[state.seen.length - 1].claimId = batch.id;
      }

      tx.set(ref, { ...state, expireAt: notificationExpiry(now) });

      return allowed ? { batch, outcome: null, direct: true } : undefined;
    }

    if (state.pending && (state.pending.categoryRevision !== preference.revision || now > state.pending.deliveryDueAt + DELIVERY_PUSH.batchExpiryMs)) {
      delete state.pending; delete state.dueAt; delete state.deliveryDueAt;
    }

    if (!limited(state.attempts, now)) {
      if (!state.pending) state.pending = { id: randomUUID(), deliveryDueAt: now + DELIVERY_PUSH.groupMs,
        categoryRevision: preference.revision, entries: [], targets: [] };

      if (state.pending.entries.length < DELIVERY_PUSH.batchLimit) {
        const acceptedTargets = targets.filter(target => {
          if (state.pending!.targets.some(saved => sameTarget(saved, target))) return true;

          if (state.pending!.targets.length >= DELIVERY_PUSH.deviceLimit) return false;
          state.pending!.targets.push(target);

          return true;
        });

        if (acceptedTargets.length) state.pending.entries.push({ ...entry, targets: acceptedTargets });
      }

      state.dueAt = state.pending.deliveryDueAt; delete state.deliveryDueAt;
    }

    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });

    return undefined;
  });
}

/** Claim and clear before network I/O. Overlapping schedules, retries and lost acknowledgements cannot replay a batch. */
export async function sendDeliveryNotification(uid: string, deps: DeliveryPushDependencies): Promise<void> {
  const config = await deps.configuration();
  const { db } = deps; const ref = db.doc(statePath(uid));

  const claim = await db.runTransaction(async tx => {
    const now = deps.now();
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, now);
    const [snapshot, preferenceSnapshot] = await Promise.all([tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'activity_delivery')))]);
    const state = readState(snapshot.data() as State | undefined); const batch = state.pending;

    // This server-owned state is a leaf by design; Rules deny all client writes, including descendants.
    if (guard.shouldSkip) {
      if (snapshot.exists) tx.delete(ref);

      return null;
    }

    if (!batch) {
      // A worker from before the rollout can claim the batch while leaving its new deadline behind.
      if (state.dueAt !== undefined) tx.update(ref, { dueAt: FieldValue.delete() });

      return null;
    }

    if (batch.deliveryDueAt > now) return null;
    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());
    checkBrowserKey(config, batch.targets);

    const entries = config.enabled && preference?.enabled && preference.revision === batch.categoryRevision
      && now <= batch.deliveryDueAt + DELIVERY_PUSH.batchExpiryMs
      ? (await Promise.all(batch.entries.map(entry => currentDeliveryEntry(db, tx, uid, entry, now)))).filter((entry): entry is DeliveryEntry => !!entry) : [];

    state.attempts = currentAttempts(state, now);
    const outcome: DeliveryPushOutcome | null = !entries.length ? 'cancelled' : limited(state.attempts, now) ? 'limited' : null;
    delete state.pending; delete state.dueAt; delete state.deliveryDueAt;

    if (!outcome) { state.attempts.push(now); state.lastClaimId = batch.id; }

    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });

    return { batch: { ...batch, entries }, outcome };
  });

  if (claim) await deliverClaim(uid, claim, deps);
}

async function deliverClaim(uid: string, claim: Claim, deps: DeliveryPushDependencies): Promise<void> {
  const { db } = deps, config = await deps.configuration(), ref = db.doc(statePath(uid));

  if (claim.outcome) {
    deps.outcome(claim.outcome);

    return;
  }

  await deliverNotifications(uid, 'activity_delivery', claim.batch.targets, deps, config, async (tx, target, origin) => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, deps.now());

    const [snapshot, preferenceSnapshot, entries] = await Promise.all([
      tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'activity_delivery'))),
      Promise.all(claim.batch.entries.map(entry => currentDeliveryEntry(db, tx, uid, entry, deps.now()))),
    ]);

    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());

    const state: Partial<State> | undefined = snapshot.data();

    const live = entries.filter((entry): entry is DeliveryEntry => !!entry
      && (entry.categoryRevision === undefined || entry.categoryRevision === claim.batch.categoryRevision)
      && matchesSelection(target, origin, { browser: entry.target })
      && entry.targets.some(saved => sameTarget(saved, target)));

    if (guard.shouldSkip || !preference?.enabled || preference.revision !== claim.batch.categoryRevision
      || !(claim.direct
        ? state?.seen?.some(row => row.id === `manual:${claim.batch.entries[0].id}` && row.claimId === claim.batch.id)
        : state?.lastClaimId === claim.batch.id) || !live.length) return null;
    const path = live.length === 1 ? live[0].path : live.some(entry => entry.kind === 'automatic') ? '/services' : '/send-activities';

    return { payload: deliveryNotificationPayload(origin, path, live.some(entry => entry.attention)) };
  });
}
