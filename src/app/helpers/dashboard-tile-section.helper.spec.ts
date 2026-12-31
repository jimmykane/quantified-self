import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes,
  DataAscent,
  DataDistance,
  DataDuration,
  DataEnergy,
  DataHeartRateAvg,
  DataPower,
  DataRecoveryTime,
  TileSettingsInterface,
  TileTypes,
  TimeIntervals,
} from '@sports-alliance/sports-lib';
import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
  DASHBOARD_FORM_CHART_TYPE,
  DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
  DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
  DASHBOARD_POWER_CURVE_CHART_TYPE,
  DASHBOARD_RECOVERY_NOW_CHART_TYPE,
  DASHBOARD_SLEEP_TREND_CHART_TYPE,
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
} from './dashboard-special-chart-types';
import { DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE } from './dashboard-form.helper';
import {
  DASHBOARD_TILE_SECTION_DEFINITIONS,
  DASHBOARD_TILE_SECTION_ORDER,
  getDashboardTileSectionDefinition,
  normalizeDashboardHiddenSections,
  orderDashboardTilesByIntentSections,
  resolveDashboardTileLaneKey,
  resolveDashboardTileSection,
} from './dashboard-tile-section.helper';

describe('dashboard tile section metadata', () => {
  it('normalizes hidden sections without accepting unknown or repeated lanes', () => {
    const input = ['section:health', 'kpi', 'section:health', 'today', null, 'section:routesMaps'];
    expect(normalizeDashboardHiddenSections(input)).toEqual(['kpi', 'section:health', 'section:routesMaps']);
    expect(input).toHaveLength(6);

    for (const malformed of [undefined, null, 'section:health', { 'section:health': true }]) {
      expect(normalizeDashboardHiddenSections(malformed)).toEqual([]);
    }
  });

  it('keeps the fixed section order aligned with section definitions', () => {
    expect(DASHBOARD_TILE_SECTION_ORDER).toEqual([
      'calendar',
      'trainingState',
      'health',
      'performancePower',
      'activityOverview',
      'routesMaps',
    ]);
    expect(DASHBOARD_TILE_SECTION_DEFINITIONS.map(definition => definition.id)).toEqual(DASHBOARD_TILE_SECTION_ORDER);
  });
});

describe('resolveDashboardTileSection', () => {
  it('maps curated dashboard chart types to intent sections', () => {
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE))).toBe('calendar');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_FORM_CHART_TYPE))).toBe('trainingState');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_POWER_CURVE_CHART_TYPE))).toBe('performancePower');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_EFFICIENCY_TREND_CHART_TYPE))).toBe('performancePower');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_RECOVERY_NOW_CHART_TYPE))).toBe('trainingState');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_SLEEP_TREND_CHART_TYPE))).toBe('trainingState');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE))).toBe('trainingState');
    expect(resolveDashboardTileSection(createChartTile(DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE))).toBe('trainingState');
  });

  it('maps map tiles to Routes & Maps', () => {
    expect(resolveDashboardTileSection({
      type: TileTypes.Map,
      order: 0,
      size: { columns: 1, rows: 1 },
    } as TileSettingsInterface)).toBe('routesMaps');
  });

  it('maps activity overview custom chart metrics to Activity Overview', () => {
    [
      DataDistance.type,
      DataDuration.type,
      DataAscent.type,
      DataEnergy.type,
    ].forEach((dataType) => {
      expect(resolveDashboardTileSection(createChartTile(ChartTypes.ColumnsVertical, dataType))).toBe('activityOverview');
    });
    expect(resolveDashboardTileSection(createChartTile(
      ChartTypes.ColumnsHorizontal,
      DataHeartRateAvg.type,
      ChartDataCategoryTypes.ActivityType,
    ))).toBe('activityOverview');
  });

  it('keeps custom power and training load charts in Activity Overview', () => {
    expect(resolveDashboardTileSection(createChartTile(ChartTypes.LinesVertical, DataPower.type))).toBe('activityOverview');
    expect(resolveDashboardTileSection(createChartTile(
      ChartTypes.LinesVertical,
      DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
    ))).toBe('activityOverview');
  });

  it('keeps legacy custom recovery metrics in Activity Overview', () => {
    expect(resolveDashboardTileSection(createChartTile(ChartTypes.Pie, DataRecoveryTime.type))).toBe('activityOverview');
  });

  it('keeps unknown or missing custom metrics in Activity Overview', () => {
    expect(resolveDashboardTileSection(createChartTile(ChartTypes.Pie, 'DeviceName'))).toBe('activityOverview');
    expect(resolveDashboardTileSection(createChartTile(ChartTypes.Pie, ''))).toBe('activityOverview');
    expect(resolveDashboardTileSection(null)).toBe('activityOverview');
    expect(getDashboardTileSectionDefinition('custom' as never).id).toBe('activityOverview');
  });

  it('resolves KPI and section lane keys from the same section rules', () => {
    expect(resolveDashboardTileLaneKey(createChartTile(DASHBOARD_ACWR_KPI_CHART_TYPE))).toBe('kpi');
    expect(resolveDashboardTileLaneKey(createChartTile(DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE))).toBe('section:calendar');
    expect(resolveDashboardTileLaneKey(createChartTile(DASHBOARD_POWER_CURVE_CHART_TYPE))).toBe('section:performancePower');
    expect(resolveDashboardTileLaneKey({
      type: TileTypes.Map,
      order: 0,
      size: { columns: 1, rows: 1 },
    } as TileSettingsInterface)).toBe('section:routesMaps');
  });

  it('orders Calendar before KPIs and the remaining intent sections while preserving each lane', () => {
    const mapTile = {
      type: TileTypes.Map,
      order: 0,
      name: 'Map',
      size: { columns: 1, rows: 1 },
    } as TileSettingsInterface;

    const secondActivityTile = createChartTile(ChartTypes.ColumnsVertical, DataDuration.type, ChartDataCategoryTypes.DateType, 'Duration');
    const kpiTile = createChartTile(DASHBOARD_ACWR_KPI_CHART_TYPE, DataDistance.type, ChartDataCategoryTypes.DateType, 'ACWR');
    const powerTile = createChartTile(DASHBOARD_POWER_CURVE_CHART_TYPE, DataPower.type, ChartDataCategoryTypes.DateType, 'Power');
    const firstActivityTile = createChartTile(ChartTypes.ColumnsVertical, DataDistance.type, ChartDataCategoryTypes.DateType, 'Distance');
    const calendarTile = createChartTile(DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE, DataDuration.type, ChartDataCategoryTypes.DateType, 'Calendar');

    const orderedNames = orderDashboardTilesByIntentSections([
      mapTile,
      calendarTile,
      secondActivityTile,
      kpiTile,
      powerTile,
      firstActivityTile,
    ]).map(tile => (tile as TileSettingsInterface & { name?: string }).name);

    expect(orderedNames).toEqual(['Calendar', 'ACWR', 'Power', 'Duration', 'Distance', 'Map']);
  });
});

function createChartTile(
  chartType: ChartTypes | string,
  dataType = DataDistance.type,
  dataCategoryType = ChartDataCategoryTypes.DateType,
  name = 'Chart',
): TileSettingsInterface {
  return {
    name,
    type: TileTypes.Chart,
    order: 0,
    chartType: chartType as ChartTypes,
    dataType,
    dataValueType: ChartDataValueTypes.Total,
    dataCategoryType,
    dataTimeInterval: TimeIntervals.Auto,
    size: { columns: 1, rows: 1 },
  } as TileSettingsInterface;
}
