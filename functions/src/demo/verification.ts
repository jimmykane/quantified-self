import * as admin from 'firebase-admin';
import { normalizeDerivedFormDailyLoads, getDerivedMetricDocId } from '../../../shared/derived-metrics';
import { DERIVED_METRIC_KINDS as K } from '../../../shared/derived-metric-kinds';
import { readDerivedMetricsProbe, resolveReadyDerivedMetricKinds } from '../derived-metrics/ensure-derived-metrics';
import { generateUploadEventID } from '../events/upload-activity';
import { getRouteSourceMetadataRef } from '../routes/route-persistence';
import { generateUploadRouteID, parseRoutePayload } from '../routes/route-processing';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import { digest, type Athlete } from './generator';
import type { Original } from './originals';
import { marker } from './target';

export const kinds = [K.Form, K.Acwr, K.RampRate, K.TrainingSummary, K.TrainingReadiness,
  K.FormNow, K.IntensityDistribution, K.PowerCurve, K.TrainingCapacity];

export function fileTarget(uid: string, file: Original) {
  const route = file.extension === 'gpx';
  const id = (route ? generateUploadRouteID : generateUploadEventID)(uid, file.bytes, file.extension);
  const ref = admin.firestore().doc('users/' + uid + '/' + (route ? 'routes/' : 'events/') + id);

  return { route, ref, item: marker(uid).collection('originals').doc(id) };
}

export async function readOriginal(path: string, file: Original) {
  const object = admin.storage().bucket().file(path);
  const [metadata] = await object.getMetadata();
  const [bytes] = await object.download();

  if (!metadata.generation || !metadata.crc32c || !bytes.equals(file.bytes)) throw new Error('Original verification failed.');

  return { generation: String(metadata.generation), bytes };
}

function fingerprint(docs: admin.firestore.DocumentSnapshot[]) {
  return digest(JSON.stringify(docs.map(doc => {
    if (!doc.updateTime) throw new Error('Missing source or metadata.');

    return [doc.ref.path, doc.updateTime.valueOf()];
  }).sort()));
}

export async function fileRevision(uid: string, file: Original, attemptId: string) {
  const { route, ref } = fileTarget(uid, file);
  const meta = ref.collection('metaData');

  const docs = await admin.firestore().getAll(ref, meta.doc('processing'),
    ...(route ? [getRouteSourceMetadataRef(admin.firestore(), uid, ref.id)] : [meta.doc('manualUploadOrigin'), meta.doc('trainingLoad')]));

  if (!route) {
    const children = await admin.firestore().collection('users/' + uid + '/activities').where('eventID', '==', ref.id).get();

    if (children.size !== 1 || children.docs[0].get('userID') !== uid || children.docs[0].get('streams')
      || docs[0].get('activities') || docs[2].get('attemptId') !== attemptId || docs[3].get('sourceWritePending') !== false) {
      throw new Error('Incomplete manual activity.');
    }

    docs.push(...children.docs);
  }

  return { revision: fingerprint(docs), synthetic: docs[0].get('syntheticDemo'), original: docs[0].get('originalFiles')?.[0] };
}

async function verifyFile(uid: string, file: Original) {
  const { item, route, ref } = fileTarget(uid, file);
  const saved = await item.get();
  const { revision, original, synthetic } = await fileRevision(uid, file, saved.get('attemptId'));

  if (synthetic !== true || !original || original.bucket !== admin.storage().bucket().name || !original.path.startsWith(ref.path + '/') ||
      original.path !== saved.get('path') || revision !== saved.get('revision')) throw new Error('Source changed.');
  const { generation, bytes } = await readOriginal(original.path, file);

  if (String(original.generation) !== generation || saved.get('generation') !== generation) throw new Error('Original replaced.');

  if (route ? !(await parseRoutePayload(bytes, file.extension)).hasRoutes()
    : (await parseActivityFilePayload(bytes, file.extension)).getActivities().length !== 1) throw new Error('Invalid original.');
}

export const sourceCollections = ['events', 'activities', 'routes', 'sleepSessions', 'healthSourceRecords',
  'healthSampleChunks', 'trainingPlans', 'scheduledWorkouts', 'trainingPlanState'] as const;

export function collections(data: Athlete): Record<typeof sourceCollections[number], number> {
  return { events: data.events.length, routes: data.routes.length, activities: data.events.length,
    sleepSessions: data.nights.length, healthSourceRecords: data.health.length + data.measurements.length,
    healthSampleChunks: data.health.length, trainingPlans: Number(!!data.plan.length),
    scheduledWorkouts: Math.max(0, data.plan.length - 1), trainingPlanState: Number(!!data.plan.length) };
}

export async function inventory(uid: string, data: Athlete) {
  const docs = [];

  for (const [name, count] of Object.entries(collections(data))) {
    const snap = await admin.firestore().collection('users/' + uid + '/' + name).get();

    if (snap.size !== count) throw new Error('Unexpected source count for ' + name + ': ' + snap.size);
    docs.push(...snap.docs);
  }

  const [objects] = await admin.storage().bucket().getFiles({ prefix: 'users/' + uid + '/' });

  if (objects.length !== data.events.length + data.routes.length) throw new Error('Unexpected originals.');

  return fingerprint(docs);
}

export async function verify(uid: string, data: Athlete, revision: string) {
  for (const file of [...data.events, ...data.routes]) await verifyFile(uid, file);

  if (await inventory(uid, data) !== revision) throw new Error('Dataset changed.');

  if (!data.events.length) return [];
  const { input } = await readDerivedMetricsProbe(uid, kinds);
  const ready = resolveReadyDerivedMetricKinds(input);
  const missing = kinds.filter(kind => !ready.includes(kind));

  if (missing.length) throw new Error('Training snapshot unavailable: ' + missing.join(', '));
  const form = await admin.firestore().doc('users/' + uid + '/derivedMetrics/' + getDerivedMetricDocId(K.Form)).get();
  const loads = normalizeDerivedFormDailyLoads(form.get('payload.dailyLoads'));
  const calibrated = data.events.filter(file => file.extension === 'fit').length;

  if (loads.filter(day => day.load > 0).length < calibrated || form.get('sourceEventCount') < calibrated) {
    throw new Error('Insufficient recorded evidence for Form.');
  }

  return ready;
}
