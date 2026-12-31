import {
  DASHBOARD_CRITICAL_POWER_CHART_TYPE,
  DASHBOARD_W_PRIME_CHART_TYPE,
  DASHBOARD_MAXIMUM_POWER_CHART_TYPE,
  DASHBOARD_DURABILITY_CHART_TYPE,
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
  DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
  DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE,
  DASHBOARD_FORM_CHART_TYPE,
  DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
  DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
  DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
  DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
  DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE,
  DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE,
  DASHBOARD_POWER_CURVE_CHART_TYPE,
  DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_NOW_CHART_TYPE,
  DASHBOARD_SLEEP_TREND_CHART_TYPE,
  DASHBOARD_HRV_TREND_CHART_TYPE,
  DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
  type DashboardCuratedChartType,
  type DashboardKpiChartType,
  getDashboardKpiChartDefinitions,
} from './dashboard-special-chart-types';
import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes,
  DataRecoveryTime,
  MapThemes,
  MapTypes,
  TileChartSettingsInterface,
  TileSettingsInterface,
  TileTypes,
  TimeIntervals,
} from '@sports-alliance/sports-lib';
import {
  AppDashboardAutoTileId,
  AppDashboardAutoTileState,
  AppDashboardChartTileSettingsInterface,
  AppDashboardMapTileSettingsInterface,
  AppDashboardSettingsInterface,
} from '../models/app-user.interface';

import { DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE } from './dashboard-form.helper';
import { getDefaultDashboardChartTileDisplaySettingsForChartType } from './dashboard-chart-display-settings.helper';
import {
  DASHBOARD_POWER_CURVE_CYCLING_AUTO_TILE_ID,
  DASHBOARD_POWER_CURVE_CYCLING_SOURCE,
  DASHBOARD_POWER_CURVE_RUNNING_AUTO_TILE_ID,
  DASHBOARD_POWER_CURVE_RUNNING_SOURCE,
  buildDashboardPowerCurveAutoTileForScope,
  getDashboardPowerCurveScopeDefinition,
  resolveDashboardPowerCurveTileScope,
  type DashboardPowerCurveScope,
} from './dashboard-power-curve-scope.helper';
import {
  getDefaultDashboardChartTileSizeForChartType,
  getDefaultDashboardMapTileSizeForSource,
} from './dashboard-tile-default-size.helper';

export const DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_ID: AppDashboardAutoTileId = 'activityCalendar';
export const DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE = 'default-calendar';
export const DASHBOARD_AUTO_TILE_SLEEP_TREND_ID: AppDashboardAutoTileId = 'sleepTrend';
export const DASHBOARD_AUTO_TILE_SLEEP_TREND_SOURCE = 'sleep-sync';
export const DASHBOARD_AUTO_TILE_POWER_CURVE_ID = DASHBOARD_POWER_CURVE_CYCLING_AUTO_TILE_ID;
export const DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE = DASHBOARD_POWER_CURVE_CYCLING_SOURCE;
export const DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_ID = DASHBOARD_POWER_CURVE_RUNNING_AUTO_TILE_ID;
export const DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE = DASHBOARD_POWER_CURVE_RUNNING_SOURCE;
export const DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_ID: AppDashboardAutoTileId = 'routePreview';
export const DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_SOURCE = 'route-preview';
export const DASHBOARD_AUTO_TILE_CURATED_SOURCE = 'default-curated';
export const DASHBOARD_AUTO_TILE_KPI_SOURCE = 'default-kpi';

export type DashboardDefaultCuratedChartType = Exclude<
  DashboardCuratedChartType,
  typeof DASHBOARD_SLEEP_TREND_CHART_TYPE | typeof DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE | typeof DASHBOARD_HRV_TREND_CHART_TYPE
>;

export type DashboardDefaultCuratedAutoChartType = Exclude<DashboardDefaultCuratedChartType, typeof DASHBOARD_POWER_CURVE_CHART_TYPE>;

export const DASHBOARD_AUTO_TILE_CURATED_ID_BY_CHART_TYPE: Record<DashboardDefaultCuratedChartType, AppDashboardAutoTileId> = {
  [DASHBOARD_RECOVERY_NOW_CHART_TYPE]: 'curatedRecoveryNow',
  [DASHBOARD_FORM_CHART_TYPE]: 'curatedForm',
  [DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE]: 'curatedFreshnessForecast',
  [DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE]: 'curatedIntensityDistribution',
  [DASHBOARD_EFFICIENCY_TREND_CHART_TYPE]: 'curatedEfficiencyTrend',
  [DASHBOARD_CRITICAL_POWER_CHART_TYPE]: 'curatedCriticalPower',
  [DASHBOARD_W_PRIME_CHART_TYPE]: 'curatedWPrime',
  [DASHBOARD_MAXIMUM_POWER_CHART_TYPE]: 'curatedMaximumPower',
  [DASHBOARD_DURABILITY_CHART_TYPE]: 'curatedDurability',

  [DASHBOARD_POWER_CURVE_CHART_TYPE]: DASHBOARD_AUTO_TILE_POWER_CURVE_ID,
};

export const DASHBOARD_AUTO_TILE_RECOVERY_NOW_ID = DASHBOARD_AUTO_TILE_CURATED_ID_BY_CHART_TYPE[DASHBOARD_RECOVERY_NOW_CHART_TYPE];

export const DASHBOARD_AUTO_TILE_KPI_ID_BY_CHART_TYPE: Partial<Record<DashboardKpiChartType, AppDashboardAutoTileId>> = {
  [DASHBOARD_ACWR_KPI_CHART_TYPE]: 'kpiAcwr',
  [DASHBOARD_RAMP_RATE_KPI_CHART_TYPE]: 'kpiRampRate',
  [DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE]: 'kpiMonotonyStrain',
  [DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE]: 'kpiLoadStatus',
  [DASHBOARD_FORM_NOW_KPI_CHART_TYPE]: 'kpiFormNow',
  [DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE]: 'kpiFitnessCtl',
  [DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE]: 'kpiFatigueAtl',
  [DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE]: 'kpiFitnessTrend',
  [DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE]: 'kpiFatigueTrend',
  [DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE]: 'kpiRecoveryDebt',
  [DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE]: 'kpiFormPlus7d',
  [DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE]: 'kpiTrainingBalance',
  [DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE]: 'kpiEasyPercent',
  [DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE]: 'kpiHardPercent',
  [DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE]: 'kpiEfficiencyDelta4w',
};

export interface DashboardAutoTileDescriptor {
  id: AppDashboardAutoTileId;
  source: string;
}

export function buildDashboardSleepTrendAutoTile(
  order: number,
  size: { columns: number; rows: number } = getDefaultDashboardChartTileSizeForChartType(DASHBOARD_SLEEP_TREND_CHART_TYPE),
): TileChartSettingsInterface {
  return {
    name: 'Sleep',
    type: TileTypes.Chart,
    order,
    size,
    chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE as unknown as ChartTypes,
    dataType: 'SleepDuration',
    dataValueType: ChartDataValueTypes.Total,
    dataCategoryType: ChartDataCategoryTypes.DateType,
    dataTimeInterval: TimeIntervals.Daily,
  };
}

export function buildDashboardCuratedAutoTile(
  chartType: DashboardDefaultCuratedChartType,
  order: number,
  size: { columns: number; rows: number } = getDefaultDashboardChartTileSizeForChartType(chartType),
): AppDashboardChartTileSettingsInterface {
  if (chartType === DASHBOARD_RECOVERY_NOW_CHART_TYPE) {
    return {
      name: 'Recovery',
      type: TileTypes.Chart,
      order,
      size,
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE as unknown as ChartTypes,
      dataType: DataRecoveryTime.type,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
    };
  }

  if (chartType === DASHBOARD_FORM_CHART_TYPE) {
    return {
      name: 'Form',
      type: TileTypes.Chart,
      order,
      size,
      chartType: DASHBOARD_FORM_CHART_TYPE as unknown as ChartTypes,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Daily,
      displaySettings: getDefaultDashboardChartTileDisplaySettingsForChartType(DASHBOARD_FORM_CHART_TYPE),
    };
  }

  const chartNameByType: Record<
    Exclude<DashboardDefaultCuratedChartType, typeof DASHBOARD_RECOVERY_NOW_CHART_TYPE | typeof DASHBOARD_FORM_CHART_TYPE>,
    string
  > = {
    [DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE]: 'Freshness Forecast',
    [DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE]: 'Intensity Distribution',
    [DASHBOARD_EFFICIENCY_TREND_CHART_TYPE]: 'Efficiency Trend',
    [DASHBOARD_CRITICAL_POWER_CHART_TYPE]: 'Critical power',
    [DASHBOARD_W_PRIME_CHART_TYPE]: 'W′ capacity',
    [DASHBOARD_MAXIMUM_POWER_CHART_TYPE]: 'Maximum power',
    [DASHBOARD_DURABILITY_CHART_TYPE]: 'Durability',

    [DASHBOARD_POWER_CURVE_CHART_TYPE]: getDashboardPowerCurveScopeDefinition('cycling').label,
  };

  const displaySettings = getDefaultDashboardChartTileDisplaySettingsForChartType(chartType);

  if (chartType === DASHBOARD_POWER_CURVE_CHART_TYPE) {
    return buildDashboardPowerCurveAutoTileForScope('cycling', order, size);
  }

  return {
    name: chartNameByType[chartType],
    type: TileTypes.Chart,
    order,
    size,
    chartType: chartType as unknown as ChartTypes,
    dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
    dataValueType: ChartDataValueTypes.Total,
    dataCategoryType: ChartDataCategoryTypes.DateType,
    dataTimeInterval: TimeIntervals.Weekly,
    ...(displaySettings ? { displaySettings } : {}),
  };
}

export function buildDashboardPowerCurveAutoTile(
  scope: DashboardPowerCurveScope,
  order: number,
  size: { columns: number; rows: number } = getDefaultDashboardChartTileSizeForChartType(DASHBOARD_POWER_CURVE_CHART_TYPE),
): AppDashboardChartTileSettingsInterface {
  return buildDashboardPowerCurveAutoTileForScope(scope, order, size);
}

export function buildDashboardRoutePreviewAutoTile(
  order: number,
  size: { columns: number; rows: number } = getDefaultDashboardMapTileSizeForSource('routes'),
): AppDashboardMapTileSettingsInterface {
  return {
    name: 'Routes',
    type: TileTypes.Map,
    order,
    size,
    mapSource: 'routes',
    mapStyle: 'default',
    mapTheme: MapThemes.Normal,
    mapType: MapTypes.RoadMap,
    showHeatMap: false,
    clusterMarkers: false,
    showRouteEndpointMarkers: true,
  } as AppDashboardMapTileSettingsInterface;
}

export function buildDashboardKpiAutoTile(
  chartType: DashboardKpiChartType,
  order: number,
  size: { columns: number; rows: number } = { columns: 1, rows: 1 },
): TileChartSettingsInterface {
  const definition = getDashboardKpiChartDefinitions().find(candidate => candidate.chartType === chartType);

  return {
    name: definition?.label || `${chartType}`,
    type: TileTypes.Chart,
    order,
    size,
    chartType: chartType as unknown as ChartTypes,
    dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
    dataValueType: ChartDataValueTypes.Total,
    dataCategoryType: ChartDataCategoryTypes.DateType,
    dataTimeInterval: TimeIntervals.Weekly,
  };
}

export function isDashboardSleepTrendTile(tile: TileSettingsInterface | null | undefined): boolean {
  if (!tile || tile.type !== TileTypes.Chart) {
    return false;
  }

  const chartTile = tile as TileChartSettingsInterface;

  return `${chartTile.chartType}` === DASHBOARD_SLEEP_TREND_CHART_TYPE;
}

export function isDashboardActivityCalendarTile(tile: TileSettingsInterface | null | undefined): boolean {
  if (!tile || tile.type !== TileTypes.Chart) {
    return false;
  }

  return `${(tile as TileChartSettingsInterface).chartType}` === DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
}

export function isDashboardCuratedAutoTile(
  tile: TileSettingsInterface | null | undefined,
  chartType: DashboardDefaultCuratedChartType,
): boolean {
  if (!tile || tile.type !== TileTypes.Chart) {
    return false;
  }

  const chartTile = tile as TileChartSettingsInterface;

  return `${chartTile.chartType}` === chartType
    || (
      chartType === DASHBOARD_RECOVERY_NOW_CHART_TYPE
      && chartTile.dataType === DataRecoveryTime.type
    );
}

export function isDashboardKpiAutoTile(
  tile: TileSettingsInterface | null | undefined,
  chartType: DashboardKpiChartType,
): boolean {
  if (!tile || tile.type !== TileTypes.Chart) {
    return false;
  }

  return `${(tile as TileChartSettingsInterface).chartType}` === chartType;
}

export function isDashboardRoutePreviewTile(tile: TileSettingsInterface | null | undefined): boolean {
  return !!tile
    && tile.type === TileTypes.Map
    && (tile as AppDashboardMapTileSettingsInterface).mapSource === 'routes';
}

export function getDashboardAutoTileDescriptorForTile(
  tile: TileSettingsInterface | null | undefined,
): DashboardAutoTileDescriptor | null {
  if (isDashboardActivityCalendarTile(tile)) {
    return {
      id: DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_ID,
      source: DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE,
    };
  }

  if (isDashboardSleepTrendTile(tile)) {
    return {
      id: DASHBOARD_AUTO_TILE_SLEEP_TREND_ID,
      source: DASHBOARD_AUTO_TILE_SLEEP_TREND_SOURCE,
    };
  }

  if (isDashboardRoutePreviewTile(tile)) {
    return {
      id: DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_ID,
      source: DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_SOURCE,
    };
  }

  if (!tile || tile.type !== TileTypes.Chart) {
    return null;
  }

  const chartTile = tile as TileChartSettingsInterface;

  if (`${chartTile.chartType}` === DASHBOARD_POWER_CURVE_CHART_TYPE) {
    const powerCurveScope = resolveDashboardPowerCurveTileScope(chartTile);

    if (powerCurveScope === 'running') {
      return {
        id: DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_ID,
        source: DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE,
      };
    }

    if (powerCurveScope !== 'cycling') {
      return null;
    }

    return {
      id: DASHBOARD_AUTO_TILE_POWER_CURVE_ID,
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    };
  }

  if (chartTile.dataType === DataRecoveryTime.type) {
    return {
      id: DASHBOARD_AUTO_TILE_RECOVERY_NOW_ID,
      source: DASHBOARD_AUTO_TILE_CURATED_SOURCE,
    };
  }

  const chartType = `${chartTile.chartType}` as DashboardDefaultCuratedChartType | DashboardKpiChartType;
  const curatedId = DASHBOARD_AUTO_TILE_CURATED_ID_BY_CHART_TYPE[chartType as DashboardDefaultCuratedChartType];

  if (curatedId) {
    return {
      id: curatedId,
      source: curatedId === DASHBOARD_AUTO_TILE_POWER_CURVE_ID
        ? DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE
        : DASHBOARD_AUTO_TILE_CURATED_SOURCE,
    };
  }

  const kpiId = DASHBOARD_AUTO_TILE_KPI_ID_BY_CHART_TYPE[chartType as DashboardKpiChartType];

  return kpiId ? { id: kpiId, source: DASHBOARD_AUTO_TILE_KPI_SOURCE } : null;
}

export function markDashboardAutoTileAdded(
  dashboardSettings: AppDashboardSettingsInterface,
  id: string,
  source: string,
  timestampMs: number,
  lastQualifiedAtMs = timestampMs,
): void {
  const autoTiles = ensureDashboardAutoTiles(dashboardSettings);
  autoTiles[id] = {
    state: 'added',
    addedAt: timestampMs,
    lastQualifiedAt: lastQualifiedAtMs,
    source,
  };
}

export function markDashboardAutoTileDismissed(
  dashboardSettings: AppDashboardSettingsInterface,
  id: string,
  source: string,
  timestampMs: number,
): void {
  const autoTiles = ensureDashboardAutoTiles(dashboardSettings);
  autoTiles[id] = {
    state: 'dismissed',
    dismissedAt: timestampMs,
    source,
  };
}

export function ensureDashboardAutoTiles(
  dashboardSettings: AppDashboardSettingsInterface,
): Record<string, AppDashboardAutoTileState | undefined> {
  dashboardSettings.autoTiles = dashboardSettings.autoTiles || {};

  return dashboardSettings.autoTiles as Record<string, AppDashboardAutoTileState | undefined>;
}
