import { removeExpiredAndroidDevice, removeExpiredDevice } from './device-removal';
import { notificationExpiry } from './retention';
import { randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { notificationPreferencePath, readNotificationCategoryPreference } from '../../../shared/notification-categories';
import { isPushId, isPushRegistration, isAutomaticPushOrigin, WEB_PUSH_ORIGINS, type PushRegistration } from '../../../shared/web-push';
import { ANDROID_PUSH_COLLECTION, isAndroidActivityEventId, isAndroidPushRegistration, type AndroidPushRegistration } from '../../../shared/android-push';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { getServiceWorkoutQueueName } from '../shared/queue-names';
import { ACTIVITY_PUSH, activityNotificationPayload, liveActivitySource, timestampMs,
  type ActivityPushCandidate, type ActivityPushEntry } from './activity-policy';

export type ActivityPushOutcome = 'accepted' | 'expired' | 'failed' | 'cancelled' | 'limited';
export interface ActivityPushDependencies {
  db: Firestore; now(): number;
  configuration(): Promise<{ enabled: boolean; publicKey: string; androidEnabled?: boolean }>;
  send(registration: PushRegistration, payload: string, ttlSeconds?: number): Promise<unknown>;
  sendAndroid?(registration: AndroidPushRegistration, installationId: string, entries: readonly ActivityPushEntry[]): Promise<unknown>;
  outcome(value: ActivityPushOutcome): void;
}
// Existing queued browser targets have no transport field.
interface Target { id: string; generation: string; transport?: 'android'; }
interface Batch { id: string; dueAt: number; categoryRevision: number; entries: ActivityPushEntry[]; targets: Target[]; }
interface State { attempts: number[]; seen: { id: string; expiresAt: number }[]; pending?: Batch; dueAt?: number; lastClaimId?: string; }
const statePath = (uid: string) => `users/${uid}/pushState/activitySync`;
const documentId = (value: string) => typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('/');
const currentAttempts = (state: State, now: number) => state.attempts.filter(at => at > now - ACTIVITY_PUSH.dayMs);
const limited = (attempts: number[], now: number) => attempts.length >= ACTIVITY_PUSH.dailyLimit
  || attempts.some(at => at > now - ACTIVITY_PUSH.cooldownMs);

function readState(value: State | undefined): State {
  if (!value) return { attempts: [], seen: [] };
  if (!Array.isArray(value.attempts) || value.attempts.length > ACTIVITY_PUSH.dailyLimit || !value.attempts.every(Number.isFinite)
    || !Array.isArray(value.seen) || value.seen.length > ACTIVITY_PUSH.seenLimit
    || value.seen.some(row => !documentId(row.id) || !Number.isFinite(row.expiresAt))) throw new Error('Invalid activity notification state.');
  return value;
}

async function currentEntry(db: Firestore, tx: Transaction, uid: string, candidate: ActivityPushCandidate, now: number): Promise<ActivityPushEntry | null> {
  const [queue, meta, events] = await Promise.all([
    tx.get(db.doc(`${getServiceWorkoutQueueName(candidate.service)}/${candidate.queueId}`)),
    tx.get(db.doc(`users/${uid}/meta/${candidate.service}`)),
    // Metadata only: no event/activity hydration, metrics, streams or provider file reads.
    tx.getAll(db.doc(`users/${uid}/events/${candidate.eventID}`), { fieldMask: ['startDate', 'endDate'] }),
  ]);
  const event = events[0].data();
  if (!liveActivitySource(uid, candidate, queue.data(), meta.data(), now) || !event
    || timestampMs(event.startDate) !== candidate.startMs || timestampMs(event.endDate) !== candidate.endMs) return null;
  const connectionGeneration = meta.data()!.connectionStateGeneration as string;
  if ('connectionGeneration' in candidate && candidate.connectionGeneration !== connectionGeneration) return null;
  return { ...candidate, connectionGeneration };
}

/** Called only after a confirmed first canonical save. Failure must never retry a successful provider import. */
export async function admitActivityNotification(uid: string, candidate: ActivityPushCandidate,
  deps: Pick<ActivityPushDependencies, 'db' | 'now' | 'configuration'>): Promise<void> {
  if (![uid, candidate.eventID, candidate.queueId].every(documentId)) return;
  const config = await deps.configuration();
  if (!config.enabled && !config.androidEnabled) return;
  const { db } = deps; const now = deps.now(); const ref = db.doc(statePath(uid));
  await db.runTransaction(async tx => {
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, now);
    const [preferenceSnapshot, stateSnapshot, webDevices, androidDevices, entry] = await Promise.all([
      tx.get(db.doc(notificationPreferencePath(uid, 'activity_sync'))), tx.get(ref),
      config.enabled ? tx.get(db.collection(`users/${uid}/pushSubscriptions`).where('origin', 'in', [...WEB_PUSH_ORIGINS]).limit(ACTIVITY_PUSH.deviceLimit)) : null,
      config.androidEnabled ? tx.get(db.collection(`users/${uid}/${ANDROID_PUSH_COLLECTION}`).where('activitySync', '==', true).limit(ACTIVITY_PUSH.deviceLimit)) : null,
      currentEntry(db, tx, uid, candidate, now),
    ]);
    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());
    if (guard.shouldSkip || !preference?.enabled || !entry) return;
    const browserTargets = (webDevices?.docs ?? []).flatMap(doc => {
      const device = doc.data();
      return isPushId(doc.id) && isPushRegistration(device) && device.vapidPublicKey === config.publicKey
        ? [{ id: doc.id, generation: device.generation }] : [];
    });
    const nativeTargets = (androidDevices?.docs ?? []).flatMap(doc => {
      const device = doc.data();
      return isPushId(doc.id) && isAndroidPushRegistration(device) && device.activitySync
        ? [{ id: doc.id, generation: device.generation, transport: 'android' as const }] : [];
    });
    // Reserve room for the first native recipient while preserving browser priority for the rest.
    const targets = [...nativeTargets.slice(0, 1), ...browserTargets, ...nativeTargets.slice(1)].slice(0, ACTIVITY_PUSH.deviceLimit);
    if (!targets.length) return;
    const state = readState(stateSnapshot.data() as State | undefined);
    state.attempts = currentAttempts(state, now);
    state.seen = state.seen.filter(row => row.expiresAt >= now);
    if (state.seen.some(row => row.id === entry.eventID) || state.seen.length >= ACTIVITY_PUSH.seenLimit) return;
    state.seen.push({ id: entry.eventID, expiresAt: entry.endMs + ACTIVITY_PUSH.recentMs });
    if (state.pending && (state.pending.categoryRevision !== preference.revision || now > state.pending.dueAt + ACTIVITY_PUSH.batchExpiryMs)) {
      delete state.pending; delete state.dueAt;
    }
    if (!limited(state.attempts, now)) {
      if (!state.pending) state.pending = { id: randomUUID(), dueAt: now + ACTIVITY_PUSH.groupMs,
        categoryRevision: preference.revision, entries: [], targets };
      if (state.pending.entries.length < ACTIVITY_PUSH.batchLimit) state.pending.entries.push(entry);
      state.dueAt = state.pending.dueAt;
    }
    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });
  });
}

/** Claim and clear before network I/O. Overlapping schedules, retries and lost acknowledgements cannot replay a batch. */
export async function sendActivityNotification(uid: string, deps: ActivityPushDependencies): Promise<void> {
  const config = await deps.configuration();
  const { db } = deps; const ref = db.doc(statePath(uid));
  const claim = await db.runTransaction(async tx => {
    const now = deps.now();
    const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, now);
    const [snapshot, preferenceSnapshot] = await Promise.all([tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'activity_sync')))]);
    const state = readState(snapshot.data() as State | undefined); const batch = state.pending;
    // This server-owned state is a leaf by design; Rules deny all client writes, including descendants.
    if (guard.shouldSkip) { if (snapshot.exists) tx.delete(ref); return null; }
    if (!batch || batch.dueAt > now) return null;
    const preference = readNotificationCategoryPreference(preferenceSnapshot.data());
    const targets = batch.targets.filter(target => target.transport === 'android'
      ? config.androidEnabled && !!deps.sendAndroid : config.enabled);
    const entries = targets.length && preference?.enabled && preference.revision === batch.categoryRevision
      && now <= batch.dueAt + ACTIVITY_PUSH.batchExpiryMs
      ? (await Promise.all(batch.entries.map(entry => currentEntry(db, tx, uid, entry, now)))).filter((entry): entry is ActivityPushEntry => !!entry) : [];
    state.attempts = currentAttempts(state, now);
    const outcome: ActivityPushOutcome | null = !entries.length ? 'cancelled' : limited(state.attempts, now) ? 'limited' : null;
    delete state.pending; delete state.dueAt;
    if (!outcome) { state.attempts.push(now); state.lastClaimId = batch.id; }
    tx.set(ref, { ...state, expireAt: notificationExpiry(deps.now()) });
    return { batch: { ...batch, entries, targets }, outcome };
  });
  if (!claim) return;
  if (claim.outcome) { deps.outcome(claim.outcome); return; }
  // Bounded device fan-out. A newer registration never inherits a previously queued batch.
  const attemptedDestinations = new Set<string>();
  let failed = false;
  for (let offset = 0; offset < claim.batch.targets.length; offset += 5) {
    const results = await Promise.allSettled(claim.batch.targets.slice(offset, offset + 5).map(async target => {
      const android = target.transport === 'android';
      const collection = android ? ANDROID_PUSH_COLLECTION : 'pushSubscriptions';
      const registrationRef = db.doc(`users/${uid}/${collection}/${target.id}`);
      const ready = await db.runTransaction(async tx => {
        const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid, deps.now());
        const [snapshot, preferenceSnapshot, registrationSnapshot, entries] = await Promise.all([
          tx.get(ref), tx.get(db.doc(notificationPreferencePath(uid, 'activity_sync'))), tx.get(registrationRef),
          Promise.all(claim.batch.entries.map(entry => currentEntry(db, tx, uid, entry, deps.now()))),
        ]);
        const preference = readNotificationCategoryPreference(preferenceSnapshot.data()); const registration = registrationSnapshot.data();
        const liveEntries = entries.filter((entry): entry is ActivityPushEntry => !!entry);
        if (guard.shouldSkip || !preference?.enabled || preference.revision !== claim.batch.categoryRevision
          || snapshot.data()?.lastClaimId !== claim.batch.id || !liveEntries.length
          || registration?.generation !== target.generation) return null;
        if (android) {
          if (!isAndroidPushRegistration(registration) || !registration.activitySync
            || (liveEntries.length === 1 && !isAndroidActivityEventId(liveEntries[0].eventID))) return null;
          return { transport: 'android' as const, registration, entries: liveEntries, destination: `fcm:${registration.token}` };
        }
        if (!isPushRegistration(registration) || !isAutomaticPushOrigin(registration.origin)
          || registration.vapidPublicKey !== config.publicKey) return null;
        return { transport: 'web' as const, registration, entries: liveEntries, destination: registration.endpoint };
      });
      if (!ready || attemptedDestinations.has(ready.destination)) { deps.outcome('cancelled'); return; }
      // Reserve each destination before I/O so an ambiguous response cannot duplicate the alert.
      attemptedDestinations.add(ready.destination);
      let outcome: ActivityPushOutcome = 'accepted';
      try {
        if (ready.transport === 'android') await deps.sendAndroid!(ready.registration, target.id, ready.entries);
        else await deps.send(ready.registration, JSON.stringify(activityNotificationPayload(ready.registration.origin, uid, ready.entries)));
      } catch (error) {
        const { statusCode, code } = (error as { statusCode?: unknown; code?: unknown } | null) ?? {};
        const expired = ready.transport === 'android' ? code === 'messaging/registration-token-not-registered'
          : statusCode === 404 || statusCode === 410;
        outcome = expired ? 'expired' : 'failed';
      }
      deps.outcome(outcome);
      if (outcome !== 'expired') return;
      if (ready.transport === 'android') await removeExpiredAndroidDevice(db, uid, target.id, ready.registration, deps.now());
      else await removeExpiredDevice(db, uid, target.id, target.generation, 'activity_sync', deps.now());
    }));
    if (results.some(result => result.status === 'rejected')) failed = true;
  }
  // Preparation or expired-registration cleanup must not strand other devices or leave sends unawaited.
  // Preserve sweep failure monitoring without exposing the underlying database error or replaying the claim.
  if (failed) throw new Error('Activity notification device processing failed.');
}
