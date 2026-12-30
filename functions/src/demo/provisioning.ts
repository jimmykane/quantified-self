import { FieldValue } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import * as admin from 'firebase-admin';
import { markDerivedMetricsDirtyAndMaybeQueue } from '../derived-metrics/derived-metrics.service';
import { importManualActivity } from '../events/upload-activity';
import { saveManualHealthMeasurement } from '../health/manual-measurements';
import { HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE, replaceHealthSourceRecords } from '../health/writer';
import { importManualRoute } from '../routes/upload-route';
import type { ManualImportGuard } from '../shared/manual-import-guard';
import { saveChecksummedStorageFile } from '../shared/storage-file-save';
import { upsertSleepSession } from '../sleep/writer';
import { calculateDerivedMetrics } from '../tasks/derived-metrics-worker';
import { mutateTrainingScheduleBatchForUser } from '../training-plans/persistence';
import { athlete, digest, VERSION, type Athlete } from './generator';
import type { Original } from './originals';
import { BUCKET, inspect, inspectOwner, manifest, marker, parseCommand, PROJECT, requireLocal, type Options } from './target';
import { collections, fileRevision, fileTarget, inventory, kinds, readOriginal, verify } from './verification';

type Command = ReturnType<typeof parseCommand>;

type Plan = ReturnType<typeof manifest>;

type Tx = admin.firestore.Transaction;

type Observer = (stage: 'retained' | 'sources') => Promise<void>;

export const leaseMs = 12 * 60_000;

async function claim(command: Command, created: string, plan: Plan, data: Athlete) {
  const { uid } = command;
  const lease = randomUUID();
  await admin.firestore().runTransaction(async tx => {
    const current = await inspect(uid, created, tx);

    if (command.action === 'apply') {
      if (current.get('state') !== 'eligible') throw new Error('Already claimed.');
      const owner = admin.firestore().doc('users/' + uid);

      for (const name of [...Object.keys(collections(data)), 'mcpConnections', 'sleepSyncState', 'healthSyncState', 'derivedMetrics']) {
        if (!(await tx.get(owner.collection(name).limit(1))).empty) throw new Error('Initial account must be empty.');
      }
    } else if (current.get('run') !== plan.run || !['failed', 'writing'].includes(current.get('state'))
      || current.get('leaseUntil') > Date.now()) {
      throw new Error('Run is active or cannot be resumed.');
    }

    tx.update(current.ref, { ...plan, state: 'writing', lease, leaseUntil: Date.now() + leaseMs });
  });

  return lease;
}

export function sourceWriter(uid: string, fields: { lease: string; state: string; run: string },
  check: (tx: Tx) => Promise<void>, progress?: (tx: Tx, phase?: string) => void) {
  const db = admin.firestore();
  const authority = marker(uid);

  async function checkpoint(patch: { phase?: string; state?: string; revision?: string; leaseUntil?: number }) {
    await db.runTransaction(async tx => {
      await check(tx);
      tx.update(authority, { leaseUntil: Date.now() + leaseMs, ...patch });

      if (patch.phase) progress?.(tx, patch.phase);
    });
  }

  async function importFile(file: Original, observe?: Observer) {
    const { route, ref, item } = fileTarget(uid, file);

    const saved = await db.runTransaction(async tx => {
      await check(tx);
      const [previous, source] = await tx.getAll(item, ref);

      if (previous.exists) return previous;

      if (source.exists) throw new Error('Unexpected existing source.');
      tx.create(item, { attemptId: randomUUID(), hash: digest(file.bytes) });

      return null;
    }) ?? await item.get();

    if (saved.get('hash') !== digest(file.bytes)) throw new Error('Original mismatch.');
    const attemptId = saved.get('attemptId');

    if (saved.get('revision')) {
      if ((await fileRevision(uid, file, attemptId)).revision !== saved.get('revision')) throw new Error('Source changed.');

      return;
    }

    const guard: ManualImportGuard = {
      attemptId,
      authorize: (_, tx) => check(tx),
      async retain(path, bytes) {
        if (!path.startsWith(ref.path + '/') || !file.bytes.equals(bytes)) throw new Error('Unexpected original.');
        await db.runTransaction(async tx => {
          await check(tx);
          const prior = (await tx.get(item)).get('path');

          if (prior && prior !== path) throw new Error('Original path changed.');
          tx.update(item, { path });
        });
        const object = admin.storage().bucket().file(path);

        if (!(await object.exists())[0]) await saveChecksummedStorageFile(object, bytes, true);
        const { generation } = await readOriginal(path, file);
        await observe?.('retained');

        return generation;
      },
    };

    const name = file.name + '.' + file.extension;

    if (route) await importManualRoute(uid, file.bytes, file.extension, name, guard);
    else await importManualActivity(uid, file.bytes, file.extension, name, attemptId, guard);
    const { original, revision } = await fileRevision(uid, file, attemptId);
    await db.runTransaction(async tx => {
      await check(tx);

      if (!original?.generation || (await tx.get(item)).get('path') !== original.path) throw new Error('Unexpected file metadata.');
      progress?.(tx);
      tx.update(item, { revision, generation: String(original.generation) });
      tx.update(authority, { leaseUntil: Date.now() + leaseMs, completedFiles: FieldValue.increment(1) });
    });
  }

  async function observations(data: Athlete, since?: number) {
    const options = { transactionPrecondition: check, demoProvisioning: true as const };

    for (const night of data.nights) {
      if (since !== undefined && night.session.endTimeMs < since) continue;

      const result = await upsertSleepSession(uid, night, Date.now(), {
        requiredDocumentFieldValues: { documentRef: authority, expectedFields: fields },
      });

      if (result.lifecycleGuardSkipped) throw new Error('Sleep guard rejected this run.');
    }

    await checkpoint({ phase: 'health' });
    const size = HEALTH_SOURCE_RECORD_TRANSACTION_BATCH_SIZE;

    const days = data.health.filter(day => since === undefined || day.startTimeMs >= since);

    for (let i = 0; i < days.length; i += size) {
      const results = await replaceHealthSourceRecords(uid, days.slice(i, i + size), Date.now(), options);

      if (results.some(r => !['written', 'unchanged'].includes(r.status))) throw new Error('Health source conflict.');
    }

    for (const measurement of data.measurements) {
      if (since === undefined || measurement.observedAtMs >= since) await saveManualHealthMeasurement(uid, measurement, options);
    }

    if (since === undefined && data.plan.length) await mutateTrainingScheduleBatchForUser(uid, data.plan, options);
  }

  return { checkpoint, importFile, observations };
}

// The provisioning worker owns one coalesced calculation and awaits its real completion.
export async function buildTraining(uid: string) {
  const result = await markDerivedMetricsDirtyAndMaybeQueue(uid, kinds, { incrementEventMutationVersion: true }, async () => true);

  if (!result.generation) throw new Error('Unable to reserve a Training generation.');
  await calculateDerivedMetrics({ uid, generation: result.generation });
}

export async function execute(command: Command, observe?: Observer) {
  const { uid, action, confirmation } = command;
  requireLocal(command.options.project, uid);

  if (admin.app().options.projectId !== PROJECT || admin.app().options.storageBucket !== BUCKET) throw new Error('Unexpected Firebase target.');
  const { approval, created } = await inspectOwner(uid);
  const state = approval.get('state');

  if (action === 'status') return { state, run: approval.get('run'), phase: approval.get('phase'), files: approval.get('completedFiles'),
    expires: approval.get('options.expires'), leaseUntil: approval.get('leaseUntil') };
  const options: Options = action === 'resume' || action === 'verify' ? approval.get('options') : command.options;

  if (!options || options.version !== VERSION || options.expires <= Date.now()) throw new Error('No current evaluation.');
  const data = athlete(uid, options.seed, options.anchor);
  const plan = manifest(uid, created, options, data);

  if (state !== 'eligible' && approval.get('run') !== plan.run) throw new Error('Different dataset. Use a fresh owner.');

  if (action === 'plan') return { ...plan, state };

  if (action !== 'verify' && confirmation !== plan.run) throw new Error('Review and confirm this exact plan.');

  if (state === 'ready') return { ...plan, state, ready: await verify(uid, data, approval.get('revision')) };

  if (action === 'verify') throw new Error('Run has not completed.');
  const lease = await claim(command, created, plan, data);
  const fields = { lease, state: 'writing', run: plan.run };

  async function check(tx: Tx) {
    const current = await inspect(uid, created, tx);

    if (Object.entries(fields).some(([key, value]) => current.get(key) !== value) ||
        current.get('leaseUntil') <= Date.now() || plan.options.expires <= Date.now()) throw new Error('Expired or superseded run.');
  }

  const { checkpoint, importFile, observations } = sourceWriter(uid, fields, check);

  try {
    let revision = approval.get('revision');

    if (!revision) {
      for (const file of [...data.events, ...data.routes]) await importFile(file, observe);
      await checkpoint({ phase: 'sleep' });
      await observations(data);
      revision = await inventory(uid, data);
      await checkpoint({ phase: 'training', revision });
      await observe?.('sources');
    }

    if (await inventory(uid, data) !== revision) throw new Error('Dataset changed.');
    await buildTraining(uid);
    const ready = await verify(uid, data, revision);
    await checkpoint({ state: 'ready', phase: 'verified', leaseUntil: 0 });

    return { ...plan, state: 'ready', ready };
  } catch (error) {
    await checkpoint({ state: 'failed', leaseUntil: 0 }).catch(() => undefined);
    throw error;
  }
}
