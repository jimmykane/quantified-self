import { randomUUID } from 'node:crypto';
import * as logger from 'firebase-functions/logger';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { FUNCTIONS_MANIFEST } from '../../../../shared/functions-manifest';
import { getUserDeletionGuardStateInTransaction } from '../../shared/user-deletion-guard';
import { enqueueTrainingDeliveryTask, getCloudTaskQueueDepthForQueue } from '../../shared/cloud-tasks';
import { CLOUD_TASK_RETRY_CONFIG, MAX_PENDING_TASKS } from '../../shared/queue-config';
import { config } from '../../config';
import { FUNCTION_SECRET_BINDINGS } from '../../secrets';
import { DELIVERY_QUEUE, type DeliveryRuntime } from './contracts';
import { productionDeliveryRuntime } from './runtime';
import { reconcileTrainingDeliveryPage } from './store';
import { processTrainingDelivery } from './worker';
import { processTrainingVerification } from './verification-worker';
import { observeTrainingQueueHealth } from './monitoring';
import { RECONCILIATION_BATCH_MS } from './reconciliation-coordinator';

const region = FUNCTIONS_MANIFEST.processTrainingDeliveryTask.region;
const RECOVERY_DISPATCH_PAGE_SIZE = 25;
const MAX_RECOVERY_SCAN_PER_PRIORITY = 100;

export async function dispatchTrainingDeliveryJob(runtime: DeliveryRuntime, id: string,
  enqueue = enqueueTrainingDeliveryTask): Promise<boolean> {
  const ref = runtime.db.collection(DELIVERY_QUEUE).doc(id);
  const dispatchId = randomUUID();

  const claimed = await runtime.db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);

    if (!snapshot.exists) return false;
    const job = snapshot.data()!;

    if (typeof job.uid !== 'string' || job.dueAtMs > runtime.now()) return false;

    if ((await getUserDeletionGuardStateInTransaction(runtime.db, tx, job.uid)).shouldSkip) {
      // Jobs never have descendants. Deleting this leaf cannot recreate any user state.
      tx.delete(ref);

      return false;
    }

    if (job.kind === 'reconcile') {
      if (job.reconciliationLease?.expiresAtMs > runtime.now()) {
        tx.set(ref, { dueAtMs: job.reconciliationLease.expiresAtMs }, { merge: true });

        return false;
      }

      // A fixed first-event deadline coalesces a burst without sliding under continuous edits.
      if (!job.scanKey && !job.targetWorkoutId && !job.batchNotBeforeMs
        && (job.generation ?? 0) !== (job.settledGeneration ?? 0)) {
        tx.set(ref, { batchNotBeforeMs: runtime.now() + RECONCILIATION_BATCH_MS,
          dueAtMs: runtime.now() + RECONCILIATION_BATCH_MS }, { merge: true });

        return false;
      }

      if (job.batchNotBeforeMs > runtime.now()) {
        tx.set(ref, { dueAtMs: job.batchNotBeforeMs }, { merge: true });

        return false;
      }
    }

    // Recovery must not invalidate tasks still waiting in the queue. Keep the account
    // reservation until one task claims it; use a fresh enqueue ID to recover lost tasks.
    const reservation = job.kind === 'reconcile' && typeof job.dispatchReservation === 'string' && job.dispatchReservation
      ? job.dispatchReservation : dispatchId;

    tx.set(ref, { dispatchReservation: reservation, dueAtMs: runtime.now() + 60_000 }, { merge: true });

    return reservation;
  });

  if (!claimed) return false;
  // Reservation first: crashes before/after enqueue are both recovered by the due scan.
  await enqueue(id, claimed, dispatchId);

  return true;
}

export const processTrainingDeliveryTask = onTaskDispatched({ region, timeoutSeconds: 120, memory: '512MiB',
  secrets: FUNCTION_SECRET_BINDINGS.processTrainingDeliveryTask,
  retryConfig: CLOUD_TASK_RETRY_CONFIG, rateLimits: { maxConcurrentDispatches: 10, maxDispatchesPerSecond: 10 } }, async request => {
  const id = request.data?.queueItemId;

  if (typeof id !== 'string' || !/^(reconcile_)?[a-f0-9]{64}$/.test(id)) return;
  const context = { queueItemId: id, taskId: request.id, taskRetryCount: request.retryCount };
  let jobKind = 'unread';
  logger.info('[TrainingDeliveryTask]', { event: 'started', ...context });

  try {
    const runtime = productionDeliveryRuntime();
    const doc = await runtime.db.collection(DELIVERY_QUEUE).doc(id).get();

    // Queue rows are leaves. A deleted row is a completed/cancelled task, never a reason to recreate it.
    if (!doc.exists) {
      logger.info('[TrainingDeliveryTask]', { event: 'acknowledged', ...context, reason: 'missing_job' });

      return;
    }

    const job = doc.data()!;
    jobKind = ['reconcile', 'delivery', 'verification'].includes(job.kind) ? job.kind : 'unknown';

    if (job.kind === 'reconcile') await reconcileTrainingDeliveryPage(runtime, job.uid,
      typeof request.data?.reservation === 'string' ? request.data.reservation : '');
    else if (job.kind === 'delivery') await processTrainingDelivery(runtime, job.uid, job.deliveryId);
    else if (job.kind === 'verification') await processTrainingVerification(runtime, job.uid, job.deliveryId);
    // A normal handler return is not proof of provider acceptance or committed delivery.
    logger.info('[TrainingDeliveryTask]', { event: 'acknowledged', ...context, jobKind,
      reason: jobKind === 'unknown' ? 'unknown_job_kind' : 'handler_returned' });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    logger.error('[TrainingDeliveryTask]', { event: 'failed', ...context, jobKind,
      errorCode: typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 16 ? code : 'unknown' });
    throw error; // Preserve the original retry behavior; never log raw errors, payloads or credentials.
  }
});

export const onTrainingDeliveryQueued = onDocumentWritten({
  document: `${DELIVERY_QUEUE}/{jobId}`, region, memory: '512MiB', retry: true,
}, async event => {
  if (!event.data?.after.exists || event.data.after.data()?.dueAtMs > Date.now()) return;

  // Verification is dispatched by the prioritized recovery scan, never ahead of writes.
  if (event.data.after.data()?.kind === 'verification') return;

  // COROS delivery leaves are coalesced by the existing minute dispatcher so
  // one task can lease and send up to 30 compatible workouts.
  if (event.data.after.data()?.kind === 'delivery' && event.data.after.data()?.provider === 'coros') return;
  await dispatchTrainingDeliveryJob(productionDeliveryRuntime(), event.params.jobId);
});

export const dispatchTrainingDelivery = onSchedule({ schedule: '* * * * *', region, timeoutSeconds: 120,
  memory: '512MiB' }, async () => {
  const runtime = productionDeliveryRuntime();
  // Also sample at capacity: an early dispatch return must not hide a backlog.
  await observeTrainingQueueHealth(runtime.db, runtime.now());
  const pending = await getCloudTaskQueueDepthForQueue(config.cloudtasks.trainingDeliveryQueue, true);

  if (pending >= MAX_PENDING_TASKS) return;
  const capacity = Math.min(25, MAX_PENDING_TASKS - pending);

  const scanLimitPerPriority = Math.min(
    MAX_RECOVERY_SCAN_PER_PRIORITY,
    Math.max(RECOVERY_DISPATCH_PAGE_SIZE, capacity * 4),
  );

  const queries = [
    runtime.db.collection(DELIVERY_QUEUE).where('kind', 'in', ['delivery', 'reconcile']),
    runtime.db.collection(DELIVERY_QUEUE).where('kind', '==', 'verification').where('priority', '==', 'manual'),
    runtime.db.collection(DELIVERY_QUEUE).where('kind', '==', 'verification').where('priority', '==', 'ordinary'),
  ];

  let dispatched = 0;
  let inspected = 0;
  const corosGroups = new Set<string>();

  for (const query of queries) {
    if (dispatched >= capacity) break;
    const due = query.where('dueAtMs', '<=', runtime.now()).orderBy('dueAtMs');
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    let priorityInspected = 0;

    while (dispatched < capacity && priorityInspected < scanLimitPerPriority) {
      const pageSize = Math.min(
        RECOVERY_DISPATCH_PAGE_SIZE,
        scanLimitPerPriority - priorityInspected,
      );

      const page = await (cursor ? due.startAfter(cursor) : due).limit(pageSize).get();
      inspected += page.size;
      priorityInspected += page.size;

      for (const job of page.docs) {
        if (dispatched >= capacity) break;
        const data = typeof job.data === 'function' ? job.data() : {};

        if (data.kind === 'delivery' && data.provider === 'coros') {
          const group = JSON.stringify([data.uid, data.destinationKey, data.operationKind]);

          if (corosGroups.has(group)) continue;
          corosGroups.add(group);
        }

        try { if (await dispatchTrainingDeliveryJob(runtime, job.id)) dispatched++; }
        catch { logger.warn('[TrainingDelivery]', { event: 'dispatch_failure' }); }
      }

      if (page.size < pageSize) break;
      cursor = page.docs[page.docs.length - 1] ?? null;

      if (!cursor) break;
    }
  }

  logger.info('[TrainingDelivery]', { event: 'recovery_dispatch', inspected, dispatched });
});
