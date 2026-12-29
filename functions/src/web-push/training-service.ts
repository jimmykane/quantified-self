import { checkBrowserKey, deliverNotifications, notificationTargets, type PushDependencies, type PushTarget } from './notification-devices';
import { notificationExpiry, trainingIssueExpiry } from './retention';
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { notificationPreferencePath, readNotificationCategoryPreference } from '../../../shared/notification-categories';
import { trainingSyncNotificationPayload } from '../../../shared/training-sync-notifications';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { reserveTrainingConnectionIncident } from './connection-policy';
import { TRAINING_PUSH, trainingAttention, trainingRecovered, trainingIssuePath, currentTrainingEntry,
  type TrainingCandidate, type TrainingEntry } from './training-policy';

export type TrainingPushDependencies = PushDependencies;

interface Batch { id: string; dueAt: number; categoryRevision: number; entries: TrainingEntry[]; targets: PushTarget[]; }

interface State { attempts: number[]; pending?: Batch; dueAt?: number; trainingDueAt?: number; lastClaimId?: string; }

const statePath = (uid: string) => `users/${uid}/pushState/trainingSync`;

function readState(value: State | undefined): State {
  if (!value) return { attempts: [] };

  if (!Array.isArray(value.attempts) || value.attempts.length > TRAINING_PUSH.dailyLimit
    || !value.attempts.every(Number.isFinite) || value.pending && (!Array.isArray(value.pending.entries)
      || value.pending.entries.length > TRAINING_PUSH.batchLimit || !Array.isArray(value.pending.targets)
      || value.pending.targets.length > TRAINING_PUSH.deviceLimit)) throw new Error('Invalid training notification state.');

  return value;
}

function budget(state: State, now: number): boolean {
  state.attempts = state.attempts.filter(at => at > now - TRAINING_PUSH.dayMs);

  return state.attempts.length < TRAINING_PUSH.dailyLimit && !state.attempts.some(at => at > now - TRAINING_PUSH.cooldownMs);
}

/** Observe a status transition independently of provider processing; failures cannot change delivery retries. */
export async function observeTrainingNotification(uid: string, candidate: TrainingCandidate,
  deps: Pick<TrainingPushDependencies, 'db' | 'now' | 'configuration'>): Promise<void> {
  if (!uid || uid.includes('/') || !/^[a-f0-9]{64}$/.test(candidate.id)
    || !Number.isSafeInteger(candidate.observedAt) || candidate.observedAt <= 0 || candidate.observedAt > deps.now()
    || deps.now() - candidate.observedAt > TRAINING_PUSH.dayMs) return;
  const recovered = trainingRecovered(candidate.status);

  if (!recovered && !trainingAttention(candidate.status)) return;
  const config = recovered ? null : await deps.configuration();

  if (!recovered && !config?.enabled) return;
  const { db } = deps, ref = db.doc(statePath(uid));
  await db.runTransaction(async tx => {
    const now = deps.now();

    if ((await getUserDeletionGuardStateInTransaction(db, tx, uid, now)).shouldSkip) return;

    if (recovered) {
      const issueRef = db.doc(trainingIssuePath(uid, candidate.id)), issue = await tx.get(issueRef);

      if (!issue.data()?.open) return;
      const status = (await tx.get(db.doc(`users/${uid}/trainingDeliveryStatuses/${candidate.id}`))).data();

      // A delayed success event cannot close a newer unresolved problem.
      if (status?.status === 'delivered' && status.hasRemoteCopy === true && status.differsFromQS === false
        && Number.isSafeInteger(status.lastAcceptedAtMs) && status.lastAcceptedAtMs >= 0 && status.updatedAtMs >= candidate.observedAt
        && status.updatedAtMs >= issue.data()!.observedAt) tx.update(issueRef, { open: false, expireAt: notificationExpiry(now) });

      return;
    }

    const [preferenceDoc, stateDoc, entry, targets] = await Promise.all([
      tx.get(db.doc(notificationPreferencePath(uid, 'training_sync'))), tx.get(ref),
      currentTrainingEntry(db, tx, uid, candidate, now),
      notificationTargets(db, tx, uid, config!, TRAINING_PUSH.deviceLimit),
    ]);

    const preference = readNotificationCategoryPreference(preferenceDoc.data());

    if (!preference?.enabled || !entry) return;
    const issueRef = db.doc(trainingIssuePath(uid, entry.issueId)), issue = await tx.get(issueRef);
    const state = readState(stateDoc.data() as State | undefined);

    if (issue.data()?.open) {
      const expiry = trainingIssueExpiry(candidate.observedAt, entry.workoutLocalDate);

      if ((issue.get('expireAt')?.toMillis() ?? 0) < expiry.getTime()) tx.update(issueRef, { expireAt: expiry });
      reserveTrainingConnectionIncident(db, tx, uid, entry.connectionIncident, now);
      // One connection incident can affect many workouts, including newly scheduled ones.
      // Retain alternatives only inside its original pending batch; never start a new batch for that incident.
      const pending = state.pending;

      if (pending && pending.categoryRevision === preference.revision && now <= pending.dueAt + TRAINING_PUSH.batchExpiryMs
        && pending.entries.some(row => row.issueId === entry.issueId && row.episode === issue.data()!.episode)
        && !pending.entries.some(row => row.id === entry.id) && pending.entries.length < TRAINING_PUSH.batchLimit) {
        pending.entries.push({ ...entry, episode: issue.data()!.episode }); tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });
      }

      return;
    }

    if (!targets.length) return;
    reserveTrainingConnectionIncident(db, tx, uid, entry.connectionIncident, now);
    const episode = randomUUID();

    if (state.pending && (state.pending.categoryRevision !== preference.revision || now > state.pending.dueAt + TRAINING_PUSH.batchExpiryMs)) {
      delete state.pending; delete state.dueAt; delete state.trainingDueAt;
    }

    if (budget(state, now)) {
      if (!state.pending) state.pending = { id: randomUUID(), dueAt: now + TRAINING_PUSH.groupMs,
        categoryRevision: preference.revision, entries: [], targets };

      if (state.pending.entries.length < TRAINING_PUSH.batchLimit) state.pending.entries.push({ ...entry, episode });
      state.dueAt = state.pending.dueAt; delete state.trainingDueAt;
    }

    // Even capped/overflowed problems receive a receipt. They cannot become a later backlog of alerts.
    tx.set(issueRef, { schemaVersion: 1, open: true, episode, observedAt: candidate.observedAt, expireAt: trainingIssueExpiry(now, entry.workoutLocalDate) });
    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });
  });
}

/** One account-wide durable attempt before I/O, shared by beta and production. */
export async function sendTrainingNotification(uid: string, deps: TrainingPushDependencies): Promise<void> {
  const config = await deps.configuration(), { db } = deps, ref = db.doc(statePath(uid));

  const current = async (tx: FirebaseFirestore.Transaction, entry: TrainingEntry, now: number) => {
    const [issue, source] = await Promise.all([tx.get(db.doc(trainingIssuePath(uid, entry.issueId))), currentTrainingEntry(db, tx, uid, entry, now)]);

    return issue.data()?.open && issue.data()?.episode === entry.episode && source ? { ...source, episode: entry.episode } : null;
  };

  const claim = await db.runTransaction(async tx => {
    const now = deps.now();

    if ((await getUserDeletionGuardStateInTransaction(db, tx, uid, now)).shouldSkip) {
      // Remove this item from the shared queue while recursive deletion handles the account and its receipts.
      const snapshot = await tx.get(ref);

      if (snapshot.exists) tx.update(ref, { pending: FieldValue.delete(), dueAt: FieldValue.delete(), trainingDueAt: FieldValue.delete() });

      return null;
    }

    const [snapshot, pref] = await Promise.all([tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'training_sync')))]);
    const state = readState(snapshot.data() as State | undefined), batch = state.pending;

    if (!batch) {
      // A worker from before the rollout can claim the batch while leaving its new deadline behind.
      if (state.dueAt !== undefined) tx.update(ref, { dueAt: FieldValue.delete() });

      return null;
    }

    if (batch.dueAt > now) return null;
    const preference = readNotificationCategoryPreference(pref.data());
    checkBrowserKey(config, batch.targets);

    const entries = config.enabled && preference?.enabled && preference.revision === batch.categoryRevision
      && now <= batch.dueAt + TRAINING_PUSH.batchExpiryMs
      ? (await Promise.all(batch.entries.map(entry => current(tx, entry, now)))).filter((entry): entry is TrainingEntry => !!entry) : [];

    const outcome = !entries.length ? 'cancelled' as const : !budget(state, now) ? 'limited' as const : null;
    delete state.pending; delete state.dueAt; delete state.trainingDueAt;

    if (!outcome) { state.attempts.push(now); state.lastClaimId = batch.id; }

    if (!outcome) {
      const incidents = new Map(entries.flatMap(entry => entry.connectionIncident
        ? [[entry.connectionIncident.service, entry.connectionIncident] as const] : []));

      for (const incident of incidents.values()) reserveTrainingConnectionIncident(db, tx, uid, incident, now);
    }

    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });

    return { batch: { ...batch, entries }, outcome };
  });

  if (!claim) return;

  if (claim.outcome) {
    deps.outcome(claim.outcome);

    return;
  }

  await deliverNotifications(uid, 'training_sync', claim.batch.targets, deps, config, async (tx, _target, origin) => {
    const now = deps.now();

    if ((await getUserDeletionGuardStateInTransaction(db, tx, uid, now)).shouldSkip) return null;

    const [snapshot, pref, entries] = await Promise.all([
      tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'training_sync'))),
      Promise.all(claim.batch.entries.map(entry => current(tx, entry, now))),
    ]);

    const preference = readNotificationCategoryPreference(pref.data());

    if (!preference?.enabled || preference.revision !== claim.batch.categoryRevision || !entries.some(Boolean)
      || snapshot.data()?.lastClaimId !== claim.batch.id || now > claim.batch.dueAt + TRAINING_PUSH.batchExpiryMs) return null;

    return { payload: trainingSyncNotificationPayload(origin) };
  });
}
