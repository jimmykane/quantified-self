import { ActivityUtilities, DataHeartRate, DataPower, DataLatitudeDegrees } from '@sports-alliance/sports-lib';
import { expect, it } from 'vitest';
import { parseActivityFilePayload } from '../shared/activity-file-parser';
import { parseRoutePayload } from '../routes/route-processing';
import { parkRoute, recording } from './originals';

const start = Date.UTC(2026, 8, 3, 10);

it.each(['run', 'ride', 'indoor', 'tcx'])('round trips a deterministic %s through the normal importer', async sport => {
  const session = { start, minutes: 45, cycling: ['ride', 'indoor'].includes(sport), hard: true, indoor: sport === 'indoor', phase: 1 };
  const file = recording(session, sport === 'tcx');
  expect(file.bytes.equals(recording(session, sport === 'tcx').bytes)).toBe(true);
  const event = await parseActivityFilePayload(file.bytes, file.extension);
  expect(event.startDate.getTime()).toBe(start);
  expect(event.getActivities()).toHaveLength(1);
  const activity = event.getFirstActivity();
  expect(activity.hasStreamData(DataHeartRate.type)).toBe(true);
  expect(activity.hasStreamData(DataLatitudeDegrees.type)).toBe(!session.indoor);

  if (session.cycling) expect(activity.hasStreamData(DataPower.type)).toBe(true);

  if (sport !== 'tcx') {
    const load = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, {}).automatic;
    expect(load.score, JSON.stringify(load)).toBeGreaterThan(0);
  }

  expect(event.endDate.getTime() - start).toEqual(2700000);
});

it('parses GPX routes as routes', async () => {
  const file = parkRoute(0, start);
  expect((await parseRoutePayload(file.bytes, file.extension)).hasRoutes()).toBe(true);
});
