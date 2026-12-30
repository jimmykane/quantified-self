import { DERIVED_METRIC_KINDS, DERIVED_METRICS_COORDINATOR_DOC_ID } from '../../../shared/derived-metric-kinds';
import { HEALTH_PROVIDERS } from '../../../shared/health';
import { MANUAL_HEALTH_SOURCE_RECORD_TYPE } from '../../../shared/manual-health';
import { MANUAL_HEALTH_ACCOUNT_ID } from '../health/manual-measurements';
import { buildHealthSourceRecordId, buildHealthSourceRecordWrite } from '../health/writer';
import { buildSleepSessionDocumentId } from '../sleep/writer';
import * as admin from 'firebase-admin';
import { trainingPlanRevisionChunkDocumentId, trainingScheduleRevisionDocumentId } from '../training-plans/persistence';
import { getRouteSourceMetadataRef } from '../routes/route-persistence';
import { digest, type Athlete } from './generator';
import { fileTarget, inventory, sourceCollections } from './verification';
import { owner, type Tx } from './management';
import { marker } from './target';

type Entry = { path: string; version: admin.firestore.Timestamp };

type ObjectEntry = { path: string; generation: string };

export interface Ledger {
  sources: Entry[];
  originals: ObjectEntry[];
  revision: string;
}

const conflict = () => new Error('Demo sources changed. Inspect before continuing.');

/** Record document versions only after the actual writers and expected cardinalities agree. */
export async function seal(uid: string, data: Athlete): Promise<Ledger> {
  const sources: Entry[] = [];
  const originals: ObjectEntry[] = [];
  const root = owner(uid);
  const revision = await inventory(uid, data);

  async function capture(collection: admin.firestore.CollectionReference) {
    const { docs } = await collection.get();

    for (const doc of docs) sources.push({ path: doc.ref.path, version: doc.updateTime });

    return docs;
  }

  const expected = new Set<string>();

  for (const night of data.nights) {
    const id = await buildSleepSessionDocumentId(uid, night.session.source.provider, night.sourceSessionKey);
    expected.add('sleepSessions/' + id);
  }

  for (const input of data.health) {
    const { sourceRecord, chunks } = await buildHealthSourceRecordWrite(uid, input);
    expected.add('healthSourceRecords/' + sourceRecord.id);

    for (const chunk of chunks) expected.add('healthSampleChunks/' + chunk.id);
  }

  for (const measurement of data.measurements) {
    const id = await buildHealthSourceRecordId(uid, { provider: HEALTH_PROVIDERS.QuantifiedSelf,
      providerAccountId: MANUAL_HEALTH_ACCOUNT_ID, sourceRecordType: MANUAL_HEALTH_SOURCE_RECORD_TYPE,
      sourceRecordKey: measurement.clientMutationId });

    expected.add('healthSourceRecords/' + id);
  }

  if (data.routes.length) {
    const quota = await root.collection('metaData').doc('routeQuota').get();

    if (!quota.updateTime || quota.get('routeCount') !== data.routes.length) throw conflict();
    sources.push({ path: quota.ref.path, version: quota.updateTime });
  }

  const events = new Set(data.events.map(file => fileTarget(uid, file).ref.id));

  for (const doc of await capture(root.collection('activities'))) {
    if (!events.delete(doc.get('eventID')) || doc.get('userID') !== uid) throw conflict();
  }

  if (events.size) throw conflict();

  for (const name of ['sleepSessions', 'healthSourceRecords', 'healthSampleChunks']) {
    for (const doc of await capture(root.collection(name))) {
      if (!expected.delete(name + '/' + doc.id)) throw conflict();
    }
  }

  if (expected.size) throw conflict();

  if (data.plan.length) {
    const plans = await capture(root.collection('trainingPlans'));
    const state = await capture(root.collection('trainingPlanState'));
    const workouts = await capture(root.collection('scheduledWorkouts'));

    if (plans[0].id !== 'demo-base' || state[0].id !== 'current' || workouts.some(doc =>
      !data.plan.some(({ operation }) => operation.kind === 'create-workout' && operation.workoutId === doc.id))) throw conflict();
    const revisions = await capture(root.collection('trainingPlans').doc('demo-base').collection('revisions'));

    if (revisions.length !== data.plan.length) throw conflict();

    for (const [index, revision] of revisions.entries()) {
      if (revision.id !== trainingScheduleRevisionDocumentId(index + 1)
        || revision.get('mutationId') !== data.plan[index].mutationId) throw conflict();

      const chunks = await capture(revision.ref.collection('chunks'));
      const expectedChunks = new Set<string>();

      for (const name of ['delta', 'checkpoint'] as const) {
        const count = revision.get(name)?.workoutChunkCount ?? 0;

        if (!Number.isSafeInteger(count) || count < 0 || count > chunks.length) throw conflict();

        for (let i = 0; i < count; i++) expectedChunks.add(trainingPlanRevisionChunkDocumentId(`${name}-workouts`, i));
      }

      if (chunks.length !== expectedChunks.size || chunks.some(doc => !expectedChunks.has(doc.id))) throw conflict();
    }

    const receipts = await capture(root.collection('trainingPlanState').doc('current').collection('mutationReceipts'));

    if (receipts.some(doc => !data.plan.some(input => input.mutationId === doc.id))) throw conflict();
  }

  for (const file of [...data.events, ...data.routes]) {
    const { ref, item } = fileTarget(uid, file);
    const [journal, source] = await admin.firestore().getAll(item, ref);
    const path = journal.get('path');
    const generation = journal.get('generation');

    if (!source.updateTime || !journal.updateTime || !generation || !path?.startsWith(ref.path + '/')) throw conflict();
    originals.push({ path, generation });

    const allowed = file.extension === 'gpx'
      ? ['processing', getRouteSourceMetadataRef(admin.firestore(), uid, ref.id).id]
      : ['processing', 'manualUploadOrigin', 'trainingLoad'];

    const metadata = await capture(ref.collection('metaData'));

    if (metadata.length !== allowed.length || metadata.some(doc => !allowed.includes(doc.id))) throw conflict();
    sources.push({ path: ref.path, version: source.updateTime }, { path: item.path, version: journal.updateTime });
  }

  if (await inventory(uid, data) !== revision) throw conflict();

  return { sources, originals, revision };
}

export async function assertOwned(uid: string, ledger: Ledger, resuming: boolean, append?: Athlete) {
  const prefix = owner(uid).path + '/';
  const db = admin.firestore();

  for (let i = 0; i < ledger.sources.length; i += 100) {
    const batch = ledger.sources.slice(i, i + 100);

    if (batch.some(entry => !entry.path.startsWith(prefix))) throw conflict();
    const actual = await db.getAll(...batch.map(entry => db.doc(entry.path)));

    for (const [index, doc] of actual.entries()) {
      if (!doc.exists && (resuming || doc.ref.parent.id === 'mutationReceipts')) continue;

      if (!doc.updateTime?.isEqual(batch[index].version)) throw conflict();
    }
  }

  const [files] = await admin.storage().bucket().getFiles({ prefix });
  const expected = new Map(ledger.originals.map(file => [file.path, file.generation]));

  // A refresh can stop between retaining an original and committing its event.
  // Only a journalled path for precisely this regenerated owner and file may be resumed.
  const pending = new Map(append?.events.map(file => [fileTarget(uid, file).ref.path, file]));

  for (const file of files) {
    if (expected.has(file.name)) {
      if (String(file.metadata.generation) !== expected.get(file.name)) throw conflict();
      expected.delete(file.name);
      continue;
    }

    const original = pending.get(file.name.split('/').slice(0, 4).join('/'));

    if (!original) throw conflict();
    const item = await fileTarget(uid, original).item.get();

    if (item.get('path') !== file.name || item.get('hash') !== digest(original.bytes)) throw conflict();
  }

  if (!resuming && expected.size) throw conflict();
}

/** Reject unknown paths and changed versions, including descendants discovered during recursive traversal. */
async function deleteSealedTrees(uid: string, ledger: Ledger, check: (tx: Tx) => Promise<void>) {
  const db = admin.firestore();
  const writer = db.bulkWriter();
  const remove = writer.delete.bind(writer);
  const versions = new Map(ledger.sources.map(entry => [entry.path, entry.version]));
  writer.delete = ref => {
    const lastUpdateTime = versions.get(ref.path);

    if (!lastUpdateTime) return Promise.reject(conflict());

    return remove(ref, { lastUpdateTime });
  };

  try {
    const quota = owner(uid).collection('metaData').doc('routeQuota');

    const targets = [...sourceCollections.map(name => owner(uid).collection(name)), marker(uid).collection('originals'),
      ...(versions.has(quota.path) ? [quota] : [])];

    for (const target of targets) {
      await db.runTransaction(check, { readOnly: true });
      await db.recursiveDelete(target, writer);
    }
  } finally {
    await writer.close();
  }
}

export async function clearSources(uid: string, ledger: Ledger, resuming: boolean, check: (tx: Tx) => Promise<void>) {
  const db = admin.firestore();
  const root = owner(uid);
  await assertOwned(uid, ledger, resuming);
  const paths = new Set(ledger.sources.map(item => item.path));

  for (const name of sourceCollections) {
    const existing = await root.collection(name).select().get();

    if (existing.docs.some(doc => !paths.has(doc.ref.path))) throw conflict();
  }

  await db.runTransaction(async tx => {
    await check(tx);
    tx.update(marker(uid), { cleaning: true });
  });

  for (const file of ledger.originals) {
    if (!file.path.startsWith(root.path + '/')) throw conflict();
    await db.runTransaction(check, { readOnly: true });

    await admin.storage().bucket().file(file.path).delete({ ifGenerationMatch: file.generation, ignoreNotFound: true });
  }

  await deleteSealedTrees(uid, ledger, check);
  await db.runTransaction(async tx => {
    await check(tx);

    for (const name of sourceCollections) {
      if (!(await tx.get(root.collection(name).limit(1))).empty) throw conflict();
    }

    const derived = await tx.get(root.collection('derivedMetrics'));
    const cache = await tx.get(root.collection('trainingLoadCache'));
    const metrics = new Set<string>([...Object.values(DERIVED_METRIC_KINDS), DERIVED_METRICS_COORDINATOR_DOC_ID]);

    // These are server-only projection leaves, with no descendants by schema. Never erase settings or other metadata.
    for (const doc of derived.docs) {
      if (metrics.has(doc.id)) tx.delete(doc.ref);
    }

    for (const doc of cache.docs) {
      if (doc.id === 'state' || /^b_[a-f0-9]*$/.test(doc.id)) tx.delete(doc.ref);
    }

    // The private manifest is a single version ledger with no child collections by schema.
    tx.delete(manifestRef(uid));
    tx.update(marker(uid), { cleaning: false, cleared: true, completedFiles: 0 });
  });
}

export const manifestRef = (uid: string) => marker(uid).collection('demoManifests').doc('current');
