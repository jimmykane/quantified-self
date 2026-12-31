import { describe, expect, it } from 'vitest';
import { DistanceUnits, WeightUnits } from '@sports-alliance/sports-lib';
import {
  HEALTH_METRIC_IDS,
  HEALTH_PROVIDERS,
  HEALTH_RECORDING_METHODS,
  HEALTH_VALUE_ORIGINS,
  HEALTH_VALUE_TYPES,
} from '@shared/health';
import { AppDataColors } from '../services/color/app.data.colors';
import { AppColors } from '../services/color/app.colors';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { buildDashboardEChartsStyleTokens } from './dashboard-echarts-style.helper';
import { buildHealthChartModels, buildHealthMetricEChartsOption, buildHealthHrvReadingSummary } from './health-metric-chart.helper';
import { HealthWorkspaceSeries, formatHealthValue } from './health-workspace.helper';
import { getDateTimeFormatter } from './date-time-format.helper';
import { noteComparisonWindow, comparisonDateCarrier } from './timeline-note-comparison.helper';

const DAY_MS = 24 * 60 * 60 * 1000;

interface HealthMetricColorOption {
  series: Array<{
    lineStyle: { color: string; width: number };
    itemStyle: { color: string };
  }>;
}

interface StressStateColorOption {
  yAxis: { axisLabel: { color: (value: string) => string } };
  series: Array<{
    type: string;
    dimensions: string[];
    encode: { x: number[]; y: number; tooltip: number[] };
    data: Array<{
      value: [number, number, number, string];
      itemStyle: { color: string };
    }>;
    renderItem: (
      params: { coordSys: { x: number; y: number; width: number; height: number } },
      api: {
        value: (dimension: number) => unknown;
        coord: (value: [number, number]) => [number, number];
        size: (value: [number, number]) => [number, number];
        visual: (visualType: 'color' | 'opacity') => unknown;
      },
    ) => Record<string, unknown> | null;
  }>;
  tooltip: {
    formatter: (params: { value?: unknown }) => string;
  };
}

interface RecoveryBalanceColorOption {
  series: Array<{
    type: string;
    itemStyle: { color: (params: { value?: unknown }) => string };
  }>;
  tooltip: {
    formatter: (params: { value?: unknown }) => string;
  };
}

function series(overrides: Partial<HealthWorkspaceSeries> = {}): HealthWorkspaceSeries {
  return {
    id: 'series-1',
    metricId: HEALTH_METRIC_IDS.RestingHeartRate,
    provider: HEALTH_PROVIDERS.GarminAPI,
    providerLabel: 'Garmin',
    sourceLabel: 'Garmin',
    accountLabel: null,
    semanticLabel: 'Average · Daily resting · Provider summary · Provider calculated',
    aggregation: 'average',
    semanticVariant: 'daily_resting',
    origin: HEALTH_VALUE_ORIGINS.ProviderSummary,
    recordingMethod: HEALTH_RECORDING_METHODS.ProviderCalculated,
    unit: 'bpm',
    normalizationStatus: 'canonical',
    nativeOnly: false,
    valueType: HEALTH_VALUE_TYPES.Number,
    chartKind: 'line',
    points: [
      { timestampMs: 0, calendarDate: '1970-01-01', value: 50, qualityCode: null },
      { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 52, qualityCode: null },
      { timestampMs: DAY_MS * 8, calendarDate: '1970-01-09', value: 49, qualityCode: null },
    ],
    deviceLabel: 'Garmin Test',
    coverageText: '3/14 days',
    freshnessText: 'Fresh',
    hasConflict: false,
    ...overrides,
  };
}

describe('Health metric chart helpers', () => {
  it('opts into daily before/after phases with explicit null gaps, without changing ordinary charts', () => {
    const window = noteComparisonWindow({ startDate: '2026-09-30', timeZone: 'Europe/Helsinki' }, 7, Date.parse('2026-10-15T10:00:00Z'));

    const points = ['2026-09-23', '2026-09-24', '2026-09-26', '2026-10-01', '2026-10-03'].map(calendarDate => ({
      calendarDate, timestampMs: comparisonDateCarrier(calendarDate), timezoneOffsetSeconds: 0, value: 55, qualityCode: null,
    }));

    const model = buildHealthChartModels([series({ points })], comparisonDateCarrier(window.before.startDate), comparisonDateCarrier(window.after.endDate))[0];
    const style = buildDashboardEChartsStyleTokens(false, 800);
    const ordinary = buildHealthMetricEChartsOption(model, points[0].timestampMs, comparisonDateCarrier(window.after.endDate), style, false);
    const option = buildHealthMetricEChartsOption(model, points[0].timestampMs, comparisonDateCarrier(window.after.endDate), style, false, null, false, null, window);
    const phases = option.series as Array<{ name: string; data: Array<[number, number | null]>; connectNulls: boolean }>;
    expect(phases.map(phase => phase.name)).toEqual(['Before', 'After']);
    expect(phases.every(phase => phase.connectNulls === false)).toBe(true);
    expect(phases[0].data.find(([time]) => time === comparisonDateCarrier('2026-09-25'))?.[1]).toBeNull();
    expect(phases.every(phase => phase.data.find(([time]) => time === comparisonDateCarrier(window.anchor))?.[1] === null)).toBe(true);
    expect((ordinary.series as unknown[])).toHaveLength(1);
    expect(model.displayedPoints).toHaveLength(5);
  });
  it('compares exactly two same-series readings using recorded dates and the selected weight units without inferring a trend', () => {
    const points = [
      { timestampMs: 0, calendarDate: '1970-01-01', value: 72, qualityCode: null },
      { timestampMs: 30 * DAY_MS, calendarDate: '1970-01-31', value: 71, qualityCode: null },
    ];

    for (const unitSettings of [null, normalizeUserUnitSettings({ weightUnits: WeightUnits.Pounds })]) {
      const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.BodyWeight, unit: 'kilogram', points: [...points].reverse() })], 0, 31 * DAY_MS, unitSettings)[0];

      const dates = points.map(point => getDateTimeFormatter(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        .format(Date.parse(`${point.calendarDate}T12:00:00Z`)));

      expect(model.twoReadingComparisonText).toBe(`Recorded change: −${formatHealthValue(HEALTH_METRIC_IDS.BodyWeight, 1, 'kilogram', false, unitSettings)} · ${dates[0]} → ${dates[1]}`);
      expect(model.latestText).toBe(unitSettings ? '156.5 lb' : '71.0 kg');
      expect(model.plotKind).toBe('point'); expect(model.evidenceText).toContain('No trend inferred');
      expect(model.ariaLabel).toContain(model.twoReadingComparisonText!);
    }
  });

  it.each([0, 2])('shows the recorded two-reading difference of %s without a trend claim', change => {
    const model = buildHealthChartModels([series({ points: [0, 1].map(index => ({ timestampMs: index * DAY_MS,
      calendarDate: `1970-01-0${index + 1}`, value: 50 + index * change, qualityCode: null })) })], 0, 2 * DAY_MS)[0];

    expect(model.twoReadingComparisonText).toContain(`Recorded change: ${change > 0 ? '+' : ''}${formatHealthValue(HEALTH_METRIC_IDS.RestingHeartRate, change, 'bpm', false)}`);
  });

  it('can withhold the independent two-reading announcement for a coverage-gated comparison', () => {
    const candidate = series({ points: series().points.slice(0, 2) });
    const model = buildHealthChartModels([candidate], 0, 2 * DAY_MS, null, { includeTwoReadingComparison: false })[0];
    expect(model.twoReadingComparisonText).toBeNull();
    expect(model.ariaLabel).not.toContain('Recorded change:');
    expect(model.ariaLabel).toContain('Latest');
    expect(model.displayedPoints).toEqual(candidate.points);
    expect(buildHealthChartModels([candidate], 0, 2 * DAY_MS)[0].ariaLabel).toContain('Recorded change:');
  });

  it('does not compare native scales, categories, totals, invalid dates, repeated timestamps or more than two records', () => {
    const base = series({ points: series().points.slice(0, 2) });

    for (const candidate of [series(), { ...base, nativeOnly: true }, { ...base, chartKind: 'bar' as const },
      { ...base, chartKind: 'step' as const }, { ...base, points: [base.points[0]] },
      { ...base, points: [base.points[0], { ...base.points[1], calendarDate: '1970-02-30' }] },
      { ...base, points: [base.points[0], { ...base.points[1], timestampMs: 0 }] }]) {
      expect(buildHealthChartModels([candidate], 0, 10 * DAY_MS)[0].twoReadingComparisonText).toBeNull();
    }

    const separate = buildHealthChartModels([{ ...base, points: [base.points[0]] }, { ...base, id: 'another-source', points: [base.points[1]] }], 0, 2 * DAY_MS);
    expect(separate.every(model => model.twoReadingComparisonText === null)).toBe(true);
  });

  it('includes recorded local times when both observations share a calendar date', () => {
    const model = buildHealthChartModels([series({ points: [0, 3_600_000].map(timestampMs => ({
      timestampMs, calendarDate: '1970-01-01', value: 50, qualityCode: null, timezoneOffsetSeconds: 7200,
    })) })], 0, DAY_MS)[0];

    expect(model.twoReadingComparisonText).toContain('02:00'); expect(model.twoReadingComparisonText).toContain('03:00');
    expect(model.twoReadingComparisonText).toContain('UTC+2');
  });
  it.each([false, true])('keeps Health strokes light at rest and on hover (compact: %s)', compact => {
    const model = buildHealthChartModels([series()], 0, DAY_MS * 13)[0];

    for (const darkTheme of [false, true]) {
      for (const width of [320, 1000]) {
        const option = buildHealthMetricEChartsOption(model, 0, DAY_MS * 13,
          buildDashboardEChartsStyleTokens(darkTheme, width), width < 600, null, compact) as {
          series: Array<{ lineStyle: { width: number }; emphasis: { lineStyle: { width: number } } }>;
        };

        expect(option.series[0].lineStyle.width).toBe(1);
        expect(option.series[0].emphasis.lineStyle.width).toBe(1);
      }
    }
  });

  it.each([1, 14, 30, 90, 365])('keeps %i-day date axes collision-safe without changing readings or the selected window', days => {
    const start = Date.UTC(2026, 5, 11);
    const end = start + days * DAY_MS - 1;

    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.HeartRate,
      points: [{ timestampMs: end, calendarDate: new Date(end).toISOString().slice(0, 10), value: 80, qualityCode: null }],
    })], start, end)[0];

    for (const width of [280, 360, 640, 1000]) {
      const option = buildHealthMetricEChartsOption(model, start, end,
        buildDashboardEChartsStyleTokens(false, width), width < 600) as {
        xAxis: { type: string; min: number; max: number; splitNumber: number; axisLabel: { hideOverlap: boolean } };
        series: Array<{ data: unknown }>;
      };

      expect(option.xAxis).toMatchObject({
        type: 'time', min: start, max: end, splitNumber: width < 680 ? 3 : 6,
        axisLabel: { hideOverlap: true },
      });
      expect(option.series[0].data).toBe(model.data);
    }
  });

  it('inserts null ECharts data across gaps instead of connecting missing periods', () => {
    const model = buildHealthChartModels([series()], 0, DAY_MS * 13)[0];
    expect(model.data.filter(([, value]) => value === null)).toHaveLength(1);
    expect(model.ariaLabel).toContain('not combined with other sources');
  });

  it.each([false, true])('shows two monthly weigh-ins as dots, not a trend (compact: %s)', compact => {
    const readings = [0, 30].map(day => ({ timestampMs: day * DAY_MS,
      calendarDate: day ? '1970-01-31' : '1970-01-01', value: 70 + day / 30, qualityCode: null }));

    const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.BodyWeight, unit: 'kilogram', points: readings })], 0, 31 * DAY_MS)[0];
    const option = buildHealthMetricEChartsOption(model, 0, 31 * DAY_MS, buildDashboardEChartsStyleTokens(false, 320), true, null, compact) as { series: Array<{ type: string; data: unknown; showSymbol: boolean }> };
    expect(option.series[0]).toMatchObject({ type: 'scatter', showSymbol: true });
    expect(option.series[0].data).toEqual([[0, 70], [30 * DAY_MS, 71]]);
    expect(model.ariaLabel).toContain('No trend inferred');
  });

  it('does not let widely spaced readings define a month-long connection threshold', () => {
    const model = buildHealthChartModels([series({ points: [0, 30, 60].map(day => ({
      timestampMs: day * DAY_MS, calendarDate: new Date(day * DAY_MS).toISOString().slice(0, 10), value: 50, qualityCode: null,
    })) })], 0, 61 * DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(model, 0, 61 * DAY_MS, buildDashboardEChartsStyleTokens(false, 1000), false);
    expect(option.series[0].type).toBe('scatter');
    expect(model.displayedPoints).toHaveLength(3);
  });

  it.each([
    { metricId: HEALTH_METRIC_IDS.BodyWeight, unit: 'kilogram', intervalDays: 7 },
    { metricId: HEALTH_METRIC_IDS.BloodPressureSystolic, unit: 'millimeter_of_mercury', intervalDays: 14 },
    { metricId: HEALTH_METRIC_IDS.Vo2Max, unit: 'milliliter_per_kilogram_per_minute', intervalDays: 30 },
  ])('uses recorded cadence for occasional $metricId observations without inventing intermediate values', ({ metricId, unit, intervalDays }) => {
    const points = [0, 1, 2, 3].map(index => ({ timestampMs: index * intervalDays * DAY_MS,
      calendarDate: new Date(index * intervalDays * DAY_MS).toISOString().slice(0, 10), value: 60 + index, qualityCode: null }));

    const model = buildHealthChartModels([series({ metricId, unit, points })], 0, 100 * DAY_MS)[0];
    expect(model.plotKind).toBe('line');
    expect(model.data).toEqual(points.map(point => [point.timestampMs, point.value]));
    const distant = { ...points.at(-1)!, timestampMs: 180 * DAY_MS, calendarDate: '1970-06-30' };
    const gapped = buildHealthChartModels([series({ metricId, unit, points: [...points, distant] })], 0, 181 * DAY_MS)[0];
    expect(gapped.data.filter(([, value]) => value === null)).toHaveLength(1);
  });

  it.each([HEALTH_METRIC_IDS.RestingHeartRate, HEALTH_METRIC_IDS.HeartRateVariability, HEALTH_METRIC_IDS.SkinTemperatureDeviation])(
    'does not treat weekly %s signals as regular body measurements', metricId => {
      const model = buildHealthChartModels([series({ metricId, points: [0, 7, 14].map(day => ({
        timestampMs: day * DAY_MS, calendarDate: new Date(day * DAY_MS).toISOString().slice(0, 10), value: 50, qualityCode: null,
      })) })], 0, 15 * DAY_MS)[0];

      expect(model.plotKind).toBe('point'); expect(model.evidenceText).toContain('No trend inferred');
    });

  it('keeps two monthly fitness estimates as dots despite their supported recording cadence', () => {
    const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.Vo2Max, points: [0, 30].map(day => ({
      timestampMs: day * DAY_MS, calendarDate: new Date(day * DAY_MS).toISOString().slice(0, 10), value: 50, qualityCode: null,
    })) })], 0, 31 * DAY_MS)[0];

    expect(model.plotKind).toBe('point');
  });

  it('keeps dense daily history connected and retains zero readings', () => {
    const model = buildHealthChartModels([series({ points: [0, 1, 2].map(day => ({
      timestampMs: day * DAY_MS, calendarDate: `1970-01-0${day + 1}`, value: day, qualityCode: null,
    })) })], 0, 3 * DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(model, 0, 3 * DAY_MS, buildDashboardEChartsStyleTokens(false, 1000), false);
    expect(option.series[0].type).toBe('line');
    expect(model.data).toEqual([[0, 0], [DAY_MS, 1], [2 * DAY_MS, 2]]);
  });

  it('preserves the existing categorical cadence instead of applying the numeric sparse policy', () => {
    const model = buildHealthChartModels([series({ chartKind: 'step', valueType: HEALTH_VALUE_TYPES.Category,
      points: [0, 7, 14].map(day => ({ timestampMs: day * DAY_MS,
        calendarDate: new Date(day * DAY_MS).toISOString().slice(0, 10), value: 'normal', qualityCode: null })),
    })], 0, 15 * DAY_MS)[0];

    expect(model.plotKind).toBe('step');
    expect(model.data).toEqual([[0, 'normal'], [7 * DAY_MS, 'normal'], [14 * DAY_MS, 'normal']]);
    expect(model.evidenceText).not.toContain('No trend inferred');
  });

  it('keeps source identity and provider-calendar attribution without inventing a date', () => {
    const source = series({ points: [{ timestampMs: Date.UTC(2026, 9, 14), calendarDate: '2026-10-13', value: 72, qualityCode: null }] });
    const model = buildHealthChartModels([source], Date.UTC(2026, 9, 1), Date.UTC(2026, 9, 31))[0];
    expect(model.series).toBe(source);
    expect(model.readingLabel).toBe('Daily resting HR');
    expect(model.recordedDateText).toContain('13');

    for (const calendarDate of ['2026-99-99', '2026-02-30', '2025-02-29']) {
      const invalid = buildHealthChartModels([series({ points: [{ ...source.points[0], calendarDate }] })], 0, Date.UTC(2026, 9, 31))[0];
      expect(invalid.recordedDateText).toBeNull();
      expect(invalid.ariaLabel).not.toContain(', recorded ');
    }

    const leapDay = buildHealthChartModels([series({ points: [{ ...source.points[0], calendarDate: '2028-02-29' }] })], 0, Date.UTC(2028, 2, 1))[0];
    expect(leapDay.recordedDateText).toContain('29');
  });

  it.each(['overnight_average', 'overnight_rmssd', 'sleep_overnight_hrv', 'sleep_session_average_hrv'])(
    'ends a complete nightly HRV window at its final morning reading (%s)', semanticVariant => {
      const start = new Date(2026, 9, 1).getTime();
      const end = new Date(2026, 9, 14, 23, 59, 59, 999).getTime();

      const points = Array.from({ length: 14 }, (_, index) => ({
        timestampMs: new Date(2026, 9, index + 1, 7, 4).getTime(),
        calendarDate: `2026-10-${String(index + 1).padStart(2, '0')}`,
        value: 34 + index, qualityCode: null,
      }));

      const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.HeartRateVariability,
        unit: 'millisecond', semanticVariant, points })], start, end)[0];

      const latest = points.at(-1)!;

      const overlay = { normalRangeColor: AppDataColors.Altitude, statusColor: AppDataColors.Altitude,
        rangePoints: [...points.map(point => ({ timestampMs: point.timestampMs, normalRange: { min: 30, max: 50 } })),
          { timestampMs: end, normalRange: { min: 100, max: 200 } }],
      };

      for (const compact of [false, true]) {
        for (const darkTheme of [false, true]) {
          for (const width of [320, 1000]) {
            const option = buildHealthMetricEChartsOption(model, start, end,
              buildDashboardEChartsStyleTokens(darkTheme, width), width < 600,
              compact ? normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles }) : null, compact, overlay) as {
              xAxis: { min: number; max: number };
              yAxis: { max: number };
              series: Array<{ id?: string; data: unknown[]; markPoint?: { data: Array<{ coord: number[] }> } }>;
              tooltip: { formatter: (params: { value: number[] }) => string };
            };

            expect(option.xAxis).toMatchObject({ min: start, max: latest.timestampMs });
            expect(option.series[0].data).toBe(model.data);
            expect(option.series[0].markPoint?.data[0].coord).toEqual([latest.timestampMs, latest.value]);
            expect(option.series.find(plot => plot.id === 'hrv-personal-range-band')?.data.at(-1))
              .toEqual([latest.timestampMs, 20]);
            expect(option.yAxis.max).toBeLessThan(100);
            expect(option.tooltip.formatter({ value: [latest.timestampMs, latest.value] })).toContain('47 ms');
          }
        }
      }
    });

  it.each([
    { name: 'a missing final night', metricId: HEALTH_METRIC_IDS.HeartRateVariability, semanticVariant: 'overnight_average', days: 14, readingDay: 13 },
    { name: 'a one-day HRV view', metricId: HEALTH_METRIC_IDS.HeartRateVariability, semanticVariant: 'overnight_average', days: 1, readingDay: 1 },
    { name: 'a one-day HRV view across a clock change', metricId: HEALTH_METRIC_IDS.HeartRateVariability, semanticVariant: 'overnight_average', days: 1, startDay: 25, readingDay: 25 },
    { name: 'intraday HRV', metricId: HEALTH_METRIC_IDS.HeartRateVariability, semanticVariant: 'activity_interval_average', days: 14, readingDay: 14 },
    { name: 'another Health metric', metricId: HEALTH_METRIC_IDS.RestingHeartRate, semanticVariant: 'daily_resting', days: 14, readingDay: 14 },
  ])('keeps the complete selected axis for $name', ({ metricId, semanticVariant, days, readingDay, startDay = 1 }) => {
    const start = new Date(2026, 9, startDay).getTime();
    const end = new Date(2026, 9, startDay + days - 1, 23, 59, 59, 999).getTime();
    const timestampMs = new Date(2026, 9, readingDay, 7, 4).getTime();

    const model = buildHealthChartModels([series({ metricId, semanticVariant,
      points: [{ timestampMs, calendarDate: `2026-10-${String(readingDay).padStart(2, '0')}`, value: 34, qualityCode: null }],
    })], start, end)[0];

    const option = buildHealthMetricEChartsOption(model, start, end, buildDashboardEChartsStyleTokens(false, 320), true);
    expect(option.xAxis).toMatchObject({ min: start, max: end });
  });

  it('uses Sports Lib formatting in chart accessibility text and tooltips', () => {
    const vo2Series = series({
      metricId: HEALTH_METRIC_IDS.Vo2Max,
      unit: 'ml_per_kg_per_min',
      points: [{ timestampMs: 0, calendarDate: '1970-01-01', value: 52, qualityCode: null }],
    });

    const model = buildHealthChartModels([vo2Series], 0, DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as { tooltip: { formatter: (params: { value?: unknown }) => string } };

    expect(model.ariaLabel).toContain('Latest 52.00 ml/kg/min');
    expect(option.tooltip.formatter({ value: [0, 52] })).toContain('52.00 ml/kg/min');
  });

  it.each([280, 320, 480, 1000])('keeps compact Health axes visible without expanding the grid (%i px)', width => {
    const model = buildHealthChartModels([series()], 0, DAY_MS * 13)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 13,
      buildDashboardEChartsStyleTokens(false, width),
      false,
      null,
      true,
    ) as {
      grid: { left: number; right: number };
      xAxis: { show: boolean };
      yAxis: { show: boolean; axisLabel: { hideOverlap: boolean; formatter: (value: number) => string } };
      series: Array<{ showSymbol: boolean }>;
    };

    expect(option.grid).toMatchObject({ left: 2, right: 2, outerBoundsContain: 'axisLabel' });
    expect(option.xAxis).toMatchObject({ show: true, splitNumber: 3, axisLabel: { hideOverlap: true } });
    expect(option.yAxis).toMatchObject({ show: true, splitNumber: 3, axisLabel: { hideOverlap: true } });
    expect(option.yAxis.axisLabel.formatter(50)).toBe('50');
    expect(model.displayUnit).toBe('bpm');
    expect(option.series).toHaveLength(1);
    // The isolated reading after the gap must remain visible in compact plots.
    expect(option.series[0].showSymbol).toBe(true);

    const sparseModel = buildHealthChartModels([
      series({ points: [series().points[0]] }),
    ], 0, DAY_MS * 13)[0];

    const sparseOption = buildHealthMetricEChartsOption(
      sparseModel,
      0,
      DAY_MS * 13,
      buildDashboardEChartsStyleTokens(false, 320),
      false,
      null,
      true,
    ) as { series: Array<{ showSymbol: boolean; symbolSize: number }> };

    expect(sparseOption.series[0]).toMatchObject({ showSymbol: true, symbolSize: 4 });
  });

  it.each([
    { days: 1, metricId: HEALTH_METRIC_IDS.HeartRate, unit: 'bpm' },
    { days: 14, metricId: HEALTH_METRIC_IDS.HeartRateVariability, unit: 'millisecond' },
  ])('shows recorded-local $days-day time/date labels in Health highlights', ({ days, metricId, unit }) => {
    const start = Date.parse('2026-09-06T21:00:00.000Z');
    const end = start + days * DAY_MS - 1;

    const model = buildHealthChartModels([series({
      metricId,
      unit,
      points: [{ timestampMs: start, calendarDate: '2026-09-07', timezoneOffsetSeconds: 10800, value: 50, qualityCode: null }],
    })], start, end)[0];

    const option = buildHealthMetricEChartsOption(model, start, end,
      buildDashboardEChartsStyleTokens(false, 320), true, null, true) as {
      xAxis: { axisLabel: { formatter: (value: number) => string } };
    };

    const formatter = new Intl.DateTimeFormat(undefined, days === 1
      ? { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' });

    expect(option.xAxis).toMatchObject({ show: true, min: start, max: end });
    expect(option.xAxis.axisLabel.formatter(start))
      .toBe(formatter.format(new Date('2026-09-07T00:00:00.000Z')));
  });

  it.each([false, true])('plots each HRV range and color at its own date (compact: %s)', compact => {
    const hrvSeries = series({
      metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      unit: 'millisecond',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 40, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 46, qualityCode: null },
      ],
    });

    const model = buildHealthChartModels([hrvSeries], 0, DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 320),
      false,
      compact ? normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles }) : null,
      compact,
      {
        normalRangeColor: AppDataColors.Altitude,
        statusColor: AppDataColors.Stress,
        pointStatuses: [
          { timestampMs: 0, color: AppDataColors.Altitude, label: 'Within personal range', normalRange: { min: 30, max: 44 } },
          { timestampMs: DAY_MS, color: AppDataColors.Stress, label: 'Outside personal range', normalRange: { min: 35, max: 50 } },
        ],
      },
    ) as {
      yAxis: { min: number; max: number };
      series: Array<{
        id?: string;
        data: Array<[number, number | null]>;
        showSymbol: boolean;
        z?: number;
        lineStyle: { color?: string; width: number };
        itemStyle?: { color: (params: { value?: unknown }) => string };
        markArea: { itemStyle: { color: string; opacity: number }; data: unknown };
        markPoint: { itemStyle: { color: string }; data: Array<{ coord: [number, number] }> };
      }>;
      tooltip: { formatter: (params: { value?: unknown }) => string };
    };

    expect(option.yAxis.min).toBeLessThanOrEqual(30);
    expect(option.yAxis.max).toBeGreaterThanOrEqual(50);
    expect(option.series[0].data).toEqual([
      [0, 40],
      [DAY_MS, 46],
    ]);
    expect(option.series[0].showSymbol).toBe(true);
    expect(option.series[0].z).toBe(3);
    expect(option.series[0].lineStyle).toEqual({ color: 'transparent', width: 1 });
    expect(option.series[0].itemStyle?.color({ value: [0, 40] })).toBe(AppDataColors.Altitude);
    expect(option.series[0].itemStyle?.color({ value: [DAY_MS, 46] })).toBe(AppDataColors.Stress);
    expect(option.series[0]).toMatchObject({ type: 'scatter' });
    expect(option.series.filter(plot => plot.lineStyle.color === AppDataColors.Stress)).toHaveLength(0);
    expect(option.series[0].markArea).toBeUndefined();
    expect(option.series.find(item => item.id === 'hrv-personal-range-lower')).toMatchObject({
      data: [[0, 30], [DAY_MS, 35]], silent: true, connectNulls: false,
    });
    expect(option.series.find(item => item.id === 'hrv-personal-range-band')).toMatchObject({
      data: [[0, 14], [DAY_MS, 15]],
      areaStyle: { color: AppDataColors.Altitude, opacity: 0.1 },
      silent: true, connectNulls: false, z: 0,
    });
    expect(option.series[0].markPoint).toMatchObject({
      itemStyle: { color: AppDataColors.Stress },
      data: [{ coord: [DAY_MS, 46] }],
    });
    expect(option.tooltip.formatter({ value: [0, 40] }))
      .toContain('Personal range: Within personal range');
    expect(option.tooltip.formatter({ value: [0, 40] })).toContain('30 ms–44 ms');
    expect(option.tooltip.formatter({ value: [DAY_MS, 46] })).toContain('35 ms–50 ms');
    expect(option.tooltip.formatter({ value: [DAY_MS, 46] }))
      .toContain(`background:${AppDataColors.Stress}`);
  });

  it('keeps date-colored HRV line segments for dense history', () => {
    const points = [0, 1, 2].map(day => ({ timestampMs: day * DAY_MS,
      calendarDate: `1970-01-0${day + 1}`, value: 40 + day, qualityCode: null }));

    const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      unit: 'millisecond', points })], 0, 2 * DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(model, 0, 2 * DAY_MS,
      buildDashboardEChartsStyleTokens(false, 320), false, null, true, {
        normalRangeColor: AppDataColors.Altitude, statusColor: AppDataColors.Stress,
        pointStatuses: points.map((point, index) => ({ timestampMs: point.timestampMs,
          color: index === 1 ? AppDataColors.Stress : AppDataColors.Altitude,
          label: 'Recorded personal range', normalRange: null })),
      });

    expect(option.series[0].type).toBe('line');
    expect(option.series[1]).toMatchObject({ data: [[0, 40], [DAY_MS, 41]],
      lineStyle: { color: AppDataColors.Stress, width: 1 }, showSymbol: false, silent: true });
    expect(option.series[2]).toMatchObject({ data: [[DAY_MS, 41], [2 * DAY_MS, 42]],
      lineStyle: { color: AppDataColors.Altitude, width: 1 }, showSymbol: false, silent: true });
  });

  it.each([false, true])('renders baseline days independently of missing readings (compact=%s)', compact => {
    const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      unit: 'millisecond', points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 40, qualityCode: null },
        { timestampMs: DAY_MS * 4, calendarDate: '1970-01-05', value: 42, qualityCode: null },
      ] })], 0, DAY_MS * 4)[0];

    const option = buildHealthMetricEChartsOption(model, 0, DAY_MS * 4,
      buildDashboardEChartsStyleTokens(false, 320), false, null, compact, {
        normalRangeColor: AppDataColors.Altitude, statusColor: AppDataColors.Altitude,
        rangePoints: Array.from({ length: 5 }, (_, day) => ({ timestampMs: day * DAY_MS,
          normalRange: day === 3 ? null : { min: 30 + day, max: 45 + day } })),
      });

    const plots = option.series as Array<{ id?: string; data: unknown[]; connectNulls?: boolean; step?: string }>;
    expect(plots.find(plot => plot.id === 'hrv-personal-range-lower')).toMatchObject({
      data: [[0, 30], [DAY_MS, 31], [DAY_MS * 2, 32], [DAY_MS * 3, null], [DAY_MS * 4, 34]],
      connectNulls: false, step: 'end',
    });
    expect(model.displayedPoints).toHaveLength(2);
  });

  it('does not connect point-in-time HRV colors across missing nights', () => {
    const hrvSeries = series({
      metricId: HEALTH_METRIC_IDS.HeartRateVariability,
      unit: 'millisecond',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 40, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 42, qualityCode: null },
        { timestampMs: DAY_MS * 8, calendarDate: '1970-01-09', value: 46, qualityCode: null },
      ],
    });

    const model = buildHealthChartModels([hrvSeries], 0, DAY_MS * 8)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 8,
      buildDashboardEChartsStyleTokens(false, 320),
      false,
      null,
      true,
      {
        normalRangeColor: AppDataColors.Altitude,
        statusColor: AppDataColors.Stress,
        pointStatuses: [
          { timestampMs: 0, color: AppDataColors.Altitude, label: 'Within personal range', normalRange: { min: 30, max: 44 } },
          { timestampMs: DAY_MS, color: AppDataColors.Altitude, label: 'Within personal range', normalRange: { min: 32, max: 46 } },
          { timestampMs: DAY_MS * 8, color: AppColors.MediumGray, label: 'Building personal range', normalRange: null },
        ],
      },
    ) as {
      series: Array<{ id?: string; data: Array<[number, number | null]> }>;
    };

    expect(option.series).toHaveLength(4);
    expect(option.series[0].data).toContainEqual([DAY_MS * 4 + DAY_MS / 2, null]);
    expect(option.series[1].data).toEqual([[0, 40], [DAY_MS, 42]]);
    expect(option.series.find(item => item.id === 'hrv-personal-range-lower')?.data)
      .toEqual([[0, 30], [DAY_MS, 32], [DAY_MS * 4 + DAY_MS / 2, null], [DAY_MS * 8, null]]);
    expect(option.series.find(item => item.id === 'hrv-personal-range-band')?.data)
      .toEqual([[0, 14], [DAY_MS, 14], [DAY_MS * 4 + DAY_MS / 2, null], [DAY_MS * 8, null]]);
  });

  it('does not fabricate a band when the point-in-time baseline is unavailable', () => {
    const model = buildHealthChartModels([series({ metricId: HEALTH_METRIC_IDS.HeartRateVariability })], 0, DAY_MS * 13)[0];

    const option = buildHealthMetricEChartsOption(model, 0, DAY_MS * 13,
      buildDashboardEChartsStyleTokens(false, 320), false, null, false, {
        normalRangeColor: AppDataColors.Altitude, statusColor: AppColors.MediumGray,
        pointStatuses: model.displayedPoints.map(point => ({ timestampMs: point.timestampMs,
          color: AppColors.MediumGray, label: 'Building personal range', normalRange: null })),
      }) as { series: Array<{ id?: string; markArea?: unknown }> };

    expect(option.series.some(item => item.id?.startsWith('hrv-personal-range'))).toBe(false);
    expect(option.series.every(item => !item.markArea)).toBe(true);
  });

  it.each([false, true])('uses the selected Sports Lib unit conversion consistently across a chart (compact: %s)', compact => {
    const unitSettings = normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles });

    const distanceSeries = series({
      metricId: HEALTH_METRIC_IDS.Distance,
      unit: 'meter',
      points: [{ timestampMs: 0, calendarDate: '1970-01-01', value: 10_000, qualityCode: null }],
    });

    const model = buildHealthChartModels([distanceSeries], 0, DAY_MS, unitSettings)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
      unitSettings,
      compact,
    ) as {
      tooltip: { formatter: (params: { value?: unknown }) => string };
      yAxis: { show: boolean; axisLabel: { formatter: (value: number) => string } };
    };

    expect(model.ariaLabel).toContain('Latest 6.22 mi');
    expect(model.displayUnit).toBe('mi');
    expect(option.yAxis.show).toBe(true);
    expect(option.tooltip.formatter({ value: [0, 10_000] })).toContain('6.22 mi');
    expect(option.yAxis.axisLabel.formatter(10_000)).toBe('6.22');
  });

  it('uses an ECharts bar series for totals and starts positive totals at zero', () => {
    const model = buildHealthChartModels([series({
      aggregation: 'total',
      chartKind: 'bar',
      unit: 'count',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 100, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 200, qualityCode: null },
      ],
    })], 0, DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as any;

    expect(option.series[0].type).toBe('bar');
    expect(option.series[0].data).toEqual([[0, 100], [DAY_MS, 200]]);
    expect(model.numericBounds?.min).toBe(0);
    expect(model.yMinLabel).toBe('0');
  });

  it('keeps signed totals on opposite sides of the ECharts zero baseline', () => {
    const model = buildHealthChartModels([series({
      aggregation: 'total',
      chartKind: 'bar',
      unit: 'percent',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: -10, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 15, qualityCode: null },
      ],
    })], 0, DAY_MS)[0];

    expect(model.numericBounds).toEqual({ min: -10, max: 15 });
    expect(model.data).toEqual([[0, -10], [DAY_MS, 15]]);
  });

  it('caps percentage Health charts at a Sports Lib-formatted 100%', () => {
    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.BloodOxygenSaturation,
      unit: 'percent',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 96, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 99, qualityCode: null },
      ],
    })], 0, DAY_MS)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as {
      yAxis: {
        max: number;
        axisLabel: { formatter: (value: number) => string };
      };
    };

    expect(model.numericBounds?.min).toBeLessThan(96);
    expect(model.numericBounds?.max).toBe(100);
    expect(model.yMaxLabel).toBe('100%');
    expect(option.yAxis.max).toBe(100);
    expect(option.yAxis.axisLabel.formatter(100)).toBe('100%');

    const emptyModel = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.BodyFat,
      unit: 'percent',
      points: [],
    })], 0, DAY_MS)[0];

    expect(emptyModel.numericBounds).toEqual({ min: 0, max: 100 });
    expect(emptyModel.yMaxLabel).toBe('100%');
  });

  it.each([false, true])('keeps categorical axis labels without coercing categories to numbers (compact: %s)', compact => {
    const model = buildHealthChartModels([series({
      chartKind: 'step',
      valueType: HEALTH_VALUE_TYPES.Category,
      unit: 'category',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 'rest', qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 'high', qualityCode: null },
      ],
    })], 0, DAY_MS)[0];

    expect(model.categoryLabels).toEqual(['rest', 'high']);
    expect(model.data).toEqual([[0, 'rest'], [DAY_MS, 'high']]);

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
      null,
      compact,
    ) as any;

    expect(option.series[0]).toMatchObject({ type: 'line', step: 'end', connectNulls: false });
    expect(option.yAxis).toMatchObject({ show: true, type: 'category', data: ['rest', 'high'] });
  });

  it('uses the established app data colors for matching Health metrics', () => {
    const style = buildDashboardEChartsStyleTokens(false, 640);

    const cases = [
      [HEALTH_METRIC_IDS.HeartRate, AppDataColors['Heart Rate']],
      [HEALTH_METRIC_IDS.BloodOxygenSaturation, AppDataColors['Blood Oxygen']],
      [HEALTH_METRIC_IDS.RespirationRate, AppDataColors.Respiration],
      [HEALTH_METRIC_IDS.Steps, AppDataColors.Distance],
      [HEALTH_METRIC_IDS.FloorsClimbed, AppDataColors.Altitude],
      [HEALTH_METRIC_IDS.SleepDuration, AppDataColors.Duration],
      [HEALTH_METRIC_IDS.BodyEnergy, AppDataColors.Energy],
      [HEALTH_METRIC_IDS.RecoveryScore, AppDataColors['Recovery Time']],
      [HEALTH_METRIC_IDS.BodyWeight, AppDataColors['Body Composition']],
      [HEALTH_METRIC_IDS.SkinTemperatureDeviation, AppDataColors.Temperature],
    ] as const;

    for (const [metricId, color] of cases) {
      const model = buildHealthChartModels([series({ metricId })], 0, DAY_MS)[0];

      const option = buildHealthMetricEChartsOption(
        model,
        0,
        DAY_MS,
        style,
        false,
      ) as HealthMetricColorOption;

      expect(option.series[0].lineStyle.color).toBe(color);
      expect(option.series[0].lineStyle.width).toBe(1);
      expect(option.series[0].itemStyle.color).toBe(color);
    }

    for (const metricId of Object.values(HEALTH_METRIC_IDS)) {
      const model = buildHealthChartModels([series({ metricId })], 0, DAY_MS)[0];

      const option = buildHealthMetricEChartsOption(
        model,
        0,
        DAY_MS,
        style,
        false,
      ) as HealthMetricColorOption;

      expect(option.series[0].lineStyle.color).not.toBe(style.trendLineColor);
    }
  });

  it('colors known Stress states without treating unknown provider values as severe', () => {
    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.StressState,
      chartKind: 'step',
      valueType: HEALTH_VALUE_TYPES.Category,
      unit: 'category',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 'passive', qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 'stressful', qualityCode: null },
        { timestampMs: DAY_MS * 2, calendarDate: '1970-01-03', value: 'relaxing', qualityCode: null },
        { timestampMs: DAY_MS * 3, calendarDate: '1970-01-04', value: 'active', qualityCode: null },
        { timestampMs: DAY_MS * 4, calendarDate: '1970-01-05', value: 'provider-specific', qualityCode: null },
      ],
    })], 0, DAY_MS * 4)[0];

    const style = buildDashboardEChartsStyleTokens(false, 640);

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 4,
      style,
      false,
    ) as StressStateColorOption;

    expect(model.categoryLabels).toEqual([
      'relaxing',
      'active',
      'passive',
      'stressful',
      'provider specific',
    ]);
    expect(option.series[0]).toMatchObject({
      type: 'custom',
      dimensions: ['startTime', 'endTime', 'categoryIndex', 'state'],
      encode: { x: [0, 1], y: 2, tooltip: [0, 3] },
    });
    expect(option.series[0].data).toEqual([
      { value: [0, DAY_MS, 2, 'passive'], itemStyle: { color: AppColors.MediumGray } },
      { value: [DAY_MS, DAY_MS * 2, 3, 'stressful'], itemStyle: { color: AppDataColors['Heart Rate_0'] } },
      { value: [DAY_MS * 2, DAY_MS * 3, 0, 'relaxing'], itemStyle: { color: AppDataColors.Altitude } },
      { value: [DAY_MS * 3, DAY_MS * 4, 1, 'active'], itemStyle: { color: AppDataColors.Distance } },
      { value: [DAY_MS * 4, DAY_MS * 4, 4, 'provider specific'], itemStyle: { color: style.trendLineColor } },
    ]);
    expect(option.yAxis.axisLabel.color('relaxing')).toBe(AppDataColors.Altitude);
    expect(option.yAxis.axisLabel.color('active')).toBe(AppDataColors.Distance);
    expect(option.yAxis.axisLabel.color('passive')).toBe(AppColors.MediumGray);
    expect(option.yAxis.axisLabel.color('stressful')).toBe(AppDataColors['Heart Rate_0']);
    expect(option.tooltip.formatter({ value: [DAY_MS * 4, DAY_MS * 4, 4, 'provider-specific'] }))
      .toContain(`background:${style.trendLineColor}`);

    const rendered = option.series[0].renderItem(
      { coordSys: { x: 10, y: 20, width: 300, height: 120 } },
      {
        value: dimension => [DAY_MS, DAY_MS * 2, 3, 'stressful'][dimension],
        coord: ([timestampMs, categoryIndex]) => [10 + timestampMs / DAY_MS * 20, 30 + categoryIndex * 20],
        size: () => [0, 40],
        visual: visualType => ({ color: AppDataColors['Heart Rate_0'], opacity: 0.65 })[visualType],
      },
    );

    expect(rendered).toMatchObject({
      type: 'rect',
      shape: { x: 30, y: 84, width: 20, height: 12, r: 2 },
      style: { fill: AppDataColors['Heart Rate_0'], opacity: 0.65 },
    });
  });

  it('merges adjacent Stress readings into continuous blocks without filling data gaps', () => {
    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.StressState,
      chartKind: 'step',
      valueType: HEALTH_VALUE_TYPES.Category,
      unit: 'category',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 'passive', qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 'passive', qualityCode: null },
        { timestampMs: DAY_MS * 2, calendarDate: '1970-01-03', value: 'active', qualityCode: null },
        { timestampMs: DAY_MS * 10, calendarDate: '1970-01-11', value: 'active', qualityCode: null },
      ],
    })], 0, DAY_MS * 11)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 11,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as StressStateColorOption;

    expect(model.data).toEqual([
      [0, 'passive'],
      [DAY_MS, 'passive'],
      [DAY_MS * 2, 'active'],
      [DAY_MS * 6, null],
      [DAY_MS * 10, 'active'],
    ]);
    expect(option.series[0].data.map(item => item.value)).toEqual([
      [0, DAY_MS * 2, 1, 'passive'],
      [DAY_MS * 2, DAY_MS * 5, 0, 'active'],
      [DAY_MS * 10, DAY_MS * 11, 0, 'active'],
    ]);
  });

  it('colors supported non-Suunto Stress state labels by their meaning', () => {
    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.StressState,
      chartKind: 'step',
      valueType: HEALTH_VALUE_TYPES.Category,
      unit: 'category',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 'rest', qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 'activity', qualityCode: null },
        { timestampMs: DAY_MS * 2, calendarDate: '1970-01-03', value: 'restful_awake', qualityCode: null },
        { timestampMs: DAY_MS * 3, calendarDate: '1970-01-04', value: 'stressful_awake', qualityCode: null },
      ],
    })], 0, DAY_MS * 3)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 3,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as StressStateColorOption;

    expect(option.series[0].data.map(item => item.itemStyle.color)).toEqual([
      AppDataColors.Altitude,
      AppDataColors.Distance,
      AppDataColors.Altitude,
      AppDataColors['Heart Rate_0'],
    ]);
  });

  it('renders provider-specific Body Energy as separately graded resource bars', () => {
    const model = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.BodyEnergy,
      provider: HEALTH_PROVIDERS.SuuntoApp,
      providerLabel: 'Suunto',
      sourceLabel: 'Suunto',
      semanticVariant: 'recovery_balance',
      chartKind: 'bar',
      unit: 'percent',
      points: [
        { timestampMs: 0, calendarDate: '1970-01-01', value: 20, qualityCode: null },
        { timestampMs: DAY_MS, calendarDate: '1970-01-02', value: 45, qualityCode: null },
        { timestampMs: DAY_MS * 2, calendarDate: '1970-01-03', value: 70, qualityCode: null },
        { timestampMs: DAY_MS * 3, calendarDate: '1970-01-04', value: 90, qualityCode: null },
      ],
    })], 0, DAY_MS * 3)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      0,
      DAY_MS * 3,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as RecoveryBalanceColorOption;

    const color = option.series[0].itemStyle.color;

    expect(option.series[0].type).toBe('bar');
    expect(color({ value: [0, 20] })).toBe(AppDataColors['Body Energy Low']);
    expect(color({ value: [DAY_MS, 45] })).toBe(AppDataColors['Body Energy Reduced']);
    expect(color({ value: [DAY_MS * 2, 70] })).toBe(AppDataColors['Body Energy Moderate']);
    expect(color({ value: [DAY_MS * 3, 90] })).toBe(AppDataColors['Body Energy High']);
    expect(option.tooltip.formatter({ value: [DAY_MS * 3, 90] }))
      .toContain(`background:${AppDataColors['Body Energy High']}`);

    const garminModel = buildHealthChartModels([series({
      metricId: HEALTH_METRIC_IDS.BodyEnergy,
      semanticVariant: 'garmin_body_battery',
      chartKind: 'bar',
      points: [{ timestampMs: 0, calendarDate: '1970-01-01', value: 45, qualityCode: null }],
    })], 0, DAY_MS)[0];

    const garminOption = buildHealthMetricEChartsOption(
      garminModel,
      0,
      DAY_MS,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as RecoveryBalanceColorOption;

    expect(garminOption.series[0].itemStyle.color({ value: [0, 45] }))
      .toBe(AppDataColors['Body Energy Reduced']);
  });

  it('bounds visual DOM points while preserving the first and last reading', () => {
    const points = Array.from({ length: 1_000 }, (_, index) => ({
      timestampMs: index * 1_000,
      calendarDate: '1970-01-01',
      value: index,
      qualityCode: null,
    }));

    const model = buildHealthChartModels([series({ points })], 0, 999_000)[0];
    expect(model.displayedPoints).toHaveLength(600);
    expect(model.data).toHaveLength(600);
    expect(model.omittedPointCount).toBe(400);
    expect(model.displayedPoints[0].value).toBe(0);
    expect(model.displayedPoints.at(-1)?.value).toBe(999);
  });

  it('labels calendar-window bounds in UTC so the final day does not roll forward locally', () => {
    const startTimeMs = Date.parse('2026-08-01T00:00:00.000Z');
    const endTimeMs = Date.parse('2026-08-30T23:59:59.999Z');
    const model = buildHealthChartModels([series()], startTimeMs, endTimeMs)[0];
    const formatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

    expect(model.startLabel).toBe(formatter.format(new Date(startTimeMs)));
    expect(model.endLabel).toBe(formatter.format(new Date(endTimeMs)));
  });

  it('formats Health axes and tooltips in each reading recorded timezone', () => {
    const timestampMs = Date.parse('2026-09-06T21:00:00.000Z');
    const timezoneOffsetSeconds = 3 * 60 * 60;

    const stressSeries = series({
      metricId: HEALTH_METRIC_IDS.StressState,
      valueType: HEALTH_VALUE_TYPES.Category,
      chartKind: 'step',
      unit: 'category',
      points: [{
        timestampMs,
        calendarDate: '2026-09-07',
        timezoneOffsetSeconds,
        value: 'passive',
        qualityCode: '3',
      }],
    });

    const endTimeMs = timestampMs + DAY_MS - 1;
    const model = buildHealthChartModels([stressSeries], timestampMs, endTimeMs)[0];

    const option = buildHealthMetricEChartsOption(
      model,
      timestampMs,
      endTimeMs,
      buildDashboardEChartsStyleTokens(false, 640),
      false,
    ) as {
      xAxis: { axisLabel: { formatter: (value: number) => string } };
      tooltip: { formatter: (params: { value?: unknown }) => string };
    };

    const providerLocalTimestampMs = timestampMs + timezoneOffsetSeconds * 1_000;

    const expectedAxisDate = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(providerLocalTimestampMs));

    const expectedAxisTime = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(new Date(providerLocalTimestampMs));

    const expectedTooltipDate = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(new Date(providerLocalTimestampMs));

    expect(model.startLabel).toBe(expectedAxisDate);
    expect(option.xAxis.axisLabel.formatter(timestampMs)).toBe(expectedAxisTime);
    expect(option.tooltip.formatter({ value: [timestampMs, 'passive', 2] }))
      .toContain(`${expectedTooltipDate} UTC+3`);
  });

  it('uses singular reading text in the chart accessibility label', () => {
    const model = buildHealthChartModels([series({
      points: [{ timestampMs: 0, calendarDate: '1970-01-01', value: 50, qualityCode: null }],
    })], 0, DAY_MS)[0];

    expect(model.ariaLabel).toContain('1 reading recorded');
    expect(model.ariaLabel).not.toContain('1 readings.');
  });
});

describe('nightly HRV reading summary', () => {
  const makeModel = (overrides: Partial<HealthWorkspaceSeries> = {}) => buildHealthChartModels([series({
    metricId: HEALTH_METRIC_IDS.HeartRateVariability, semanticVariant: 'overnight_rmssd', unit: 'millisecond',
    points: [{ timestampMs: 0, calendarDate: '1970-01-01', value: 45, qualityCode: null }], ...overrides,
  })], 0, 1)[0];

  const ready = { tone: 'positive' as const, label: 'Within personal range', detailText: 'existing range',
    observationDayCount: 30, requiredObservationDayCount: 14, currentAverage: 42,
    normalRange: { min: 35, max: 48 }, pointStatuses: [] };

  it('keeps the existing weekly average, latest night and range distinct with Sports Lib formatting', () => {
    expect(buildHealthHrvReadingSummary(makeModel(), ready, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })))
      .toMatchObject({ headlineLabel: '7-day average', headlineText: '42 ms', latestText: '45 ms', rangeText: '35 ms–48 ms' });
  });
  it('shows the latest recorded night while the range is learning or unavailable', () => {
    expect(buildHealthHrvReadingSummary(makeModel(), { ...ready, label: 'Building personal range', tone: 'neutral',
      detailText: '6/14 nights', observationDayCount: 6, currentAverage: null, normalRange: null }))
      .toMatchObject({ headlineLabel: 'Latest night', headlineText: '45 ms', latestText: null,
        statusLabel: 'Learning your range', progressText: '6/14 nights', rangeText: null });
    expect(buildHealthHrvReadingSummary(makeModel(), null)?.statusLabel).toBe('Personal range unavailable');
  });
  it('does not reuse a nightly baseline for spot checks, within-night statistics, unknown or native values', () => {
    for (const variant of ['health_snapshot_rmssd', 'health_snapshot_sdrr', 'overnight_5_minute_rmssd',
      'overnight_5_minute_high_rmssd', 'future_hrv'])
      expect(buildHealthHrvReadingSummary(makeModel({ semanticVariant: variant }), ready)).toBeNull();
    expect(buildHealthHrvReadingSummary(makeModel({ nativeOnly: true }), ready)).toBeNull();
  });
});
