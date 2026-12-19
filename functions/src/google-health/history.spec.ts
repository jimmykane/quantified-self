import { describe, expect, it, vi } from 'vitest';

vi.unmock('@sports-alliance/sports-lib');

import { completedExercises, googleHistoryWindow, googleWorkoutKey } from './history';

describe('Google Health discovery', () => {
  const start = Date.parse('2026-03-01T00:00:00Z');
  const end = Date.parse('2026-03-30T23:59:59Z');
  it('uses 30 inclusive calendar labels and an exclusive end filter', () => {
    expect(googleHistoryWindow(start, end)).toEqual({ startDay: '2026-03-01', endDay: '2026-03-31' });
    expect(() => googleHistoryWindow(start, end + 1000)).toThrow();
    expect(() => googleHistoryWindow(end, start)).toThrow();
  });
  it('uses local start dates and excludes ongoing, duplicate and out-of-range results', () => {
    const interval = { startTime: '2026-02-28T23:30:00Z', endTime: '2026-03-01T00:30:00Z', startUtcOffset: '3600s' };
    const point = { id: '0001', exercise: { interval } };
    expect(completedExercises([point, point, { id: '2', exercise: {} },
      { id: '3', exercise: { interval: { ...interval, startUtcOffset: '0s' } } }],
    '2026-03-01', '2026-03-31', end)).toEqual([point]);
    expect(completedExercises([point], '2026-03-01', '2026-03-31', start)).toEqual([]);
  });
  it('preserves string identity and isolates accounts and owners', () => {
    const stable = googleWorkoutKey('user', 'account', '001');
    expect(stable).toBe(googleWorkoutKey('user', 'account', '001'));
    expect(new Set([stable, googleWorkoutKey('user', 'account', '1'), googleWorkoutKey('user', 'other', '001'),
      googleWorkoutKey('other', 'account', '001')]).size).toBe(4);
  });
});
