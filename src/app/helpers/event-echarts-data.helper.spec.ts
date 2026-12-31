import { getDefaultUserUnitSettings, normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ActivityUtilities,
  EventImporterJSON,
  ActivityTypes,
  ActivityInterface,
  DataActiveLap,
  DataAltitude,
  DataCadence,
  DataDistance,
  DataDistanceMiles,
  DataGNSSDistance,
  DataGNSSDistanceMiles,
  DataStrydDistance,
  DataDuration,
  DataGrade,
  DataGradeAdjustedPace,
  DataGradeAdjustedSpeed,
  DataGradeSmooth,
  DataHeartRate,
  DataPace,
  DataPaceAvg,
  DataPotentialStamina,
  DataPower,
  DataSpeed,
  DataStamina,
  DataSwimPace,
  DataSwimPaceAvg,
  DataSwimDistance,
  DataTemperature,
  DistanceUnits,
  DynamicDataLoader,
  LapTypes,
  LapInterface,
  PaceUnits,
  SpeedUnits,
  Stream,
  SwimPaceUnits,
  VerticalSpeedUnits,
  XAxisTypes
} from '@sports-alliance/sports-lib';
import { createNominalYardPoolFixture } from './event-swim-distance-display.test-fixtures';
import {
  buildEventChartPanels,
  hasEventChartableData,
  hasEventChartIntensityZoneData,
  buildEventLapMarkers,
  buildEventSwimLengthMarkers,
  buildEventLegendItems,
  buildEventZoomOverviewData,
  buildEventChartPanelsFromSnapshot,
  createEventChartPanelBuildSnapshot,
  eventChartSeriesToPoints,
  buildEventRecordedLineValues,
  canConnectEventChartPoints,
  collectEventChartPanelTransferables,
  normalizeEventLapType,
  resolveEventChartConfiguredDataTypes,
} from './event-echarts-data.helper';
import type { EventChartPanelSeries } from './event-echarts-data.helper';
import { canSelectEventChartDistanceXAxis } from './event-echarts-xaxis.helper';
import { computeEventPanelRangeStats } from './event-echarts-range-stats.helper';
import { AppDataColors } from '../services/color/app.data.colors';

describe('swim chart tooltip consistency', () => {
  const colorService = { getActivityColor: () => '#00aaff' } as Parameters<typeof buildEventLapMarkers>[0]['eventColorService'];

  const makeActivity = (lengths: unknown[], laps: LapInterface[] = [], type = ActivityTypes.Swimming): ActivityInterface => ({
    type, startDate: new Date(0), endDate: new Date(120000), creator: { name: 'Synthetic swim' },
    getID: () => 'swim', getSwimLengths: () => lengths, getLaps: () => laps,
  }) as unknown as ActivityInterface;

  const length = (overrides: Record<string, unknown> = {}) => ({
    index: 1, lapIndex: 1, startDate: 0, endDate: 30000, type: 'active',
    timerTime: 30, elapsedTime: 30, distance: null, poolLength: 25, avgSpeed: null, ...overrides,
  });

  const lengthDetails = (source: Record<string, unknown>, units = getDefaultUserUnitSettings()) => {
    const activity = makeActivity([source]);

    return buildEventSwimLengthMarkers({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, eventColorService: colorService, userUnitSettings: units })[0].tooltipDetails;
  };

  it.each([
    { unit: SwimPaceUnits.MinutesPer100Meter, pool: 25, distance: '25 m', pace: '02:00min/100m' },
    { unit: SwimPaceUnits.MinutesPer100Yard, pool: 22.86, distance: '25 yd', pace: '02:00min/100yd' },
  ])('uses recorded pool length and timer/elapsed pace fallback in $unit', example => {
    for (const timerTime of [30, null]) {
      const source = length({ poolLength: example.pool, timerTime });
      const before = structuredClone(source);
      const details = lengthDetails(source, { ...getDefaultUserUnitSettings(), swimPaceUnits: [example.unit] });
      expect(details.find(row => row.label === 'Distance')?.value).toBe(example.distance);
      expect(details.find(row => row.label === 'Swim Pace')?.value.replace(/\s/g, '')).toBe(example.pace);
      expect(source).toEqual(before);
    }
  });

  it.each([
    { distance: Number.NaN }, { distance: -1 }, { distance: 0 }, { poolLength: null },
    { timerTime: 0 }, { timerTime: -1 }, { timerTime: null, elapsedTime: null },
    { timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } },
    { type: 'idle' }, { type: 'rest', distance: 0 },
  ])('does not infer length pace from unusable inputs or rest: %j', overrides => {
    const details = lengthDetails(length(overrides));
    expect(details.some(row => row.label === 'Swim Pace')).toBe(false);

    if ('distance' in overrides && overrides.distance === 0) {
      expect(details.find(row => row.label === 'Distance')?.value).toBe('0 m');
    }

    if (overrides.type === 'idle' || Number.isNaN(overrides.distance) || overrides.distance === -1) {
      expect(details.some(row => row.label === 'Distance')).toBe(false);
    }
  });

  it.each([XAxisTypes.Duration, XAxisTypes.Time])('retains recorded swim/rest bounds on %s axes', axis => {
    const activity = makeActivity([length({ startDate: 10000, endDate: 40000, type: 'idle' })]);

    const marker = buildEventSwimLengthMarkers({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: axis, eventColorService: colorService })[0];

    expect(marker.timelineStartXValue).toBe(axis === XAxisTypes.Time ? 10000 : 10);
    expect(marker.xValue).toBe(axis === XAxisTypes.Time ? 40000 : 40);
  });

  it.each([
    { startDate: -1000 }, { endDate: 130000 }, { endDate: 0 }, { startDate: 31000 },
    { timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } },
  ])('omits timeline blocks with unreliable recorded bounds: %j', overrides => {
    const activity = makeActivity([length(overrides)]);

    const marker = buildEventSwimLengthMarkers({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, eventColorService: colorService })[0];

    expect(marker.timelineStartXValue).toBeUndefined();
  });

  it('prefers independently recorded length speed over inferred pace', () => {
    const details = lengthDetails(length({ avgSpeed: 1, distance: Number.NaN }));
    expect(details.find(row => row.label === 'Swim Pace')?.value.replace(/\s/g, '')).toBe('01:40min/100m');
    expect(details.some(row => row.label === 'Distance')).toBe(false);
  });

  const makeLap = (overrides: Partial<LapInterface> = {}): LapInterface => ({
    startDate: new Date(0), endDate: new Date(60000), type: LapTypes.Manual,
    getDuration: () => new DataDuration(60), getDistance: () => new DataDistance(50),
    getStat: (type: string) => type === DataSwimPaceAvg.type ? new DataSwimPaceAvg(100)
      : type === DataPaceAvg.type ? new DataPaceAvg(300) : undefined, ...overrides,
  }) as LapInterface;

  const lapDetails = (lap: LapInterface, lengths: unknown[] = [], type = ActivityTypes.Swimming,
    units = getDefaultUserUnitSettings()) => {
    const activity = makeActivity(lengths, [lap, makeLap({ endDate: new Date(120000) })], type);

    return buildEventLapMarkers({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, lapTypes: [], eventColorService: colorService, userUnitSettings: units })[0].tooltipDetails;
  };

  it.each([ActivityTypes.Swimming, ActivityTypes.OpenWaterSwimming])('uses recorded swim pace for %s laps in metre/yard units', type => {
    for (const unit of [SwimPaceUnits.MinutesPer100Meter, SwimPaceUnits.MinutesPer100Yard]) {
      const details = lapDetails(makeLap(), [], type, { ...getDefaultUserUnitSettings(), swimPaceUnits: [unit] });
      expect(details.find(row => row.label === 'Avg Swim Pace')?.value.replace(/\s/g, '')).toBe(
        unit === SwimPaceUnits.MinutesPer100Yard ? '01:31min/100yd' : '01:40min/100m');
      expect(details.some(row => row.label === 'Avg Pace' || row.label === 'Avg Speed')).toBe(false);
    }
  });

  it('uses the same active-length lap pace as the table, excluding rest', () => {
    const details = lapDetails(makeLap(), [length(), length({ index: 2, startDate: 30000, endDate: 60000,
      type: 'idle', distance: 0, timerTime: 30 })]);

    expect(details.find(row => row.label === 'Avg Swim Pace')?.value.replace(/\s/g, '')).toBe('02:00min/100m');
  });

  it('does not substitute generic lap pace for rest or rejected swimming timing', () => {
    const rest = makeLap({ getStat: type => type === DataActiveLap.type ? new DataActiveLap(false)
      : type === DataPaceAvg.type ? new DataPaceAvg(300) : type === DataSwimPaceAvg.type ? new DataSwimPaceAvg(100) : undefined });

    const rejected = Object.assign(makeLap(), { timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } });

    for (const lap of [rest, rejected]) {
      expect(lapDetails(lap).some(row => ['Avg Swim Pace', 'Avg Pace', 'Avg Speed'].includes(row.label))).toBe(false);
    }

    expect(lapDetails(makeLap(), [], ActivityTypes.Running).some(row => row.label === 'Avg Pace')).toBe(true);
  });

  it('keeps a shared multisport lap generic even when its endpoint belongs to swimming', () => {
    const sharedLap = makeLap({ startDate: new Date(-30000) });
    const swim = makeActivity([], [sharedLap, makeLap({ endDate: new Date(120000) })]);
    const run = Object.assign(makeActivity([], [], ActivityTypes.Running), { startDate: new Date(-60000), endDate: new Date(0) });

    const markers = buildEventLapMarkers({ selectedActivities: [swim], allActivities: [run, swim],
      xAxisType: XAxisTypes.Duration, lapTypes: [], eventColorService: colorService, userUnitSettings: getDefaultUserUnitSettings() });

    expect(markers[0].tooltipTitle).toBe('Multisport lap 1');
    expect(markers[0].tooltipDetails.some(row => row.label === 'Avg Pace')).toBe(true);
    expect(markers[0].tooltipDetails.some(row => row.label === 'Avg Swim Pace')).toBe(false);
  });
});

it('places a shared multisport lap at its actual ending leg even when it is that leg\'s sole lap', () => {
  const lap = { lapId: 1, startDate: 0, endDate: 450_000, startIndex: null, endIndex: null,
    type: LapTypes.Manual, stats: { [DataDuration.type]: 450, [DataDistance.type]: 1000 } };

  const make = (start: number, end: number, type: ActivityTypes) => EventImporterJSON.getActivityFromJSON({
    name: '', startDate: start, endDate: end, type, powerMeter: false, trainer: false,
    creator: { name: 'Test', devices: [] }, stats: {}, laps: [lap], streams: [], events: [], intensityZones: [],
  });

  const first = make(0, 300_000, ActivityTypes.Swimming);
  const last = make(300_000, 600_000, ActivityTypes.Running);
  first.setID('first'); last.setID('last');

  const markers = buildEventLapMarkers({ selectedActivities: [first, last], allActivities: [first, last],
    xAxisType: XAxisTypes.Time, lapTypes: [], eventColorService: { getActivityColor: () => '#123456' } as any });

  expect(markers).toHaveLength(1);
  expect(markers[0]).toMatchObject({ xValue: 450_000, activityID: 'last', tooltipTitle: 'Multisport lap 1' });
});

describe('event-echarts-data.helper', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('recorded activity display lines', () => {
    function hrSeries(points: Array<{ x: number; y: number | null; time: number }>, format: 'legacy' | 'packed'): EventChartPanelSeries {
      return {
        id: 'hr', activityID: 'test', activityName: 'Test', color: '#ff0000',
        streamType: DataHeartRate.type, displayName: DataHeartRate.type, unit: '',
        lineContinuity: { mode: 'custom', maxGapSeconds: 2 },
        ...(format === 'legacy' ? { points } : {
          lineValues: Float64Array.from(points.flatMap(p => [p.x, p.y ?? NaN])),
          timeValues: Float64Array.from(points.map(p => p.time)), pointCount: points.length,
        }),
      };
    }

    it.each(['legacy', 'packed'] as const)('connects 1/2-second readings but preserves longer gaps without changing %s data', format => {
      const points = [null, 118, 119, null, 117, null, 116, null, null, 115, 114, null]
        .map((y, x) => ({ x, y, time: x * 1000 }));

      const series = hrSeries(points, format);
      const before = structuredClone(series);
      expect(Array.from(buildEventRecordedLineValues(series)))
        .toEqual([1, 118, 2, 119, 4, 117, 6, 116, 9, NaN, 9, 115, 10, 114]);
      expect(series).toEqual(before);
    });

    it.each(['legacy', 'packed'] as const)('detects gaps even without explicit empty rows (%s)', format => {
      const series = hrSeries([
        { x: 0, y: 100, time: 0 }, { x: 2, y: 101, time: 2000 },
        { x: 5, y: 102, time: 5000 }, { x: 6, y: 103, time: 6000 },
        { x: 40, y: 104, time: 40000 }, { x: 42, y: 105, time: 42000 },
      ], format);

      expect(Array.from(buildEventRecordedLineValues(series)))
        .toEqual([0, 100, 2, 101, 5, NaN, 5, 102, 6, 103, 40, NaN, 40, 104, 42, 105]);
    });

    it.each(['legacy', 'packed'] as const)('uses elapsed timestamps, not distance spacing, and retains zero (%s)', format => {
      const series = hrSeries([
        { x: 0, y: 100, time: 0 }, { x: 500, y: 101, time: 2000 },
        { x: 500, y: 102, time: 4000 }, { x: 501, y: 103, time: 10000 },
        { x: 501, y: 0, time: 11000 },
      ], format);

      expect(Array.from(buildEventRecordedLineValues(series)))
        .toEqual([0, 100, 500, 101, 500, 102, 501, NaN, 501, 103, 501, 0]);
    });

    it.each([2001, 0, -1000, NaN, Infinity])('does not connect uncertain or interrupted timestamps (%s)', time => {
      const series = hrSeries([
        { x: 0, y: 100, time: 0 }, { x: 1, y: 101, time },
        { x: 2, y: 102, time: 1000 },
      ], 'legacy');

      const line = Array.from(buildEventRecordedLineValues(series));
      expect(line.slice(0, 6)).toEqual([0, 100, 1, NaN, 1, 101]);

      if (!Number.isFinite(time) || time >= 1000) expect(line.slice(6)).toEqual([2, NaN, 2, 102]);
    });

    it('handles empty and single readings without inventing a neighbour', () => {
      expect(buildEventRecordedLineValues(hrSeries([], 'legacy'))).toHaveLength(0);
      expect(buildEventRecordedLineValues(hrSeries([{ x: 0, y: null, time: 0 }], 'packed'))).toHaveLength(0);
      expect(Array.from(buildEventRecordedLineValues(hrSeries([{ x: 0, y: 118, time: 0 }], 'packed'))))
        .toEqual([0, 118]);
    });
  });

  function mockEventChartStreamDependencies(displayType = 'Heart Rate', unit = 'bpm'): void {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType,
      type,
      unit
    } as any));
  }

  it.each([XAxisTypes.Time, XAxisTypes.Duration, XAxisTypes.Distance])(
    'uses the same saved continuity in synchronous and worker builds on %s without changing source data', xAxisType => {
      mockEventChartStreamDependencies();
      const times = Array.from({ length: 60 }, (_, i) => i * 5);
      const values = times.map((_, i) => i >= 25 && i < 29 ? null : 100 + i);
      const distance = times.map(time => time * 3);

      const streams = [
        { type: DataHeartRate.type, getData: () => values },
        { type: XAxisTypes.Time, getData: () => times },
        { type: DataDistance.type, getData: () => distance },
      ];

      const activity = {
        startDate: new Date('2024-01-01T00:00:00Z'), creator: { name: 'Test' }, type: ActivityTypes.Cycling,
        getID: () => 'a', getAllStreams: () => streams,
        getStream: (type: string) => streams.find(stream => stream.type === type),
      } as any;

      const before = structuredClone({ times, values, distance });

      const base = {
        selectedActivities: [activity], allActivities: [activity], xAxisType,
        showAllData: false, dataTypesToUse: [DataHeartRate.type], userUnitSettings: {} as any,
        eventColorService: { getActivityColor: () => '#ff0000' } as any,
      };

      const defaultSeries = buildEventChartPanels(base)[0].series[0];
      expect(canConnectEventChartPoints(defaultSeries, 24, 29)).toBe(true);

      for (const mode of ['continuous', 'detect', 'custom'] as const) {
        const input = { ...base, lineContinuity: { mode, maxGapSeconds: 10 } };
        const panels = buildEventChartPanels(input);
        const synchronous = panels[0].series[0];
        const snapshot = createEventChartPanelBuildSnapshot(input);
        const worker = buildEventChartPanelsFromSnapshot(snapshot)[0].series[0];
        expect(worker.lineSegmentIds).toEqual(synchronous.lineSegmentIds);
        expect(canConnectEventChartPoints(worker, 23, 24)).toBe(true);
        expect(canConnectEventChartPoints(worker, 24, 29)).toBe(mode === 'continuous');
        expect(worker.lineValues).toEqual(defaultSeries.lineValues);
        expect(worker.timeValues).toEqual(defaultSeries.timeValues);
        expect(collectEventChartPanelTransferables(panels)).toContain(synchronous.lineSegmentIds.buffer);
      }

      expect({ times, values, distance }).toEqual(before);
    },
  );

  it.each(['distance', 'metric'] as const)(
    'honors continuity for normal sparse distance and a longer %s gap in synchronous and worker charts', missing => {
      mockEventChartStreamDependencies();
      const times = Array.from({ length: 80 }, (_, index) => index);
      const inGap = (second: number) => second >= 40 && second < 52;
      const values = times.map(second => missing === 'metric' && inGap(second) ? null : 100 + second);

      const distance = times.map(second => second % 2 || (missing === 'distance' && inGap(second))
        ? null : Math.max(0, second - 2) * 3);

      const streams = [
        { type: DataHeartRate.type, getData: () => values },
        { type: XAxisTypes.Time, getData: () => times },
        { type: DataDistance.type, getData: () => distance },
      ];

      const start = Date.parse('2026-01-01T00:00:00Z');

      const activity = {
        startDate: new Date(start), creator: { name: 'Test' }, type: ActivityTypes.Cycling,
        getID: () => 'a', getAllStreams: () => streams,
        getStream: (type: string) => streams.find(stream => stream.type === type),
      } as any;

      const before = structuredClone({ times, values, distance });

      for (const mode of ['continuous', 'detect', 'custom'] as const) {
        const input = { selectedActivities: [activity], allActivities: [activity],
          xAxisType: XAxisTypes.Distance, showAllData: false, dataTypesToUse: [DataHeartRate.type],
          userUnitSettings: {} as any, eventColorService: { getActivityColor: () => '#ff0000' } as any,
          lineContinuity: { mode, maxGapSeconds: 2 } };

        const synchronous = buildEventChartPanels(input)[0].series[0];
        const worker = buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))[0].series[0];
        expect(worker.lineSegmentIds).toEqual(synchronous.lineSegmentIds);
        expect(worker.lineValues).toEqual(synchronous.lineValues);

        for (const series of [synchronous, worker]) {
          const points = eventChartSeriesToPoints(series);
          const at = (second: number) => points.findIndex(point => point.time === start + second * 1000);
          expect(points[0]).toMatchObject({ x: 0, y: 100 });
          expect(points[1]).toMatchObject({ x: 0, y: 102 });
          expect(at(1)).toBe(-1);
          expect(canConnectEventChartPoints(series, at(0), at(2))).toBe(true);
          expect(canConnectEventChartPoints(series, at(36), at(38))).toBe(true);
          expect(canConnectEventChartPoints(series, at(38), at(52))).toBe(mode === 'continuous');
          expect(canConnectEventChartPoints(series, at(52), at(54))).toBe(true);
        }
      }

      expect({ times, values, distance }).toEqual(before);
    },
  );

  it.each([XAxisTypes.Time, XAxisTypes.Duration, XAxisTypes.Distance].flatMap(axis =>
    [DistanceUnits.Kilometers, DistanceUnits.Miles].flatMap(units =>
      [false, true].map(showAllData => ({ axis, units, showAllData })))))(
    'plots recorded Distance on $axis with $units (all metrics=$showAllData) without filling holes or losing zero', ({ axis, units, showAllData }) => {
      const start = Date.UTC(2026, 0, 1);

      const distance = Array.from({ length: 80 }, (_, second) =>
        second % 2 || (second >= 40 && second < 52) ? null : Math.max(0, second - 2) * 100);

      const activity = EventImporterJSON.getActivityFromJSON({
        name: '', startDate: start, endDate: start + 79_000, type: ActivityTypes.Running,
        powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
        stats: {}, laps: [], events: [], intensityZones: [],
        streams: { [DataDistance.type]: distance, [DataHeartRate.type]: distance.map(() => 120) },
      });

      activity.setID('sparse-distance');
      activity.addStream(activity.generateTimeStream());
      const before = structuredClone(activity.toJSON());

      for (const mode of ['continuous', 'detect', 'custom'] as const) {
        const input = {
          selectedActivities: [activity], allActivities: [activity], xAxisType: axis,
          showAllData, dataTypesToUse: [DataDistance.type],
          userUnitSettings: { ...getDefaultUserUnitSettings(), distanceUnits: units },
          eventColorService: { getActivityColor: () => '#ff0000' } as any,
          lineContinuity: { mode, maxGapSeconds: 2 },
        };

        const panels = buildEventChartPanels(input);
        const workerPanels = buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input));
        expect(workerPanels).toEqual(panels);
        expect(panels).toHaveLength(showAllData ? 2 : 1);
        const distancePanels = panels.filter(panel => panel.dataType !== DataHeartRate.type);
        expect(distancePanels).toHaveLength(1); // No duplicate canonical/miles chart.
        const panel = distancePanels[0];
        expect(panel.dataType).toBe(units === DistanceUnits.Miles ? DataDistanceMiles.type : DataDistance.type);
        expect(panel.unit).toBe(units === DistanceUnits.Miles ? 'mi' : '');
        const series = panel.series[0];
        const points = eventChartSeriesToPoints(series);
        const at = (second: number) => points.findIndex(point => point.time === start + second * 1000);
        expect(points[at(0)].y).toBe(0);
        expect(points[at(2)].y).toBe(0);
        expect(points[at(4)].y).toBeCloseTo(units === DistanceUnits.Miles ? 200 / 1609 : 200);

        if (axis === XAxisTypes.Distance) {
          expect(at(1)).toBe(-1);
          expect(at(42)).toBe(-1);
          expect(points[at(4)].x).toBe(200); // Coordinates remain canonical metres in both unit modes.
        } else {
          expect(points[at(1)].y).toBeNull();
          expect(points[at(42)].y).toBeNull();
        }

        expect(canConnectEventChartPoints(series, at(0), at(2))).toBe(true);
        expect(canConnectEventChartPoints(series, at(36), at(38))).toBe(true);
        expect(canConnectEventChartPoints(series, at(38), at(52))).toBe(mode === 'continuous');
        expect(canConnectEventChartPoints(series, at(52), at(54))).toBe(true);
        const line = Array.from(buildEventRecordedLineValues(series));
        expect(line.filter((value, index) => index % 2 && !Number.isFinite(value))).toHaveLength(mode === 'continuous' ? 0 : 1);

        const x = (second: number) => axis === XAxisTypes.Time ? start + second * 1000
          : axis === XAxisTypes.Distance ? (second - 2) * 100 : second;

        const stats = computeEventPanelRangeStats({ panel, range: { start: x(0), end: x(4) },
          xAxisType: axis, gainAndLossThreshold: 1 });

        expect(stats).toHaveLength(1);
        const stat = units === DistanceUnits.Miles ? new DataDistanceMiles(200 / 3 / 1609) : new DataDistance(200 / 3);
        expect(stats[0].avg).toEqual({ value: stat.getDisplayValue(), unit: stat.getDisplayUnit() });
        expect(computeEventPanelRangeStats({ panel, range: { start: x(40), end: x(50) },
          xAxisType: axis, gainAndLossThreshold: 1 })).toEqual([]);
      }

      expect(activity.toJSON()).toEqual(before);
    },
  );

  it.each([XAxisTypes.Time, XAxisTypes.Duration, XAxisTypes.Distance].flatMap(axis =>
    [DistanceUnits.Kilometers, DistanceUnits.Miles].flatMap(units =>
      [false, true].map(showAllData => ({ axis, units, showAllData })))))(
    'renders one GNSS Distance panel on $axis with $units (all metrics=$showAllData)', ({ axis, units, showAllData }) => {
      const start = Date.UTC(2026, 0, 1);

      const activity = EventImporterJSON.getActivityFromJSON({
        name: '', startDate: start, endDate: start + 8000, type: ActivityTypes.Running,
        powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
        stats: {}, laps: [], events: [], intensityZones: [],
        streams: {
          [DataDistance.type]: [0, null, 900, null, null, null, null, null, 1800],
          [DataGNSSDistance.type]: [0, null, 1000, null, null, null, null, null, 2000],
          [DataHeartRate.type]: Array(9).fill(120),
        },
      });

      activity.setID('sparse-gnss'); activity.addStream(activity.generateTimeStream());
      const before = structuredClone(activity.toJSON());

      const input = {
        selectedActivities: [activity], allActivities: [activity], xAxisType: axis,
        showAllData, dataTypesToUse: [DataGNSSDistance.type],
        userUnitSettings: { ...getDefaultUserUnitSettings(), distanceUnits: units },
        eventColorService: { getActivityColor: () => '#ff0000' } as any,
        lineContinuity: { mode: 'custom' as const, maxGapSeconds: 2 },
      };

      const panels = buildEventChartPanels(input);
      expect(buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))).toEqual(panels);
      expect(panels).toHaveLength(showAllData ? 3 : 1);
      const gnss = panels.filter(panel => [DataGNSSDistance.type, DataGNSSDistanceMiles.type].includes(panel.dataType));
      expect(gnss).toHaveLength(1);
      const panel = gnss[0];
      const imperial = units === DistanceUnits.Miles;
      expect(panel.dataType).toBe(imperial ? DataGNSSDistanceMiles.type : DataGNSSDistance.type);
      expect(panel.unit).toBe(imperial ? 'mi' : '');
      const points = eventChartSeriesToPoints(panel.series[0]);
      const at = (second: number) => points.findIndex(point => point.time === start + second * 1000);
      expect(points[at(0)].y).toBe(0);
      expect(points[at(2)].y).toBeCloseTo(imperial ? 1000 / 1609 : 1000);

      if (axis === XAxisTypes.Distance) {
        expect(points[at(2)].x).toBe(900); // GNSS must not replace the recorded distance coordinate.
        expect(at(1)).toBe(-1);
      } else expect(points[at(1)].y).toBeNull();
      expect(canConnectEventChartPoints(panel.series[0], at(0), at(2))).toBe(true);
      expect(canConnectEventChartPoints(panel.series[0], at(2), at(8))).toBe(false);

      const stats = computeEventPanelRangeStats({ panel, range: { start: points[at(0)].x, end: points[at(2)].x },
        xAxisType: axis, gainAndLossThreshold: 1 });

      const average = imperial ? new DataGNSSDistanceMiles(500 / 1609) : new DataGNSSDistance(500);
      expect(stats[0].avg).toEqual({ value: average.getDisplayValue(), unit: average.getDisplayUnit() });
      expect(activity.toJSON()).toEqual(before);
    },
  );

  it.each(Object.keys(DynamicDataLoader.dataTypeUnitGroups).flatMap(type =>
    [false, true].flatMap(imperial => [false, true].map(showAllData => ({ type, imperial, showAllData })))
  ))('preserves source values and selected panels for $type (imperial=$imperial, all=$showAllData)', ({ type, imperial, showAllData }) => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [], streams: { [type]: [1, null, 2] },
    });

    activity.setID('unit-family'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));

    const settings = normalizeUserUnitSettings(imperial ? {
      distanceUnits: DistanceUnits.Miles, speedUnits: [SpeedUnits.MilesPerHour],
      paceUnits: [PaceUnits.MinutesPerMile], swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard],
      verticalSpeedUnits: [VerticalSpeedUnits.FeetPerMinute],
    } : getDefaultUserUnitSettings());

    // These different sources share generic miles/feet IDs in Sports Lib. They must retain their identity.
    const retainedSources = ['Jump Distance', 'Minimum Jump Distance', 'Maximum Jump Distance', 'Average Jump Distance',
      'Wheelchair Push Distance', 'Auto Lap Distance', 'Average Stroke Distance', 'Average Stride Length',
      'Step Length', 'Distance Target', 'Distance (Stryd)'];

    const expectedTypes = retainedSources.includes(type) ? [type]
      : DynamicDataLoader.getUnitBasedDataTypesFromDataType(type, settings);

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData, dataTypesToUse: [type], userUnitSettings: settings,
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    const before = structuredClone(activity.toJSON());
    const panels = buildEventChartPanels(input);

    for (const expectedType of expectedTypes) {
      const matches = panels.filter(panel => panel.dataType === expectedType);
      expect(matches).toHaveLength(1);
      const convert = DynamicDataLoader.dataTypeUnitGroups[type]?.[expectedType];
      const values = [1, null, 2].map(value => value === null ? null : convert ? convert(value) : value);
      expect(eventChartSeriesToPoints(matches[0].series[0]).map(point => point.y)).toEqual(values);
    }

    if (!expectedTypes.includes(type)) expect(panels.some(panel => panel.dataType === type)).toBe(false);

    if (retainedSources.includes(type)) expect(panels.map(panel => panel.dataType)).toEqual([type]);
    expect(buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))).toEqual(panels);
    expect(activity.toJSON()).toEqual(before);
  });

  it.each([
    ['Speed', 'Speed in miles per hour'], ['Pace', 'Pace in minutes per mile'],
    ['Distance', 'Distance in miles'], ['GNSS Distance', 'GNSS Distance in miles'],
  ].flatMap(([type, variant]) => [false, true].map(showAllData => ({ type, variant, showAllData }))))(
    'does not restore an unselected recorded unit variant for $type (all=$showAllData)', ({ type, variant, showAllData }) => {
      const activity = EventImporterJSON.getActivityFromJSON({
        name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
        powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
        stats: {}, laps: [], events: [], intensityZones: [], streams: { [type]: [1, null, 2], [variant]: [3, null, 4] },
      });

      activity.setID('existing-variants'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));

      const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
        showAllData, dataTypesToUse: [type], userUnitSettings: getDefaultUserUnitSettings(),
        eventColorService: { getActivityColor: () => '#ff0000' } as any };

      const before = structuredClone(activity.toJSON());
      const panels = buildEventChartPanels(input);
      expect(panels.some(panel => panel.dataType === variant)).toBe(false);
      expect(panels.length).toBeGreaterThan(0);
      expect(buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))).toEqual(panels);
      expect(activity.toJSON()).toEqual(before);
    },
  );

  it.each(['Distance', 'GNSS Distance', 'Speed', 'Grade Adjusted Speed'].flatMap(type =>
    [false, true].flatMap(tied => [false, true].map(reverse => ({ type, tied, reverse })))))(
    'converts the selected duplicate source consistently for $type (reversed=$reverse, tied=$tied)', ({ type, tied, reverse }) => {
      const complete = new Stream(type, [0, 1, null, 3]);
      const sparse = new Stream(type, tied ? [0, 10, null, 30] : [0, null, null, 30]);
      const streams = [new Stream(XAxisTypes.Time, [0, 1, 2, 3]), ...(reverse ? [complete, sparse] : [sparse, complete])];

      const activity = { startDate: new Date(0), creator: { name: 'Synthetic' }, type: ActivityTypes.Running,
        getID: () => 'duplicate-source', getAllStreams: () => streams,
        getStream: (type: string) => streams.find(stream => stream.type === type),
      } as any;

      const before = streams.map(stream => [...stream.getData()]);
      const settings = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles, speedUnits: [SpeedUnits.MilesPerHour] });
      const selectedType = DynamicDataLoader.getUnitBasedDataTypesFromDataType(type, settings)[0];
      const convert = DynamicDataLoader.dataTypeUnitGroups[type][selectedType];
      const expected = (tied && reverse ? sparse : complete).getData().map(value => value === null ? null : convert(value));

      const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
        showAllData: false, dataTypesToUse: [type], userUnitSettings: settings,
        eventColorService: { getActivityColor: () => '#ff0000' } as any };

      for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
        const panel = panels.find(panel => panel.dataType === selectedType)!;
        expect(eventChartSeriesToPoints(panel.series[0]).map(point => point.y)).toEqual(expected);
      }

      expect(streams.map(stream => stream.getData())).toEqual(before);
    },
  );

  it.each([false, true])('does not let an empty unit variant hide recorded Distance (all=%s)', showAllData => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 3000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [],
      streams: { Distance: [0, 1609, null, 3218], 'Distance in miles': [null, null, null, null] },
    });

    activity.setID('empty-unit'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2, 3]));
    const before = structuredClone(activity.toJSON());

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData, dataTypesToUse: [DataDistance.type], userUnitSettings: normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles }),
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
      expect(panels).toHaveLength(1);
      expect(eventChartSeriesToPoints(panels[0].series[0]).map(point => point.y)).toEqual([0, 1, null, 2]);
    }

    expect(activity.toJSON()).toEqual(before);
  });

  it.each([{ name: 'zero', values: [0, 0, 0, 0] }, { name: 'partial', values: [0, null, null, 2] }])(
    'preserves a valid $name converted stream without filling its gaps', ({ values }) => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 3000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [],
      streams: { Distance: [0, 1609, null, 3218], 'Distance in miles': values },
    });

    activity.setID('valid-unit'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2, 3]));
    const before = structuredClone(activity.toJSON());

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData: true, dataTypesToUse: [DataDistance.type], userUnitSettings: normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles }),
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
      expect(panels).toHaveLength(1);
      expect(eventChartSeriesToPoints(panels[0].series[0]).map(point => point.y)).toEqual(values);
    }

    expect(activity.toJSON()).toEqual(before);
  });

  it('keeps all explicitly selected speed units with their own numeric values and range statistics', () => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [], streams: { Speed: [1, null, 2] },
    });

    activity.setID('multiple-units'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));
    const settings = normalizeUserUnitSettings({ speedUnits: [SpeedUnits.MilesPerHour, SpeedUnits.MetersPerSecond] });

    const panels = buildEventChartPanels({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, showAllData: true, dataTypesToUse: [], userUnitSettings: settings,
      eventColorService: { getActivityColor: () => '#ff0000' } as any });

    expect(panels.map(panel => panel.dataType).sort()).toEqual([...settings.speedUnits].sort());
    const canonical = panels.find(panel => panel.dataType === DataSpeed.type)!;
    const display = new DataSpeed(2);
    expect(canonical.unit).toBe(display.getDisplayUnit());
    expect(eventChartSeriesToPoints(canonical.series[0]).map(point => point.y)).toEqual([1, null, 2]);
    expect(computeEventPanelRangeStats({ panel: canonical, range: { start: 0, end: 2 },
      xAxisType: XAxisTypes.Duration, gainAndLossThreshold: 1, userUnitSettings: settings })[0].max)
      .toEqual({ value: display.getDisplayValue(), unit: display.getDisplayUnit() });
  });

  it.each(['Pace', 'Effort Pace', 'Grade Adjusted Pace', 'Swim Pace', 'Vertical Speed'].flatMap(type =>
    [ActivityTypes.Running, ActivityTypes.Swimming].flatMap(sport => [false, true].map(showAllData => ({ type, sport, showAllData })))
  ))('respects selected units for $type without an extra base panel (all=$showAllData, sport=$sport)', ({ type, sport, showAllData }) => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: sport,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [], streams: { [type]: [1, null, 2] },
    });

    activity.setID('units'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));

    const settings = { ...getDefaultUserUnitSettings(), paceUnits: [PaceUnits.MinutesPerMile],
      gradeAdjustedPaceUnits: ['Grade Adjusted Pace in minutes per mile'],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard], verticalSpeedUnits: ['Vertical speed in feet per minute'] } as any;

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData, dataTypesToUse: [type], userUnitSettings: settings,
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    const before = structuredClone(activity.toJSON());
    const panels = buildEventChartPanels(input);
    expect(panels.map(panel => panel.dataType)).toEqual(DynamicDataLoader.getUnitBasedDataTypesFromDataType(type, settings));
    expect(buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))).toEqual(panels);
    expect(eventChartSeriesToPoints(panels[0].series[0])[1].y).toBeNull();
    expect(activity.toJSON()).toEqual(before);
  });

  it.each([
    { type: 'Pace', speedType: 'Speed', sport: ActivityTypes.Running },
    { type: 'Swim Pace', speedType: 'Speed', sport: ActivityTypes.Swimming },
    { type: 'Grade Adjusted Pace', speedType: 'Grade Adjusted Speed', sport: ActivityTypes.Running },
  ].flatMap(test => ['recorded', 'empty', 'absent', 'converted'].flatMap(source =>
    [false, true].map(showAllData => ({ ...test, source, showAllData })))))(
    'preserves the $source $type source and missing-only derivation (all=$showAllData)', ({ type, speedType, sport, source, showAllData }) => {
      const settings = normalizeUserUnitSettings({ paceUnits: [PaceUnits.MinutesPerMile],
        swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] });

      const variant = DynamicDataLoader.getUnitBasedDataTypesFromDataType(type, settings)[0];
      const convert = DynamicDataLoader.dataTypeUnitGroups[type][variant];

      const activity = EventImporterJSON.getActivityFromJSON({
        name: '', startDate: 0, endDate: 2000, type: sport,
        powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
        stats: {}, events: [], laps: [], intensityZones: [],
        streams: { [speedType]: [1, 1, 2],
          ...(source === 'absent' ? {} : { [type]: source === 'empty' ? [null, null, null] : [120, null, 150] }),
          ...(source === 'converted' ? { [variant]: [5, null, 6] } : {}),
        },
      });

      activity.setID('recorded-pace'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));
      const before = structuredClone(activity.toJSON());
      const derived = type === 'Swim Pace' ? [100, 100, 50] : [1000, 1000, 500];

      const expected = source === 'converted' ? [5, null, 6] : source === 'recorded'
        ? [convert(120), null, convert(150)] : derived.map(convert);

      const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
        showAllData, dataTypesToUse: [type], userUnitSettings: settings,
        eventColorService: { getActivityColor: () => '#ff0000' } as any };

      for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
        const panel = panels.find(panel => panel.dataType === variant)!;
        expect(eventChartSeriesToPoints(panel.series[0]).map(point => point.y)).toEqual(expected);
      }

      expect(activity.toJSON()).toEqual(before);
    },
  );

  it.each([false, true])('keeps distance sources distinct in miles (all=%s)', showAllData => {
    const sources = { Distance: [0, null, 1609], 'Distance (Stryd)': [0, null, 3218],
      'Step Length': [1, null, 2], 'Jump Distance': [10, null, 20] };

    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [], streams: { ...sources },
    });

    activity.setID('distinct-units'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));
    const before = structuredClone(activity.toJSON());
    const settings = { ...getDefaultUserUnitSettings(), distanceUnits: DistanceUnits.Miles };

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData, dataTypesToUse: Object.keys(sources), userUnitSettings: settings,
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    const panels = buildEventChartPanels(input);
    expect(panels).toHaveLength(4);
    expect(panels.find(panel => panel.dataType === DataDistanceMiles.type)?.series[0].lineValues[5]).toBe(1);

    for (const type of ['Distance (Stryd)', 'Step Length', 'Jump Distance']) {
      const panel = panels.find(panel => panel.dataType === type)!;
      expect(panel).toBeDefined();
      expect(eventChartSeriesToPoints(panel.series[0]).map(point => point.y)).toEqual(sources[type]);
      expect(panel.unit).toBe('');

      const stats = computeEventPanelRangeStats({ panel, range: { start: 0, end: 2 },
        xAxisType: XAxisTypes.Duration, gainAndLossThreshold: 1, userUnitSettings: settings });

      const display = DynamicDataLoader.getUnitBasedDataFromDataInstance(
        DynamicDataLoader.getDataInstanceFromDataType(type, sources[type][2]), settings)[0];

      expect(stats[0].max).toEqual({ value: String(display.getDisplayValue()), unit: display.getDisplayUnit() });
    }

    expect(buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))).toEqual(panels);
    expect(activity.toJSON()).toEqual(before);
  });

  it('labels Weight in pounds consistently across its header and range statistics', () => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [], streams: { Weight: [70, null, 80] },
    });

    activity.setID('weight'); activity.addStream(new Stream(XAxisTypes.Time, [0, 1, 2]));
    const settings = { ...getDefaultUserUnitSettings(), weightUnits: 'lb' } as any;

    const panel = buildEventChartPanels({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, showAllData: false, dataTypesToUse: ['Weight'], userUnitSettings: settings,
      eventColorService: { getActivityColor: () => '#ff0000' } as any })[0];

    expect(panel.unit).toBe('lb');
    expect(eventChartSeriesToPoints(panel.series[0]).map(point => point.y)).toEqual([70, null, 80]);

    const stats = computeEventPanelRangeStats({ panel, range: { start: 0, end: 2 },
      xAxisType: XAxisTypes.Duration, gainAndLossThreshold: 1, userUnitSettings: settings });

    expect(stats[0].avg).toEqual({ value: '165.3', unit: 'lb' });
  });

  it('uses value-dependent units for the Stryd distance panel too', () => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [],
      streams: { [DataStrydDistance.type]: [0, null, 1000] },
    });

    activity.setID('stryd'); activity.addStream(activity.generateTimeStream());

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      showAllData: false, dataTypesToUse: [DataStrydDistance.type], userUnitSettings: getDefaultUserUnitSettings(),
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
      expect(panels[0].unit).toBe('');
      expect(eventChartSeriesToPoints(panels[0].series[0]).filter(point => point.y !== null).map(point => point.y)).toEqual([0, 1000]);
    }
  });

  it.each([
    { label: 'empty primary', primary: [], expected: [0, 50, 100], lapDistance: 50 },
    { label: 'missing primary', primary: [null, null, null], expected: [0, 50, 100], lapDistance: 50 },
    { label: 'invalid primary', primary: [NaN, null, Infinity], expected: [0, 50, 100], lapDistance: 50 },
    { label: 'sparse primary', primary: [0, null, 200], expected: [0, 200], lapDistance: 0 },
    { label: 'recorded zero primary', primary: [0, null, null], expected: [0], lapDistance: 0 },
  ])('uses one recorded distance source consistently for $label', ({ primary, expected, lapDistance }) => {
    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 2000, type: ActivityTypes.Running,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, events: [], intensityZones: [],
      laps: [0, 1].map(index => ({ lapId: index + 1, startDate: index * 1000, endDate: (index + 1) * 1000,
        startIndex: null, endIndex: null, type: LapTypes.Manual,
        stats: { [DataDuration.type]: 1, [DataDistance.type]: 50 } })),
      streams: { [DataDistance.type]: primary, [DataStrydDistance.type]: [0, 50, 100],
        [DataHeartRate.type]: [100, 110, 120] },
    });

    activity.setID('distance-source'); activity.addStream(activity.generateTimeStream());
    const before = structuredClone(activity.toJSON());
    expect(canSelectEventChartDistanceXAxis([activity])).toBe(true);
    expect(hasEventChartableData([activity], XAxisTypes.Distance)).toBe(true);

    const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Distance,
      showAllData: false, dataTypesToUse: [DataHeartRate.type], userUnitSettings: getDefaultUserUnitSettings(),
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
      expect(panels).toHaveLength(1);
      expect(eventChartSeriesToPoints(panels[0].series[0]).map(point => point.x)).toEqual(expected);
    }

    const markers = buildEventLapMarkers({ ...input, lapTypes: [LapTypes.Manual] });
    expect(markers.map(marker => marker.xValue)).toEqual([lapDistance]);
    expect(activity.toJSON()).toEqual(before);
  });

  it('defaults legacy rendering to continuous and changes policy without mutating the readings', () => {
    const points = [100, null, null, 120, null, 130].map((y, x) => ({ x, y, time: x * 10_000 }));

    const series = {
      id: 'hr', activityID: 'a', activityName: 'Test', color: '#ff0000', streamType: DataHeartRate.type,
      displayName: 'HR', unit: 'bpm', points,
    };

    const before = structuredClone(points);
    expect(Array.from(buildEventRecordedLineValues(series))).toEqual([0, 100, 3, 120, 5, 130]);
    const custom = { ...series, lineContinuity: { mode: 'custom' as const, maxGapSeconds: 20 } };
    expect(Array.from(buildEventRecordedLineValues(custom))).toEqual([0, 100, 3, NaN, 3, 120, 5, 130]);
    custom.lineContinuity.maxGapSeconds = 30;
    expect(Array.from(buildEventRecordedLineValues(custom))).toEqual([0, 100, 3, 120, 5, 130]);
    expect(points).toEqual(before);
  });

  function buildSingleStreamPanel(input: {
    streamType: string;
    intensityZones?: Array<Record<string, unknown>>;
    colorIntensityZoneLines?: boolean;
    eventColorService?: {
      getActivityColor?: ReturnType<typeof vi.fn>;
      getColorForZoneHex?: ReturnType<typeof vi.fn>;
    };
  }) {
    const stream = {
      type: input.streamType,
      getData: () => [110, 125, 145, 165],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, 3],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      intensityZones: input.intensityZones ?? [],
      getID: () => 'a-hr-zone',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const eventColorService = input.eventColorService ?? {
      getActivityColor: vi.fn(() => '#ff0000'),
      getColorForZoneHex: vi.fn((zone: string) => `color-${zone}`),
    };

    return buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [input.streamType],
      userUnitSettings: {} as any,
      eventColorService: eventColorService as any,
      colorIntensityZoneLines: input.colorIntensityZoneLines ?? true,
    });
  }

  it('builds full-resolution points for selected data types', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const stream = {
      type: DataPower.type,
      getData: () => [100, 101, 102, 103, 104],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, 3, 4],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a1',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].colorGroupKey).toBe('Power');
    expect(panels[0].series).toHaveLength(1);
    expect(panels[0].series[0].points).toBeUndefined();
    expect(panels[0].series[0].lineValues).toBeInstanceOf(Float64Array);
    expect(panels[0].series[0].pointCount).toBe(5);
    expect(eventChartSeriesToPoints(panels[0].series[0])).toHaveLength(5);
    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.x)).toEqual([0, 1, 2, 3, 4]);
    expect(panels[0].series[0].color).toBe((AppDataColors as any).Power);
  });

  function mockAltitudeGradePanelDependencies(): void {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataAltitude.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: type === DataAltitude.type ? 'm' : '%',
    } as any));
  }

  function buildAltitudeGradeActivity(input: {
    altitudeValues?: Array<number | null>;
    gradeSmoothValues?: Array<number | null>;
    gradeValues?: Array<number | null>;
    timeValues?: number[];
    distanceValues?: number[];
  }) {
    const altitudeStream = {
      type: DataAltitude.type,
      getData: () => input.altitudeValues ?? [100, 110, 120],
    } as any;

    const gradeSmoothStream = {
      type: DataGradeSmooth.type,
      getData: () => input.gradeSmoothValues ?? [1, 2, 3],
    } as any;

    const gradeStream = {
      type: DataGrade.type,
      getData: () => input.gradeValues ?? [8, 9, 10],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => input.timeValues ?? [0, 1, 2],
    } as any;

    const distanceStream = {
      type: DataDistance.type,
      getData: () => input.distanceValues ?? [0, 10, 20],
    } as any;

    const streams = [altitudeStream, gradeSmoothStream, gradeStream, timeStream, distanceStream];

    return {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-altitude-grade',
      getAllStreams: () => streams,
      getStream: (type: string) => streams.find((stream) => stream.type === type) ?? null,
    } as any;
  }

  it('adds grade smooth values to altitude series for grade coloring', () => {
    mockAltitudeGradePanelDependencies();

    const activity = buildAltitudeGradeActivity({
      gradeSmoothValues: [1.1, 2.2, 3.3],
      gradeValues: [8, 9, 10],
    });

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: { getActivityColor: () => '#ff0000' } as any,
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].dataType).toBe(DataAltitude.type);
    expect(panels[0].series[0].gradeColorSourceType).toBe(DataGradeSmooth.type);
    expect(Array.from(panels[0].series[0].gradeColorValues || [])).toEqual([1.1, 2.2, 3.3]);
  });

  it('falls back to raw grade when grade smooth is unavailable', () => {
    mockAltitudeGradePanelDependencies();

    const activity = buildAltitudeGradeActivity({
      gradeSmoothValues: [],
      gradeValues: [-2, 4, 9],
    });

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: { getActivityColor: () => '#ff0000' } as any,
    });

    expect(panels[0].series[0].gradeColorSourceType).toBe(DataGrade.type);
    expect(Array.from(panels[0].series[0].gradeColorValues || [])).toEqual([-2, 4, 9]);
  });

  it('aligns altitude grade color values to filtered distance-axis points', () => {
    mockAltitudeGradePanelDependencies();

    const activity = buildAltitudeGradeActivity({
      altitudeValues: [100, 110, 120, 130],
      gradeSmoothValues: [1, 2, 3, 4],
      timeValues: [0, 1, 2, 3],
      distanceValues: [0, 10, Number.NaN, 30],
    });

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: { getActivityColor: () => '#ff0000' } as any,
    });

    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.x)).toEqual([0, 10, 30]);
    expect(Array.from(panels[0].series[0].gradeColorValues || [])).toEqual([1, 2, 4]);
  });

  it('aligns altitude grade color values to filtered absolute time-axis points', () => {
    mockAltitudeGradePanelDependencies();

    const activity = buildAltitudeGradeActivity({
      altitudeValues: [100, 110, 120, 130],
      gradeSmoothValues: [1, 2, 3, 4],
      timeValues: [0, 10, Number.NaN, 30],
    });

    const startTime = activity.startDate.getTime();

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Time,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: { getActivityColor: () => '#ff0000' } as any,
    });

    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.x)).toEqual([
      startTime,
      startTime + 10_000,
      startTime + 30_000,
    ]);
    expect(Array.from(panels[0].series[0].gradeColorValues || [])).toEqual([1, 2, 4]);
  });

  it('omits altitude grade coloring when grade streams have no finite values', () => {
    mockAltitudeGradePanelDependencies();

    const activity = buildAltitudeGradeActivity({
      gradeSmoothValues: [Number.NaN, Number.NaN, Number.NaN],
      gradeValues: [Number.NaN, Number.NaN, Number.NaN],
    });

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: { getActivityColor: () => '#ff0000' } as any,
    });

    expect(panels[0].series[0].gradeColorValues).toBeUndefined();
    expect(panels[0].series[0].gradeColorSourceType).toBeUndefined();
  });

  it('keeps source-aware endurance labels in mixed-source worker charts without exporting device metadata', () => {
    const create = (manufacturer: string, id: string) => {
      const activity = EventImporterJSON.getActivityFromJSON({
        name: '', startDate: 0, endDate: 3000, type: ActivityTypes.Running, powerMeter: false, trainer: false,
        creator: { name: 'private-device', manufacturer, serialNumber: 'private-serial', devices: [] },
        stats: {}, laps: [], events: [], intensityZones: [], streams: [{ type: 'Stamina', data: [80, 0, null, 90] }],
      } as any);

      activity.setID(id); activity.addStream(activity.generateTimeStream());

      return activity;
    };

    const activities = [create('Suunto', 'one'), create('Garmin', 'two')];

    const input = { selectedActivities: activities, allActivities: activities, xAxisType: XAxisTypes.Duration,
      showAllData: false, dataTypesToUse: ['Stamina'], userUnitSettings: getDefaultUserUnitSettings(),
      eventColorService: { getActivityColor: () => '#ff0000' } as any };

    const snapshot = createEventChartPanelBuildSnapshot(input);
    expect(snapshot.selectedActivities.map(activity => activity.metricManufacturer)).toEqual(['Suunto', 'Garmin']);
    expect(JSON.stringify(snapshot)).not.toContain('private-serial');

    for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(snapshot)]) {
      expect(panels[0].displayName).toBe('Stamina / Suunto EnergySense Endurance');
      expect(panels[0].series.map(series => series.displayName)).toEqual(['EnergySense Endurance', 'Stamina']);
      expect(eventChartSeriesToPoints(panels[0].series[0]).map(point => point.y)).toEqual([80, 0, null, 90]);
    }
  });

  it('builds sustainable-distance worker charts using the shared metric and imperial conversions', () => {
    try { DynamicDataLoader.getDataClassFromDataType('Estimated Sustainable Distance'); } catch { return; }

    const activity = EventImporterJSON.getActivityFromJSON({
      name: '', startDate: 0, endDate: 3000, type: ActivityTypes.Running, powerMeter: false, trainer: false,
      creator: { name: 'Synthetic', manufacturer: 'Suunto', devices: [] }, stats: {}, laps: [], events: [], intensityZones: [],
      streams: { 'Estimated Sustainable Distance': [1609, null, 0, 3218] },
    });

    activity.setID('distance'); activity.addStream(activity.generateTimeStream());

    for (const distanceUnits of [DistanceUnits.Kilometers, DistanceUnits.Miles]) {
      const input = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
        showAllData: false, dataTypesToUse: ['Estimated Sustainable Distance'],
        userUnitSettings: { ...getDefaultUserUnitSettings(), distanceUnits },
        eventColorService: { getActivityColor: () => '#ff0000' } as any };

      for (const panels of [buildEventChartPanels(input), buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input))]) {
        expect(panels).toHaveLength(1);
        expect(panels[0].displayName).toBe('EnergySense Sustainable Distance');
        expect(panels[0].unit).toBe(distanceUnits === DistanceUnits.Miles ? 'mi' : '');
        expect(eventChartSeriesToPoints(panels[0].series[0]).map(point => point.y))
          .toEqual(distanceUnits === DistanceUnits.Miles ? [1, null, 0, 2] : [1609, null, 0, 3218]);
      }
    }
  });

  it('builds stamina panels when stamina streams are selected', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: '%'
    } as any));

    const staminaStream = {
      type: DataStamina.type,
      getData: () => [95, 80, 66],
    } as any;

    const potentialStaminaStream = {
      type: DataPotentialStamina.type,
      getData: () => [95, 92, 66],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-stamina',
      getAllStreams: () => [staminaStream, potentialStaminaStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataStamina.type, DataPotentialStamina.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels.map((panel) => panel.dataType)).toEqual([
      DataStamina.type,
      DataPotentialStamina.type,
    ]);
    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.y)).toEqual([95, 80, 66]);
    expect(eventChartSeriesToPoints(panels[1].series[0]).map((point) => point.y)).toEqual([95, 92, 66]);
  });

  it('computes panel domains for large point sets without spreading arrays into Math.min or Math.max', () => {
    mockEventChartStreamDependencies('Power', 'W');

    const pointCount = 160_000;

    const stream = {
      type: DataPower.type,
      getData: () => Array.from({ length: pointCount }, (_, index) => 100 + (index % 200)),
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => Array.from({ length: pointCount }, (_, index) => index),
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'large-activity',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels[0].minX).toBe(0);
    expect(panels[0].maxX).toBe(pointCount - 1);
  });

  it.each([DataHeartRate.type, DataPower.type])('detects usable %s zones independently of the coloring preference', type => {
    const activity = {
      intensityZones: [{ type, zone2LowerLimit: 120, zone3LowerLimit: 140 }],
      getAllStreams: () => [{ type }],
    } as unknown as Parameters<typeof hasEventChartIntensityZoneData>[0][number];

    expect(hasEventChartIntensityZoneData([activity])).toBe(true);
    expect(hasEventChartIntensityZoneData([{ ...activity, getAllStreams: () => [] }])).toBe(false);
    expect(hasEventChartIntensityZoneData([{ ...activity, intensityZones: [] }])).toBe(false);
  });

  it.each([
    { type: DataHeartRate.type, zone2LowerLimit: 120 },
    { type: DataHeartRate.type, zone2LowerLimit: 140, zone3LowerLimit: 120 },
    { type: DataHeartRate.type, zone2LowerLimit: 120, zone4LowerLimit: 160 },
    { type: DataHeartRate.type, zone2LowerLimit: 120, zone3LowerLimit: 'invalid' },
    { type: DataCadence.type, zone2LowerLimit: 120, zone3LowerLimit: 140 },
  ])('does not offer zone coloring for unusable boundaries: %j', zones => {
    const activity = {
      intensityZones: [zones],
      getAllStreams: () => [{ type: zones.type }],
    } as unknown as Parameters<typeof hasEventChartIntensityZoneData>[0][number];

    expect(hasEventChartIntensityZoneData([activity])).toBe(false);
    expect(hasEventChartIntensityZoneData([])).toBe(false);
  });

  it('adds heart-rate zone color pieces from provider intensity-zone boundaries when enabled', () => {
    mockEventChartStreamDependencies();
    const getColorForZoneHex = vi.fn((zone: string) => `color-${zone}`);

    const panels = buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone3LowerLimit: 140,
          zone4LowerLimit: 160,
        }
      ],
      eventColorService: {
        getActivityColor: vi.fn(() => '#ff0000'),
        getColorForZoneHex,
      },
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].series[0].zoneColorPieces).toEqual([
      { zone: 'Zone 1', color: 'color-Zone 1', lt: 120 },
      { zone: 'Zone 2', color: 'color-Zone 2', gte: 120, lt: 140 },
      { zone: 'Zone 3', color: 'color-Zone 3', gte: 140, lt: 160 },
      { zone: 'Zone 4', color: 'color-Zone 4', gte: 160 },
    ]);
    expect(getColorForZoneHex).toHaveBeenCalledWith('Zone 1');
    expect(getColorForZoneHex).toHaveBeenCalledWith('Zone 4');
  });

  it('adds power zone color pieces from provider intensity-zone boundaries when enabled', () => {
    mockEventChartStreamDependencies('Power', 'W');
    const getColorForZoneHex = vi.fn((zone: string) => `color-${zone}`);

    const panels = buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
          zone3LowerLimit: 240,
          zone4LowerLimit: 300,
        }
      ],
      eventColorService: {
        getActivityColor: vi.fn(() => '#ff0000'),
        getColorForZoneHex,
      },
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].series[0].zoneColorPieces).toEqual([
      { zone: 'Zone 1', color: 'color-Zone 1', lt: 180 },
      { zone: 'Zone 2', color: 'color-Zone 2', gte: 180, lt: 240 },
      { zone: 'Zone 3', color: 'color-Zone 3', gte: 240, lt: 300 },
      { zone: 'Zone 4', color: 'color-Zone 4', gte: 300 },
    ]);
    expect(getColorForZoneHex).toHaveBeenCalledWith('Zone 1');
    expect(getColorForZoneHex).toHaveBeenCalledWith('Zone 4');
  });

  it('does not add intensity-zone color pieces when zone coloring is disabled for merged events', () => {
    mockEventChartStreamDependencies();
    const getColorForZoneHex = vi.fn((zone: string) => `color-${zone}`);

    const panels = buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      colorIntensityZoneLines: false,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone3LowerLimit: 140,
        }
      ],
      eventColorService: {
        getActivityColor: vi.fn(() => '#ff0000'),
        getColorForZoneHex,
      },
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].series[0].zoneColorPieces).toBeUndefined();
    expect(getColorForZoneHex).not.toHaveBeenCalled();

    const powerPanels = buildSingleStreamPanel({
      streamType: DataPower.type,
      colorIntensityZoneLines: false,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
          zone3LowerLimit: 240,
        }
      ],
      eventColorService: {
        getActivityColor: vi.fn(() => '#ff0000'),
        getColorForZoneHex,
      },
    });

    expect(powerPanels[0].series[0].zoneColorPieces).toBeUndefined();
    expect(getColorForZoneHex).not.toHaveBeenCalled();
  });

  it('does not infer zone coloring for unsupported streams or unusable boundaries', () => {
    mockEventChartStreamDependencies();

    expect(buildSingleStreamPanel({
      streamType: DataSpeed.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone3LowerLimit: 140,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone3LowerLimit: 140,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone3LowerLimit: Number.NaN,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 140,
          zone3LowerLimit: 120,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
          zone4LowerLimit: 160,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone3LowerLimit: 140,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone1Duration: 100,
          zone2Duration: 200,
          zone3Duration: 300,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
          zone3LowerLimit: Number.NaN,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 240,
          zone3LowerLimit: 180,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
          zone4LowerLimit: 300,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: '',
          zone3LowerLimit: 240,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataPower.type,
      intensityZones: [
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
          zone3LowerLimit: true,
        }
      ],
    })[0].series[0].zoneColorPieces).toBeUndefined();

    expect(buildSingleStreamPanel({
      streamType: DataHeartRate.type,
      intensityZones: [],
    })[0].series[0].zoneColorPieces).toBeUndefined();
  });

  it('orders event panels with the canonical priority override', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: type === DataHeartRate.type ? 'bpm' : 'u'
    } as any));

    const streamsByType = new Map<string, any>([
      [DataAltitude.type, { type: DataAltitude.type, getData: () => [10, 11, 12] }],
      [DataCadence.type, { type: DataCadence.type, getData: () => [80, 82, 84] }],
      [DataGradeAdjustedSpeed.type, { type: DataGradeAdjustedSpeed.type, getData: () => [9.5, 9.7, 9.9] }],
      [DataHeartRate.type, { type: DataHeartRate.type, getData: () => [130, 132, 134] }],
      [DataPace.type, { type: DataPace.type, getData: () => [300, 301, 302] }],
      [DataPower.type, { type: DataPower.type, getData: () => [200, 210, 220] }],
      [DataSpeed.type, { type: DataSpeed.type, getData: () => [10, 10.2, 10.4] }],
      [XAxisTypes.Time, { type: XAxisTypes.Time, getData: () => [0, 1, 2] }],
    ]);

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-order',
      getAllStreams: () => [
        streamsByType.get(DataAltitude.type),
        streamsByType.get(DataCadence.type),
        streamsByType.get(DataGradeAdjustedSpeed.type),
        streamsByType.get(DataHeartRate.type),
        streamsByType.get(DataPace.type),
        streamsByType.get(DataPower.type),
        streamsByType.get(DataSpeed.type),
      ],
      getStream: (type: string) => streamsByType.get(type) ?? null,
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [
        DataAltitude.type,
        DataCadence.type,
        DataGradeAdjustedSpeed.type,
        DataHeartRate.type,
        DataPace.type,
        DataPower.type,
        DataSpeed.type,
      ],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels.map((panel) => panel.dataType)).toEqual([
      DataHeartRate.type,
      DataPace.type,
      DataSpeed.type,
      DataGradeAdjustedSpeed.type,
      DataPower.type,
      DataCadence.type,
      DataAltitude.type,
    ]);
  });

  it('keeps showAllData semantics and includes streams when enabled', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation(() => [] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const stream = {
      type: DataPower.type,
      getData: () => [1, 2, 3],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 5, 10],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Stryd' },
      type: 'Running',
      getID: () => 'a2',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const withShowAllData = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Time,
      showAllData: true,
      dataTypesToUse: [],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#00ff00'
      } as any,
    });

    expect(withShowAllData).toHaveLength(1);
    const showAllDataPoints = eventChartSeriesToPoints(withShowAllData[0].series[0]);
    expect(showAllDataPoints).toHaveLength(3);
    expect(showAllDataPoints[0].time).toBe(activity.startDate.getTime());
  });

  it('keeps configured derived metrics available when recorded metrics are included', () => {
    const speedStream = {
      type: DataSpeed.type,
      getData: () => [3, 3.2, 3.4],
    } as any;

    const temperatureStream = {
      type: DataTemperature.type,
      getData: () => [18, 19, 20],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-recorded-metrics',
      getAllStreams: () => [speedStream, temperatureStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: true,
      dataTypesToUse: [DataPace.type],
      userUnitSettings: {
        speedUnits: [SpeedUnits.KilometersPerHour],
        paceUnits: [PaceUnits.MinutesPerKilometer],
        swimPaceUnits: [],
        gradeAdjustedSpeedUnits: [],
        gradeAdjustedPaceUnits: [],
        verticalSpeedUnits: [],
      } as any,
      eventColorService: {
        getActivityColor: () => '#00ff00'
      } as any,
    });

    expect(panels.map((panel) => panel.dataType)).toEqual(expect.arrayContaining([
      DataPace.type,
      DataTemperature.type,
    ]));
  });

  it('resolves configured Pace to Swim Pace for swimming in synchronous and snapshot builds', () => {
    const speedStream = {
      type: DataSpeed.type,
      getData: () => [1, 1.1, 1.2],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: {name: 'Garmin'},
      type: 'Swimming',
      getID: () => 'swim-pace-activity',
      getAllStreams: () => [speedStream, timeStream],
      getStream: (type: string) => type === XAxisTypes.Time ? timeStream : null,
    } as any;

    const userUnitSettings = {
      speedUnits: [SpeedUnits.KilometersPerHour],
      paceUnits: [PaceUnits.MinutesPerKilometer],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
      gradeAdjustedSpeedUnits: [],
      gradeAdjustedPaceUnits: [],
      verticalSpeedUnits: [],
    } as any;

    const input = {
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPace.type],
      userUnitSettings,
      eventColorService: {
        getActivityColor: () => '#00aaff',
      } as any,
    };

    expect(resolveEventChartConfiguredDataTypes([DataPace.type], userUnitSettings)).toEqual([
      DataPace.type,
    ]);
    expect(resolveEventChartConfiguredDataTypes([DataPace.type], userUnitSettings, ['Swimming'])).toEqual([
      DataPace.type,
      DataSwimPace.type,
    ]);

    const synchronousPanels = buildEventChartPanels(input);
    const snapshotPanels = buildEventChartPanelsFromSnapshot(createEventChartPanelBuildSnapshot(input));

    expect(synchronousPanels.map((panel) => panel.dataType)).toEqual([DataSwimPace.type]);
    expect(snapshotPanels.map((panel) => panel.dataType)).toEqual([DataSwimPace.type]);
  });

  it('skips distance-axis chart building when missing distance streams throw from provider', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const powerStream = {
      type: DataPower.type,
      getData: () => [100, 101, 102],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const getStream = vi.fn((type: string) => {
      if (type === XAxisTypes.Time) {
        return timeStream;
      }

      throw new Error(`No stream found with type ${type}`);
    });

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'TrainerRoad' },
      type: 'Ride',
      getID: () => 'indoor-1',
      getAllStreams: () => [powerStream],
      getStream,
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ffaa00'
      } as any,
    });

    expect(panels).toEqual([]);
    expect(getStream).not.toHaveBeenCalledWith(DataDistance.type);
    expect(getStream).not.toHaveBeenCalledWith('Distance');
  });

  it('returns false for distance-axis chartability when distance lookup throws', () => {
    const powerStream = {
      type: DataPower.type,
      getData: () => [220, 225, 230],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const getStream = vi.fn((type: string) => {
      if (type === XAxisTypes.Time) {
        return timeStream;
      }

      if (type === DataPower.type) {
        return powerStream;
      }

      throw new Error(`No stream found with type ${type}`);
    });

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Zwift' },
      getID: () => 'indoor-2',
      getAllStreams: () => [powerStream, timeStream],
      getStream,
    } as any;

    expect(hasEventChartableData([activity], XAxisTypes.Distance)).toBe(false);
    expect(getStream).not.toHaveBeenCalledWith(DataDistance.type);
    expect(getStream).not.toHaveBeenCalledWith('Distance');
  });

  it('builds stable legend items for activities', () => {
    const activityA = {
      creator: { name: 'Garmin' },
      getID: () => 'a',
    } as any;

    const activityB = {
      creator: { name: 'Coros' },
      getID: () => 'b',
    } as any;

    const legendItems = buildEventLegendItems([activityA, activityB], {
      getActivityColor: (_activities: any[], activity: any) => (activity.getID() === 'a' ? '#111111' : '#222222')
    } as any);

    expect(legendItems).toEqual([
      { activityID: 'a', label: 'Garmin', color: '#111111' },
      { activityID: 'b', label: 'Coros', color: '#222222' },
    ]);
  });

  it('builds normalized lightweight zoom overview data from visible panels', () => {
    const overview = buildEventZoomOverviewData([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [
          {
            id: 'a1::power',
            activityID: 'a1',
            activityName: 'Garmin',
            color: '#ff0000',
            streamType: DataPower.type,
            displayName: 'Power',
            unit: 'W',
            points: [
              { x: 0, y: 100, time: 0 },
              { x: 50, y: 200, time: 50 },
              { x: 100, y: 150, time: 100 },
            ],
          }
        ]
      }
    ] as any, { start: 0, end: 100 }, 5);

    expect(overview).toHaveLength(5);
    expect(overview[0][0]).toBe(0);
    expect(overview[4][0]).toBe(100);
    expect(Math.max(...overview.map((point) => point[1]))).toBeGreaterThan(0);
  });

  it('applies deterministic multi-activity color variants per datatype panel', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const stream = {
      type: DataPower.type,
      getData: () => [100, 120, 140],
    } as any;

    const activityA = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a1',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const activityB = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Coros' },
      type: 'Running',
      getID: () => 'a2',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activityA, activityB],
      allActivities: [activityA, activityB],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].series).toHaveLength(2);
    expect(panels[0].series[0].color).toBe((AppDataColors as any).Power_0);
    expect(panels[0].series[1].color).toBe((AppDataColors as any).Power_1);
  });

  it('never renders blacklisted duration/time streams', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: type === DataDuration.type ? 's' : 'W'
    } as any));

    const durationStream = {
      type: DataDuration.type,
      getData: () => [1, 2, 3],
    } as any;

    const powerStream = {
      type: DataPower.type,
      getData: () => [100, 101, 102],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a1',
      getAllStreams: () => [durationStream, powerStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: true,
      dataTypesToUse: [DataDuration.type, DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels.map((panel) => panel.dataType)).toEqual([DataPower.type]);
  });

  it('does not coerce null time values to zero during point mapping', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const stream = {
      type: DataPower.type,
      getData: () => [100, 101, 102, 103, 104, 105],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, null, null, 5],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-null-time',
      getAllStreams: () => [stream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels).toHaveLength(1);
    const points = eventChartSeriesToPoints(panels[0].series[0]);
    expect(points.map((point) => point.x)).toEqual([0, 1, 2, 5]);
    expect(points.map((point) => point.y)).toEqual([100, 101, 102, 105]);
  });

  it('introduces gaps for pace points when movement is effectively stopped', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: type === DataPace.type ? 'min/km' : 'km/h'
    } as any));

    const paceStream = {
      type: DataPace.type,
      getData: () => [300, 320, 340, 360],
    } as any;

    const speedStream = {
      type: DataSpeed.type,
      getData: () => [3.1, 0.2, 2.8, 0],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, 3],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-pace-gap',
      getAllStreams: () => [paceStream, speedStream],
      getStream: (type: string) => {
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        if (type === DataSpeed.type) {
          return speedStream;
        }
        return null;
      },
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPace.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels).toHaveLength(1);
    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.y)).toEqual([300, null, 340, null]);
  });

  it('prefers the highest-quality duplicate stream per type', () => {
    const convertedPowerStream = {
      type: DataPower.type,
      getData: () => [100, Number.NaN, 120, Number.NaN, 140, Number.NaN],
    } as any;

    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([convertedPowerStream] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const rawPowerStream = {
      type: DataPower.type,
      getData: () => [100, 110, 120, 130, 140, 150],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, 3, 4, 5],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-dedupe',
      getAllStreams: () => [rawPowerStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels).toHaveLength(1);
    expect(panels[0].series).toHaveLength(1);
    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.y)).toEqual([100, 110, 120, 130, 140, 150]);
  });

  it('preserves duplicate raw streams in worker snapshots for quality dedupe', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockReturnValue({
      displayType: 'Power',
      type: 'Power',
      unit: 'W'
    } as any);

    const sparsePowerStream = {
      type: DataPower.type,
      getData: () => [100, Number.NaN, 120, Number.NaN, 140, Number.NaN],
    } as any;

    const completePowerStream = {
      type: DataPower.type,
      getData: () => [100, 110, 120, 130, 140, 150],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2, 3, 4, 5],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-worker-dedupe',
      getAllStreams: () => [sparsePowerStream, completePowerStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.filter((stream) => stream.type === DataPower.type)).toHaveLength(2);

    const panels = buildEventChartPanelsFromSnapshot(snapshot);

    expect(panels).toHaveLength(1);
    expect(panels[0].series).toHaveLength(1);
    expect(eventChartSeriesToPoints(panels[0].series[0]).map((point) => point.y)).toEqual([100, 110, 120, 130, 140, 150]);
  });

  it('snapshots only selected streams and chart dependencies when showAllData is off', () => {
    const powerStream = {
      type: DataPower.type,
      getData: () => [100, 110],
    } as any;

    const heartRateStream = {
      type: DataHeartRate.type,
      getData: () => [140, 142],
    } as any;

    const cadenceStream = {
      type: DataCadence.type,
      getData: () => [80, 82],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-snapshot-filter',
      getAllStreams: () => [powerStream, heartRateStream, cadenceStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.map((stream) => stream.type)).toEqual([
      DataPower.type,
      XAxisTypes.Time,
    ]);
  });

  it('keeps all raw streams in worker snapshots when showAllData is on', () => {
    const powerStream = {
      type: DataPower.type,
      getData: () => [100, 110],
    } as any;

    const heartRateStream = {
      type: DataHeartRate.type,
      getData: () => [140, 142],
    } as any;

    const cadenceStream = {
      type: DataCadence.type,
      getData: () => [80, 82],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-snapshot-show-all',
      getAllStreams: () => [powerStream, heartRateStream, cadenceStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: true,
      dataTypesToUse: [DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.map((stream) => stream.type)).toEqual([
      DataPower.type,
      DataHeartRate.type,
      DataCadence.type,
      XAxisTypes.Time,
    ]);
  });

  it('includes speed in selected worker snapshots when pace must be derived', () => {
    const speedStream = {
      type: DataSpeed.type,
      getData: () => [3, 4],
    } as any;

    const heartRateStream = {
      type: DataHeartRate.type,
      getData: () => [140, 142],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-snapshot-pace',
      getAllStreams: () => [speedStream, heartRateStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataPace.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.map((stream) => stream.type)).toEqual([
      DataSpeed.type,
      XAxisTypes.Time,
    ]);
  });

  it('includes grade-adjusted speed in selected worker snapshots when grade-adjusted pace must be derived', () => {
    const gradeAdjustedSpeedStream = {
      type: DataGradeAdjustedSpeed.type,
      getData: () => [3, 4],
    } as any;

    const speedStream = {
      type: DataSpeed.type,
      getData: () => [3, 4],
    } as any;

    const heartRateStream = {
      type: DataHeartRate.type,
      getData: () => [140, 142],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-snapshot-gap',
      getAllStreams: () => [gradeAdjustedSpeedStream, speedStream, heartRateStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataGradeAdjustedPace.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.map((stream) => stream.type)).toEqual([
      DataGradeAdjustedSpeed.type,
      DataSpeed.type,
      XAxisTypes.Time,
    ]);
  });

  it('includes grade streams in selected worker snapshots when altitude can be grade-colored', () => {
    const altitudeStream = {
      type: DataAltitude.type,
      getData: () => [100, 110],
    } as any;

    const gradeSmoothStream = {
      type: DataGradeSmooth.type,
      getData: () => [1, 2],
    } as any;

    const gradeStream = {
      type: DataGrade.type,
      getData: () => [3, 4],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-snapshot-altitude-grade',
      getAllStreams: () => [altitudeStream, gradeSmoothStream, gradeStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataAltitude.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(snapshot.selectedActivities[0].streams.map((stream) => stream.type)).toEqual([
      DataAltitude.type,
      DataGradeSmooth.type,
      DataGrade.type,
      XAxisTypes.Time,
    ]);
  });

  it('preserves missing samples through worker snapshot unit stream derivation', () => {
    const rawType = 'Raw Worker Metric';
    const convertedType = 'Converted Worker Metric';
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockImplementation((streams: any[]) => {
      const rawStream = streams.find((stream) => stream.type === rawType);
      const rawValues = rawStream?.getData?.() || [];

      return [
        {
          type: convertedType,
          getData: () => rawValues.map((value: unknown) => (
            typeof value === 'number' && Number.isFinite(value)
              ? value * 10
              : null
          )),
        },
      ] as any;
    });
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: string[]) => {
      return types.includes(rawType) ? [convertedType] : types as any;
    });
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => ({
      displayType: type,
      type,
      unit: 'u',
    } as any));

    const rawStream = {
      type: rawType,
      getData: () => [1, null, 3],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-worker-null-derived',
      getAllStreams: () => [rawStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const snapshot = createEventChartPanelBuildSnapshot({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [rawType],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    const panels = buildEventChartPanelsFromSnapshot(snapshot);

    const derivedPanel = panels.find((panel) => panel.dataType === convertedType);
    expect(derivedPanel).toBeDefined();
    expect(eventChartSeriesToPoints(derivedPanel!.series[0]).map((point) => point.y)).toEqual([10, null, 30]);
  });

  it('orders panels by canonical datatype order with event priority overrides', () => {
    vi.spyOn(ActivityUtilities, 'createUnitStreamsFromStreams').mockReturnValue([] as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataTypes').mockImplementation((types: any) => types as any);
    vi.spyOn(DynamicDataLoader, 'getUnitBasedDataTypesFromDataType').mockImplementation((type: any) => [type] as any);
    vi.spyOn(DynamicDataLoader, 'getNonUnitBasedDataTypes').mockReturnValue([DataDistance.type]);
    vi.spyOn(DynamicDataLoader, 'getDataClassFromDataType').mockImplementation((type: string) => {
      if (type === DataDistance.type) {
        return { displayType: 'Distance', type: 'Distance', unit: 'km' } as any;
      }

      if (type === DataPower.type) {
        return { displayType: 'Power', type: 'Power', unit: 'W' } as any;
      }

      return { displayType: 'Speed', type: 'Speed', unit: 'km/h' } as any;
    });

    const powerStream = {
      type: DataPower.type,
      getData: () => [100, 101, 102],
    } as any;

    const speedStream = {
      type: DataSpeed.type,
      getData: () => [10, 11, 12],
    } as any;

    const timeStream = {
      type: XAxisTypes.Time,
      getData: () => [0, 1, 2],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      type: 'Running',
      getID: () => 'a-order',
      getAllStreams: () => [powerStream, speedStream],
      getStream: (type: string) => (type === XAxisTypes.Time ? timeStream : null),
    } as any;

    const panels = buildEventChartPanels({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      showAllData: false,
      dataTypesToUse: [DataSpeed.type, DataPower.type],
      userUnitSettings: {} as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(panels.map((panel) => panel.dataType)).toEqual([
      DataSpeed.type,
      DataPower.type,
    ]);
  });

  it('maps lap markers in distance mode to nearest distance points', () => {
    const createLapData = (
      type: string,
      rawValue: number,
      displayValue: string,
      displayUnit = ''
    ) => ({
      getType: () => type,
      getValue: () => rawValue,
      getDisplayValue: () => displayValue,
      getDisplayUnit: () => displayUnit,
    });

    const createDurationData = (seconds: number, compactValue: string) => ({
      getType: () => DataDuration.type,
      getValue: () => seconds,
      getDisplayValue: (_showDays = false, _showSeconds = true, _showMilliseconds = false, useColonFormat = false) => (
        useColonFormat ? compactValue : compactValue
      ),
      getDisplayUnit: () => '',
    });

    const distanceStream = {
      getData: () => [0, 100, 250, 400],
    } as any;

    const timeStream = {
      getData: () => [0, 10, 20, 30],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'a1',
      getLaps: () => [
        {
          endDate: new Date('2024-01-01T00:00:12.000Z'),
          type: 'auto',
          getDuration: () => createDurationData(12, '00:12'),
          getDistance: () => createLapData(DataDistance.type, 1000, '1.00', 'km'),
          getStat: (type: string) => {
            switch (type) {
              case 'Average Pace':
                return createLapData(type, 300, '05:00', 'min/km');
              case 'Average Heart Rate':
                return createLapData(type, 150, '150', 'bpm');
              case 'Average Power':
                return createLapData(type, 250, '250', 'W');
              case 'Ascent':
                return createLapData(type, 10, '10', 'm');
              case 'Descent':
                return createLapData(type, 4, '4', 'm');
              case 'Average Cadence':
                return createLapData(type, 172, '172', 'spm');
              default:
                return undefined;
            }
          },
        },
        {
          endDate: new Date('2024-01-01T00:00:29.000Z'),
          type: 'auto',
          getDuration: () => createDurationData(17, '00:17'),
          getDistance: () => createLapData(DataDistance.type, 1300, '1.30', 'km'),
          getStat: () => undefined,
        },
        {
          endDate: new Date('2024-01-01T00:00:35.000Z'),
          type: 'auto',
          getDuration: () => createDurationData(6, '00:06'),
          getDistance: () => createLapData(DataDistance.type, 300, '0.30', 'km'),
          getStat: () => undefined,
        },
      ],
      getStream: (type: string) => {
        if (type === DataDistance.type) {
          return distanceStream;
        }
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
    } as any;

    const markers = buildEventLapMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      lapTypes: [] as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(markers).toHaveLength(2);
    expect(markers.map((marker) => marker.xValue)).toEqual([100, 400]);
    expect(markers[0]).toEqual(expect.objectContaining({
      lapNumber: 1,
      activityID: 'a1',
      activityName: 'Garmin',
      lapType: 'Autolap',
      tooltipTitle: 'Lap 1',
      tooltipDetails: [
        { label: 'Duration', value: '00:12' },
        { label: 'Distance', value: '1.00km' },
        { label: 'Avg Pace', value: '05:00min/km' },
        { label: 'Avg Heart Rate', value: '150bpm' },
        { label: 'Avg Power', value: '250W' },
        { label: 'Ascent', value: '10m' },
        { label: 'Descent', value: '4m' },
        { label: 'Avg Cadence', value: '172spm' },
      ],
    }));

    const milesMarkers = buildEventLapMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      lapTypes: [] as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
      userUnitSettings: { distanceUnits: DistanceUnits.Miles } as any,
    });

    expect(milesMarkers[0].tooltipDetails).toContainEqual({ label: 'Distance', value: '0.62 mi' });
  });

  it('normalizes lap type aliases so chart lap filtering keeps auto laps visible', () => {
    expect(normalizeEventLapType('auto')).toBe('Autolap');
    expect(normalizeEventLapType('Autolap')).toBe('Autolap');

    const distanceStream = {
      getData: () => [0, 100, 250, 400],
    } as any;

    const timeStream = {
      getData: () => [0, 10, 20, 30],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'a1',
      getLaps: () => [
        {
          endDate: new Date('2024-01-01T00:00:12.000Z'),
          type: 'auto',
          getDuration: () => ({
            getType: () => DataDuration.type,
            getValue: () => 12,
            getDisplayValue: () => '00:12',
            getDisplayUnit: () => '',
          }),
          getDistance: () => undefined,
          getStat: () => undefined,
        },
        {
          endDate: new Date('2024-01-01T00:00:29.000Z'),
          type: 'auto',
          getDuration: () => ({
            getType: () => DataDuration.type,
            getValue: () => 17,
            getDisplayValue: () => '00:17',
            getDisplayUnit: () => '',
          }),
          getDistance: () => undefined,
          getStat: () => undefined,
        },
      ],
      getStream: (type: string) => {
        if (type === DataDistance.type) {
          return distanceStream;
        }
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
    } as any;

    const markers = buildEventLapMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      lapTypes: ['Autolap'] as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(markers).toHaveLength(1);
    expect(markers[0].lapType).toBe('Autolap');
    expect(markers[0].activityName).toBe('Garmin');
  });

  it('filters session end laps from chart markers even when configured', () => {
    const timeStream = {
      getData: () => [0, 12],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'a1',
      getLaps: () => [
        {
          endDate: new Date('2024-01-01T00:00:12.000Z'),
          type: LapTypes.session_end,
          getDuration: () => ({
            getType: () => DataDuration.type,
            getValue: () => 12,
            getDisplayValue: () => '00:12',
            getDisplayUnit: () => '',
          }),
          getDistance: () => undefined,
          getStat: () => undefined,
        },
      ],
      getStream: (type: string) => {
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
    } as any;

    const markers = buildEventLapMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Time,
      lapTypes: [LapTypes.session_end] as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(markers).toEqual([]);
  });

  it('places chart lap markers using lap end index when lap dates collapse to activity start', () => {
    const distanceStream = {
      getData: () => [0, 100, 250, 400],
    } as any;

    const timeStream = {
      getData: () => [0, 10, 20, 30],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'a1',
      getLaps: () => [
        {
          endDate: new Date('2024-01-01T00:00:00.000Z'),
          type: LapTypes.Manual,
          getEndIndex: () => 2,
          getDuration: () => ({
            getType: () => DataDuration.type,
            getValue: () => 20,
            getDisplayValue: () => '00:20',
            getDisplayUnit: () => '',
          }),
          getDistance: () => undefined,
          getStat: () => undefined,
        },
        {
          endDate: new Date('2024-01-01T00:00:00.000Z'),
          type: LapTypes.Manual,
          getEndIndex: () => 3,
          getDuration: () => ({
            getType: () => DataDuration.type,
            getValue: () => 10,
            getDisplayValue: () => '00:10',
            getDisplayUnit: () => '',
          }),
          getDistance: () => undefined,
          getStat: () => undefined,
        },
      ],
      getStream: (type: string) => {
        if (type === DataDistance.type) {
          return distanceStream;
        }
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
    } as any;

    const markers = buildEventLapMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      lapTypes: [LapTypes.Manual] as any,
      eventColorService: {
        getActivityColor: () => '#ff0000'
      } as any,
    });

    expect(markers).toHaveLength(1);
    expect(markers[0].lapType).toBe(LapTypes.Manual);
    expect(markers[0].xValue).toBe(250);
  });

  it('uses swim units in lap tooltips without changing marker positions or canonical distance', () => {
    const distance = new DataDistance(91.44);

    const lap = {
      type: LapTypes.Manual,
      endDate: new Date('2024-01-01T00:00:25.000Z'),
      getDistance: () => distance,
      getStat: () => null,
    };

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      type: 'Swimming',
      creator: { name: 'Garmin' },
      getID: () => 'swim-laps',
      getAllStreams: () => [],
      getStream: () => null,
      getLaps: () => [lap, { ...lap, endDate: new Date('2024-01-01T00:00:50.000Z') }],
    } as any;

    const markers = buildEventLapMarkers({
      selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, lapTypes: [LapTypes.Manual],
      userUnitSettings: { swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] } as any,
      eventColorService: { getActivityColor: () => '#00aaff' } as any,
    });

    expect(markers).toHaveLength(1);
    expect(markers[0].xValue).toBe(25);
    expect(markers[0].tooltipDetails).toContainEqual({ label: 'Distance', value: '100 yd' });
    expect(distance.getValue()).toBe(91.44);
  });

  it('cleans corroborated length and lap tooltip distances without moving markers or changing pace', () => {
    const { activity, lap } = createNominalYardPoolFixture();
    activity.getLaps = () => [lap, { ...lap, type: LapTypes.session_end, getDistance: () => new DataDistance(0) }];

    const baseInput = { selectedActivities: [activity], allActivities: [activity], xAxisType: XAxisTypes.Duration,
      userUnitSettings: { swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard] } as any,
      eventColorService: { getActivityColor: () => '#00aaff' } as any };

    const getStat = activity.getStat;
    activity.getStat = () => undefined;
    const before = buildEventSwimLengthMarkers(baseInput);
    activity.getStat = getStat;
    const markers = buildEventSwimLengthMarkers(baseInput);
    expect(markers[0].tooltipDetails).toContainEqual({ label: 'Distance', value: '25 yd' });
    expect(markers.map(marker => marker.xValue)).toEqual(before.map(marker => marker.xValue));
    expect(markers[0].tooltipDetails.filter(detail => detail.label !== 'Distance'))
      .toEqual(before[0].tooltipDetails.filter(detail => detail.label !== 'Distance'));
    const laps = buildEventLapMarkers({ ...baseInput, lapTypes: [LapTypes.Manual] });
    expect(laps[0].tooltipDetails).toContainEqual({ label: 'Distance', value: '100 yd' });
    expect(laps[0].xValue).toBe(120);
    expect(lap.getDistance().getValue()).toBe(91.4);

    const metricMarkers = buildEventSwimLengthMarkers({ ...baseInput,
      userUnitSettings: { swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter] } as any });

    expect(metricMarkers[0].tooltipDetails).toContainEqual({ label: 'Distance', value: '22.9 m' });
  });

  it('builds swim length chart markers for active and idle lengths including the final row', () => {
    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'swim-1',
      getSwimLengths: () => [
        {
          index: 1,
          lapIndex: 0,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:00:25.000Z'),
          type: 'active',
          stroke: 'freestyle',
          strokes: 9,
          timerTime: 25,
          distance: 25,
          avgSpeed: 1,
          avgCadence: 22,
          avgHeartRate: 140,
          swolf: 34,
          calories: 4,
        },
        {
          index: 2,
          lapIndex: 0,
          startDate: new Date('2024-01-01T00:00:25.000Z'),
          endDate: new Date('2024-01-01T00:00:35.000Z'),
          type: 'idle',
          stroke: null,
          elapsedTime: 10,
        },
      ],
    } as any;

    const unselectedActivity = {
      ...activity,
      getID: () => 'swim-2',
      getSwimLengths: () => [
        {
          index: 1,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:00:25.000Z'),
          type: 'active',
        },
      ],
    } as any;

    const markers = buildEventSwimLengthMarkers({
      selectedActivities: [activity],
      allActivities: [activity, unselectedActivity],
      xAxisType: XAxisTypes.Duration,
      eventColorService: {
        getActivityColor: () => '#00aaff',
      } as any,
    });

    expect(markers).toHaveLength(2);
    expect(markers.map((marker) => marker.xValue)).toEqual([25, 35]);
    expect(markers[0]).toEqual(expect.objectContaining({
      markerType: 'swimLength',
      label: 'Length 1',
      swimLengthIndex: 1,
      swimLengthType: 'active',
      isIdle: false,
      activityID: 'swim-1',
      activityName: 'Garmin',
      color: '#00aaff',
      tooltipTitle: 'Length 1 (Active)',
    }));
    expect(markers[0].tooltipDetails).toEqual(expect.arrayContaining([
      { label: 'Lap', value: '0' },
      { label: 'Duration', value: '00:25' },
      { label: 'Distance', value: '25m' },
      { label: 'Type', value: 'Active' },
      { label: 'Stroke', value: 'Freestyle' },
      { label: 'Strokes', value: '9' },
      { label: 'Swim Pace', value: '01:40min/100m' },
      { label: 'Avg Stroke Rate', value: '22spm' },
      { label: 'Avg Heart Rate', value: '140bpm' },
      { label: 'SWOLF', value: '34' },
      { label: 'Energy', value: '4KCal' },
    ]));
    expect(markers[1]).toEqual(expect.objectContaining({
      label: 'Length 2',
      swimLengthType: 'idle',
      isIdle: true,
      tooltipTitle: 'Length 2 (Idle)',
    }));
  });

  it('does not substitute elapsed time for rejected swim timing in chart tooltips', () => {
    const activity = { getID: () => 'swim', type: 'Swimming', startDate: new Date(0), endDate: new Date(30000),
      creator: { name: 'Test' }, getSwimLengths: () => [{ index: 1, lapIndex: 1, startDate: 0, endDate: 30000,
        type: 'active', elapsedTime: 30, timerTime: null, distance: 25, avgSpeed: 1, strokes: 9,
        timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 } }] } as any;

    const markers = buildEventSwimLengthMarkers({ selectedActivities: [activity], allActivities: [activity],
      xAxisType: XAxisTypes.Duration, eventColorService: { getActivityColor: () => '#00aaff' } as any });

    expect(markers).toHaveLength(1);
    expect(markers[0].tooltipDetails).toEqual(expect.arrayContaining([{ label: 'Distance', value: '25m' }, { label: 'Strokes', value: '9' }]));
    expect(markers[0].tooltipDetails.some(detail => detail.label === 'Duration' || detail.label === 'Swim Pace')).toBe(false);
    expect(markers[0].tooltipDetails.find(detail => detail.label === 'Timing')?.value).toContain('Recorded timing exceeds');
  });

  it('places swim length markers on the nearest distance point for distance charts', () => {
    const timeStream = {
      getData: () => [0, 10, 20, 30, 40],
    } as any;

    const distanceStream = {
      getData: () => [0, 25, 50, 75, 100],
    } as any;

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'swim-1',
      getSwimLengths: () => [
        {
          index: 1,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:00:26.000Z'),
          type: 'active',
        },
        {
          index: 2,
          startDate: new Date('2024-01-01T00:00:26.000Z'),
          endDate: 'not-a-date',
          type: 'active',
        },
      ],
      getStream: (type: string) => {
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        if (type === DataDistance.type) {
          return distanceStream;
        }
        return null;
      },
    } as any;

    const markers = buildEventSwimLengthMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Distance,
      eventColorService: {
        getActivityColor: () => '#00aaff',
      } as any,
    });

    expect(markers).toHaveLength(1);
    expect(markers[0].xValue).toBe(75);
    expect(markers[0].timelineStartXValue).toBeUndefined();
  });

  it('formats swim length marker distances in meters regardless of distance unit preference', () => {
    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'swim-1',
      getSwimLengths: () => [
        {
          index: 1,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:30:00.000Z'),
          type: 'active',
          distance: 1500,
        },
      ],
    } as any;

    const markers = buildEventSwimLengthMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      eventColorService: {
        getActivityColor: () => '#00aaff',
      } as any,
      userUnitSettings: {
        distanceUnits: DistanceUnits.Miles,
      } as any,
    });

    const expectedDistance = new DataSwimDistance(1500);
    expect(markers[0].tooltipDetails.find((detail) => detail.label === 'Distance')?.value)
      .toBe(`${expectedDistance.getDisplayValue()} ${expectedDistance.getDisplayUnit()}`);
  });

  it('formats swim length distance and pace with preferred 100-yard units', () => {
    const speedGetValueSpy = vi.spyOn(DataSpeed.prototype, 'getValue');

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'swim-1',
      getSwimLengths: () => [
        {
          index: 1,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:00:25.000Z'),
          type: 'active',
          avgSpeed: 1,
          distance: 22.86,
        },
      ],
    } as any;

    const markers = buildEventSwimLengthMarkers({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
      eventColorService: {
        getActivityColor: () => '#00aaff',
      } as any,
      userUnitSettings: {
        swimPaceUnits: [SwimPaceUnits.MinutesPer100Yard],
      } as any,
    });

    const swimPace = markers[0].tooltipDetails.find((detail) => detail.label === 'Swim Pace')?.value;
    expect(markers[0].tooltipDetails.find((detail) => detail.label === 'Distance')?.value).toBe('25 yd');
    expect(swimPace).toContain('01:31');
    expect(swimPace).toContain('/100yd');
    expect(speedGetValueSpy).not.toHaveBeenCalledWith(DataSwimPace.type);
  });
});
