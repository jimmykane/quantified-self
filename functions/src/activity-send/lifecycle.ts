import { FUNCTIONS_REGION } from '../../../shared/functions-manifest';
import { cleanupSendSourceRow } from './source-cleanup';
import * as admin from 'firebase-admin';
import { cleanupSendUploadReservations } from './upload-cleanup';
import { onDocumentWritten, onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getHistoricalActivityRouteId } from '../../../shared/activity-sync-routes';
import { ACTIVITY_SEND_PROVIDERS, activitySendTerminal } from '../../../shared/activity-send';
import { enqueueActivitySyncQueueItem } from '../activity-sync/queue';
import { batchRef, guardedBackgroundSendTransaction, operationRef, SendOperation, SendSource } from './store';
import { projectSendQueue, sendOperationNeedsAdmission } from './policy';
import { getUserDeletionGuardState } from '../shared/user-deletion-guard';
import { recordActivitySendCleanup } from '../activity-sync/monitoring';

const SEND_CLEANUP_BUDGET_MS = 4 * 60_000;
const RESERVATION_BUDGET_WITH_DUE_BATCHES_MS = 60_000;
const RETIRED_SOURCE_CONCURRENCY = 4;

/** Stop is durable even when its callable reply or an intermediate storage cleanup fails. */
export async function reconcileStoppedSend(uid: string, id: string): Promise<void> {
  const op = operationRef(uid, id);
  const current = (await op.get()).data() as SendOperation | undefined;

  if (!current?.stopped || current.stopComplete || (await getUserDeletionGuardState(admin.firestore(), uid)).shouldSkip) return;
  let query = op.collection('rows').orderBy(FieldPath.documentId()).limit(50);

  if (current.stopCursor) query = query.startAfter(current.stopCursor);
  const rows = await query.get();

  for (const source of rows.docs) {
    const clean = await guardedBackgroundSendTransaction(uid, async tx => {
      const [live, privateRow, parent, visible] = await Promise.all([tx.get(op), tx.get(source.ref), tx.get(batchRef(uid, id)), tx.get(batchRef(uid, id).collection('rows').doc(source.id))]);

      if (!live.data()?.stopped || !privateRow.exists) return false;
      const data = privateRow.data()!;
      const queueRef = data.queueId ? admin.firestore().collection('activitySyncQueue').doc(data.queueId) : null;
      const queue = queueRef ? (await tx.get(queueRef)).data() : undefined;
      const ownsQueue = queue?.userID === uid && queue.sendBatchID === id && queue.sendRowID === source.id;
      // Stop closes retries for a confirmed terminal failure. Its result and IDs remain intact,
      // but the temporary source is no longer needed.
      const failedProcessing = ownsQueue && queue.processed === true && queue.resultStatus === 'skipped' && queue.sendConfirmedFailure === true;
      const canStop = !ownsQueue || queue.resultStatus !== 'success' && projectSendQueue(queue).recovery !== 'review_provider' && !queue.destinationUploadID && !queue.providerOperationStartedAt;

      const projection = canStop
        ? { status: 'stopped' as const, recovery: 'none' as const, message: 'Stopped before sending.' }
        : projectSendQueue(queue!);

      if (ownsQueue && canStop) tx.update(queueRef!, { processed: true, resultStatus: 'skipped', skippedReason: 'send_stopped' });
      tx.update(source.ref, { admitted: true });

      if (!data.excluded && !data.removed && parent.exists && visible.exists) {
        const finished = Number(parent.data()?.finished || 0) + Number(activitySendTerminal(projection.status)) - Number(activitySendTerminal(visible.data()!.status));
        tx.update(visible.ref, projection);
        tx.update(parent.ref, { finished, state: finished >= Number(parent.data()?.total) ? 'complete' : 'confirmed', updatedAt: Math.max(Date.now(), Number(parent.data()?.updatedAt || 0) + 1) });
      }

      return canStop || failedProcessing || ['delivered', 'duplicate', 'stopped'].includes(projection.status);
    });

    if (clean) await cleanupSendSourceRow(source.ref);
  }

  // Advance only after every row and exact-generation cleanup in this page succeeds.
  await guardedBackgroundSendTransaction(uid, async tx => {
    const live = await tx.get(op);

    if (!live.exists || !live.data()?.stopped || (live.data()?.stopCursor || null) !== (current.stopCursor || null)) return;
    tx.update(op, { ...(rows.size ? { stopCursor: rows.docs[rows.size - 1].id } : {}), stopComplete: rows.size < 50 });
  });
}

export async function admitSendRows(uid: string, id: string): Promise<void> {
  const op = operationRef(uid, id);
  const current = (await op.get()).data() as SendOperation | undefined;

  if (!current || (await getUserDeletionGuardState(admin.firestore(), uid)).shouldSkip) return;
  // Removal publishes no row to retry from the browser. Drain its durable intent even for drafts.
  const removed = await op.collection('rows').where('cleanupPending', '==', true).limit(50).get();

  for (const row of removed.docs) await cleanupSendSourceRow(row.ref);

  if (removed.size === 50) await guardedBackgroundSendTransaction(uid, async tx => {
    const live = await tx.get(op);

    if (live.exists) tx.update(op, { sourceCleanupProgressAt: Date.now(), sourceCleanupRevision: FieldValue.increment(1) });
  });

  if (current?.stopped) {
    await reconcileStoppedSend(uid, id);

    return;
  }

  if (current.state !== 'confirmed') return;
  const rows = await op.collection('rows').where('admitted', '==', false).limit(50).get();

  for (const row of rows.docs) {
    const source = row.data() as SendSource & { excluded?: boolean; removed?: boolean };

    if (current.stopped || source.excluded || source.removed) {
      const stopped = await guardedBackgroundSendTransaction(uid, async tx => {
        const sourceSnapshot = await tx.get(row.ref);
        const parent = await tx.get(batchRef(uid, id));
        const visible = await tx.get(batchRef(uid, id).collection('rows').doc(row.id));

        // Admission can commit a queue link after this page was read. Such work
        // belongs to the queue projection, including any already-claimed upload.
        if (!sourceSnapshot.exists || sourceSnapshot.data()?.admitted) return false;
        tx.update(row.ref, { admitted: true });

        if (!source.excluded && !source.removed && visible.exists && parent.exists) {
          const finished = Number(parent.data()?.finished || 0) + Number(!activitySendTerminal(visible.data()!.status));
          tx.update(visible.ref, { status: 'stopped', recovery: 'none', message: 'Stopped before sending.' });
          tx.update(parent.ref, { finished, state: finished >= Number(parent.data()?.total) ? 'complete' : 'confirmed', updatedAt: Math.max(Date.now(), Number(parent.data()?.updatedAt || 0) + 1) });
        }

        return true;
      });

      if (stopped && !source.excluded) await cleanupSendSourceRow(row.ref);
      continue;
    }

    const routeId = getHistoricalActivityRouteId(source.sourceServiceName, ACTIVITY_SEND_PROVIDERS[current.provider]);

    if (!routeId) throw new Error('Unsupported activity send route.');
    const result = await enqueueActivitySyncQueueItem({ routeId, userID: uid, eventID: source.eventID, sourceServiceName: source.sourceServiceName, destinationServiceName: ACTIVITY_SEND_PROVIDERS[current.provider], originalFile: source.originalFile, manual: true, deliveryMode: current.source === 'files' ? 'direct' : 'historical', sendBatchID: id, sendRowID: row.id, destinationPinnedProviderUserID: current.providerAccount });

    const duplicateSource = await guardedBackgroundSendTransaction(uid, async tx => {
      const sourceSnapshot = await tx.get(row.ref);
      const queue = await tx.get(admin.firestore().collection('activitySyncQueue').doc(result.queueItemId));
      const parent = await tx.get(batchRef(uid, id));
      const visible = await tx.get(batchRef(uid, id).collection('rows').doc(row.id));
      const liveOperation = await tx.get(op);

      if (!sourceSnapshot.exists || !parent.exists || !visible.exists) return;
      const ownsQueue = queue.data()?.sendBatchID === id && queue.data()?.sendRowID === row.id;
      tx.update(row.ref, { admitted: true, ...(ownsQueue ? { queueId: result.queueItemId } : {}) });

      const projection = ownsQueue ? projectSendQueue(queue.data()!) : Number(liveOperation.data()?.expiresAt) <= Date.now()
        ? { status: 'needs_action' as const, recovery: 'choose_file' as const, message: 'The sending window expired. Review a new draft before sending.' }
        : liveOperation.data()?.stopped
        ? { status: 'stopped' as const, recovery: 'none' as const, message: 'Stopped before sending.' }
        : { status: 'duplicate' as const, recovery: 'none' as const, message: 'Already sent or queued; no additional copy was scheduled.' };

      const finished = Number(parent.data()?.finished || 0) + Number(activitySendTerminal(projection.status)) - Number(activitySendTerminal(visible.data()!.status));
      tx.update(visible.ref, projection);
      const state = finished >= Number(parent.data()?.total) ? 'complete' : 'confirmed';

      if (parent.data()?.finished !== finished || parent.data()?.state !== state || visible.data()!.status !== projection.status && activitySendTerminal(projection.status)) tx.update(parent.ref, { finished, updatedAt: Math.max(Date.now(), Number(parent.data()?.updatedAt || 0) + 1), state });

      return !ownsQueue;
    });

    if (duplicateSource) await cleanupSendSourceRow(row.ref);
  }

  // A bounded page progresses independently of the browser. Retry-enabled writes recover failures.
  if (rows.size) await guardedBackgroundSendTransaction(uid, async tx => {
    const snapshot = await tx.get(op);

    if (snapshot.exists && snapshot.data()?.state === 'confirmed') tx.update(op, { admissionProgressAt: Date.now() });
  });
}

export const admitActivitySend = onDocumentWritten({ document: 'users/{uid}/activitySendOperations/{batchId}', region: FUNCTIONS_REGION, memory: '512MiB', timeoutSeconds: 300, retry: true }, async event => {
  if (!event.data?.after.exists) return;

  if (!sendOperationNeedsAdmission(event.data.before.data(), event.data.after.data()!)) return;
  await admitSendRows(event.params.uid, event.params.batchId);
});

export async function projectSendDelivery(queueRef: admin.firestore.DocumentReference): Promise<void> {
  const initial = (await queueRef.get()).data();

  if (!initial?.sendBatchID || !initial.sendRowID || !initial.userID || (await getUserDeletionGuardState(admin.firestore(), initial.userID)).shouldSkip) return;
  await guardedBackgroundSendTransaction(initial.userID, async tx => {
    const snapshot = await tx.get(queueRef); const data = snapshot.data();

    if (!data || data.sendBatchID !== initial.sendBatchID || data.sendRowID !== initial.sendRowID) return;
    const batch = batchRef(data.userID, data.sendBatchID);
    const rowRef = batch.collection('rows').doc(data.sendRowID);
    const operation = operationRef(data.userID, data.sendBatchID);
    const [parent, row, privateParent, source] = await Promise.all([tx.get(batch), tx.get(rowRef), tx.get(operation), tx.get(operation.collection('rows').doc(data.sendRowID))]);

    if (!parent.exists || !row.exists) return;
    const projection = projectSendQueue(data);
    const finished = Number(parent.data()?.finished || 0) + Number(activitySendTerminal(projection.status)) - Number(activitySendTerminal(row.data()!.status));
    const projectedRow = { ...projection, attempts: Number(data.totalRetryCount || data.retryCount || 0) + Number(source.data()?.priorAttempts || 0) + Number(!!data.providerOperationStartedAt) };
    const rowChanged = Object.entries(projectedRow).some(([key, value]) => row.data()![key] !== value);

    if (rowChanged) tx.update(rowRef, projectedRow);
    const state = finished >= Number(parent.data()?.total) ? 'complete' : 'confirmed';
    const outcomeChanged = row.data()!.status !== projection.status && (activitySendTerminal(row.data()!.status) || activitySendTerminal(projection.status));

    if (outcomeChanged || parent.data()?.finished !== finished || parent.data()?.state !== state) tx.update(batch, { finished, updatedAt: Math.max(Date.now(), Number(parent.data()?.updatedAt || 0) + 1), state });

    if (privateParent.exists && privateParent.data()?.finished !== finished) tx.update(operation, { finished, updatedAt: Date.now() });
  });
  const current = (await queueRef.get()).data();

  if (!current || current.userID !== initial.userID || current.sendBatchID !== initial.sendBatchID || current.sendRowID !== initial.sendRowID) return;

  // Stop may finish while an accepted upload is still processing. Its later confirmed failure
  // has no retry authority or source requirement, even when the Stop cursor is already complete.
  const stoppedFailure = current.processed === true && current.resultStatus === 'skipped' && current.sendConfirmedFailure === true
    && (await operationRef(initial.userID, initial.sendBatchID).get()).data()?.stopped === true;

  if (stoppedFailure || ['delivered', 'duplicate', 'stopped'].includes(projectSendQueue(current).status)) {
    await cleanupSendSourceRow(operationRef(initial.userID, initial.sendBatchID).collection('rows').doc(initial.sendRowID));
  }
}

/** A terminal unaccepted failure moves the queue row to failed_jobs. Project that committed result too. */
export async function projectFailedSendDelivery(queueId: string, expected: Record<string, unknown>): Promise<void> {
  if (typeof expected.userID !== 'string' || typeof expected.sendBatchID !== 'string' || typeof expected.sendRowID !== 'string') return;
  const uid = expected.userID, id = expected.sendBatchID, rowId = expected.sendRowID;
  await guardedBackgroundSendTransaction(uid, async tx => {
    const db = admin.firestore();
    const batch = batchRef(uid, id), operation = operationRef(uid, id);

    const [live, failed, parent, row, source, privateParent] = await Promise.all([
      tx.get(db.doc(`activitySyncQueue/${queueId}`)), tx.get(db.doc(`failed_jobs/${queueId}`)),
      tx.get(batch), tx.get(batch.collection('rows').doc(rowId)), tx.get(operation.collection('rows').doc(rowId)), tx.get(operation),
    ]);

    const failure = failed.data();

    if (live.exists || failure?.originalCollection !== 'activitySyncQueue' || failure.userID !== uid
      || failure.sendBatchID !== id || failure.sendRowID !== rowId || failure.dateCreated !== expected.dateCreated
      || !parent.exists || !row.exists || !privateParent.exists || source.data()?.queueId !== queueId) return;

    const projection = { status: 'needs_action' as const, recovery: 'choose_file' as const,
      message: 'This activity could not be sent after retries. Review a new send before trying again.' };

    const finished = Number(parent.data()?.finished || 0) + Number(!activitySendTerminal(row.data()!.status));

    if (Object.entries(projection).some(([key, value]) => row.data()![key] !== value)) tx.update(row.ref, projection);
    const state = finished >= Number(parent.data()?.total) ? 'complete' : 'confirmed';

    if (row.data()!.status !== projection.status || parent.data()?.finished !== finished || parent.data()?.state !== state) tx.update(batch, { finished, state, updatedAt: Math.max(Date.now(), Number(parent.data()?.updatedAt || 0) + 1) });

    if (privateParent.data()?.finished !== finished) tx.update(operation, { finished, updatedAt: Date.now() });
  });
}

export const projectActivitySendDelivery = onDocumentWritten({ document: 'activitySyncQueue/{queueId}', region: FUNCTIONS_REGION, memory: '256MiB', timeoutSeconds: 60, retry: true }, async event => {
  if (!event.data?.after.exists) {
    const before = event.data?.before.exists ? event.data.before.data() : undefined;

    if (before) await projectFailedSendDelivery(event.params.queueId, before);

    return;
  }

  // Admission commits ownership atomically; a later linked write has its own retryable event.
  const data = event.data.after.data();

  if (!data?.sendBatchID || !data.sendRowID || !data.userID) return;
  // Linked events still read current state, including when delivered out of order.
  await projectSendDelivery(event.data.after.ref);
});

export async function cleanupSendSources(op: admin.firestore.DocumentReference, confirmed = false): Promise<void> {
  const rows = await op.collection('rows').get();
  const retired: admin.firestore.DocumentReference[] = [];

  for (const row of rows.docs) {
    const data = row.data();

    // Confirmed sends cannot stage more files. These rows already released their shared quota.
    if (confirmed && data.digest && data.reservedBytes === 0) retired.push(row.ref);
    else await cleanupSendSourceRow(row.ref);
  }

  for (let offset = 0; offset < retired.length; offset += RETIRED_SOURCE_CONCURRENCY) {
    const results = await Promise.allSettled(retired.slice(offset, offset + RETIRED_SOURCE_CONCURRENCY).map(cleanupSendSourceRow));
    const failure = results.find(result => result.status === 'rejected');

    if (failure) throw failure.reason;
  }
}

export async function cleanupExpiredSends(now = Date.now()): Promise<void> {
  const startedAt = performance.now();
  const stopStartingAt = startedAt + SEND_CLEANUP_BUDGET_MS;
  const expired = await admin.firestore().collectionGroup('activitySendOperations').where('cleanupAfter', '<=', Timestamp.fromMillis(now)).limit(100).get();
  // Reservation reconciliation runs first. Give due batches time even under a steady reservation backlog.
  const stopStartingReservationsAt = expired.empty ? stopStartingAt : startedAt + RESERVATION_BUDGET_WITH_DUE_BATCHES_MS;
  let failed = 0;

  try { await cleanupSendUploadReservations(now, undefined, () => performance.now() < stopStartingReservationsAt); } catch { failed++; }

  for (const op of expired.docs) {
    if (performance.now() >= stopStartingAt) break;

    try {
      await cleanupSendSources(op.ref, op.data().state === 'confirmed');
      const uid = op.ref.parent.parent!.id;

      if (op.data().sourceExpired || (await getUserDeletionGuardState(admin.firestore(), uid)).shouldSkip) {
        // Keep the scheduled retry marker until every descendant tree is gone. The SDK can
        // delete a document root even when a descendant deletion fails.
        await admin.firestore().recursiveDelete(batchRef(uid, op.id));

        for (const descendants of await op.ref.listCollections()) await admin.firestore().recursiveDelete(descendants);
        await admin.firestore().recursiveDelete(op.ref);
        continue;
      }

      const rows = await op.ref.collection('rows').get();

      for (const source of rows.docs) {
        if (source.data().queueId) {
          const queue = admin.firestore().collection('activitySyncQueue').doc(source.data().queueId);
          await guardedBackgroundSendTransaction(uid, async tx => {
            const current = (await tx.get(queue)).data();

            if (current?.sendBatchID === op.id && !current.processed && !current.destinationUploadID && !current.providerOperationStartedAt) {
              tx.update(queue, { processed: true, resultStatus: 'skipped', skippedReason: 'send_source_expired' });
            }
          });
        }
      }

      await guardedBackgroundSendTransaction(uid, async tx => {
        const current = await tx.get(op.ref); const visible = await tx.get(batchRef(uid, op.id));

        if (!current.exists) return;
        tx.update(op.ref, { sourceExpired: true, stopped: true, cleanupAfter: Timestamp.fromMillis(Number(current.data()?.createdAt) + 30 * 86400_000) });

        if (visible.exists) tx.update(visible.ref, { stopped: true, reviewed: false, updatedAt: Math.max(now, Number(visible.data()?.updatedAt || 0) + 1) });
      });
    } catch { failed++; }
  }

  recordActivitySendCleanup(failed ? 'failed' : 'completed');

  if (failed) throw new Error('Temporary activity send cleanup must be retried.');
}

export const cleanupActivitySends = onSchedule({ schedule: 'every 60 minutes', region: FUNCTIONS_REGION, memory: '256MiB', timeoutSeconds: 300 }, () => cleanupExpiredSends());

export async function cleanupDeletedSendAccount(uid: string, now = Date.now()): Promise<void> {
  const results = await Promise.allSettled([
    admin.storage().bucket().deleteFiles({ prefix: `users/${uid}/activitySendSources/` }),
    cleanupSendUploadReservations(now, uid),
  ]);

  if (results.some(result => result.status === 'rejected')) throw new Error('Deleted account activity source cleanup must be retried.');
}

export const cleanupActivitySendOnDelete = onDocumentDeleted({ document: 'users/{uid}', region: FUNCTIONS_REGION, memory: '256MiB', timeoutSeconds: 300, retry: true }, async event => {
  if (!event.data) return;
  // Account cleanup owns this exact feature prefix, including late/orphan staging writes.
  await cleanupDeletedSendAccount(event.params.uid);
});
