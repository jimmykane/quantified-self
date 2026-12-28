import { expect, it } from 'vitest';
import { athlete, DAY } from './generator';
import { defaultDemoConfig, demoHistoryDays } from '../../../shared/admin-demo';
import { validateHealthSourceRecordInput } from '../health/validation';
import { validateSaveManualHealthMeasurementRequest } from '../health/manual-measurements';

it('generates a bounded, coherent Starter season ending before the first unrecorded day', () => {
  const anchor = Date.UTC(2026, 11, 27);
  const data = athlete('synthetic', 'alex-v1', anchor);
  expect(data.events).toHaveLength(76);
  expect(data.routes).toHaveLength(4);
  expect(data.nights.filter(n => !n.session.isNap)).toHaveLength(106);
  expect(data.health).toHaveLength(112);
  expect(data.measurements).toHaveLength(24);
  expect(data.plan).toHaveLength(8);

  for (const { session } of data.nights) {
    const seconds = Object.values(session.stageDurationsSeconds).reduce((a, b) => a + b, 0);
    expect(seconds).toBe(session.inBedDurationSeconds);
    expect(session.stages.at(-1)?.endTimeMs).toBe(session.endTimeMs);
    expect(session.endTimeMs).toBeLessThan(anchor);
  }

  data.measurements.forEach(m => validateSaveManualHealthMeasurementRequest(m, anchor));
  data.health.forEach(day => validateHealthSourceRecordInput(day));
  const other = athlete('other', 'alex-v1', anchor);
  expect(other.events.every((e, i) => e.bytes.equals(data.events[i].bytes))).toBe(true);
  expect(other.health[0].providerAccountId).not.toEqual(data.health[0].providerAccountId);
});

it.each(demoHistoryDays)('keeps %i days of cycling within quota and preserves the previous sources on refresh', history => {
  const anchor = Date.UTC(2026, 9, 25);
  const config = { ...defaultDemoConfig, history, profile: 'cyclist' as const };
  const initial = athlete('synthetic', 'jamie', anchor, config);
  const refreshed = athlete('synthetic', 'jamie', anchor, config, anchor + 7 * DAY);

  expect(initial.events.length).toBeLessThanOrEqual(100);
  expect(initial.events.every(event => event.extension === 'fit')).toBe(true);
  expect(refreshed.events.length).toBeGreaterThan(initial.events.length);
  expect(initial.events.every((event, index) => event.bytes.equals(refreshed.events[index].bytes))).toBe(true);
  expect(refreshed.nights.slice(0, initial.nights.length)).toEqual(initial.nights);
  expect(refreshed.health.slice(0, history)).toEqual(initial.health);
  expect(refreshed.plan).toEqual(initial.plan);
  expect(refreshed.routes).toEqual(initial.routes);
});

it('honors source switches for a running season', () => {
  const runner = athlete('synthetic', 'sam', Date.UTC(2026, 2, 29),
    { ...defaultDemoConfig, profile: 'runner', history: 28, recovery: false, plans: false, routes: false });

  expect(runner.events.some(event => event.extension === 'tcx')).toBe(true);
  expect(runner).toMatchObject({ nights: [], health: [], measurements: [], routes: [], plan: [] });
});
