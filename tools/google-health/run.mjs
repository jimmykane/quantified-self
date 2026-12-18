import { Worker } from 'node:worker_threads';
import { ACTIVITY_SCOPE, LOCATION_SCOPE, GoogleHealthClient, GoogleHealthError } from '../../functions/lib/functions/src/google-health/client.js';
import { ConsentError } from './oauth.mjs';
import { sportGroup } from './compare.mjs';

export function civilWindow(now = new Date()) {
  const civil = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const day = offset => new Date(+civil + offset * 86_400_000).toISOString().slice(0, 10);

  return [day(-29), day(1)];
}

// Only documented platform names can leave the validator. Never forward provider strings by default.
const platforms = new Set([
  'FITBIT', 'HEALTH_CONNECT', 'HEALTH_KIT', 'FIT', 'FITBIT_WEB_API', 'NEST', 'GOOGLE_WEB_API', 'GOOGLE_PARTNER_INTEGRATION',
]);

function traits({ exercise, dataSource }) {
  const sourcePlatform = platforms.has(dataSource?.platform) ? dataSource.platform : null;
  const sport = sportGroup(exercise.exerciseType);
  const gps = exercise.exerciseMetadata?.hasGps;
  const paused = exercise.exerciseEvents?.some(event => ['PAUSE', 'AUTO_PAUSE'].includes(event.exerciseEventType));

  return {
    sport, gps: gps ?? null,
    splitOrPause: !!paused || exercise.splitSummaries?.length > 1,
    sourcePlatform, sourceKnown: sourcePlatform !== null, deviceKnown: !!dataSource?.device,
    manual: ['MANUAL', 'MANUAL_ENTRY', 'MANUALLY_ENTERED'].includes(dataSource?.recordingMethod),
  };
}

export function selectWorkouts(points) {
  const choices = points.map(point => ({ point, features: traits(point) }));
  const selected = new Set();

  for (const match of [
    f => f.sport === 'run' && f.gps, f => f.sport === 'ride' && f.gps,
    f => f.gps === false && !['strength', 'swim'].includes(f.sport),
    f => f.sport === 'strength', f => f.sport === 'swim', f => f.splitOrPause || f.manual,
    f => f.gps, f => f.gps === false, f => f.sport === 'run', f => f.sport === 'ride',
  ]) {
    if (selected.size === 6) break;
    const candidate = choices.find(item => !selected.has(item) && match(item.features));

    if (candidate) selected.add(candidate);
  }

  return [...new Set([...selected, ...choices])].slice(0, 6);
}

// Keep parser output, including any unexpected library logging, off the live CLI's console.
export async function inspectPrivately(bytes, exercise) {
  const worker = new Worker(new URL('./inspect-worker.mjs', import.meta.url), {
    workerData: { bytes, exercise }, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 512 },
  });

  worker.stdout.resume();
  worker.stderr.resume();
  let timer;

  try {
    return await new Promise(resolve => {
      timer = setTimeout(() => resolve({ outcome: 'parser_timeout' }), 60_000);
      worker.once('message', resolve);
      worker.once('error', () => resolve({ outcome: 'inspection_failed' }));
      worker.once('exit', () => resolve({ outcome: 'inspection_failed' }));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export function safeCode(error) {
  if (error instanceof GoogleHealthError) return error.code;

  if (error instanceof ConsentError) return error.message;

  if (error?.code === 'EADDRINUSE') return 'port_in_use';

  return 'validation_failed';
}

export async function validateAccount(authorize, makeClient = (grant, abort) => new GoogleHealthClient(grant, abort), signal) {
  const report = { reads: 0, summaries: 0, truncated: false, workouts: [] };

  let stage = 'activity_consent';

  const read = (operation, request) => {
    stage = operation;
    signal?.throwIfAborted();
    report.reads++;

    return request();
  };

  try {
    const initial = await authorize(false);

    if (!initial.scopes.includes(ACTIVITY_SCOPE)) return { ...report, outcome: 'activity_denied' };
    report.activityOnly = !initial.scopes.includes(LOCATION_SCOPE);
    const api = makeClient(initial, signal);
    const owner = await read('identity', () => api.identity());
    const [start, end] = civilWindow();
    const distinct = new Map();
    let cursor = '';

    for (let page = 0; page < 2; page++) {
      const { points, nextPageToken } = await read('list', () => api.listExercises(owner, start, end, cursor));
      report.summaries += points.length;

      for (const point of points) distinct.set(point.id, point);

      if (!nextPageToken) { cursor = ''; break; }

      if (nextPageToken === cursor) return { ...report, outcome: 'pagination_loop' };
      cursor = nextPageToken;
    }

    report.truncated = Boolean(cursor);

    if (!distinct.size) return { ...report, outcome: 'no_exercises' };
    const selected = selectWorkouts([...distinct.values()]);
    report.workouts = selected.map(({ features: { manual, ...features } }) => ({
      ...features, manualOrApi: manual || features.sourcePlatform === 'GOOGLE_WEB_API', exports: [],
    }));

    stage = 'location_consent';
    const detail = await authorize(true);

    if (![ACTIVITY_SCOPE, LOCATION_SCOPE].every(scope => detail.scopes.includes(scope))) {
      return { ...report, outcome: 'summary_only' };
    }

    const exporter = makeClient(detail, signal);

    if (await read('confirm_identity', () => exporter.identity()) !== owner) return { ...report, outcome: 'account_changed' };

    for (const [index, { point }] of selected.entries()) {
      for (const partialData of [false, true]) {
        const sample = { partialData, coverage: { status: 'unavailable' } };
        report.workouts[index].exports.push(sample);
        const startMs = performance.now();
        let bytes;

        try {
          bytes = await read('export', () => exporter.exportTcx(point.id, partialData));
        } catch (error) {
          sample.outcome = safeCode(error);

          if (error instanceof GoogleHealthError) sample.status = error.status;

          if (!(error instanceof GoogleHealthError) || !['unavailable', 'malformed', 'http'].includes(error.code)) throw error;
          continue;
        } finally {
          sample.downloadMs = Math.round(performance.now() - startMs);
        }

        sample.bytes = bytes.length;
        Object.assign(sample, await inspectPrivately(bytes, point.exercise));
      }
    }

    return { ...report, outcome: 'sampled' };
  } catch (error) {
    const status = error instanceof GoogleHealthError ? error.status : undefined;

    return { ...report, stage, status, outcome: signal?.aborted ? 'cancelled' : safeCode(error) };
  }
}
