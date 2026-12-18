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
