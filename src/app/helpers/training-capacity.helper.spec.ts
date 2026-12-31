import { describe, expect, it } from 'vitest';
import type { DashboardTrainingCapacityContext } from './dashboard-derived-metrics.helper';
import { buildRecentTrainingFtpSuggestions, buildTrainingCapacityViewModels } from './training-capacity.helper';
import { WeightUnits } from '@sports-alliance/sports-lib/metrics';

function buildContext(options: { ftp?: number; vo2Max?: number; referenceVo2Max?: number } = {}): DashboardTrainingCapacityContext {
  const importedMetric = (
    kind: 'ftp-setting' | 'vo2-max',
    value: number,
  ) => ({
    kind,
    value,
    sourceKey: 'garmin-connect',
    provenance: 'imported-activity-stat' as const,
    firstSeenAtMs: Date.UTC(2026, 0, 1),
    lastSeenAtMs: Date.UTC(2026, 6, 12),
    observationCount: 12,
    previousValue: null,
    previousAtMs: null,
    previousSourceKey: null,
    changePct: null,
  });

  return {
    asOfDayMs: Date.UTC(2026, 6, 13),
    disciplines: [{
      discipline: 'running',
      ftpSetting: null,
      importedVo2Max: null,
      referenceVo2Max: null,
    }, {
      discipline: 'cycling',
      ftpSetting: options.ftp === undefined ? null : importedMetric('ftp-setting', options.ftp),
      importedVo2Max: options.vo2Max === undefined ? null : importedMetric('vo2-max', options.vo2Max),
      referenceVo2Max: options.referenceVo2Max === undefined ? null : {
        kind: 'vo2-max',
        value: options.referenceVo2Max,
        context: 'cycling',
        method: 'lab-test',
        observedAtMs: Date.UTC(2026, 6, 11),
        provenance: 'manual-health-measurement',
        comparison: options.vo2Max === undefined ? null : {
          value: options.vo2Max,
          observedAtMs: Date.UTC(2026, 6, 12),
          delta: options.referenceVo2Max - options.vo2Max,
          gapDays: 1,
        },
      },
    }],
  };
}

describe('training-capacity.helper', () => {
  it('suggests the latest imported FTP separately for each discipline without averaging or mutating the snapshot', () => {
    const context = buildContext({ ftp: 222.5 });
    context.disciplines[0].ftpSetting = { ...context.disciplines[1].ftpSetting!, value: 190 };
    const before = JSON.stringify(context);
    const suggestions = buildRecentTrainingFtpSuggestions(context, context.asOfDayMs);
    expect(suggestions.cycling).toMatchObject({ value: 222.5, displayText: '223 watt' });
    expect(suggestions.cycling?.detailText).toContain('Garmin Connect');
    expect(suggestions.cycling?.detailText).toContain('last seen');
    expect(suggestions.running?.value).toBe(190);
    expect(JSON.stringify(context)).toBe(before);
    expect(buildRecentTrainingFtpSuggestions(context, context.asOfDayMs,
      { weightUnits: [WeightUnits.Pounds] })).toEqual(suggestions);
  });
  it.each([
    [0, true], [90 * 86400000, true], [90 * 86400000 + 1, false], [-1, false],
  ] as const)('only suggests observations within the previous 90 days (age %s)', (age, included) => {
    const context = buildContext({ ftp: 222 });
    context.disciplines[1].ftpSetting!.lastSeenAtMs = context.asOfDayMs - age;
    expect(!!buildRecentTrainingFtpSuggestions(context, context.asOfDayMs).cycling).toBe(included);
  });
  it('omits absent settings and snapshots from another UTC day', () => {
    const context = buildContext({ ftp: 222 });
    expect(buildRecentTrainingFtpSuggestions(null, context.asOfDayMs)).toEqual({});
    expect(buildRecentTrainingFtpSuggestions(buildContext(), context.asOfDayMs)).toEqual({});
    expect(buildRecentTrainingFtpSuggestions(context, context.asOfDayMs - 1)).toEqual({});
    expect(buildRecentTrainingFtpSuggestions(context, context.asOfDayMs + 86400000)).toEqual({});
  });
  it('labels imported FTP and VO2 max with their source provenance', () => {
    const cycling = buildTrainingCapacityViewModels(buildContext({ ftp: 222, vo2Max: 55.9 }))[1];

    expect(cycling.ftpSetting).toMatchObject({ label: 'FTP setting', valueText: '222 W' });
    expect(cycling.ftpSetting?.detailText).toContain('Imported from Garmin Connect');
    expect(cycling.importedVo2Max).toMatchObject({
      label: 'Imported VO₂ max',
      valueText: '55.90 ml/kg/min',
    });
    expect(cycling.evidenceText).toContain('not fitted or compared');
    expect(cycling).not.toHaveProperty('modeledCriticalPower');
  });

  it('keeps an imported FTP visible without presenting it as a QS estimate', () => {
    const cycling = buildTrainingCapacityViewModels(buildContext({ ftp: 222 }))[1];

    expect(cycling.ftpSetting?.valueText).toBe('222 W');
    expect(cycling.evidenceText).toContain('not a new Quantified Self estimate');
  });

  it('does not compare an imported VO2 max with a power threshold', () => {
    const cycling = buildTrainingCapacityViewModels(buildContext({ vo2Max: 55.9 }))[1];

    expect(cycling.evidenceText).toContain('not interchangeable with a power threshold');
  });

  it('uses neutral provenance copy when an activity has no source metadata', () => {
    const context = buildContext({ ftp: 222 });
    context.disciplines[1].ftpSetting = {
      ...context.disciplines[1].ftpSetting!,
      sourceKey: null,
    };

    const cycling = buildTrainingCapacityViewModels(context)[1];

    expect(cycling.ftpSetting?.detailText).toContain('Imported with workout data');
    expect(cycling.ftpSetting?.detailText).not.toContain('activity source');
  });

  it('keeps both imported markers unavailable instead of manufacturing zero values', () => {
    const cycling = buildTrainingCapacityViewModels(buildContext())[1];

    expect(cycling.ftpSetting).toBeNull();
    expect(cycling.importedVo2Max).toBeNull();
    expect(cycling.referenceVo2Max).toBeNull();
    expect(cycling.evidenceText).toContain('No imported FTP or VO₂ max');
  });

  it('keeps a manual lab reference separate from imported workout VO2 max', () => {
    const cycling = buildTrainingCapacityViewModels(buildContext({
      vo2Max: 55.9,
      referenceVo2Max: 57.2,
    }))[1];

    expect(cycling.importedVo2Max?.valueText).toContain('55.9');
    expect(cycling.referenceVo2Max).toMatchObject({
      label: 'Lab test VO₂ max',
      valueText: expect.stringContaining('57.2'),
    });
    expect(cycling.referenceVo2Max?.detailText).toContain('nearest imported workout');
    expect(cycling.evidenceText).toContain('separate evidence');
  });
});
