import * as admin from 'firebase-admin';
import { getFunctions } from 'firebase-admin/functions';
import * as logger from 'firebase-functions/logger';
import { HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { FUNCTIONS_MANIFEST } from '../../../shared/functions-manifest';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';
import { onAdminCall } from '../shared/auth';
import { CLOUD_TASK_RETRY_CONFIG } from '../shared/queue-config';
import type { DemoRequest, DemoResponse } from '../../../shared/admin-demo';
import type { DemoJob, Dispatch } from './management';

const region = FUNCTIONS_MANIFEST.manageDemoAccounts.region;

async function enqueue(job: DemoJob) {
  if (process.env.FUNCTIONS_EMULATOR === 'true') {
    const { LOCAL_ENDPOINTS, PROJECT } = await import('./target');

    if (process.env.GCLOUD_PROJECT !== PROJECT || !job.uid.startsWith('pilot-')
      || process.env.FIRESTORE_EMULATOR_HOST !== LOCAL_ENDPOINTS.FIRESTORE_EMULATOR_HOST
      || process.env.FIREBASE_AUTH_EMULATOR_HOST !== LOCAL_ENDPOINTS.FIREBASE_AUTH_EMULATOR_HOST
      || process.env.FIREBASE_STORAGE_EMULATOR_HOST !== LOCAL_ENDPOINTS.FIREBASE_STORAGE_EMULATOR_HOST) {
      throw new Error('Isolated demo emulators required.');
    }
    // The local rehearsal dispatches queued jobs to the loopback task handler.

    return;
  }

  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Invalid task target.');
  const queue = getFunctions().taskQueue('locations/' + region + '/functions/processDemoAccount');

  await dispatchDemoJob(job, async data => { await queue.enqueue(data, { dispatchDeadlineSeconds: 600 }); });
}

export async function dispatchDemoJob(job: DemoJob, dispatch: Dispatch): Promise<void> {
  try {
    await dispatch(job);
  } catch {
    // The durable wake time remains due. Never ask an operator to confirm the same mutation twice.
    logger.error('demo_job', { component: 'demo_account', outcome: 'dispatch_failed' });
  }
}

export const manageDemoAccounts = onAdminCall<DemoRequest, Promise<DemoResponse>>({ region, memory: '1GiB', timeoutSeconds: 300, concurrency: 2 }, async request => {
  if (!request.auth || request.auth.token.impersonatedBy) throw new HttpsError('permission-denied', 'Admin session required.');
  const operator = await admin.auth().getUser(request.auth.uid);

  if (operator.disabled || operator.customClaims?.admin !== true) throw new HttpsError('permission-denied', 'Admin access required.');
  const { manage } = await import('./management');

  return manage(operator.uid, request.data, enqueue);
});

export const processDemoAccount = onTaskDispatched({ region, memory: '2GiB', timeoutSeconds: 600,
  concurrency: 1, maxInstances: 2, retryConfig: CLOUD_TASK_RETRY_CONFIG, rateLimits: { maxConcurrentDispatches: 2 } }, async request => {
  const { uid, run } = request.data ?? {};

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid) || !/^[a-f0-9-]{36}$/.test(run)) return;
  const { processDemo } = await import('./worker');
  await processDemo({ uid, run });
});

export async function recoverDueDemoAccounts(dispatch: Dispatch, now = Date.now()): Promise<void> {
  const db = admin.firestore();
  const { docs } = await db.collection('users').where('demoWakeAt', '<=', now).orderBy('demoWakeAt').limit(25).get();

  if (!docs.length) {
    logger.info('demo_job', { component: 'demo_account', outcome: 'heartbeat' });

    return;
  }

  let unknown = docs.length === 25;
  const { expireIfDue } = await import('./worker');
  const { marker } = await import('./target');

  for (const doc of docs) {
    const uid = doc.id;

    if (doc.get('demoAccount.expires') <= now && doc.get('demoAccount.action') !== 'remove') {
      await expireIfDue(uid, now);
      continue;
    }

    const job = await db.runTransaction(async tx => {
      const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid);

      if (guard.shouldSkip || !guard.demo) return;
      const current = await tx.get(marker(uid));

      if (current.get('purpose') !== 'admin-demo' || !['writing', 'queued'].includes(current.get('state'))
        || current.get('leaseUntil') > now || guard.demo.updated !== doc.get('demoAccount.updated')) return;

      // Advance the due cursor so an unavailable queue cannot starve the next page.
      tx.update(doc.ref, { demoWakeAt: now + 300000 });

      return { uid, run: current.get('run') };
    });

    if (job) {
      const age = Math.max(0, Math.floor((now - doc.get('demoAccount.updated')) / 1000));

      if (!Number.isFinite(age)) unknown = true;
      else logger.warn('demo_job', { component: 'demo_account', outcome: 'overdue', age });
      await dispatch(job);
    }
  }

  if (unknown) logger.warn('demo_job', { component: 'demo_account', outcome: 'observation_unknown' });
  logger.info('demo_job', { component: 'demo_account', outcome: 'heartbeat' });
}

export const recoverDemoAccounts = onSchedule({ region, schedule: 'every 5 minutes', timeZone: 'UTC',
  memory: '1GiB', timeoutSeconds: 240, maxInstances: 1 }, () => recoverDueDemoAccounts(enqueue));
