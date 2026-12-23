import * as admin from 'firebase-admin';
import { z } from 'zod';
import { recordGoogleDiscoveryFailure } from '../queue/import-monitoring';
import { HistoryLifecycleChangedError } from '../connection-history/execution';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { getExpireAtTimestamp, TTL_CONFIG } from '../shared/ttl-config';
import { getTokenData } from '../tokens';
import { GoogleHealthAuthAdapter, googleHealthAccountKey } from './auth/adapter';
import { GoogleHealthError, type GoogleHealthClient } from './client';
import { GOOGLE_HEALTH_INGRESS, GOOGLE_HEALTH_TOKENS, GOOGLE_HEALTH_WORKOUT_QUEUE, googleHealthLiveEnabled } from './constants';
import { completedExercises, googleWorkoutEntry, googleWorkoutKey } from './history';
import { allowedLiveTarget, googleConnectionGuard, googleImportIdentity, googleLiveExecution, liveGeneration, type LiveGeneration } from './live';
import { withGoogleHealthClient, type GoogleExecution } from './request';
import { GoogleRemovalWaitingForLease, removeGoogleExercise } from './removal';
import { changeWindow, type Changes, type ChangedWindow } from './webhook-request';

const key = z.string().regex(/^[a-f0-9]{64}$/);
const base = z.object({ account: key, generation: liveGeneration, attempts: z.int().nonnegative() });
const pending = z.union([base.extend({ revoked: z.literal(true) }), base.extend({ removedKey: key }), base.extend({ window: changeWindow })]);

/** Reuse the indexed OAuth lookup. A collection-group hit alone is never authority to access a grant. */
export async function admitGoogleChanges(healthUserId: string, changes: Changes) {
  if (!googleHealthLiveEnabled()) return;

  // Revocation is independent of the workout entitlement and must survive a Pro downgrade.
  if (changes.revoked) await admitBatch(healthUserId, [], [], true);

  if (!changes.windows.length && !changes.removed.length) return;

  // A single signed message may carry several disjoint intervals per exercise.
  // At most 300 windows plus 99 deletion markers and 99 cleanup jobs in the first transaction.

  for (let i = 0; i < Math.max(changes.windows.length, 1); i += 300) {
    await admitBatch(healthUserId, changes.windows.slice(i, i + 300), i === 0 ? changes.removed : []);
  }
}

async function admitBatch(healthUserId: string, windows: ChangedWindow[], removed: string[], revoked = false) {
  const account = googleHealthAccountKey(healthUserId);
  const adapter = new GoogleHealthAuthAdapter();
  const db = admin.firestore();

  try {
    await db.runTransaction(async tx => {
      const matches = await tx.get(adapter.getDuplicateConnectionQuery(account).limit(2));
      const token = matches.docs[0];
      const root = token?.ref.parent.parent;

      if (matches.size !== 1 || !root || root.path !== GOOGLE_HEALTH_TOKENS + '/' + root.id
        || token.id !== account || token.get('healthUserId') !== healthUserId) return;
      const meta = await tx.get(db.doc(`users/${root.id}/meta/${adapter.serviceName}`));

      const generation = liveGeneration.safeParse({
        credentialGeneration: token.get('tokenCredentialGeneration'), connectionGeneration: meta.get('connectionStateGeneration'),
      });

      if (!generation.success) return;

      if (revoked) {
        await googleConnectionGuard(root.id, account, generation.data).inTransaction(tx);
        tx.create(root.collection(GOOGLE_HEALTH_INGRESS).doc(), {
          account, generation: generation.data, revoked: true, attempts: 0,
          expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
        });

        return;
      }

      await googleLiveExecution(root.id, account, generation.data).inTransaction(tx);

      const enqueue = (payload: { removedKey: string } | { window: ChangedWindow }) => {
        tx.create(root.collection(GOOGLE_HEALTH_INGRESS).doc(), {
          account, generation: generation.data, ...payload, attempts: 0,
          expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
        });
      };

      // Fence imports and persist removal together. Only the server-owned link can identify an existing event.
      const refs = removed.map(id => googleImportIdentity(root.id, googleWorkoutKey(root.id, account, id)));
      const links = refs.length ? await tx.getAll(...refs) : [];

      for (const link of links) {
        if (link.get('removedGeneration') === generation.data.connectionGeneration) continue;
        tx.set(link.ref, { removedGeneration: generation.data.connectionGeneration }, { merge: true });

        // An interrupted upload may have a reservation but no committed event link yet.
        enqueue({ removedKey: link.id });
      }

      for (const window of windows) enqueue({ window });
    });
  } catch (error) {
    if (!(error instanceof HistoryLifecycleChangedError)) throw error;
  }
}

type Exercise = Awaited<ReturnType<GoogleHealthClient['listExercises']>>['points'][number];

async function readQueryWindow(execution: GoogleExecution, window: ChangedWindow, method: 'reconcileExercises' | 'listExercises') {
  const found = new Map<string, Exercise>();
  const cursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < 10; page++) {
    const response = await withGoogleHealthClient(execution, (api, owner) => api[method](owner, window.start, window.end, cursor));

    for (const point of completedExercises(response.points, window.start, window.end, Date.now())) found.set(point.id, point);

    if (!response.nextPageToken) return found;

    if (cursors.has(response.nextPageToken)) throw new GoogleHealthError('malformed');
    cursors.add(response.nextPageToken);
    cursor = response.nextPageToken;
  }

  throw new GoogleHealthError('too_large');
}

async function readWindow(execution: GoogleExecution, window: ChangedWindow, method: 'reconcileExercises' | 'listExercises') {
  const found = await readQueryWindow(execution, window, method);

  if (window.tailEnd) {
    const tail = await readQueryWindow(execution, { start: window.end, end: window.tailEnd }, method);

    for (const [id, point] of tail) found.set(id, point);
  }

  return found;
}

async function queuePage(
  execution: GoogleExecution, generation: LiveGeneration, points: Exercise[], changeAt: number,
) {
  const db = admin.firestore();
  const now = Date.now();
  const entries = points.map(point => googleWorkoutEntry(execution, point, now, { liveConnection: generation, liveChangeAt: changeAt }));

  const { admitted, busy } = await db.runTransaction(async tx => {
    await execution.inTransaction(tx);
    const previous = await tx.getAll(...entries.map(entry => entry.ref));
    const missing = previous.filter(row => !row.exists).map(row => db.collection('failed_jobs').doc(row.id));
    const failures = missing.length ? await tx.getAll(...missing, { fieldMask: ['originalCollection'] }) : [];
    const failed = new Set(failures.filter(row => row.get('originalCollection') === GOOGLE_HEALTH_WORKOUT_QUEUE).map(row => row.id));

    const allowed = await Promise.all(entries.map(entry => allowedLiveTarget(tx, execution.userID, entry.ref.id, generation)));
    const ids: string[] = [];
    let waitingForLease = false;

    for (const [index, { ref, data }] of entries.entries()) {
      if (!allowed[index] || failed.has(ref.id)) continue;
      const current = previous[index].data();

      if (current) {
        if (current.firebaseUserID !== data.firebaseUserID || current.googleHealthAccountKey !== data.googleHealthAccountKey
          || current.workoutID !== data.workoutID) throw new HistoryLifecycleChangedError();

        if ((current.liveChangeAt ?? current.dateCreated) >= changeAt) continue;
        const live = current.liveConnection;

        // A history run owns its open child until the history worker finishes.
        if (!live && !current.processed) continue;

        const superseded = live && (live.connectionGeneration !== generation.connectionGeneration
          || live.credentialGeneration !== generation.credentialGeneration);

        const corrections = {
          ...(data.exerciseType && data.exerciseType !== current.exerciseType && { exerciseType: data.exerciseType }),
          ...(data.hasGps !== undefined && data.hasGps !== current.hasGps && { hasGps: data.hasGps }),
          ...(data.sourcePlatform && data.sourcePlatform !== current.sourcePlatform && { sourcePlatform: data.sourcePlatform }),
        };

        if (getActiveRevisionProcessingLease(current, now)) {
          // Retry corrections after the export without holding up other workouts in the window.
          if (superseded || Object.keys(corrections).length) waitingForLease = true;
          continue;
        }

        if (!current.processed && !superseded) {
          // Keep dispatch, retry budget and revision. Never erase fields omitted by a later listing.
          tx.update(ref, { liveChangeAt: changeAt, ...corrections });
          continue;
        }
      }

      tx.set(ref, data);
      ids.push(ref.id);
    }

    return { admitted: ids, busy: waitingForLease };
  });

  if (admitted.length) {
    const { dispatchGoogleLiveBatch } = await import('../queue');
    await dispatchGoogleLiveBatch(execution, admitted);
  }

  return busy;
}

async function recordDiscoveryError(
  ref: admin.firestore.DocumentReference, execution: Pick<GoogleExecution, 'inTransaction'>, attempts: number, code?: GoogleHealthError['code'],
) {
  const terminal = attempts >= 5 || code === 'too_large' || code === 'invalid_id' || code === 'malformed';

  const result = await admin.firestore().runTransaction(async tx => {
    const current = await tx.get(ref);

    // Another delivery may already have succeeded or recorded this attempt.
    if (!current.exists || current.get('failed') || current.get('attempts') !== attempts) return;

    try {
      await execution.inTransaction(tx);
    } catch (error) {
      if (!(error instanceof HistoryLifecycleChangedError)) throw error;
      // The server-only ingress window is a leaf. Disconnect or account deletion cancels retries.
      tx.delete(ref);

      return;
    }

    tx.update(ref, terminal ? { failed: true } : { attempts: attempts + 1 });

    return terminal ? 'failed' : 'retry';
  });

  if (result === 'failed') recordGoogleDiscoveryFailure('discovery_exhausted');

  if (result === 'retry') throw new Error('Retry Google Health exercise discovery.');
}

/** A system notification can arrive after a reconnect. Only a terminal failure
 * of the generation-fenced refresh may invalidate its current credential. */
async function confirmGoogleRevocation(guard: ReturnType<typeof googleConnectionGuard>, generation: LiveGeneration) {
  const db = admin.firestore();

  const token = await db.runTransaction(async tx => {
    await guard.inTransaction(tx);

    return tx.get(db.doc(guard.tokenPath));
  });

  await getTokenData(token, guard.serviceName, true, {
    opaqueTelemetry: true,
    allowSupersededSnapshotRetry: false,
    expectedActiveOAuthCredentialGeneration: generation.credentialGeneration,
    beforeRefreshRequest: () => db.runTransaction(guard.inTransaction),
  });
}

/** Redelivery re-reads server state. No grant, raw notification, cursor or TCX is stored on the trigger. */
export async function discoverGoogleChanges(ref: admin.firestore.DocumentReference) {
  if (!googleHealthLiveEnabled()) return;
  const root = ref.parent.parent;

  if (!root || root.path !== GOOGLE_HEALTH_TOKENS + '/' + root.id || ref.parent.id !== GOOGLE_HEALTH_INGRESS) return;
  const snapshot = await ref.get();

  if (!snapshot.exists || !snapshot.createTime || snapshot.get('failed')) return;
  const job = pending.parse(snapshot.data());
  const { account, generation, attempts } = job;
  const execution = googleLiveExecution(root.id, account, generation);
  // Lifecycle notifications survive a Pro downgrade. Ownership and generations still apply.
  const guard = 'removedKey' in job || 'revoked' in job ? googleConnectionGuard(root.id, account, generation) : execution;
  const changeAt = snapshot.createTime.toMillis();

  try {
    if ('revoked' in job) {
      await confirmGoogleRevocation(guard, generation);
      // A successful refresh proves a current grant still exists. Keep it connected.
      await ref.delete();

      return;
    }

    if ('removedKey' in job) {
      await removeGoogleExercise(guard, generation, job.removedKey, snapshot.createTime);
      // Removal jobs share the server-only ingress leaf collection.
      await ref.delete();

      return;
    }

    const { window } = job;
    const reconciled = await readWindow(execution, window, 'reconcileExercises');
    const listed = await readWindow(execution, window, 'listExercises');
    // Reconcile can collapse overlapping sources. List supplies the original identities and metadata.
    // Wait briefly for eventual consistency without guessing that missing rows are deletions.
    const incomplete = !listed.size || [...reconciled.keys()].some(id => !listed.has(id));

    if (incomplete && attempts < 2) throw new GoogleHealthError('unavailable');

    const points = [...listed.values()];
    let waitingForLease = false;

    for (let i = 0; i < points.length; i += 25) {
      if (await queuePage(execution, generation, points.slice(i, i + 25), changeAt)) waitingForLease = true;
    }

    if (waitingForLease) throw new GoogleHealthError('unavailable');

    if (incomplete) recordGoogleDiscoveryFailure('incomplete_window');
  } catch (error) {
    if (error instanceof GoogleRemovalWaitingForLease) throw error;

    if (!(error instanceof HistoryLifecycleChangedError)) {
      return recordDiscoveryError(ref, guard, attempts, error instanceof GoogleHealthError ? error.code : undefined);
    }
  }

  // Ingress windows are server-only leaf documents with no child collections.
  await ref.delete();
}
