import {
  DataActivityTypes,
  DataActiveEnergy,
  DataAirTimeRemaining,
  DataContactTimeToFlightTimeRatio,
  DataContactTimeToFlightTimeRatioAvg,
  DataContactTimeToFlightTimeRatioMax,
  DataContactTimeToFlightTimeRatioMin,
  DataDepthAvg,
  DataDepthAvgFeet,
  DataDistance,
  ElevationUnits,
  DataDiveAscentRateAvg,
  DataDiveAscentRateAvgFeetPerSecond,
  DataGroundContactTimePercentage,
  DataGroundContactTimePercentageAvg,
  DataGroundContactTimePercentageMax,
  DataGroundContactTimePercentageMin,
  DataLatitudeDegrees,
  DataMetabolicCalories,
  DataPressureSACAvg,
  DataRestingCalories,
  DataRunningFlightTime,
  DataRunningFlightTimeAvg,
  DataRunningFlightTimeMax,
  DataRunningFlightTimeMin,
  DataSleepDuration,
  DataStrokeRate,
  DataStore,
  DynamicDataLoader,
  UnitSystem,
} from '@sports-alliance/sports-lib';
import { describe, expect, it } from 'vitest';
import { normalizeUserUnitSettings } from '../../../shared/unit-aware-display';
import {
  buildSportsLibNumericMetricCatalog,
  getSportsLibNumericMetricCatalog,
  MCP_NON_ACTIVITY_SPORTS_LIB_TYPES,
  projectSportsLibNumericMetricValue,
  resolveAvailableSportsLibMetrics,
  resolveSportsLibNumericMetric,
} from './metric-catalog';

describe('MCP Sports Lib metric catalog', () => {
  it('retains canonical metre catalog and persisted values under a feet display preference', () => {
    for (const Metric of [DataStore.DataAltitude, DataStore.DataAscent, DataStore.DataDescent]) {
      const display = DynamicDataLoader.getUnitBasedDataFromDataInstance(new Metric(30.48), normalizeUserUnitSettings({ elevationUnits: ElevationUnits.Feet }))[0];
      expect(display.getDisplayUnit()).toBe('ft');
      expect(resolveSportsLibNumericMetric(Metric.type)).toMatchObject({ type: Metric.type, unit: 'm', unitSystem: 'metric' });
      const json = JSON.parse(JSON.stringify(display));
      expect(json).toEqual({ [Metric.type]: 30.48 });
      expect(projectSportsLibNumericMetricValue(Metric.type, json[Metric.type])).toBe(30.48);
      expect(resolveAvailableSportsLibMetrics([json]).map(item => item.type)).toContain(Metric.type);
    }
  });
  it.each([
    [DataStore.DataDistanceMiles.type, 'mi'],
    [DataStore.DataGNSSDistanceMiles.type, 'mi'],
    [DataStore.DataSpeedAvgFeetPerMinute.type, 'ft/min'],
    [DataStore.DataGradeAdjustedSpeedAvgFeetPerMinute.type, 'ft/min'],
    [DataStore.DataPaceAvgMinutesPerMile.type, 'min/m'],
    [DataStore.DataEffortPaceMaxMinutesPerMile.type, 'min/m'],
    [DataStore.DataSwimPaceAvgMinutesPer100Yard.type, 'min/100yd'],
    [DataStore.DataVerticalSpeedMinFeetPerHour.type, 'ft/h'],
  ])('exposes corrected imperial metadata for %s only when its canonical value is persisted', (type, unit) => {
    const descriptor = resolveSportsLibNumericMetric(type);
    expect(descriptor).toMatchObject({ type, unit, unitSystem: 'imperial' });
    expect(resolveAvailableSportsLibMetrics([{}])).not.toContainEqual(descriptor);

    for (const value of [0, 5]) {
      const stat = DynamicDataLoader.getDataInstanceFromDataType(type, value);
      const json = JSON.parse(JSON.stringify(stat.toJSON()));
      expect(json).toEqual({ [type]: value });
      expect(projectSportsLibNumericMetricValue(type, json[type])).toBe(value);
      expect(resolveAvailableSportsLibMetrics([json])).toContainEqual(descriptor);
    }
  });

  it('discovers all released R-R summaries only when persisted, preserving native units and valid zero', () => {
    const expected = {
      'R-R Interval Count': 'count', 'R-R Invalid Interval Count': 'count', 'R-R Artifact Count': 'count',
      'R-R Artifact Percentage': '%', 'R-R Suspected Ectopic Pair Count': 'count',
      'R-R Suspected Ectopic Pair Rate': 'pairs/h', 'R-R Coverage': '%', 'R-R Gap Count': 'count',
      'R-R Longest Gap': 's', 'R-R Mean Interval': 'ms', 'R-R Average Heart Rate': 'bpm',
      'R-R Minimum Heart Rate': 'bpm', 'R-R Maximum Heart Rate': 'bpm', 'R-R RMSSD': 'ms',
      'R-R SDNN': 'ms', 'R-R pNN50': '%', 'R-R DFA Alpha1 Median': '',
      'R-R DFA Alpha1 Minimum': '', 'R-R DFA Alpha1 Maximum': '', 'R-R DFA Window Count': 'count',
    };

    const catalog = buildSportsLibNumericMetricCatalog().filter(metric => metric.type.startsWith('R-R '));
    expect(Object.fromEntries(catalog.map(metric => [metric.type, metric.unit]))).toEqual(expected);
    expect(resolveAvailableSportsLibMetrics([{}]).filter(metric => metric.type.startsWith('R-R '))).toEqual([]);

    for (const metric of catalog) {
      expect(resolveAvailableSportsLibMetrics([{ [metric.type]: 0 }])).toContainEqual(metric);
      expect(projectSportsLibNumericMetricValue(metric.type, 0)).toBe(0);

      for (const invalid of [null, NaN, Infinity, '', '42']) {
        expect(projectSportsLibNumericMetricValue(metric.type, invalid)).toBeNull();
      }
    }

    expect(projectSportsLibNumericMetricValue('IBI', [800, 900])).toBeNull();
    expect(resolveSportsLibNumericMetric('sampleTimes')).toBeNull();
  });

  it('resolves qualified EnergySense terminology without creating duplicate or ambiguous metrics', () => {
    expect(resolveSportsLibNumericMetric('Suunto EnergySense Endurance')?.type).toBe('Stamina');
    expect(resolveSportsLibNumericMetric('Minimum EnergySense Endurance')?.type).toBe('Minimum Stamina');
    expect(resolveSportsLibNumericMetric('EnergySense')).toBeNull();
    expect(resolveSportsLibNumericMetric('EnergySense distance to target')).toBeNull();
    const distance = resolveSportsLibNumericMetric('Estimated Sustainable Distance');
    expect(resolveSportsLibNumericMetric('EnergySense Sustainable Distance')).toEqual(distance);
    expect(resolveSportsLibNumericMetric('EnergySense Sustainable Distance', new Map())).toBeNull();

    if (distance) {
      expect(distance).toMatchObject({ type: 'Estimated Sustainable Distance', unit: 'm' });
      expect(resolveAvailableSportsLibMetrics([{}])).not.toContainEqual(distance);
      expect(resolveAvailableSportsLibMetrics([{ 'Estimated Sustainable Distance': 0 }])).toContainEqual(distance);
      expect(projectSportsLibNumericMetricValue(distance.type, 0)).toBe(0);

      for (const invalid of [null, '', '0', -1, Infinity, NaN]) {
        expect(projectSportsLibNumericMetricValue(distance.type, invalid)).toBeNull();
      }

      expect(getSportsLibNumericMetricCatalog().filter(metric => metric.type === distance.type)).toHaveLength(1);
    }
  });

  it('enumerates canonical numeric data classes with their native metadata', () => {
    const distance = resolveSportsLibNumericMetric(DataDistance.type);

    expect(distance).toEqual(expect.objectContaining({
      type: DataDistance.type,
      displayType: expect.any(String),
      unit: 'm',
      unitSystem: 'metric',
    }));
    expect(getSportsLibNumericMetricCatalog().length).toBeGreaterThan(300);
    expect(resolveSportsLibNumericMetric(DataStrokeRate.type)).toEqual({
      type: DataStrokeRate.type,
      displayType: DataStrokeRate.type,
      unit: 'spm',
      unitSystem: 'metric',
    });
    expect(resolveSportsLibNumericMetric(DataDepthAvg.type)).toEqual({
      type: DataDepthAvg.type,
      displayType: 'Average Depth',
      unit: 'm',
      unitSystem: 'metric',
    });
    expect(resolveSportsLibNumericMetric(DataPressureSACAvg.type)).toEqual({
      type: DataPressureSACAvg.type,
      displayType: 'Average Pressure SAC',
      unit: 'bar/min',
      unitSystem: 'metric',
    });
    expect(resolveSportsLibNumericMetric(DataMetabolicCalories.type)).toEqual({
      type: DataMetabolicCalories.type,
      displayType: DataMetabolicCalories.type,
      unit: 'kcal',
      unitSystem: 'metric',
    });
    expect(resolveSportsLibNumericMetric(DataRestingCalories.type)?.type).toBe(
      DataRestingCalories.type,
    );
    expect(resolveSportsLibNumericMetric(DataRestingCalories.type)?.type).not.toBe(
      DataMetabolicCalories.type,
    );

    const runningDynamicsFamilies = [
      DataGroundContactTimePercentage,
      DataGroundContactTimePercentageAvg,
      DataGroundContactTimePercentageMin,
      DataGroundContactTimePercentageMax,
      DataRunningFlightTime,
      DataRunningFlightTimeAvg,
      DataRunningFlightTimeMin,
      DataRunningFlightTimeMax,
      DataContactTimeToFlightTimeRatio,
      DataContactTimeToFlightTimeRatioAvg,
      DataContactTimeToFlightTimeRatioMin,
      DataContactTimeToFlightTimeRatioMax,
    ];

    for (const DataClass of runningDynamicsFamilies) {
      expect(resolveSportsLibNumericMetric(DataClass.type)).toEqual({
        type: DataClass.type,
        displayType: DataClass.type,
        unit: DataClass.unit,
        unitSystem: 'metric',
      });
    }
  });

  it('canonicalizes Sports Lib aliases through DynamicDataLoader', () => {
    const alias = Object.keys(DynamicDataLoader.dataTypeMinDataType)
      .find(type => DynamicDataLoader.dataTypeMinDataType[type] !== type);

    expect(alias).toBeTruthy();

    const canonicalClass = DynamicDataLoader.getDataClassFromDataType(alias!);
    const resolved = resolveSportsLibNumericMetric(alias!);

    expect(resolved?.type).toBe(canonicalClass.type);
  });

  it('rejects non-numeric and precise-position data classes', () => {
    expect(resolveSportsLibNumericMetric(DataActivityTypes.type)).toBeNull();
    expect(resolveSportsLibNumericMetric(DataLatitudeDegrees.type)).toBeNull();
    expect(resolveSportsLibNumericMetric('unknown metric')).toBeNull();
  });

  it('keeps 20.3 Health and sleep storage classes out of generic activity metrics', () => {
    expect(MCP_NON_ACTIVITY_SPORTS_LIB_TYPES).toHaveLength(45);
    expect(new Set(MCP_NON_ACTIVITY_SPORTS_LIB_TYPES).size).toBe(45);

    for (const type of MCP_NON_ACTIVITY_SPORTS_LIB_TYPES) {
      expect(resolveSportsLibNumericMetric(type)).toBeNull();
    }

    expect(buildSportsLibNumericMetricCatalog({ DataActiveEnergy, DataSleepDuration })).toEqual([]);
  });

  it('projects only finite values accepted by the canonical Sports Lib class', () => {
    expect(projectSportsLibNumericMetricValue(DataDistance.type, 12_345)).toBe(12_345);
    expect(projectSportsLibNumericMetricValue(DataDistance.type, '12,345')).toBeNull();
    expect(projectSportsLibNumericMetricValue(DataDistance.type, Number.NaN)).toBeNull();
    expect(projectSportsLibNumericMetricValue(DataLatitudeDegrees.type, 39.665)).toBeNull();
    expect(projectSportsLibNumericMetricValue(
      DataAirTimeRemaining.type,
      4_294_961_197,
    )).toBe(4_294_961_197);
    expect(projectSportsLibNumericMetricValue(
      DataGroundContactTimePercentage.type,
      49.5,
    )).toBe(49.5);
    expect(projectSportsLibNumericMetricValue(
      DataGroundContactTimePercentage.type,
      101,
    )).toBeNull();
    expect(projectSportsLibNumericMetricValue(DataRunningFlightTime.type, 118)).toBe(118);
    expect(projectSportsLibNumericMetricValue(
      DataContactTimeToFlightTimeRatio.type,
      175,
    )).toBe(175);
    expect(projectSportsLibNumericMetricValue('unknown metric', 42)).toBeNull();
  });

  it('keeps unit-derived dive display variants out of canonical persisted availability', () => {
    const available = resolveAvailableSportsLibMetrics([
      {
        [DataDepthAvg.type]: 3.86,
        [DataDiveAscentRateAvg.type]: 0.044,
      },
    ]);

    const availableTypes = available.map(metric => metric.type);

    expect(availableTypes).toEqual(
      expect.arrayContaining([
        DataDepthAvg.type,
        DataDiveAscentRateAvg.type,
      ]),
    );
    expect(availableTypes).not.toContain(DataDepthAvgFeet.type);
    expect(availableTypes).not.toContain(DataDiveAscentRateAvgFeetPerSecond.type);
  });

  it('discovers a newly persisted numeric class without a manual MCP registry entry', () => {
    class DataFutureNumericMetric {
      static type = 'Future Numeric Metric';
      static displayType = 'Future metric';
      static unit = 'widgets';
      static unitSystem = UnitSystem.Metric;

      constructor(private readonly value: unknown) {}

      getValue(): unknown {
        return this.value;
      }

      getDisplayType(): string {
        return DataFutureNumericMetric.displayType;
      }

      getUnit(): string {
        return DataFutureNumericMetric.unit;
      }

      getUnitSystem(): UnitSystem {
        return DataFutureNumericMetric.unitSystem;
      }

      isValueTypeValid(value: unknown): boolean {
        return typeof value === 'number' && Number.isFinite(value);
      }
    }

    const catalog = buildSportsLibNumericMetricCatalog({
      DataFutureNumericMetric,
    });

    expect(catalog).toEqual([{
      type: 'Future Numeric Metric',
      displayType: 'Future metric',
      unit: 'widgets',
      unitSystem: 'metric',
    }]);
    expect(resolveAvailableSportsLibMetrics([
      { 'Future Numeric Metric': 42 },
    ], catalog)).toEqual(catalog);
  });
});
