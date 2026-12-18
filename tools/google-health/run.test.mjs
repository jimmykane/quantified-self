import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_SCOPE, LOCATION_SCOPE, GoogleHealthError } from '../../functions/lib/functions/src/google-health/client.js';
import { civilWindow, selectWorkouts, validateAccount } from './run.mjs';

const scope = detail => ({ scopes: detail ? [ACTIVITY_SCOPE, LOCATION_SCOPE] : [ACTIVITY_SCOPE] });
const point = (id, exerciseType = 'WALKING') => ({ id: String(id), exercise: { exerciseType } });

const basic = {
  identity: async () => 'secret-account',
  listExercises: async () => ({ points: [point('secret-id')] }),
  exportTcx: async () => { throw new GoogleHealthError('unavailable'); },
};

test('30 civil days including today across daylight saving, with diverse selection', () => {
  assert.deepEqual(civilWindow(new Date(2026, 2, 31)), ['2026-03-02', '2026-04-01']);
  const points = Array.from({ length: 10 }, (_, i) => point(i));
  points.push(point(10, 'SWIMMING'), point(11, 'STRENGTH_TRAINING'), point(12, 'BIKING'));
  points.at(-1).exercise.exerciseMetadata = { hasGps: true };
  const selected = selectWorkouts(points);
  assert.equal(selected.length, 6);
  assert.deepEqual(selected.slice(0, 3).map(item => item.features.sport), ['ride', 'strength', 'swim']);
});

test('samples and reports workouts manually entered in Fitbit', async () => {
  const points = Array.from({ length: 6 }, (_, index) => point(index));
  points.push({ ...point(6), dataSource: { platform: 'FITBIT', recordingMethod: 'MANUAL' } });

  const report = await validateAccount(() => scope(false), () => ({ ...basic, listExercises: async () => ({ points }) }));

  assert.equal(report.outcome, 'summary_only');
  assert.equal(report.workouts.length, 6);
  assert.equal(report.workouts[0].sourcePlatform, 'FITBIT');
  assert.deepEqual(report.workouts.map(workout => workout.manualOrApi), [true, false, false, false, false, false]);
});

test('samples a separate paused workout after selecting a GPS run that also paused', () => {
  const run = point('gps-run', 'RUNNING');
  run.exercise.exerciseMetadata = { hasGps: true };
  run.exercise.exerciseEvents = [{ exerciseEventType: 'AUTO_PAUSE' }];
  const paused = point('paused-walk');
  paused.exercise.exerciseEvents = [{ exerciseEventType: 'PAUSE' }];
  const fallback = Array.from({ length: 6 }, (_, index) => point(index));

  const selected = selectWorkouts([run, ...fallback, paused]);

  assert.deepEqual(selected.map(item => item.point.id), ['gps-run', 'paused-walk', '0', '1', '2', '3']);
});

test('platform never affects selection and only known platform names reach the report', async () => {
  const sources = ['private-canary', 'HEALTH_CONNECT', 'HEALTH_KIT', 'FITBIT', undefined, 'FIT', 'GOOGLE_WEB_API', 'HEALTH_KIT'];

  const points = sources.map((platform, index) => ({
    ...point(index), dataSource: { platform, device: { displayName: 'private-canary' }, application: { packageName: 'private-canary' } },
  }));

  const report = await validateAccount(() => scope(false), () => ({ ...basic, listExercises: async () => ({ points }) }));

  assert.deepEqual(report.workouts.map(workout => workout.sourcePlatform), [null, 'HEALTH_CONNECT', 'HEALTH_KIT', 'FITBIT', null, 'FIT']);
  assert.doesNotMatch(JSON.stringify(report), /private-canary/);
});

test('two pages, at most six distinct workouts and twelve export requests, no retries or private output', async () => {
  const exports = [];
  let pages = 0;

  const report = await validateAccount(scope, () => ({
    ...basic,
    listExercises: async (_user, _start, _end, cursor) => {
      assert.equal(cursor, pages ? 'next1' : '');

      return { points: Array.from({ length: 25 }, (_, i) => point('secret-' + i)), nextPageToken: 'next' + ++pages };
    },
    exportTcx: async (id, partial) => {
      exports.push([id, partial]);
      throw new GoogleHealthError('unavailable');
    },
  }));

  assert.equal(pages, 2);
  assert.equal(report.summaries, 50);
  assert.equal(report.reads, 16);
  assert.equal(report.truncated, true);
  assert.equal(exports.length, 12);
  assert.equal(report.workouts[0].exports[0].coverage.status, 'unavailable');
  assert.equal(new Set(exports.map(([id]) => id)).size, 6);
  assert.deepEqual(exports.map(([, partial]) => partial), Array.from({ length: 12 }, (_, i) => i % 2 === 1));
  assert.doesNotMatch(JSON.stringify(report), /secret|next1/);
});

test('no export on partial consent, empty account, mismatched owner or repeated pages', async () => {
  const cases = [
    [() => ({ scopes: [] }), () => basic, 'activity_denied', 0],
    [() => scope(false), () => basic, 'summary_only', 2],
    [scope, () => ({ ...basic, listExercises: async () => ({ points: [] }) }), 'no_exercises', 2],
    [scope, grant => ({ ...basic, identity: async () => String(grant.scopes.length) }), 'account_changed', 3],
    [scope, () => ({ ...basic, listExercises: async () => ({ points: [point(1)], nextPageToken: 'repeat' }) }), 'pagination_loop', 3],
  ];

  for (const [authorize, client, outcome, reads] of cases) {
    const report = await validateAccount(authorize, client);
    assert.equal(report.outcome, outcome);
    assert.equal(report.reads, reads);
  }
});

test('rate limit stops the run and private errors never escape', async () => {
  for (const failure of [new GoogleHealthError('rate_limit'), new Error('private-canary')]) {
    const report = await validateAccount(scope, () => ({
      ...basic, exportTcx: async () => { throw failure; },
    }));

    assert.equal(report.reads, 4);
    assert.equal(report.outcome, failure.code ?? 'validation_failed');
    assert.doesNotMatch(JSON.stringify(report), /private-canary/);
  }
});

test('exercises the worker and both parsing modes without revealing raw data', async () => {
  const report = await validateAccount(scope, () => ({
    ...basic,
    exportTcx: async () => Buffer.from('<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">'
      + '<Activities><Activity Sport="Running"><Id>private-canary</Id></Activity></Activities></TrainingCenterDatabase>'),
  }));

  for (const sample of report.workouts[0].exports) {
    assert.equal(sample.default.outcome, 'EVENT_EMPTY_ERROR');
    assert.equal(sample.preserveSport.outcome, 'EVENT_EMPTY_ERROR');
  }

  assert.doesNotMatch(JSON.stringify(report), /private-canary|secret/);
});

test('unlinked profiles stop at identity with a safe reason and no workout or location request', async () => {
  const report = await validateAccount(scope, () => ({
    ...basic, identity: async () => { throw new GoogleHealthError('account_not_linked', 400); },
  }));

  assert.equal(report.stage, 'identity');
  assert.equal(report.outcome, 'account_not_linked');
  assert.equal(report.status, 400);
  assert.equal(report.reads, 1);
  assert.deepEqual(report.workouts, []);
});

test('compares both media responses through the HTTP client and QS parser without exposing source values', async t => {
  const start = '2026-03-01T10:00:00Z';
  const end = '2026-03-01T10:00:02Z';
  const id = '9876543210987654321';

  const exercise = {
    exerciseType: 'RUNNING', interval: { startTime: start, endTime: end }, activeDuration: '2s',
    metricsSummary: { distanceMillimeters: '12000' }, exerciseMetadata: { hasGps: false }, displayName: 'private-canary',
  };

  const track = '<Track><Trackpoint><Time>' + start + '</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>'
    + '<Trackpoint><Time>' + end + '</Time><HeartRateBpm><Value>123</Value></HeartRateBpm></Trackpoint></Track>';

  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/identity')) return Response.json({ healthUserId: '123' });

    if (url.includes('/dataPoints?')) {
      return Response.json({ dataPoints: [{ name: 'users/123/dataTypes/exercise/dataPoints/' + id, exercise }] });
    }

    assert.ok(url.includes('/' + id + ':exportExerciseTcx?alt=media'));

    const tcx = '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">'
      + '<Activities><Activity Sport="Running"><Lap StartTime="' + start + '">'
      + '<TotalTimeSeconds>2</TotalTimeSeconds><DistanceMeters>12</DistanceMeters><Calories>3</Calories>'
      + (url.endsWith('&partialData=true') ? track : '')
      + '</Lap></Activity></Activities></TrainingCenterDatabase>';

    return new Response(tcx, { headers: { 'Content-Type': 'application/tcx+xml' } });
  });

  const report = await validateAccount(detail => ({ ...scope(detail), accessToken: 'private-canary', expiresAt: Date.now() + 60_000 }));
  assert.equal(report.outcome, 'sampled');
  assert.equal(report.reads, 5);
  const [standard, partial] = report.workouts[0].exports;
  assert.equal(standard.default.legs[0].trackpoints, 0);
  assert.equal(standard.coverage.heartRate.tcx.status, 'no_trackpoints');
  assert.equal(partial.coverage.gps.tcx.status, 'not_expected');
  assert.equal(partial.coverage.gps.default.status, 'no_source');
  assert.deepEqual(partial.coverage.heartRate.tcx, { status: 'present', samples: 2 });
  assert.equal(partial.coverage.heartRate.preserveSport.status, 'retained');
  assert.equal(partial.coverage.heartRate.preserveSport.matched, 2);
  assert.equal(partial.preserveSport.summary.distance, 'match');
  assert.equal(partial.preserveSport.legs[0].streams['Heart Rate'].matched, 2);
  assert.equal(partial.default.legs[0].indoor, true);
  assert.equal(partial.preserveSport.legs[0].indoor, false);
  assert.doesNotMatch(JSON.stringify(report), /private-canary|9876543210987654321|2026-03-01/);
});
