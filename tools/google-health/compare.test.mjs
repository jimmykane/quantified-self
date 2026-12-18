import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectExport } from './compare.mjs';

const doc = body => Buffer.from('<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>'
  + body + '</Activities></TrainingCenterDatabase>');

const empty = '<Activity Sport="Running"><Id>private-canary</Id></Activity>';
const time = '2026-03-01T10:00:00Z';

const leg = '<Activity Sport="Running"><Lap StartTime="' + time + '"><TotalTimeSeconds>2</TotalTimeSeconds>'
  + '<DistanceMeters>12</DistanceMeters><Calories>3</Calories><Track>'
  + '<Trackpoint><Time>' + time + '</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>'
  + '<Trackpoint><Time>2026-03-01T10:00:02Z</Time><HeartRateBpm><Value>123</Value></HeartRateBpm></Trackpoint>'
  + '</Track></Lap></Activity>';

test('malformed, wrong-root and DTD payloads produce only an allowlisted failure', async () => {
  for (const input of ['<test/>', '<private-canary', '<!DOCTYPE x>' + doc(leg), doc(leg) + '<extra/>']) {
    assert.deepEqual(await inspectExport(Buffer.from(input), {}), { outcome: 'invalid_xml' });
  }
});

test('lapless and mixed files cannot report partial success', async () => {
  for (const body of [empty, empty + leg, leg + empty]) {
    const result = await inspectExport(doc(body), {});

    assert.equal(result.coverage.heartRate.default.status, 'unavailable');

    for (const mode of [result.default, result.preserveSport]) {
      assert.equal(mode.outcome, body === empty ? 'EVENT_EMPTY_ERROR' : 'PARSING_LIB_ERROR');
    }

    assert.ok(!JSON.stringify(result).includes('private-canary'));
  }
});

test('compares samples and summary units without exposing source values, dates or identifiers', async () => {
  const result = await inspectExport(doc(leg), {
    exerciseType: 'RUNNING', activeDuration: '2s', displayName: 'private-canary', interval: { startTime: time },
    metricsSummary: { distanceMillimeters: '12000', caloriesKcal: 14 },
  });

  assert.equal(result.default.legs[0].indoor, true);
  const { legs, summary } = result.preserveSport;
  assert.equal(legs[0].indoor, false);
  assert.equal(legs[0].streams['Heart Rate'].matched, 2);
  assert.equal(legs[0].streams['Heart Rate'].gaps, 1);
  assert.equal(summary.distance, 'match');
  assert.equal(summary.active, 'match');
  assert.equal(summary.calories, 'different');
  assert.equal(summary.avgHeartRate, 'no_source');
  assert.equal(legs[0].lapStartMatches, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-canary|2026-03|12000|123/);
});

test('counts paired positions per trackpoint and separates sparse TCX coverage from QS retention', async () => {
  const position = '<Position><LatitudeDegrees>51.1</LatitudeDegrees><LongitudeDegrees>4.1</LongitudeDegrees></Position>';
  const sparse = leg.replace('<HeartRateBpm>', position + '<HeartRateBpm>').replace('<HeartRateBpm><Value>123</Value></HeartRateBpm>', '');
  const { coverage } = await inspectExport(doc(sparse), {});

  assert.equal(coverage.trackpoints, 2);

  for (const channel of [coverage.gps, coverage.heartRate]) {
    assert.deepEqual(channel.tcx, { status: 'incomplete', samples: 1 });
    assert.equal(channel.default.status, 'retained');
    assert.equal(channel.preserveSport.matched, 1);
  }

  assert.doesNotMatch(JSON.stringify(coverage), /51\.1|4\.1|120/);
});
