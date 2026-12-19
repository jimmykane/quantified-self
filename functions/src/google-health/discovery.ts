import * as admin from 'firebase-admin';
import { z } from 'zod';
import { recordGoogleDiscoveryFailure } from '../queue/import-monitoring';
import { HistoryLifecycleChangedError } from '../connection-history/execution';
import { getActiveRevisionProcessingLease } from '../queue/revision-processing-lease';
import { getExpireAtTimestamp, TTL_CONFIG } from '../shared/ttl-config';
import { GoogleHealthAuthAdapter, googleHealthAccountKey } from './auth/adapter';
import { GoogleHealthError, type GoogleHealthClient } from './client';
import { GOOGLE_HEALTH_INGRESS, GOOGLE_HEALTH_TOKENS, GOOGLE_HEALTH_WORKOUT_QUEUE, googleHealthLiveEnabled } from './constants';
import { completedExercises, googleWorkoutEntry, googleWorkoutKey } from './history';
import { allowedLiveTarget, googleImportIdentity, googleLiveExecution, liveGeneration, type LiveGeneration } from './live';
import { withGoogleHealthClient, type GoogleExecution } from './request';
import { changeWindow, type Changes, type ChangedWindow } from './webhook-request';

const pending = z.object({
  account: z.string().regex(/^[a-f0-9]{64}$/), generation: liveGeneration, window: changeWindow,
  attempts: z.int().nonnegative(),
});

/** Reuse the indexed OAuth lookup. A collection-group hit alone is never authority to access a grant. */
export async function admitGoogleChanges(healthUserId: string, changes: Changes) {
  if (!googleHealthLiveEnabled()) return;
  // A single signed message may carry several disjoint intervals per exercise.
  // Leave room for all 99 delete markers even in the first transaction.

  for (let i = 0; i < Math.max(changes.windows.length, 1); i += 300) {
    await admitBatch(healthUserId, changes.windows.slice(i, i + 300), i === 0 ? changes.removed : []);
  }
}

async function admitBatch(healthUserId: string, windows: ChangedWindow[], removed: string[]) {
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
      await googleLiveExecution(root.id, account, generation.data).inTransaction(tx);

      // A precise DELETE fences queued work immediately. It never deletes an owner's QS event.
      for (const id of removed) {
        const ref = googleImportIdentity(root.id, googleWorkoutKey(root.id, account, id));
        tx.set(ref, { removedGeneration: generation.data.connectionGeneration }, { merge: true });
      }

      for (const window of windows) {
        tx.create(root.collection(GOOGLE_HEALTH_INGRESS).doc(), {
          account, generation: generation.data, window, attempts: 0,
          expireAt: getExpireAtTimestamp(TTL_CONFIG.QUEUE_ITEM_IN_DAYS),
        });
      }
    });
  } catch (error) {
    if (!(error instanceof HistoryLifecycleChangedError)) throw error;
  }
}

type Exercise = Awaited<ReturnType<GoogleHealthClient['listExercises']>>['points'][number];

async function readWindow(execution: GoogleExecution, window: ChangedWindow, method: 'reconcileExercises' | 'listExercises') {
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

async function queuePage(
  execution: GoogleExecution, generation: LiveGeneration, points: Exercise[], changeAt: number,
) {
  const db = admin.firestore();
  const now = Date.now();
  const entries = points.map(point => googleWorkoutEntry(execution, point, now, { liveConnection: generation, liveChangeAt: changeAt }));

  const admitted = await db.runTransaction(async tx => {
    await execution.inTransaction(tx);
    const previous = await tx.getAll(...entries.map(entry => entry.ref));
    const missing = previous.filter(row => !row.exists).map(row => db.collection('failed_jobs').doc(row.id));
    const failures = missing.length ? await tx.getAll(...missing, { fieldMask: ['originalCollection'] }) : [];
    const failed = new Set(failures.filter(row => row.get('originalCollection') === GOOGLE_HEALTH_WORKOUT_QUEUE).map(row => row.id));

    const allowed = await Promise.all(entries.map(entry => allowedLiveTarget(tx, execution.userID, entry.ref.id, generation)));
    const ids: string[] = [];

    for (const [index, { ref, data }] of entries.entries()) {
      if (!allowed[index] || failed.has(ref.id)) continue;
      const current = previous[index].data();

      if (current) {
        if (current.firebaseUserID !== data.firebaseUserID || current.googleHealthAccountKey !== data.googleHealthAccountKey
          || current.workoutID !== data.workoutID) throw new HistoryLifecycleChangedError();

        // A prior connection cannot claim the new connection's delivery. Leave active
        // leases and current history jobs alone, including work awaiting a retry.
        const superseded = current.liveConnection && current.liveConnection.connectionGeneration !== generation.connectionGeneration;

        if ((!current.processed && !superseded) || getActiveRevisionProcessingLease(current, now)
          || (current.liveChangeAt ?? current.dateCreated) >= changeAt) continue;
      }

      tx.set(ref, data);
      ids.push(ref.id);
    }

    return ids;
  });

  if (admitted.length) {
    const { dispatchGoogleLiveBatch } = await import('../queue');
    await dispatchGoogleLiveBatch(execution, admitted);
  }
}

/** Redelivery re-reads server state. No grant, raw notification, cursor or TCX is stored on the trigger. */
export async function discoverGoogleChanges(ref: admin.firestore.DocumentReference) {
  if (!googleHealthLiveEnabled()) return;
  const root = ref.parent.parent;

  if (!root || root.path !== GOOGLE_HEALTH_TOKENS + '/' + root.id || ref.parent.id !== GOOGLE_HEALTH_INGRESS) return;
  const snapshot = await ref.get();

  if (!snapshot.exists || !snapshot.createTime || snapshot.get('failed')) return;
  const { account, generation, window, attempts } = pending.parse(snapshot.data());
  const execution = googleLiveExecution(root.id, account, generation);
  const changeAt = snapshot.createTime.toMillis();

  try {
    const reconciled = await readWindow(execution, window, 'reconcileExercises');
    const listed = await readWindow(execution, window, 'listExercises');
    // Reconcile can collapse overlapping sources. List supplies the original identities and metadata.
    // Wait briefly for eventual consistency without guessing that missing rows are deletions.
    const incomplete = !listed.size || [...reconciled.keys()].some(id => !listed.has(id));

    if (incomplete && attempts < 2) throw new GoogleHealthError('unavailable');

    if (incomplete) recordGoogleDiscoveryFailure('incomplete_window');
    const points = [...listed.values()];

    for (let i = 0; i < points.length; i += 25) {
      await queuePage(execution, generation, points.slice(i, i + 25), changeAt);
    }
  } catch (error) {
    if (!(error instanceof HistoryLifecycleChangedError)) {
      if (attempts >= 5 || (error instanceof GoogleHealthError && ['too_large', 'invalid_id', 'malformed'].includes(error.code))) {
        await ref.update({ failed: true });
        recordGoogleDiscoveryFailure('discovery_exhausted');

        return;
      }

      await ref.update({ attempts: admin.firestore.FieldValue.increment(1) });
      throw new Error('Retry Google Health exercise discovery.');
    }
  }

  await ref.delete();
}
