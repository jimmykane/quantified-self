import { describe, expect, it } from 'vitest';
import {
  DataAscent,
  DataDescent,
  DataDistance,
  DynamicDataLoader,
  DataDuration,
  DataHeartRateMax,
  DataJumpDistance,
  DataPaceAvg,
  DataPace,
  convertSpeedToPace,
  DataRRRMSSD,
  DataRRCoverage,
  DataRRHeartRateAvg,
  DataRRDFAAlpha1Median,
  DataSpeedAvg,
  DataSwimPace,
  convertSpeedToSwimPace,
  convertSwimPaceToSpeed,
  convertSwimPaceToSwimPacePer100Yard,
  DataTrainingStressScore,
  DataWeight,
  DaysOfTheWeek,
  DistanceUnits,
  PaceUnits,
  SpeedUnits,
  SwimPaceUnits,
  VerticalSpeedUnits,
  WeightUnits,
  ElevationUnits,
  DataAltitude,
} from '@sports-alliance/sports-lib';
import {
  formatUnitAwareDataValue,
  getDefaultUserUnitSettings,
  normalizeUserUnitSettings,
  resolveUnitAwareDisplayFromValue,
  resolveUnitAwareDisplayStat,
} from '@shared/unit-aware-display';

describe('unit-aware-display', () => {
  it.each([
    [PaceUnits.MinutesPerKilometer, 3.5, '04:46', '04:45', 'min/km'],
    [PaceUnits.MinutesPerMile, 3.5, '07:40', '07:39', 'min/m'],
    [PaceUnits.MinutesPerMile, 1000 / 271.4, '07:17', '07:16', 'min/m'],
    [PaceUnits.MinutesPerKilometer, 1000 / 59.6, '01:00', '00:59', 'min/km'],
  ] as const)('rounds configured running thresholds only after conversion to %s (%s m/s)', (unit, speed, rounded, ordinary, displayUnit) => {
    const settings = normalizeUserUnitSettings({ paceUnits: [unit] });
    const stat = new DataPace(convertSpeedToPace(speed));
    const before = stat.toJSON();
    expect(resolveUnitAwareDisplayStat(stat, settings)).toMatchObject({ value: ordinary, unit: displayUnit });
    expect(resolveUnitAwareDisplayStat(stat, settings, { roundPaceSeconds: true }))
      .toMatchObject({ value: rounded, unit: displayUnit });
    expect(stat.toJSON()).toEqual(before);
    expect(resolveUnitAwareDisplayStat(stat, settings)).toMatchObject({ value: ordinary });
    expect(resolveUnitAwareDisplayFromValue(DataPaceAvg.type, stat.getValue(), settings)).toMatchObject({ value: ordinary });
  });
  it('formats elevation in feet independently of distance and preserves canonical metres', () => {
    const feet = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Kilometers, elevationUnits: ElevationUnits.Feet });

    for (const Metric of [DataAltitude, DataAscent, DataDescent]) {
      const stat = new Metric(30.48);
      expect(resolveUnitAwareDisplayStat(stat, feet)).toMatchObject({ value: '100', unit: 'ft' });
      expect(stat.toJSON()).toEqual({ [Metric.type]: 30.48 });
      expect(resolveUnitAwareDisplayStat(stat, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles }))).toMatchObject({ unit: 'm' });
    }

    expect(normalizeUserUnitSettings({ elevationUnits: 'invalid' }).elevationUnits).toBe(ElevationUnits.Meters);
  });
  it('rounds configured CSS only after unit conversion without changing the canonical stat or ordinary pace display', () => {
    for (const unit of [SwimPaceUnits.MinutesPer100Meter, SwimPaceUnits.MinutesPer100Yard]) {
      const settings = normalizeUserUnitSettings({ swimPaceUnits: [unit] });
      const metersPace = unit === SwimPaceUnits.MinutesPer100Yard ? 114 / convertSwimPaceToSwimPacePer100Yard(1) : 114;
      const stat = new DataSwimPace(convertSpeedToSwimPace(convertSwimPaceToSpeed(metersPace)));
      const before = stat.getValue();
      const ordinary = resolveUnitAwareDisplayStat(stat, settings);
      expect(resolveUnitAwareDisplayStat(stat, settings, { roundSwimPaceSeconds: true })).toMatchObject({
        value: '01:54', unit: unit === SwimPaceUnits.MinutesPer100Yard ? 'min/100yd' : 'min/100m',
      });
      expect(stat.getValue()).toBe(before);
      expect(resolveUnitAwareDisplayStat(stat, settings)).toEqual(ordinary);
    }

    expect(resolveUnitAwareDisplayFromValue(DataSwimPace.type, 113.9)?.value).toBe('01:53');
    expect(resolveUnitAwareDisplayFromValue(DataSwimPace.type, 113.9, null,
      { roundSwimPaceSeconds: true })?.value).toBe('01:54');
    expect(resolveUnitAwareDisplayFromValue(DataPaceAvg.type, 113.9, null,
      { roundSwimPaceSeconds: true })?.value).toBe('01:53');
  });
  it('renders R-R summaries through canonical classes under default and imperial preferences', () => {
    const settings = [getDefaultUserUnitSettings(), normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles, speedUnits: [SpeedUnits.MilesPerHour], weightUnits: WeightUnits.Pounds,
    })];

    for (const DataClass of [DataRRRMSSD, DataRRCoverage, DataRRHeartRateAvg, DataRRDFAAlpha1Median]) {
      for (const value of [0, 42.125]) {
        const expected = new DataClass(value);

        for (const preference of settings) {
          expect(resolveUnitAwareDisplayFromValue(DataClass.type, value, preference)).toMatchObject({
            value: String(expected.getDisplayValue()), unit: expected.getDisplayUnit(),
          });
        }
      }
    }
  });

  it('formats sustainable-distance observations in the requested units without changing their canonical values', () => {
    let supported = false;

    try { supported = !!DynamicDataLoader.getDataClassFromDataType('Estimated Sustainable Distance'); } catch { /* Pending library release. */ }

    if (!supported) return;

    for (const type of ['Estimated Sustainable Distance', 'Minimum Estimated Sustainable Distance']) {
      expect(resolveUnitAwareDisplayFromValue(type, 10000, getDefaultUserUnitSettings())).toMatchObject({ value: '10.00', unit: 'Km' });
      expect(resolveUnitAwareDisplayFromValue(type, 10000, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })))
        .toMatchObject({ value: '6.22', unit: 'mi' });
      expect(resolveUnitAwareDisplayFromValue(type, 0, getDefaultUserUnitSettings())).toMatchObject({ value: '0.0', unit: 'm' });
    }
  });

  it('uses Sports Lib for optional one-decimal TSS display under metric and imperial settings', () => {
    for (const distanceUnits of [DistanceUnits.Kilometers, DistanceUnits.Miles]) {
      const settings = normalizeUserUnitSettings({ distanceUnits });
      expect(resolveUnitAwareDisplayFromValue(DataTrainingStressScore.type, 87.34, settings)?.value).toBe('87');
      expect(resolveUnitAwareDisplayFromValue(DataTrainingStressScore.type, 87.34, settings,
        { trainingStressScoreDecimals: 1 })).toMatchObject({ value: '87.3', unit: '' });
    }
  });
  it('should provide the current default user unit settings', () => {
    expect(getDefaultUserUnitSettings()).toEqual({
      speedUnits: [SpeedUnits.KilometersPerHour],
      gradeAdjustedSpeedUnits: ['Grade Adjusted Speed in kilometers per hour'],
      paceUnits: [PaceUnits.MinutesPerKilometer],
      gradeAdjustedPaceUnits: ['Grade Adjusted Pace'],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
      verticalSpeedUnits: [VerticalSpeedUnits.MetersPerSecond],
      distanceUnits: DistanceUnits.Kilometers,
      weightUnits: WeightUnits.Kilograms,
      elevationUnits: ElevationUnits.Meters,
      startOfTheWeek: DaysOfTheWeek.Monday,
    });
  });

  it('should normalize missing and malformed unit settings with defaults and derived grade-adjusted units', () => {
    expect(normalizeUserUnitSettings({
      speedUnits: ['not-a-real-unit'],
      paceUnits: [PaceUnits.MinutesPerMile],
      gradeAdjustedPaceUnits: ['bad-value'],
      swimPaceUnits: [],
      verticalSpeedUnits: ['still-bad'],
      startOfTheWeek: 999,
    })).toEqual({
      speedUnits: [SpeedUnits.KilometersPerHour],
      gradeAdjustedSpeedUnits: ['Grade Adjusted Speed in kilometers per hour'],
      paceUnits: [PaceUnits.MinutesPerMile],
      gradeAdjustedPaceUnits: ['Grade Adjusted Pace in minutes per mile'],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
      verticalSpeedUnits: [VerticalSpeedUnits.MetersPerSecond],
      distanceUnits: DistanceUnits.Kilometers,
      weightUnits: WeightUnits.Kilograms,
      elevationUnits: ElevationUnits.Meters,
      startOfTheWeek: DaysOfTheWeek.Monday,
    });
  });

  it('should normalize legacy distance unit names to concrete distance units', () => {
    expect(normalizeUserUnitSettings({ distanceUnits: 'Metric' }).distanceUnits)
      .toBe(DistanceUnits.Kilometers);
    expect(normalizeUserUnitSettings({ distanceUnits: 'Imperial' }).distanceUnits)
      .toBe(DistanceUnits.Miles);
  });

  it('normalizes weight independently of distance and uses Sports Lib for display', () => {
    const pounds = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Kilometers,
      weightUnits: WeightUnits.Pounds,
    });

    expect(pounds.weightUnits).toBe(WeightUnits.Pounds);
    expect(formatUnitAwareDataValue(DataWeight.type, 80, pounds)).toBe('176.4 lb');
    expect(normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
    }).weightUnits).toBe(WeightUnits.Kilograms);
    expect(normalizeUserUnitSettings({ weightUnits: 'stones' }).weightUnits).toBe(WeightUnits.Kilograms);
  });

  it('should format pace values using the preferred pace units', () => {
    const unitSettings = normalizeUserUnitSettings({
      paceUnits: [PaceUnits.MinutesPerMile],
      speedUnits: [SpeedUnits.MilesPerHour],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
      verticalSpeedUnits: [VerticalSpeedUnits.MetersPerSecond],
      startOfTheWeek: DaysOfTheWeek.Monday,
    });

    expect(resolveUnitAwareDisplayFromValue(DataPaceAvg.type, 300, unitSettings, {
      stripRepeatedUnit: true,
    })).toEqual({
      type: 'Average pace in minutes per mile',
      value: '08:02',
      unit: 'min/m',
      text: '08:02 min/m',
    });
  });

  it('should format speed values using the preferred speed units', () => {
    const unitSettings = normalizeUserUnitSettings({
      paceUnits: [PaceUnits.MinutesPerMile],
      speedUnits: [SpeedUnits.MilesPerHour],
      swimPaceUnits: [SwimPaceUnits.MinutesPer100Meter],
      verticalSpeedUnits: [VerticalSpeedUnits.MetersPerSecond],
      startOfTheWeek: DaysOfTheWeek.Monday,
    });

    expect(formatUnitAwareDataValue(DataSpeedAvg.type, 10, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('22.37 mph');
  });

  it('should format distance values using the preferred distance units', () => {
    const unitSettings = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
    });

    expect(formatUnitAwareDataValue(DataDistance.type, 10000, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('6.22 mi');
  });

  it('should format jump distance values in feet when distance preference is miles', () => {
    const unitSettings = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
    });

    expect(formatUnitAwareDataValue(DataJumpDistance.type, 2, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('6.6 ft');
  });

  it('should keep stable-unit metrics readable', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataHeartRateMax.type, 182, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('182 bpm');
  });

  it('should keep long durations in day-based display format', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataDuration.type, (24 * 60 * 60) + (2 * 60 * 60) + (15 * 60), unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('1d 02h 15m');
  });

  it('should use Sports Lib compact duration formatting when requested', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataDuration.type, (8 * 60 * 60) + (19 * 60), unitSettings, {
      compactDuration: true,
      stripRepeatedUnit: true,
    })).toBe('08h 19m');
  });

  it('preserves native fractional length timing independently of swim unit preferences', () => {
    for (const swimPaceUnits of [[SwimPaceUnits.MinutesPer100Meter], [SwimPaceUnits.MinutesPer100Yard]]) {
      const settings = normalizeUserUnitSettings({ swimPaceUnits });

      for (const seconds of [0, 24.4, 61.8, 3661.2, 90061.2]) {
        expect(formatUnitAwareDataValue(DataDuration.type, seconds, settings, {
          durationMilliseconds: true,
        })).toBe(new DataDuration(seconds).getDisplayValue(false, true, true));
      }
    }
  });

  it('should format ascent and descent values with dot grouping by default', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataAscent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('12.345 m');
    expect(formatUnitAwareDataValue(DataDescent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
    })).toBe('12.345 m');
  });

  it('should format ascent and descent values with locale-aware grouping when locale is provided', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataAscent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
      locale: 'en-US',
    })).toBe('12,345 m');
    expect(formatUnitAwareDataValue(DataDescent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
      locale: 'de-DE',
    })).toBe('12.345 m');
  });

  it('should support compact mode for ascent and descent when requested', () => {
    const unitSettings = getDefaultUserUnitSettings();

    expect(formatUnitAwareDataValue(DataAscent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
      compactAscentDescent: true,
    })).toBe('12.3k m');
    expect(formatUnitAwareDataValue(DataDescent.type, 12345, unitSettings, {
      stripRepeatedUnit: true,
      compactAscentDescent: true,
      locale: 'en-US',
    })).toBe('12.3K m');
  });
});
