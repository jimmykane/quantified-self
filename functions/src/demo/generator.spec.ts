import { expect, it } from 'vitest';
import { athlete } from './generator';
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
