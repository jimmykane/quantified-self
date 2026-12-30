import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import type { DemoAccount } from '../../../shared/admin-demo';
import { athlete } from './generator';
import { checkAccount, identity, owner, revoke, type DemoJob, type Tx } from './management';
import { assertOwned, clearSources, manifestRef, seal, type Ledger } from './ownership';
import { buildTraining, leaseMs, sourceWriter } from './provisioning';
import { marker } from './target';
import { verify } from './verification';
import { getUserDeletionGuardStateInTransaction } from '../shared/user-deletion-guard';

export async function expireIfDue(uid: string, now: number) {
  const db = admin.firestore();
  await db.runTransaction(async tx => {
    const { demo, shouldSkip } = await getUserDeletionGuardStateInTransaction(db, tx, uid);

    if (shouldSkip || !demo || demo.expires > now || demo.state === 'expired' || demo.action === 'remove') return;
    await revoke(tx, uid, now);
    tx.update(owner(uid), { demoWakeAt: FieldValue.delete(), 'demoAccount.state': 'expired', 'demoAccount.phase': 'Access ended', 'demoAccount.updated': now });
    tx.update(marker(uid), { state: 'expired', leaseUntil: 0 });
  });
}

async function claim(job: DemoJob, lease: string) {
  const { uid, run } = job;
  const db = admin.firestore();

  return db.runTransaction(async tx => {
    const { demo, shouldSkip } = await getUserDeletionGuardStateInTransaction(db, tx, uid);
    const current = await tx.get(marker(uid));

    if (shouldSkip || !demo || current.get('run') !== run || current.get('purpose') !== 'admin-demo'
      || !['queued', 'writing'].includes(current.get('state')) || current.get('leaseUntil') > Date.now()) return null;

    tx.update(current.ref, { lease, state: 'writing', leaseUntil: Date.now() + leaseMs });
    tx.update(owner(uid), { demoWakeAt: Date.now() + leaseMs, 'demoAccount.state': 'writing', 'demoAccount.phase': 'Checking ownership', 'demoAccount.updated': Date.now() });

    return { current, demo };
  });
}

export async function processDemo(job: DemoJob) {
  const { uid, run } = job;
  const lease = randomUUID();
  await expireIfDue(uid, Date.now());
  const claimed = await claim(job, lease);

  if (!claimed) return;
  const { demo, current } = claimed;
  const root = owner(uid);
  const db = admin.firestore();
  const fields = { lease, run, state: 'writing' };
  const remove = demo.action === 'remove';

  async function check(tx: Tx) {
    const { demo: active, shouldSkip } = await getUserDeletionGuardStateInTransaction(db, tx, uid);
    const lock = await tx.get(current.ref);

    if (!active || shouldSkip || !remove && active.expires <= Date.now() || lock.get('leaseUntil') <= Date.now()
      || Object.entries(fields).some(([key, value]) => lock.get(key) !== value)) throw new Error('Operation superseded.');
  }

  function progress(tx: Tx, phase?: string) {
    const file = !phase ? { 'demoAccount.completedFiles': FieldValue.increment(1) } : {};

    tx.update(root, { ...file, 'demoAccount.phase': phase ?? 'Importing files', 'demoAccount.updated': Date.now() });
  }

  const { checkpoint, importFile, observations } = sourceWriter(uid, fields, check, progress);

  try {
    const { created } = await identity(uid);
    await db.runTransaction(tx => checkAccount(tx, uid, created, false), { readOnly: true });
    const data = athlete(uid, current.get('seed'), demo.anchor, demo.config, demo.through);
    const manifest = await manifestRef(uid).get();
    let ledger: Ledger | undefined = manifest.get('ledger');
    const since = demo.action === 'refresh' ? manifest.get('through') : undefined;

    if (demo.action === 'refresh' && (!ledger || !Number.isSafeInteger(since))) throw new Error('Missing previous history.');

    if ((remove || demo.action === 'reset') && !current.get('cleared')) {
      if (!ledger) throw new Error('No verified source manifest.');
      await checkpoint({ phase: 'Clearing owned data' });
      await clearSources(uid, ledger, current.get('cleaning') === true, check);
      ledger = undefined;
    }

    if (remove) {
      await db.runTransaction(async tx => {
        await check(tx);
        await revoke(tx, uid, Date.now());
        tx.update(root, { demoAccount: FieldValue.delete(), demoWakeAt: FieldValue.delete() });
        // Retain the private audit trail under this marker until standard recursive account deletion.
        tx.set(current.ref, { purpose: 'admin-demo', uid, created, version: current.get('version'), state: 'removed' });
      });

      logger.info('demo_job', { component: 'demo_account', outcome: 'removed' });

      return;
    }

    if (ledger) await assertOwned(uid, ledger, false, since !== undefined ? data : undefined);

    if (demo.action !== 'verify' && !current.get('built')) {
      await checkpoint({ phase: 'Importing files' });

      const files = since === undefined ? [...data.events, ...data.routes] : data.events.filter(file => file.start >= since);

      for (const file of files) await importFile(file);
      await checkpoint({ phase: 'Sleep' });
      await observations(data, since);
      ledger = await seal(uid, data);
      await db.runTransaction(async tx => {
        await check(tx);
        tx.set(manifestRef(uid), { ledger, through: demo.through });
        tx.update(current.ref, { built: true });
        progress(tx, 'Training');
      });
    }

    if (!ledger) throw new Error('No verified source manifest.');

    if (data.events.length) await buildTraining(uid);
    await checkpoint({ phase: 'Verifying originals and metrics' });
    await verify(uid, data, ledger.revision);
    await db.runTransaction(async tx => {
      await check(tx);

      const ready: DemoAccount = { ...demo, phase: 'Verified', state: 'ready', verified: Date.now(),
        updated: Date.now(), completedFiles: demo.counts.routes + demo.counts.events };

      tx.update(root, { demoAccount: ready, demoWakeAt: ready.expires });
      tx.update(current.ref, { state: 'ready', leaseUntil: 0, cleared: false, built: false });
    });
    logger.info('demo_job', { component: 'demo_account', outcome: 'ready', action: demo.action });
  } catch (error) {
    const failed = await db.runTransaction(async tx => {
      const lock = await tx.get(current.ref);
      const guard = await getUserDeletionGuardStateInTransaction(db, tx, uid);

      if (guard.shouldSkip || lock.get('lease') !== lease || lock.get('state') !== 'writing') return false;

      tx.update(root, { demoWakeAt: remove ? FieldValue.delete() : demo.expires, 'demoAccount.state': 'failed', 'demoAccount.updated': Date.now(),
        'demoAccount.phase': 'Stopped during ' + guard.demo?.phase });
      tx.update(lock.ref, { state: 'failed', leaseUntil: 0 });

      return true;
    });

    if (failed) logger.error('demo_job', { component: 'demo_account', outcome: 'failed', action: demo.action });

    if (process.env.FUNCTIONS_EMULATOR === 'true' || process.env.FIRESTORE_EMULATOR_HOST) throw error;
  }
}
