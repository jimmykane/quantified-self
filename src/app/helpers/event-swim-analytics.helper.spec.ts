import { describe, expect, it } from 'vitest';
import {
  ActivityInterface, DataActiveLap, DataActiveLengths, DataCadenceAvg, DataDistance, DataDuration, DataInterface, DataStrokeRateAvg,
  DataSwimPaceAvg, DataTotalCycles, LapInterface, SwimPaceUnits,
} from '@sports-alliance/sports-lib';
import { getCompleteSwimLengthSum, getSwimLengthHeartRateAverage, getSwimLapAnalytics, getSwimLapDisplayMetric, getNormalizedSwolf, getSwolfColumnLabel, isRestSwimLap } from './event-swim-analytics.helper';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { getEventLapMetricStat, formatEventLapMetric, getAverageEventLapMetrics, getSelectedEventLapSummaryMetrics, getDefaultEventLapMetricTypes, getSelectedEventLapMetricTypes, getEventLapMetricOptionGroups, EVENT_LAP_STROKE_COLUMN } from './event-lap-table-columns.helper';
import { EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN } from './event-swim-analytics.helper';
import { normalizeSwimLength } from './event-swim-length.helper';

const units = getDefaultUserUnitSettings();

function lap(distance = 25, duration = 30, cadence = 20, active?: boolean, stats: Record<string, DataInterface> = {}): LapInterface {
  return {
    getDuration: () => new DataDuration(duration), getDistance: () => new DataDistance(distance),
    getStat: (type: string) => stats[type] ?? (type === DataActiveLap.type && active !== undefined ? new DataActiveLap(active)
      : type === DataStrokeRateAvg.type ? new DataStrokeRateAvg(cadence)
        : type === DataSwimPaceAvg.type ? new DataSwimPaceAvg(100 * duration / distance) : undefined),
  } as unknown as LapInterface;
}

function length(index: number, overrides: Record<string, unknown> = {}) {
  return { index, lapIndex: 1, startDate: index * 30000, endDate: (index + 1) * 30000,
    type: 'active', timerTime: 30, elapsedTime: 30, distance: 25 * 0.9144, strokes: 10, avgCadence: 20, ...overrides };
}

function activity(laps: LapInterface[], lengths: unknown[]): ActivityInterface {
  return { getLaps: () => laps, getSwimLengths: () => lengths } as unknown as ActivityInterface;
}

describe('swim interval analytics', () => {
  it('uses complete duration-weighted HR and the recorded elapsed fallback without changing lengths', () => {
    const lengths = [normalizeSwimLength(length(1, { timerTime: 30, avgHeartRate: 100 }))!,
      normalizeSwimLength(length(2, { timerTime: null, elapsedTime: 90, avgHeartRate: 160 }))!];

    const before = JSON.stringify(lengths);
    expect(getSwimLengthHeartRateAverage(lengths)).toBe(145);
    expect(JSON.stringify(lengths)).toBe(before);
  });

  it.each([
    { avgHeartRate: null }, { avgHeartRate: -1 }, { timerTime: -1 },
    { timerTime: null, elapsedTime: null },
    { timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } },
  ])('requires complete usable HR and timing for the weighted mean: %j', invalid => {
    const lengths = [normalizeSwimLength(length(1, { avgHeartRate: 100 }))!,
      normalizeSwimLength(length(2, { avgHeartRate: 160, ...invalid }))!];

    expect(getSwimLengthHeartRateAverage(lengths)).toBeNull();
  });

  it('respects explicit zero timing and never produces a weighted HR for zero total time', () => {
    const stopped = normalizeSwimLength(length(1, { timerTime: 0, avgHeartRate: 200 }))!;
    const active = normalizeSwimLength(length(2, { timerTime: 30, avgHeartRate: 100 }))!;
    expect(getSwimLengthHeartRateAverage([stopped, active])).toBe(100);
    expect(getSwimLengthHeartRateAverage([stopped])).toBeNull();
    expect(getSwimLengthHeartRateAverage([])).toBeNull();
  });

  it('requires complete nonnegative contributing totals while retaining recorded zeros', () => {
    const lengths = [normalizeSwimLength(length(1, { strokes: 0 }))!,
      normalizeSwimLength(length(2, { strokes: 10 }))!];

    expect(getCompleteSwimLengthSum(lengths, item => item.strokes)).toBe(10);

    for (const missing of [null, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      lengths[1].strokes = missing;
      expect(getCompleteSwimLengthSum(lengths, item => item.strokes)).toBeNull();
    }

    expect(getCompleteSwimLengthSum([], item => item.strokes)).toBeNull();
  });

  it('retains distance, strokes and rests without elapsed/native fallback for rejected active timing', () => {
    const timingValidity = { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 };
    const native = Object.assign(lap(50, 4000000), { timingValidity });
    const rest = lap(0, 7200, 0, false);

    const swim = activity([native, rest], [length(1, { timerTime: null, timingValidity }), length(2),
      length(3, { lapIndex: 2, type: 'idle', timerTime: 7200, distance: 0 })]);

    const result = getSwimLapAnalytics(swim);
    expect(result.get(native)).toMatchObject({ activeDuration: null, activeDistance: 45.72, cadence: null, pace: null, swolf: null });
    expect(result.get(native)?.strokes?.getValue()).toBe(20);
    expect(result.get(rest)?.isRest).toBe(true);
    expect(getEventLapMetricStat(native, DataDuration.type)).toBeNull();
    expect(getEventLapMetricStat(native, DataDistance.type)?.getValue()).toBe(50);
    expect(getEventLapMetricStat(rest, DataDuration.type)?.getValue()).toBe(7200);
  });
  it('adds efficiency defaults without changing an existing saved column layout', () => {
    expect(getDefaultEventLapMetricTypes('swimming')).toEqual(expect.arrayContaining([EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN]));
    expect(getDefaultEventLapMetricTypes('running')).not.toContain(EVENT_LAP_STROKES_COLUMN);
    expect(getSelectedEventLapMetricTypes({ lapTableColumnsBySportFamily: { swimming: [DataDuration.type] } }, 'swimming')).toEqual([DataDuration.type]);
  });
  it('limits swim-specific display columns to swimming without relabeling other sports cycles', () => {
    const swimTypes = [EVENT_LAP_STROKE_COLUMN, EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN];
    expect(getEventLapMetricOptionGroups('swimming').flatMap(group => group.metrics.map(metric => metric.type)))
      .toEqual(expect.arrayContaining(swimTypes));
    (['cycling', 'running', 'other'] as const).forEach(family => {
      const offered = getEventLapMetricOptionGroups(family).flatMap(group => group.metrics.map(metric => metric.type));
      swimTypes.forEach(type => expect(offered).not.toContain(type));
      expect(getSelectedEventLapMetricTypes({ lapTableColumnsBySportFamily: { [family]: [DataDuration.type, ...swimTypes] } }, family))
        .toEqual([DataDuration.type]);
    });
    expect(getSelectedEventLapMetricTypes({ lapTableColumnsBySportFamily: { swimming: swimTypes } }, 'swimming')).toEqual(swimTypes);
  });
  it('uses active time / distance weights in the top and selected swim averages, retaining total duration coverage', () => {
    const laps = [lap(), lap(), lap(0, 120, 0, false)];

    const swim = activity(laps, [length(1, { distance: 25 }), length(2, { lapIndex: 2, distance: 50, timerTime: 60, avgCadence: 40, strokes: 30 }),
      length(3, { lapIndex: 3, type: 'idle', distance: 0, timerTime: 120 })]);

    const types = [DataStrokeRateAvg.type, DataSwimPaceAvg.type, EVENT_LAP_SWOLF_COLUMN, EVENT_LAP_STROKES_COLUMN, DataDuration.type];
    const average = getAverageEventLapMetrics(laps, types, units, 'Swimming', swim);
    expect(average).toEqual([
      { type: DataStrokeRateAvg.type, display: '33 spm' },
      { type: DataSwimPaceAvg.type, display: '02:00 min/100m' },
      { type: EVENT_LAP_SWOLF_COLUMN, display: '43.3' },
    ]);
    const selected = getSelectedEventLapSummaryMetrics(laps, types, units, 'Swimming', swim);
    expect(selected.find(metric => metric.type === DataStrokeRateAvg.type)).toMatchObject({ availableCount: 2, selectedCount: 3, display: '33 spm' });
    expect(selected.find(metric => metric.type === DataDuration.type)).toMatchObject({ availableCount: 3 });
    expect(selected.find(metric => metric.type === EVENT_LAP_STROKES_COLUMN)).toMatchObject({ availableCount: 2, display: '20' });
  });
  it('preserves all six / ten recorded lengths of 150 / 250 yard reps and excludes recorded rest', () => {
    const laps = [lap(), lap()];

    const lengths = [...Array.from({ length: 6 }, (_, i) => length(i + 1)),
      ...Array.from({ length: 10 }, (_, i) => length(i + 7, { lapIndex: 2 })),
      length(17, { type: 'idle', lapIndex: 2, timerTime: 90, strokes: 90, avgCadence: 90, distance: 0 })];

    const analytics = getSwimLapAnalytics(activity(laps, lengths), { ...units, swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] });
    expect(analytics.get(laps[0])).toMatchObject({ activeDuration: 180, activeDistance: 6 * 22.86 });
    expect(analytics.get(laps[0])?.strokes?.getValue()).toBe(60);
    expect(analytics.get(laps[1])?.lengths).toHaveLength(11);
    expect(analytics.get(laps[1])?.strokes?.getValue()).toBe(100);
    expect(analytics.get(laps[1])?.cadence?.getValue()).toBe(20);
    expect(analytics.get(laps[1])?.swolf?.getValue()).toBe(40);
  });
  it('uses an explicit yard / meter reference without replacing recorded SWOLF', () => {
    expect(getNormalizedSwolf(30, 22.86, 10, units)?.getValue()).toBe(43.7);
    const yards = { ...units, swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
    expect(getNormalizedSwolf(30, 22.86, 10, yards)?.getValue()).toBe(40);
    expect(getSwolfColumnLabel(units)).toBe('SWOLF (25 m)');
    expect(getSwolfColumnLabel(yards)).toBe('SWOLF (25 yd)');
    expect(getNormalizedSwolf(30, 25, null, units)).toBeNull();
    expect(getNormalizedSwolf(0, 25, 10, units)).toBeNull();
  });
  it('does not classify drills, unknown cadence, or recorded active rows as rest', () => {
    expect(isRestSwimLap(lap(0, 30, 0))).toBe(true);
    expect(isRestSwimLap(lap(25, 30, 0))).toBe(false);
    expect(isRestSwimLap(lap(0, 30, 0, true))).toBe(false);
    expect(isRestSwimLap(lap(25, 30, 20, false))).toBe(true);
    expect(isRestSwimLap({ getDistance: () => new DataDistance(0) } as LapInterface)).toBe(false);
    expect(isRestSwimLap(lap(0, 30, 0), [normalizeSwimLength(length(1, { type: 'unknown' }))!])).toBe(true);
    expect(isRestSwimLap(lap(0, 30, 0), [normalizeSwimLength(length(1))!])).toBe(false);
  });
  it('preserves native cadence column availability and recorded zero rates in rest rows', () => {
    const laps = [lap(), lap(0, 30, 0, false)];
    const analytics = getSwimLapAnalytics(activity(laps, [length(1)]));
    expect(getSwimLapDisplayMetric(analytics.get(laps[0]), 'Average Cadence')).toBeUndefined();
    expect(getSwimLapDisplayMetric(analytics.get(laps[1]), DataStrokeRateAvg.type)).toBeUndefined();
    expect(analytics.get(laps[1])?.isRest).toBe(true);
  });
  it('uses active-only values and sample duration for an existing legacy cadence column', () => {
    const laps = [lap(50, 120, 99, true, { [DataCadenceAvg.type]: new DataCadenceAvg(99) }),
      lap(25, 30, 88, true, { [DataCadenceAvg.type]: new DataCadenceAvg(88) })];

    const swim = activity(laps, [length(1, { distance: 25, avgCadence: 20 }),
      length(2, { distance: 25, timerTime: 270, avgCadence: null }), length(3, { type: 'idle', avgCadence: 99 }),
      length(4, { lapIndex: 2, distance: 25, avgCadence: 40 })]);

    const result = getSwimLapAnalytics(swim).get(laps[0]);
    expect(getSwimLapDisplayMetric(result, DataCadenceAvg.type)?.getValue()).toBe(20);
    expect(getAverageEventLapMetrics(laps, [DataCadenceAvg.type], units, 'Swimming', swim))
      .toEqual([{ type: DataCadenceAvg.type, display: '30 rpm' }]);
  });
  it('does not invent missing lengths, strokes, or active timing from combined lap totals', () => {
    const laps = [lap()];
    const result = getSwimLapAnalytics(activity(laps, [length(1, { strokes: null }), length(2, { type: 'idle' })])).get(laps[0]);
    expect(result?.strokes).toBeNull();
    expect(result?.swolf).toBeNull();
    const missing = getSwimLapAnalytics(activity(laps, [length(1, { timerTime: null, elapsedTime: null }), length(2, { type: 'idle' })])).get(laps[0]);
    expect(missing?.activeDuration).toBeNull();
    expect(missing?.pace).toBeNull();
    expect(getSwimLapAnalytics(activity(laps, [])).get(laps[0])?.lengths).toEqual([]);
  });
  it('retains native interval metrics when recorded active lengths have missing fields', () => {
    const laps = [lap(25, 30, 20, true, { [DataTotalCycles.type]: new DataTotalCycles(10) })];
    const swim = activity(laps, [length(1, { distance: 25, timerTime: null, elapsedTime: null, strokes: null, avgCadence: null })]);
    const result = getSwimLapAnalytics(swim).get(laps[0]);
    expect(result).toMatchObject({ activeDuration: 30, activeDistance: 25, cadenceDuration: 30 });
    expect(result?.pace?.getValue()).toBe(120);
    expect(result?.cadence?.getValue()).toBe(20);
    expect(result?.strokes?.getValue()).toBe(10);
    expect(result?.swolf?.getValue()).toBe(40);
    expect(getAverageEventLapMetrics(laps, [DataStrokeRateAvg.type, DataSwimPaceAvg.type], units, 'Swimming', swim))
      .toEqual([{ type: DataStrokeRateAvg.type, display: '20 spm' }, { type: DataSwimPaceAvg.type, display: '02:00 min/100m' }]);
  });

  it('retains the recorded pace/rate fallback for native laps without lengths or stroke counts', () => {
    const native = lap(25, 30, 20, true);
    const result = getSwimLapAnalytics(activity([native], [])).get(native);
    expect(result?.strokes).toBeNull();
    expect(result?.swolf?.getValue()).toBe(40);
    expect(result?.pace?.getValue()).toBe(120);
    expect(result?.cadence?.getValue()).toBe(20);
  });
  it('does not substitute partial lengths for whole interval metrics when the recorded active count differs', () => {
    const laps = [lap(150, 180, 20, true, {
      [DataActiveLengths.type]: new DataActiveLengths(6), [DataTotalCycles.type]: new DataTotalCycles(60),
    })];

    const swim = activity(laps, Array.from({ length: 5 }, (_, i) => length(i + 1, { distance: 25, timerTime: 40, strokes: 9, avgCadence: 15 })));
    const result = getSwimLapAnalytics(swim).get(laps[0]);
    expect(result?.lengths).toHaveLength(5);
    expect(result).toMatchObject({ activeDuration: 180, activeDistance: 150, cadenceDuration: 180 });
    expect(result?.strokes?.getValue()).toBe(60);
    expect(result?.pace?.getValue()).toBe(120);
    expect(result?.cadence?.getValue()).toBe(20);
    expect(result?.swolf?.getValue()).toBe(40);
    const mixed = getSwimLapAnalytics(activity(laps, [...swim.getSwimLengths(), length(6, { type: 'idle', distance: 0 })])).get(laps[0]);
    expect(mixed).toMatchObject({ activeDuration: null, activeDistance: null, cadenceDuration: null, strokes: null, pace: null, cadence: null, swolf: null });
    expect(mixed?.lengths).toHaveLength(6);
  });
  it('keeps an exact 250-yard rep pace at 2:20 after summing ten lengths', () => {
    const laps = [lap()];
    const yards = { ...units, swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] };
    const swim = activity(laps, Array.from({ length: 10 }, (_, i) => length(i + 1, { timerTime: 35 })));
    const analytics = getSwimLapAnalytics(swim, yards).get(laps[0]);
    expect(analytics?.activeDistance).toBe(228.6);
    expect(formatEventLapMetric(analytics?.pace, DataSwimPaceAvg.type, yards, 'Swimming')).toBe('02:20 min/100yd');
    expect(getAverageEventLapMetrics(laps, [DataSwimPaceAvg.type], yards, 'Swimming', swim))
      .toEqual([{ type: DataSwimPaceAvg.type, display: '02:20 min/100yd' }]);
  });
  it('weights active cadence by swim time and keeps zero stroke drills', () => {
    const laps = [lap()];

    const result = getSwimLapAnalytics(activity(laps, [length(1), length(2, { timerTime: 60, avgCadence: 40 }),
      length(3, { timerTime: 30, avgCadence: 0, strokes: 0 }), length(4, { type: 'idle', avgCadence: 100 })])).get(laps[0]);

    expect(result?.cadence?.getValue()).toBe(25);
    expect(result?.activeDuration).toBe(120);
    expect(result?.strokes?.getValue()).toBe(20);
  });
  it('does not give missing stroke-rate samples the weight of a full interval in the average', () => {
    const laps = [lap(), lap()];

    const swim = activity(laps, [length(1), length(2, { timerTime: 270, avgCadence: null }),
      length(3, { lapIndex: 2, avgCadence: 40 })]);

    expect(getAverageEventLapMetrics(laps, [DataStrokeRateAvg.type], units, 'Swimming', swim))
      .toEqual([{ type: DataStrokeRateAvg.type, display: '30 spm' }]);
  });
});
