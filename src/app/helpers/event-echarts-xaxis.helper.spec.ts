import { describe, expect, it } from 'vitest';
import { ActivityInterface, ActivityTypes, DataDistance, DataHeartRate, DataStrydDistance, DistanceUnits, XAxisTypes } from '@sports-alliance/sports-lib';
import {
  buildEventCanonicalXAxisScaleOptions,
  canSelectEventChartDistanceXAxis,
  clampEventRange,
  formatDurationSeconds,
  formatEventXAxisValue,
  getCanonicalEventXAxisInterval,
  normalizeEventRange,
  resolveEventChartXAxisType,
  resolveEventDistanceCursorSeconds
} from './event-echarts-xaxis.helper';

describe('event-echarts-xaxis.helper', () => {
  it('forces time axis for multisport events', () => {
    const resolved = resolveEventChartXAxisType({ isMultiSport: () => true } as any, XAxisTypes.Distance);
    expect(resolved).toBe(XAxisTypes.Time);
  });

  it('keeps configured axis for normal events', () => {
    const resolved = resolveEventChartXAxisType({ isMultiSport: () => false } as any, XAxisTypes.Duration);
    expect(resolved).toBe(XAxisTypes.Duration);
  });

  function swimWithDistance(type: ActivityTypes, distanceType = DataDistance.type): ActivityInterface {
    return {
      type,
      getStream: (streamType: string) => streamType === distanceType
        ? { getData: () => [0, 25, 50] } : null,
    } as ActivityInterface;
  }

  it.each([DataDistance.type, DataStrydDistance.type])('disables %s as an axis for pool swimming even with recorded distance', (distanceType) => {
    const poolSwim = swimWithDistance(ActivityTypes.Swimming, distanceType);

    expect(canSelectEventChartDistanceXAxis([poolSwim])).toBe(false);
    expect(resolveEventChartXAxisType(null, XAxisTypes.Distance, [poolSwim])).toBe(XAxisTypes.Duration);
  });

  it.each([XAxisTypes.Duration, XAxisTypes.Time])('keeps %s available for pool swimming', (axis) => {
    expect(resolveEventChartXAxisType(null, axis, [swimWithDistance(ActivityTypes.Swimming)])).toBe(axis);
  });

  it('restricts distance only while a pool swim is selected, leaving open-water swimming unchanged', () => {
    const poolSwim = swimWithDistance(ActivityTypes.Swimming);
    const openWaterSwim = swimWithDistance(ActivityTypes.OpenWaterSwimming);

    expect(canSelectEventChartDistanceXAxis([openWaterSwim, poolSwim])).toBe(false);
    expect(resolveEventChartXAxisType(null, XAxisTypes.Distance, [poolSwim])).toBe(XAxisTypes.Duration);
    expect(canSelectEventChartDistanceXAxis([openWaterSwim])).toBe(true);
    expect(resolveEventChartXAxisType(null, XAxisTypes.Distance, [openWaterSwim])).toBe(XAxisTypes.Distance);
    expect(resolveEventChartXAxisType(
      { isMultiSport: () => true } as any, XAxisTypes.Distance, [poolSwim, openWaterSwim],
    )).toBe(XAxisTypes.Time);
  });

  it('falls back to duration when distance is configured and a selected indoor activity has no distance stream', () => {
    const indoorActivityWithoutDistance = {
      type: ActivityTypes.IndoorRunning,
      getStream: (streamType: string) => (streamType === XAxisTypes.Time
        ? { getData: () => [0, 30, 60] }
        : null),
      getAllStreams: () => [{ type: XAxisTypes.Time, getData: () => [0, 30, 60] }],
    } as any;

    const resolved = resolveEventChartXAxisType(
      { isMultiSport: () => false } as any,
      XAxisTypes.Distance,
      [indoorActivityWithoutDistance]
    );

    expect(resolved).toBe(XAxisTypes.Duration);
    expect(canSelectEventChartDistanceXAxis([indoorActivityWithoutDistance])).toBe(false);
  });

  it('falls back to duration for a diving activity with heart rate but no distance stream', () => {
    const heartRateStream = { type: DataHeartRate.type, getData: () => [88, 82, 77, 72] };
    const timeStream = { type: XAxisTypes.Time, getData: () => [0, 1, 2, 3] };

    const divingActivityWithoutDistance = {
      type: ActivityTypes.Diving,
      getStream: (streamType: string) => {
        if (streamType === DataHeartRate.type) {
          return heartRateStream;
        }
        if (streamType === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
      getAllStreams: () => [heartRateStream, timeStream],
    } as any;

    expect(resolveEventChartXAxisType(
      { isMultiSport: () => false } as any,
      XAxisTypes.Distance,
      [divingActivityWithoutDistance]
    )).toBe(XAxisTypes.Duration);
    expect(canSelectEventChartDistanceXAxis([divingActivityWithoutDistance])).toBe(false);
  });

  it('keeps distance axis when selected indoor activities include finite distance data', () => {
    const indoorActivityWithDistance = {
      type: ActivityTypes.IndoorCycling,
      getStream: (streamType: string) => {
        if (streamType === DataDistance.type) {
          return { getData: () => [0, 100, 250] };
        }
        if (streamType === XAxisTypes.Time) {
          return { getData: () => [0, 10, 20] };
        }
        return null;
      },
      getAllStreams: () => [
        { type: DataDistance.type, getData: () => [0, 100, 250] },
        { type: XAxisTypes.Time, getData: () => [0, 10, 20] },
      ],
    } as any;

    const resolved = resolveEventChartXAxisType(
      { isMultiSport: () => false } as any,
      XAxisTypes.Distance,
      [indoorActivityWithDistance]
    );

    expect(resolved).toBe(XAxisTypes.Distance);
    expect(canSelectEventChartDistanceXAxis([indoorActivityWithDistance])).toBe(true);
  });

  it('formats duration values', () => {
    expect(formatDurationSeconds(65)).toBe('01:05');
    expect(formatDurationSeconds(3661)).toBe('01:01:01');
  });

  it('normalizes and clamps ranges', () => {
    const normalized = normalizeEventRange({ start: 20, end: 10 });
    expect(normalized).toEqual({ start: 10, end: 20 });

    const clamped = clampEventRange({ start: -10, end: 120 }, 0, 100);
    expect(clamped).toEqual({ start: 0, end: 100 });
  });

  it('formats axis values safely', () => {
    expect(formatEventXAxisValue(90, XAxisTypes.Duration)).toBe('01:30');
    expect(formatEventXAxisValue(Number.NaN, XAxisTypes.Distance)).toBe('');
  });

  it('formats distance axis values with the user distance preference', () => {
    expect(formatEventXAxisValue(10000, XAxisTypes.Distance, {
      unitSettings: { distanceUnits: DistanceUnits.Miles } as any,
    })).toBe('6.22mi');
  });

  it('formats time axis with optional date visibility', () => {
    const timestamp = new Date('2024-01-02T03:04:05.000Z').getTime();
    const withDate = formatEventXAxisValue(timestamp, XAxisTypes.Time, { includeDateForTime: true, locale: 'en-GB' });
    const timeOnly = formatEventXAxisValue(timestamp, XAxisTypes.Time, { includeDateForTime: false, locale: 'en-GB' });

    expect(withDate.length).toBeGreaterThan(timeOnly.length);
    expect(timeOnly).toContain(':');
  });

  it('formats time axis using the provided locale instead of a hardcoded british locale', () => {
    const timestamp = new Date('2024-03-02T15:04:05.000Z').getTime();

    const british = formatEventXAxisValue(timestamp, XAxisTypes.Time, {
      includeDateForTime: true,
      locale: 'en-GB',
    });

    const american = formatEventXAxisValue(timestamp, XAxisTypes.Time, {
      includeDateForTime: true,
      locale: 'en-US',
    });

    expect(british).not.toBe(american);
    expect(british).toContain('02 Mar');
    expect(american).toContain('Mar 02');
  });

  it('picks canonical duration and time intervals from the visible range', () => {
    expect(getCanonicalEventXAxisInterval(XAxisTypes.Duration, { start: 0, end: 120 })).toBe(15);
    expect(getCanonicalEventXAxisInterval(
      XAxisTypes.Time,
      {
        start: Date.UTC(2024, 0, 1, 10, 0, 0),
        end: Date.UTC(2024, 0, 1, 12, 0, 0),
      }
    )).toBe(15 * 60 * 1000);
  });

  it('builds fixed canonical scale options only for duration and time axes', () => {
    expect(buildEventCanonicalXAxisScaleOptions(XAxisTypes.Distance, { start: 0, end: 1000 })).toBeNull();
    expect(buildEventCanonicalXAxisScaleOptions(XAxisTypes.Duration, { start: 0, end: 120 })).toEqual({
      interval: 15,
      minInterval: 15,
      maxInterval: 15,
      splitNumber: 6,
    });
  });

  it('builds adaptive split-only mobile scale options for all event axis modes', () => {
    expect(buildEventCanonicalXAxisScaleOptions(XAxisTypes.Time, { start: 0, end: 120_000 }, true)).toEqual({
      splitNumber: 4,
    });
    expect(buildEventCanonicalXAxisScaleOptions(XAxisTypes.Duration, { start: 0, end: 120 }, true)).toEqual({
      splitNumber: 4,
    });
    expect(buildEventCanonicalXAxisScaleOptions(XAxisTypes.Distance, { start: 0, end: 1000 }, true)).toEqual({
      splitNumber: 4,
    });
  });
});


describe('resolveEventDistanceCursorSeconds', () => {
  it.each([
    { label: 'leading gaps before a real zero', distance: [null, null, 0, 10], time: [0, 1, 2, 3], target: 0, expected: 2 },
    { label: 'interior gaps with independent timestamps', distance: [0, null, 100], time: [0, 10, 20], target: 95, expected: 20 },
    { label: 'missing time at the nearest distance', distance: [0, 100, 200], time: [0, null, 20], target: 110, expected: 20 },
    { label: 'recorded time zero', distance: [0, 10], time: [0, 1], target: 0, expected: 0 },
    { label: 'repeated recorded distance', distance: [0, 0, 10], time: [0, 10, 20], target: 0, expected: 0 },
    { label: 'equally near observations', distance: [0, 10], time: [5, 20], target: 5, expected: 5 },
    { label: 'no overlapping finite pairs', distance: [null, 10], time: [0, null], target: 10, expected: null },
    { label: 'all missing readings', distance: [null, null], time: [0, 1], target: 0, expected: null },
    { label: 'non-finite distance', distance: [NaN, Infinity, 10], time: [0, 1, 2], target: 0, expected: 2 },
    { label: 'non-finite time', distance: [0, 1, 2], time: [NaN, Infinity, 20], target: 0, expected: 20 },
    { label: 'unpaired trailing distance', distance: [0, 100], time: [4], target: 100, expected: 4 },
    { label: 'unpaired trailing time', distance: [100], time: [null, 4], target: 100, expected: null },
    { label: 'numeric strings and booleans', distance: ['0', false, 10], time: [0, 1, 2], target: 0, expected: 2 },
    { label: 'nonnumeric time', distance: [0, 10, 20], time: ['0', false, 2], target: 0, expected: 2 },
    { label: 'empty streams', distance: [], time: [], target: 0, expected: null },
  ])('handles $label without changing either stream', ({ distance, time, target, expected }) => {
    const originalDistance = [...distance];
    const originalTime = [...time];
    expect(resolveEventDistanceCursorSeconds(Object.freeze(distance), Object.freeze(time), target)).toBe(expected);
    expect(distance).toEqual(originalDistance);
    expect(time).toEqual(originalTime);
  });

  it('ignores sparse array holes without shifting their paired time indices', () => {
    const distance = new Array<number>(3);
    distance[2] = 0;
    expect(resolveEventDistanceCursorSeconds(distance, [0, 10, 20], 0)).toBe(20);
    expect(0 in distance).toBe(false);
    expect(1 in distance).toBe(false);
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite target %s', (target) => {
    expect(resolveEventDistanceCursorSeconds([0], [0], target)).toBeNull();
  });

  it.each([null, undefined, '0', 0, {}])('rejects a non-array stream %s', (invalid) => {
    expect(resolveEventDistanceCursorSeconds(invalid, [0], 0)).toBeNull();
    expect(resolveEventDistanceCursorSeconds([0], invalid, 0)).toBeNull();
  });
});
