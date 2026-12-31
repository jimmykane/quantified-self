import { describe, expect, it, beforeEach, vi } from 'vitest';
import { BehaviorSubject, of } from 'rxjs';
import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes,
  ActivityTypes,
  AppThemes,
  DataDistance,
  DataDuration,
  DataEnergy,
  DataHeartRateAvg,
  DataSpeedAvg,
  DataSpeedAvgKilometersPerHour,
  DataSpeedAvgMilesPerHour,
  DataSpeedAvgFeetPerSecond,
  DataSpeedAvgMetersPerMinute,
  DataSpeedAvgFeetPerMinute,
  DataSpeedAvgKnots,
  DataSpeedMin,
  DataSpeedMinKilometersPerHour,
  DataSpeedMinMilesPerHour,
  DataSpeedMinFeetPerSecond,
  DataSpeedMinMetersPerMinute,
  DataSpeedMinFeetPerMinute,
  DataSpeedMinKnots,
  DataSpeedMax,
  DataSpeedMaxKilometersPerHour,
  DataSpeedMaxMilesPerHour,
  DataSpeedMaxFeetPerSecond,
  DataSpeedMaxMetersPerMinute,
  DataSpeedMaxFeetPerMinute,
  DataSpeedMaxKnots,
  SpeedUnits,
  DataStrokeRateAvg,
  DataStrokeRateMax,
  DataStrokeRateMin,
  TileTypes,
  TimeIntervals,
} from '@sports-alliance/sports-lib';
import { DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE } from '../../../helpers/dashboard-form.helper';
import {
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
  DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
  DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE,
  DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
  DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE,
  DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
  DASHBOARD_FORM_CHART_TYPE,
  DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
  DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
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
  RETIRED_DASHBOARD_READINESS_CONFIDENCE_KPI_CHART_TYPE,
} from '../../../helpers/dashboard-special-chart-types';
import {
  buildDashboardManagerPresetTile,
  DASHBOARD_MANAGER_PRESET_IDS,
  type DashboardManagerPresetDefinition,
  getDashboardManagerPresetDefinitions,
} from '../../../helpers/dashboard-manager-presets.helper';
import {
  cloneDashboardTileDefaultSize,
  DASHBOARD_DEFAULT_TILE_SIZE,
  getDefaultDashboardChartTileSizeForChartType,
  getDefaultDashboardMapTileSizeForSource,
} from '../../../helpers/dashboard-tile-default-size.helper';
import { AppUserUtilities } from '../../../utils/app.user.utilities';
import {
  createDashboardDerivedMetricsMissingState,
} from '../../../services/dashboard-derived-metrics.service';
import {
  DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE,
  DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_SOURCE,
  DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
  DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE,
} from '../../../helpers/dashboard-auto-tile.helper';
import { getDashboardPowerCurveActivityTypes } from '../../../helpers/dashboard-power-curve-scope.helper';
import { DashboardTileConfiguration } from './dashboard-tile-configuration';

function createUser(tiles: any[] = []): any {
  return {
    uid: 'user-1',
    settings: {
      appSettings: {
        theme: AppThemes.Dark,
        themePreference: AppThemes.Dark,
      },
      unitSettings: {
        speedUnits: [],
      },
      dashboardSettings: {
        tiles,
      },
    },
  };
}

function dashboardTileSignature(tile: any): Record<string, unknown> {
  return tile?.type === TileTypes.Map
    ? {
      type: tile.type,
      mapSource: tile.mapSource,
      mapStyle: tile.mapStyle,
      clusterMarkers: tile.clusterMarkers,
      size: tile.size,
    }
    : {
      type: tile.type,
      chartType: `${tile.chartType}`,
      dataType: tile.dataType,
      dataValueType: tile.dataValueType,
      dataCategoryType: tile.dataCategoryType,
      dataTimeInterval: tile.dataTimeInterval,
      size: tile.size,
    };
}

function getExpectedPresetDefaultSize(definition: DashboardManagerPresetDefinition): { columns: number; rows: number } {
  if (definition.category === 'map') {
    return getDefaultDashboardMapTileSizeForSource(definition.mapSource);
  }

  if (definition.category === 'curated') {
    return getDefaultDashboardChartTileSizeForChartType(definition.curatedChartType);
  }

  return cloneDashboardTileDefaultSize(DASHBOARD_DEFAULT_TILE_SIZE);
}

function expectDashboardSettingsOnlyWrite(
  userServiceMock: { updateUserProperties: ReturnType<typeof vi.fn> },
  dialogData: { user: any },
  callIndex = 0,
  includeToday = false,
): void {
  const dashboardSettings = dialogData.user.settings.dashboardSettings;

  const dashboardSettingsPatch: Record<string, unknown> = {
    tiles: dashboardSettings.tiles || [],
    showTodaySummary: dashboardSettings.showTodaySummary !== false,
  };

  if (dashboardSettings.autoTiles !== undefined) {
    dashboardSettingsPatch.autoTiles = dashboardSettings.autoTiles;
  }

  if (dashboardSettings.dismissedCuratedRecoveryNowTile !== undefined) {
    dashboardSettingsPatch.dismissedCuratedRecoveryNowTile = dashboardSettings.dismissedCuratedRecoveryNowTile;
  }

  if (includeToday) dashboardSettingsPatch.today = dashboardSettings.today;
  expect(userServiceMock.updateUserProperties.mock.calls[callIndex]).toEqual([
    dialogData.user,
    {
      settings: {
        dashboardSettings: dashboardSettingsPatch,
      },
    },
  ]);
  expect(userServiceMock.updateUserProperties.mock.calls[callIndex][1].settings.appSettings).toBeUndefined();
  expect(userServiceMock.updateUserProperties.mock.calls[callIndex][1].settings.unitSettings).toBeUndefined();
  expect(userServiceMock.updateUserProperties.mock.calls[callIndex][1].settings.dashboardSettings.eventTableFilters).toBeUndefined();
}

describe('DashboardTileConfiguration', () => {
  let component: DashboardTileConfiguration;
  let userServiceMock: { updateUserProperties: ReturnType<typeof vi.fn> };
  let dialogRefMock: { close: ReturnType<typeof vi.fn> };
  let dialogMock: { open: ReturnType<typeof vi.fn> };
  let sleepEligibilitySubject: BehaviorSubject<any[]>;
  let sleepServiceMock: { watchForDashboard: ReturnType<typeof vi.fn> };
  let eventServiceMock: { getEventSummariesBy: ReturnType<typeof vi.fn> };
  let routeServiceMock: { watchHasAnyRoutePreview: ReturnType<typeof vi.fn> };
  let derivedMetricsServiceMock: { watch: ReturnType<typeof vi.fn> };

  let hapticsMock: {
    selection: ReturnType<typeof vi.fn>;
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };

  let dialogData: {
    user: any;
    initialMode?: 'add' | 'edit';
    initialEditTileOrder?: number | null;
    previewTodaySummaryVisibility?: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    dialogData = {
      user: createUser([
        {
          type: TileTypes.Chart,
          order: 0,
          name: 'Distance',
          chartType: ChartTypes.ColumnsVertical,
          dataType: DataDistance.type,
          dataValueType: ChartDataValueTypes.Total,
          dataCategoryType: ChartDataCategoryTypes.DateType,
          dataTimeInterval: TimeIntervals.Auto,
          size: { columns: 1, rows: 1 },
        },
      ]),
    };
    userServiceMock = {
      updateUserProperties: vi.fn().mockResolvedValue(true),
    };
    dialogRefMock = {
      close: vi.fn(),
    };
    dialogMock = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of(false),
      }),
    };
    sleepEligibilitySubject = new BehaviorSubject<any[]>([]);
    sleepServiceMock = {
      watchForDashboard: vi.fn().mockReturnValue(sleepEligibilitySubject.asObservable()),
    };
    eventServiceMock = {
      getEventSummariesBy: vi.fn().mockReturnValue(of([])),
    };
    routeServiceMock = {
      watchHasAnyRoutePreview: vi.fn().mockReturnValue(of(false)),
    };
    derivedMetricsServiceMock = {
      watch: vi.fn().mockReturnValue(of(createDashboardDerivedMetricsMissingState())),
    };
    hapticsMock = {
      selection: vi.fn(),
      success: vi.fn(),
      error: vi.fn(),
    };

    component = new DashboardTileConfiguration(dialogData, dialogRefMock, dialogMock as never,
      userServiceMock as never, hapticsMock as never);
    component.initialize();
  });

  it.each([
    [SpeedUnits.MetersPerSecond, [DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type]],
    [SpeedUnits.KilometersPerHour, [DataSpeedAvgKilometersPerHour.type, DataSpeedMinKilometersPerHour.type, DataSpeedMaxKilometersPerHour.type]],
    [SpeedUnits.MilesPerHour, [DataSpeedAvgMilesPerHour.type, DataSpeedMinMilesPerHour.type, DataSpeedMaxMilesPerHour.type]],
    [SpeedUnits.FeetPerSecond, [DataSpeedAvgFeetPerSecond.type, DataSpeedMinFeetPerSecond.type, DataSpeedMaxFeetPerSecond.type]],
    ['Speed in meters per minute', [DataSpeedAvgMetersPerMinute.type, DataSpeedMinMetersPerMinute.type, DataSpeedMaxMetersPerMinute.type]],
    ['Speed in feet per minute', [DataSpeedAvgFeetPerMinute.type, DataSpeedMinFeetPerMinute.type, DataSpeedMaxFeetPerMinute.type]],
    [SpeedUnits.Knots, [DataSpeedAvgKnots.type, DataSpeedMinKnots.type, DataSpeedMaxKnots.type]],
  ] as const)('uses canonical speed statistics for %s', (speedUnit, expected) => {
    dialogData.user.settings.unitSettings.speedUnits = [speedUnit];
    component.initialize();
    expect(component.dataGroups.find(group => group.name === 'Speed')?.data).toEqual(expected);
  });

  it('retains preference order for multiple speed units', () => {
    dialogData.user.settings.unitSettings.speedUnits = [SpeedUnits.MilesPerHour, SpeedUnits.MetersPerSecond];
    component.initialize();
    expect(component.dataGroups.find(group => group.name === 'Speed')?.data).toEqual([
      DataSpeedAvgMilesPerHour.type, DataSpeedMinMilesPerHour.type, DataSpeedMaxMilesPerHour.type,
      DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type,
    ]);
  });

  it('keeps baseline groups when a stored speed unit is unsupported', () => {
    dialogData.user.settings.unitSettings.speedUnits = [SpeedUnits.MilesPerHour, 'unsupported'];
    component.initialize();
    expect(component.dataGroups.some(group => group.name === 'Speed')).toBe(false);
    expect(component.dataGroups.some(group => group.name === 'Heart Rate')).toBe(true);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
    expect(component.curatedChartDefinitions.map(definition => definition.chartType)).toEqual([
      'CriticalPowerHistory', 'WPrimeHistory', 'MaximumPowerHistory', 'DurabilityTrend',
      DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      DASHBOARD_FORM_CHART_TYPE,
      DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
      DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
      DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
      DASHBOARD_SLEEP_TREND_CHART_TYPE,
      DASHBOARD_HRV_TREND_CHART_TYPE,
      DASHBOARD_POWER_CURVE_CHART_TYPE,
    ]);
    expect(component.presetDefinitions.map(definition => definition.id)).toContain(DASHBOARD_MANAGER_PRESET_IDS.CURATED_SLEEP);
    expect(component.kpiChartDefinitions.map(definition => definition.chartType)).toEqual([
      DASHBOARD_ACWR_KPI_CHART_TYPE,
      DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
      DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE,
      DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE,
      DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
      DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
      DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
      DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE,
      DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE,
      DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
      DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
      DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
      DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
      DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE,
      DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
      DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
      DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE,
    ]);
  });

  it('offers canonical Stroke Rate summary metrics', () => {
    expect(component.dataGroups).toContainEqual({
      name: 'Stroke Rate',
      data: [
        DataStrokeRateMax.type,
        DataStrokeRateMin.type,
        DataStrokeRateAvg.type,
      ],
    });
  });

  it('adds a custom chart and persists dashboard settings', async () => {
    component.mode = 'add';
    component.category = 'custom';
    component.customChartType = ChartTypes.Pie;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.customDataValueType = ChartDataValueTypes.Maximum;
    component.customTimeInterval = TimeIntervals.Monthly;
    component.customEventRange = '30d';
    component.customEventActivityTypes = [ActivityTypes.Running];

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1].chartType).toBe(ChartTypes.Pie);
    expect(tiles[1].dataType).toBe(DataDistance.type);
    expect(tiles[1].dataValueType).toBe(ChartDataValueTypes.Total);
    expect(tiles[1].eventFilters).toEqual({
      range: '30d',
      activityTypes: [ActivityTypes.Running],
    });
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData);
    expect(hapticsMock.success).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).toHaveBeenCalledWith({ saved: true });
  });

  it('adds a map tile and persists map settings', async () => {
    component.mode = 'add';
    component.category = 'map' as any;
    component.mapStyle = 'satellite';
    component.mapClusterMarkers = false;
    component.mapEventRange = '1y';
    component.mapEventActivityTypes = [ActivityTypes.Cycling];

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1].type).toBe(TileTypes.Map);
    expect(tiles[1].mapSource).toBe('events');
    expect(tiles[1].mapStyle).toBe('satellite');
    expect(tiles[1].clusterMarkers).toBe(false);
    expect(tiles[1].eventFilters).toEqual({
      range: '1y',
      activityTypes: [ActivityTypes.Cycling],
    });
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('adds a routes map tile without event filters', async () => {
    component.mode = 'add';
    component.category = 'map' as any;
    component.mapSource = 'routes';
    component.mapStyle = 'default';
    component.mapClusterMarkers = true;
    component.mapShowRouteEndpointMarkers = false;
    component.mapEventRange = '1y';
    component.mapEventActivityTypes = [ActivityTypes.Cycling];

    await component.save();

    const tile = dialogData.user.settings.dashboardSettings.tiles[1];
    expect(tile).toMatchObject({
      name: 'Routes',
      type: TileTypes.Map,
      mapSource: 'routes',
      mapStyle: 'default',
      size: { columns: 2, rows: 1 },
      clusterMarkers: false,
      showHeatMap: false,
      showRouteEndpointMarkers: false,
    });
    expect(tile.eventFilters).toBeUndefined();
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('adds a KPI tile with fixed derived settings', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      kpiRampRate: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: 'default-kpi',
      },
    };
    component.mode = 'add';
    component.category = 'kpi' as any;
    component.kpiChartType = DASHBOARD_RAMP_RATE_KPI_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.kpiRampRate).toMatchObject({
      state: 'added',
      source: 'default-kpi',
    });
  });

  it('adds freshness forecast curated tile with one-column default size', async () => {
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
  });

  it('adds regular curated charts with one-column default size', async () => {
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_RECOVERY_NOW_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
  });

  it('marks regular curated auto-tile state added when manually adding a dismissed curated chart', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      curatedIntensityDistribution: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: 'default-curated',
      },
    };
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.curatedIntensityDistribution).toMatchObject({
      state: 'added',
      source: 'default-curated',
    });
  });

  it('adds Cycling Power Curve with its event-backed curated defaults', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      powerCurve: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
      },
    };
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_POWER_CURVE_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      name: 'Cycling Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      size: { columns: 2, rows: 1 },
      eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('cycling') },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.powerCurve).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    });
  });

  it('adds curated Form with a wide one-row default size', async () => {
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_FORM_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      name: 'Form',
      chartType: DASHBOARD_FORM_CHART_TYPE,
      size: { columns: 2, rows: 1 },
    });
  });

  it('adds HRV without altering Sleep automatic tile state and prevents a duplicate', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = { sleepTrend: { state: 'dismissed', dismissedAt: 123, source: 'sleep-sync' } };
    component.mode = 'add'; component.category = 'curated'; component.curatedChartType = DASHBOARD_HRV_TREND_CHART_TYPE;
    await component.save();
    expect(dialogData.user.settings.dashboardSettings.tiles.at(-1)).toMatchObject({ chartType: DASHBOARD_HRV_TREND_CHART_TYPE, name: 'HRV', size: { columns: 1, rows: 1 } });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.sleepTrend.state).toBe('dismissed');
    expect(component.isCuratedOptionDisabled(DASHBOARD_HRV_TREND_CHART_TYPE)).toBe(true);
  });

  it('marks Sleep Trend auto-tile state added when manually adding Sleep Trend', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      sleepTrend: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: 'sleep-sync',
      },
    };
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_SLEEP_TREND_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.sleepTrend).toMatchObject({
      state: 'added',
      source: 'sleep-sync',
    });
  });

  it('marks Activity Calendar auto-tile state added when manually restoring it', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      activityCalendar: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE,
      },
    };
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE as any;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      size: { columns: 4, rows: 1 },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.activityCalendar).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE,
    });
  });

  it('marks Sleep Trend auto-tile state dismissed when replacing it with another tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Sleep',
      chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE,
      dataType: 'SleepDuration',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];
    dialogData.user.settings.dashboardSettings.autoTiles = {
      sleepTrend: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'sleep-sync',
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_FORM_CHART_TYPE as any;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(1);
    expect(tiles[0].chartType).toBe(DASHBOARD_FORM_CHART_TYPE);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.sleepTrend).toMatchObject({
      state: 'dismissed',
      source: 'sleep-sync',
    });
  });

  it('marks KPI auto-tile state dismissed when replacing it with another tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'ACWR',
      chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
    }];
    dialogData.user.settings.dashboardSettings.autoTiles = {
      kpiAcwr: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'default-kpi',
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(1);
    expect(tiles[0].chartType).toBe(ChartTypes.ColumnsVertical);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.kpiAcwr).toMatchObject({
      state: 'dismissed',
      source: 'default-kpi',
    });
  });

  it('marks regular curated auto-tile state dismissed when replacing it with another tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Intensity Distribution',
      chartType: DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
    }];
    dialogData.user.settings.dashboardSettings.autoTiles = {
      curatedIntensityDistribution: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'default-curated',
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(1);
    expect(tiles[0].chartType).toBe(ChartTypes.ColumnsVertical);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.curatedIntensityDistribution).toMatchObject({
      state: 'dismissed',
      source: 'default-curated',
    });
  });

  it('marks Power Curve auto-tile state dismissed when replacing it with another tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Cycling Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '90d', activityTypes: [] },
    }];
    dialogData.user.settings.dashboardSettings.autoTiles = {
      powerCurve: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(1);
    expect(tiles[0].chartType).toBe(ChartTypes.ColumnsVertical);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.powerCurve).toMatchObject({
      state: 'dismissed',
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    });
  });

  it('normalizes edited Cycling Power Curve filters to derived scope defaults', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Cycling Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '30d', activityTypes: [ActivityTypes.Cycling] },
    }];
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_POWER_CURVE_CHART_TYPE as any;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles[0]).toMatchObject({
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('cycling') },
    });
  });

  it('preserves Running Power Curve scope while normalizing derived filters when Cycling exists', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [
      {
        type: TileTypes.Chart,
        order: 0,
        name: 'Cycling Power Curve',
        chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
        dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
        dataValueType: ChartDataValueTypes.Total,
        dataCategoryType: ChartDataCategoryTypes.DateType,
        dataTimeInterval: TimeIntervals.Weekly,
        size: { columns: 1, rows: 1 },
        eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('cycling') },
      },
      {
        type: TileTypes.Chart,
        order: 1,
        name: 'Running Power Curve',
        chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
        dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
        dataValueType: ChartDataValueTypes.Total,
        dataCategoryType: ChartDataCategoryTypes.DateType,
        dataTimeInterval: TimeIntervals.Weekly,
        size: { columns: 1, rows: 1 },
        eventFilters: { range: '30d', activityTypes: [ActivityTypes.Running] },
      },
    ];
    component.initialize();
    component.onModeChange('edit');
    component.onEditTileSelectionChange(1);

    expect(component.isSaveDisabled).toBe(false);

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles[1]).toMatchObject({
      name: 'Running Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('running') },
    });
  });

  it('marks Recovery auto-tile and legacy recovery state dismissed when replacing Recovery', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Recovery',
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      dataType: 'Recovery Time',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    }];
    dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile = false;
    dialogData.user.settings.dashboardSettings.autoTiles = {
      curatedRecoveryNow: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'default-curated',
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.curatedRecoveryNow).toMatchObject({
      state: 'dismissed',
      source: 'default-curated',
    });
  });

  it('preserves existing Sleep Trend auto-tile metadata when saving an unrelated tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Sleep',
      chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE,
      dataType: 'SleepDuration',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }, {
      type: TileTypes.Chart,
      order: 1,
      name: 'Distance',
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    }];
    dialogData.user.settings.dashboardSettings.autoTiles = {
      sleepTrend: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        lastQualifiedAt: 1_777_000_000_000,
        source: 'sleep-sync',
      },
    };
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 1;
    component.category = 'custom';
    component.customChartType = ChartTypes.LinesVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Weekly;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.autoTiles.sleepTrend).toEqual({
      state: 'added',
      addedAt: 1_777_000_000_000,
      lastQualifiedAt: 1_777_000_000_000,
      source: 'sleep-sync',
    });
  });

  it('applies freshness forecast curated preset with one-column default size', async () => {
    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('curated');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CURATED_FRESHNESS_FORECAST);

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
  });

  it('applies regular curated presets with one-column default size', async () => {
    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('curated');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CURATED_RECOVERY);

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      size: { columns: 1, rows: 1 },
    });
  });

  it('applies Cycling Power Curve preset with its event-backed curated defaults', async () => {
    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('curated');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CURATED_POWER_CURVE);

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      name: 'Cycling Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      size: { columns: 2, rows: 1 },
      eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('cycling') },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.powerCurve).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    });
  });

  it('applies Running Power Curve preset independently from Cycling Power Curve', async () => {
    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('curated');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CURATED_RUNNING_POWER_CURVE);

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      name: 'Running Power Curve',
      chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
      size: { columns: 2, rows: 1 },
      eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('running') },
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.runningPowerCurve).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE,
    });
  });

  it('filters manual KPI options by selected KPI group', () => {
    component.category = 'kpi' as any;
    component.onKpiGroupChange('readiness');

    expect(component.filteredKpiChartDefinitions.map(definition => definition.chartType)).toEqual([
      DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE,
      DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
      DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
      DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
      DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
      DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
    ]);

    component.onKpiGroupChange('execution');
    expect(component.filteredKpiChartDefinitions.map(definition => definition.chartType)).toEqual([
      DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
      DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
      DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE,
      DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
      DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
      DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE,
    ]);
  });

  it('filters KPI presets by selected KPI group', () => {
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('kpi');
    component.onPresetKpiGroupChange('readiness');

    expect(component.filteredPresetDefinitions.map(definition => definition.id)).toEqual([
      DASHBOARD_MANAGER_PRESET_IDS.KPI_LOAD_STATUS,
      DASHBOARD_MANAGER_PRESET_IDS.KPI_FORM_NOW,
      DASHBOARD_MANAGER_PRESET_IDS.KPI_FITNESS_CTL,
      DASHBOARD_MANAGER_PRESET_IDS.KPI_FATIGUE_ATL,
      DASHBOARD_MANAGER_PRESET_IDS.KPI_RECOVERY_DEBT,
      DASHBOARD_MANAGER_PRESET_IDS.KPI_FORM_PLUS_7D,
    ]);
  });

  it('keeps an explicitly empty saved dashboard empty while defaults include the calendar', () => {
    dialogData.user.settings.dashboardSettings.tiles = [];

    expect(AppUserUtilities.getDefaultUserDashboardTiles()).toEqual([
      expect.objectContaining({ name: 'Weekly Training Time' }),
      expect.objectContaining({ chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE }),
    ]);
    expect(component.dashboardTiles).toEqual([]);
    expect(component.isAddAllDisabled).toBe(false);
    expect(component.isRemoveAllDisabled).toBe(false);
  });

  it('persists Today summary visibility independently from dashboard tiles', async () => {
    dialogData.previewTodaySummaryVisibility = vi.fn();

    await component.onTodaySummaryVisibilityChange(false);

    expect(component.showTodaySummary).toBe(false);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(dialogData.previewTodaySummaryVisibility).toHaveBeenCalledWith(false);
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData);
    expect(hapticsMock.success).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalled();

    component.close();

    expect(dialogRefMock.close).toHaveBeenCalledWith({ saved: true });
  });

  it('ignores unchanged Calendar visibility and repeated show requests without feedback or duplicates', async () => {
    await component.onCalendarVisibilityChange(false);
    expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
    expect(hapticsMock.selection).not.toHaveBeenCalled();
    await component.onCalendarVisibilityChange(true);
    await component.onCalendarVisibilityChange(true);
    expect(dialogData.user.settings.dashboardSettings.tiles.filter(tile => tile.chartType === DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE)).toHaveLength(1);
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledOnce();
    expect(hapticsMock.selection).toHaveBeenCalledOnce(); expect(hapticsMock.success).toHaveBeenCalledOnce();
  });

  it('restores Today summary visibility when its save fails', async () => {
    dialogData.user.settings.dashboardSettings.showTodaySummary = true;
    dialogData.previewTodaySummaryVisibility = vi.fn();
    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));

    await component.onTodaySummaryVisibilityChange(false);

    expect(component.saveError).toBe('Could not save dashboard settings. Please try again.');
    expect(component.showTodaySummary).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(true);
    expect(dialogData.previewTodaySummaryVisibility.mock.calls).toEqual([[false], [true]]);
    expect(hapticsMock.error).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalled();
  });

  it('adds every available dashboard manager preset tile when adding all', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [];

    await component.addAllTiles();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;

    const presetTiles = getDashboardManagerPresetDefinitions()
      .map((definition, index) => buildDashboardManagerPresetTile({
        presetId: definition.id,
        order: index,
        size: getExpectedPresetDefaultSize(definition),
      }));

    expect(tiles).toHaveLength(presetTiles.length);
    expect(tiles.map(dashboardTileSignature)).toEqual(presetTiles.map(dashboardTileSignature));
    expect(tiles.filter((tile: any) => tile.type === TileTypes.Map)).toHaveLength(2);
    expect(tiles.some((tile: any) => tile.type === TileTypes.Map && tile.mapSource === 'events')).toBe(true);
    expect(tiles.some((tile: any) => tile.type === TileTypes.Map && tile.mapSource === 'routes')).toBe(true);
    expect(tiles.find((tile: any) => tile.type === TileTypes.Map && tile.mapSource === 'events')?.size).toEqual({ columns: 1, rows: 1 });
    expect(tiles.find((tile: any) => tile.type === TileTypes.Map && tile.mapSource === 'routes')?.size).toEqual({ columns: 2, rows: 1 });
    expect(tiles.some((tile: any) => tile.chartType === DASHBOARD_ACWR_KPI_CHART_TYPE)).toBe(true);
    expect(tiles.some((tile: any) => tile.chartType === DASHBOARD_RAMP_RATE_KPI_CHART_TYPE)).toBe(true);
    expect(tiles.some((tile: any) => tile.chartType === DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE)).toBe(true);
    expect(tiles.filter((tile: any) => tile.chartType === DASHBOARD_POWER_CURVE_CHART_TYPE)).toHaveLength(2);
    expect(tiles.some((tile: any) => tile.dataType === DataEnergy.type)).toBe(true);
    expect(tiles.some((tile: any) => tile.dataType === DataHeartRateAvg.type)).toBe(true);
    expect(tiles.some((tile: any) => tile.chartType === DASHBOARD_SLEEP_TREND_CHART_TYPE)).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.kpiAcwr).toMatchObject({
      state: 'added',
      source: 'default-kpi',
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.powerCurve).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.runningPowerCurve).toMatchObject({
      state: 'added',
      source: DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE,
    });
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData);
    expect(dialogRefMock.close).toHaveBeenCalledWith({ saved: true });
  });

  it('restores the Today summary from Add everything when all tiles already exist', async () => {
    dialogData.user.settings.dashboardSettings.tiles = getDashboardManagerPresetDefinitions()
      .map((definition, index) => buildDashboardManagerPresetTile({
        presetId: definition.id,
        order: index,
        size: getExpectedPresetDefaultSize(definition),
      }));
    dialogData.user.settings.dashboardSettings.showTodaySummary = false;
    component.showTodaySummary = false;

    expect(component.isAddAllDisabled).toBe(false);

    await component.addAllTiles();

    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(true);
    expect(component.showTodaySummary).toBe(true);
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData);
    expect(dialogRefMock.close).toHaveBeenCalledWith({ saved: true });
  });

  it('confirms the starter reset without reading chart data', async () => {
    dialogMock.open.mockReturnValueOnce({ afterClosed: () => of(true) });
    await component.resetToDefault();
    expect(dialogMock.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ title: 'Reset to starter dashboard?' }) }));
    expect(dialogData.user.settings.dashboardSettings.tiles.map(tile => tile.name)).toEqual(['Weekly Training Time', 'Calendar']);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(true);
    expect(eventServiceMock.getEventSummariesBy).not.toHaveBeenCalled();
    expect(sleepServiceMock.watchForDashboard).not.toHaveBeenCalled();
    expect(routeServiceMock.watchHasAnyRoutePreview).not.toHaveBeenCalled();
    expect(derivedMetricsServiceMock.watch).not.toHaveBeenCalled();
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData, 0, true);
    expect(dialogData.user.settings.dashboardSettings.today.metrics).toEqual(['load', 'sleep']);
  });

  it('keeps the layout when reset is cancelled', async () => {
    const before = structuredClone(dialogData.user.settings.dashboardSettings);
    await component.resetToDefault();
    expect(dialogData.user.settings.dashboardSettings).toEqual(before);
    expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
    expect(hapticsMock.success).not.toHaveBeenCalled();
  });

  it('restores dashboard settings when resetting to default fails', async () => {
    dialogMock.open.mockReturnValueOnce({ afterClosed: () => of(true) });
    const dashboardSettings = dialogData.user.settings.dashboardSettings;
    dashboardSettings.showTodaySummary = false;
    component.showTodaySummary = false;
    dashboardSettings.autoTiles = {
      kpiAcwr: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: 'default-kpi',
      },
    };

    const originalTiles = dashboardSettings.tiles.map((tile: any) => ({
      ...tile,
      size: tile.size ? { ...tile.size } : tile.size,
    }));

    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));

    await component.resetToDefault();

    expect(component.saveError).toBe('Could not save dashboard settings. Please try again.');
    expect(dashboardSettings.tiles).toStrictEqual(originalTiles);
    expect(dashboardSettings.showTodaySummary).toBe(false);
    expect(component.showTodaySummary).toBe(false);
    expect(dashboardSettings.autoTiles.kpiAcwr).toEqual({
      state: 'dismissed',
      dismissedAt: 1_777_000_000_000,
      source: 'default-kpi',
    });
    expect(hapticsMock.error).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('restores absent auto-tile metadata when resetting a legacy dashboard fails', async () => {
    dialogMock.open.mockReturnValueOnce({ afterClosed: () => of(true) });
    const dashboardSettings = dialogData.user.settings.dashboardSettings;

    const recoveryTile = buildDashboardManagerPresetTile({
      presetId: DASHBOARD_MANAGER_PRESET_IDS.CURATED_RECOVERY,
      order: 0,
      size: getExpectedPresetDefaultSize(
        getDashboardManagerPresetDefinitions()
          .find(definition => definition.id === DASHBOARD_MANAGER_PRESET_IDS.CURATED_RECOVERY)!,
      ),
    });

    dashboardSettings.tiles = [recoveryTile];
    delete dashboardSettings.autoTiles;
    delete dashboardSettings.dismissedCuratedRecoveryNowTile;
    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));

    await component.resetToDefault();

    expect(dashboardSettings.tiles).toStrictEqual([recoveryTile]);
    expect(dashboardSettings).not.toHaveProperty('autoTiles');
    expect(dashboardSettings).not.toHaveProperty('dismissedCuratedRecoveryNowTile');
  });

  it('removes a retired Readiness Signals preview tile and compacts orders on the next settings save', async () => {
    const dashboardSettings = dialogData.user.settings.dashboardSettings;
    dashboardSettings.tiles = [
      {
        type: TileTypes.Chart,
        order: 4,
        chartType: RETIRED_DASHBOARD_READINESS_CONFIDENCE_KPI_CHART_TYPE,
        size: { columns: 1, rows: 1 },
      },
      {
        type: TileTypes.Chart,
        order: 9,
        chartType: ChartTypes.ColumnsVertical,
        dataType: DataDistance.type,
        dataValueType: ChartDataValueTypes.Total,
        dataCategoryType: ChartDataCategoryTypes.DateType,
        size: { columns: 1, rows: 1 },
      },
    ];

    await (component as any).persistDashboardSettings(dashboardSettings);

    expect(dashboardSettings.tiles).toHaveLength(1);
    expect(dashboardSettings.tiles[0]).toMatchObject({
      chartType: ChartTypes.ColumnsVertical,
      order: 0,
    });
    expect(userServiceMock.updateUserProperties).toHaveBeenLastCalledWith(
      dialogData.user,
      expect.objectContaining({
        settings: expect.objectContaining({
          dashboardSettings: expect.objectContaining({ tiles: dashboardSettings.tiles }),
        }),
      }),
    );
  });

  it('restores dashboard settings when adding all fails', async () => {
    dialogData.user.settings.dashboardSettings.autoTiles = {
      kpiAcwr: {
        state: 'dismissed',
        dismissedAt: 1_777_000_000_000,
        source: 'default-kpi',
      },
    };

    const originalTiles = dialogData.user.settings.dashboardSettings.tiles.map((tile: any) => ({
      ...tile,
      size: tile.size ? { ...tile.size } : tile.size,
    }));

    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));

    await component.addAllTiles();

    expect(component.saveError).toBe('Could not save dashboard settings. Please try again.');
    expect(dialogData.user.settings.dashboardSettings.tiles).toStrictEqual(originalTiles);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.kpiAcwr).toEqual({
      state: 'dismissed',
      dismissedAt: 1_777_000_000_000,
      source: 'default-kpi',
    });
    expect(hapticsMock.error).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('removes all dashboard tiles after confirmation and dismisses auto tiles', async () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Chart,
      order: 1,
      name: 'Recovery',
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      dataType: 'Recovery Time',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    });
    dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile = false;
    dialogData.user.settings.dashboardSettings.autoTiles = {
      curatedRecoveryNow: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'default-curated',
      },
    };
    dialogMock.open.mockReturnValueOnce({
      afterClosed: () => of(true),
    });

    await component.removeAllTiles();

    expect(dialogData.user.settings.dashboardSettings.tiles).toEqual([]);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBe(false);
    expect(dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.activityCalendar).toMatchObject({
      state: 'dismissed',
      source: DASHBOARD_AUTO_TILE_ACTIVITY_CALENDAR_SOURCE,
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.sleepTrend).toMatchObject({
      state: 'dismissed',
      source: 'sleep-sync',
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.routePreview).toMatchObject({
      state: 'dismissed',
      source: DASHBOARD_AUTO_TILE_ROUTE_PREVIEW_SOURCE,
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.curatedRecoveryNow).toMatchObject({
      state: 'dismissed',
      source: 'default-curated',
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.powerCurve).toMatchObject({
      state: 'dismissed',
      source: DASHBOARD_AUTO_TILE_POWER_CURVE_SOURCE,
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.runningPowerCurve).toMatchObject({
      state: 'dismissed',
      source: DASHBOARD_AUTO_TILE_RUNNING_POWER_CURVE_SOURCE,
    });
    expect(dialogData.user.settings.dashboardSettings.autoTiles.kpiAcwr).toMatchObject({
      state: 'dismissed',
      source: 'default-kpi',
    });
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
    expectDashboardSettingsOnlyWrite(userServiceMock, dialogData);
    expect(hapticsMock.success).toHaveBeenCalledTimes(1);
    expect(component.isRemoveAllDisabled).toBe(true);
    expect(component.isAddAllDisabled).toBe(false);
    expect(dialogRefMock.close).toHaveBeenCalledWith({ saved: true });
  });

  it('keeps dashboard tiles when remove all is cancelled', async () => {
    dialogMock.open.mockReturnValueOnce({
      afterClosed: () => of(false),
    });

    await component.removeAllTiles();

    expect(dialogData.user.settings.dashboardSettings.tiles).toHaveLength(1);
    expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('restores dashboard settings when removing all fails', async () => {
    dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile = false;
    dialogData.user.settings.dashboardSettings.autoTiles = {
      curatedRecoveryNow: {
        state: 'added',
        addedAt: 1_777_000_000_000,
        source: 'default-curated',
      },
    };

    const originalTiles = dialogData.user.settings.dashboardSettings.tiles.map((tile: any) => ({
      ...tile,
      size: tile.size ? { ...tile.size } : tile.size,
    }));

    dialogMock.open.mockReturnValueOnce({
      afterClosed: () => of(true),
    });
    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));

    await component.removeAllTiles();

    expect(component.saveError).toBe('Could not save dashboard settings. Please try again.');
    expect(dialogData.user.settings.dashboardSettings.tiles).toStrictEqual(originalTiles);
    expect(dialogData.user.settings.dashboardSettings.showTodaySummary).toBeUndefined();
    expect(component.showTodaySummary).toBe(true);
    expect(dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile).toBe(false);
    expect(dialogData.user.settings.dashboardSettings.autoTiles.curatedRecoveryNow).toEqual({
      state: 'added',
      addedAt: 1_777_000_000_000,
      source: 'default-curated',
    });
    expect(hapticsMock.error).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('applies a preset in add mode and appends a new tile', async () => {
    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('custom');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CUSTOM_WEEKLY_DISTANCE_TREND);

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles).toHaveLength(2);
    expect(tiles[1]).toMatchObject({
      type: TileTypes.Chart,
      chartType: ChartTypes.LinesVertical,
      dataTimeInterval: TimeIntervals.Weekly,
      dataType: DataDistance.type,
      order: 1,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '90d', activityTypes: [] },
    });
  });

  it('applies a preset in edit mode and preserves tile order and size', async () => {
    dialogData.user.settings.dashboardSettings.tiles[0].size = { columns: 2, rows: 3 };
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('custom');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CUSTOM_DURATION_PIE);

    await component.save();

    const tile = dialogData.user.settings.dashboardSettings.tiles[0];
    expect(tile).toMatchObject({
      type: TileTypes.Chart,
      order: 0,
      size: { columns: 2, rows: 3 },
      chartType: ChartTypes.Pie,
      dataType: DataDuration.type,
      dataValueType: ChartDataValueTypes.Total,
    });
  });

  it('prevents adding a duplicate curated chart type', async () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Chart,
      order: 1,
      name: 'Recovery',
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      dataType: 'Recovery Time',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    });
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_RECOVERY_NOW_CHART_TYPE;

    expect(component.isCuratedOptionDisabled(component.curatedChartType)).toBe(true);
    expect(component.isSaveDisabled).toBe(true);

    await component.save();

    expect(component.saveError).toBe('');
    expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('disables curated preset option when that curated tile already exists', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Chart,
      order: 1,
      name: 'Recovery',
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      dataType: 'Recovery Time',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('curated');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CURATED_RECOVERY);

    expect(component.selectedPresetDisabledReason).toBe('Already on dashboard.');
    expect(component.isSaveDisabled).toBe(true);
  });

  it('disables KPI preset option when that KPI tile already exists', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Chart,
      order: 1,
      name: 'ACWR',
      chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Weekly,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('kpi');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.KPI_ACWR);

    expect(component.selectedPresetDisabledReason).toBe('Already on dashboard.');
    expect(component.isSaveDisabled).toBe(true);
  });

  it('prevents adding a duplicate map tile', async () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Map,
      order: 1,
      name: 'Map',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.category = 'map' as any;

    expect(component.isMapOptionDisabled()).toBe(true);
    expect(component.isSaveDisabled).toBe(true);

    await component.save();

    expect(component.saveError).toBe('');
    expect(userServiceMock.updateUserProperties).not.toHaveBeenCalled();
  });

  it('allows adding a routes map when an activities map already exists', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Map,
      order: 1,
      name: 'Map',
      mapSource: 'events',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.category = 'map' as any;
    component.mapSource = 'routes';

    expect(component.isMapOptionDisabled()).toBe(false);
    expect(component.isSaveDisabled).toBe(false);
  });

  it('disables map preset option when a map tile already exists', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Map,
      order: 1,
      name: 'Map',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('map');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.MAP_DEFAULT_CLUSTERED);

    expect(component.selectedPresetDisabledReason).toBe('Map tile already exists.');
    expect(component.isSaveDisabled).toBe(true);
  });

  it('keeps the routes map preset enabled when only an activities map exists', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Map,
      order: 1,
      name: 'Map',
      mapSource: 'events',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    });

    component.mode = 'add';
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('map');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.MAP_ROUTES_PREVIEW);

    expect(component.selectedPresetDisabledReason).toBeNull();
    expect(component.isSaveDisabled).toBe(false);
  });

  it('edits an existing chart and switches it to curated form', async () => {
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_FORM_CHART_TYPE;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles[0].chartType).toBe(DASHBOARD_FORM_CHART_TYPE);
    expect(tiles[0].dataType).toBe(DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE);
    expect(tiles[0].dataTimeInterval).toBe(TimeIntervals.Daily);
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('preserves persisted display settings when editing the same curated chart', async () => {
    dialogData.user.settings.dashboardSettings.tiles[0] = {
      type: TileTypes.Chart,
      order: 0,
      name: 'Form',
      chartType: DASHBOARD_FORM_CHART_TYPE,
      dataType: DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
      displaySettings: { formTimelineWindow: 'y', derivedChartRange: 'all' },
    };
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_FORM_CHART_TYPE;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles[0].displaySettings).toEqual({
      formTimelineWindow: 'y',
    });
  });

  it('edits an existing map tile and updates map settings', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Map,
      order: 0,
      name: 'My map',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    }];
    component.initialize();

    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'map' as any;
    component.mapStyle = 'outdoors';
    component.mapClusterMarkers = false;

    await component.save();

    const tiles = dialogData.user.settings.dashboardSettings.tiles;
    expect(tiles[0].type).toBe(TileTypes.Map);
    expect(tiles[0].mapStyle).toBe('outdoors');
    expect(tiles[0].clusterMarkers).toBe(false);
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('renames an event map to Routes when changing its source to saved routes', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Map,
      order: 0,
      name: 'Clustered HeatMap',
      mapSource: 'events',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '90d', activityTypes: [] },
    }];
    component.initialize();

    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'map' as any;
    component.mapSource = 'routes';
    component.mapShowRouteEndpointMarkers = true;

    await component.save();

    const tile = dialogData.user.settings.dashboardSettings.tiles[0];
    expect(tile).toMatchObject({
      name: 'Routes',
      type: TileTypes.Map,
      mapSource: 'routes',
      clusterMarkers: false,
      showHeatMap: false,
      showRouteEndpointMarkers: true,
    });
    expect(tile.eventFilters).toBeUndefined();
  });

  it('converts a chart tile to map in edit mode', async () => {
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'map' as any;
    component.mapStyle = 'satellite';
    component.mapClusterMarkers = true;

    await component.save();

    const tile = dialogData.user.settings.dashboardSettings.tiles[0];
    expect(tile.type).toBe(TileTypes.Map);
    expect(tile.mapSource).toBe('events');
    expect(tile.mapStyle).toBe('satellite');
    expect(tile.clusterMarkers).toBe(true);
    expect(tile.eventFilters).toEqual({ range: '90d', activityTypes: [] });
  });

  it('converts a map tile to custom chart in edit mode', async () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Map,
      order: 0,
      name: 'Map tile',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    }];
    component.initialize();

    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsHorizontal;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;

    await component.save();

    const tile = dialogData.user.settings.dashboardSettings.tiles[0];
    expect(tile.type).toBe(TileTypes.Chart);
    expect(tile.chartType).toBe(ChartTypes.ColumnsHorizontal);
    expect(tile.dataType).toBe(DataDistance.type);
    expect(tile.eventFilters).toEqual({ range: '90d', activityTypes: [] });
  });

  it('resets stale event filters when converting selected tiles into custom or map tiles', () => {
    dialogData.user.settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      order: 0,
      name: 'Custom distance',
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '2y', activityTypes: [ActivityTypes.Running] },
    }, {
      type: TileTypes.Map,
      order: 1,
      name: 'Map tile',
      mapStyle: 'default',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '3y', activityTypes: [ActivityTypes.Cycling] },
    }];
    component.initialize();
    component.onModeChange('edit');

    component.onEditTileSelectionChange(0);
    expect(component.customEventRange).toBe('2y');
    expect(component.customEventActivityTypes).toEqual([ActivityTypes.Running]);

    component.mapEventRange = '4y';
    component.mapEventActivityTypes = [ActivityTypes.Swimming];
    component.onCategoryChange('map');
    expect(component.mapEventRange).toBe('90d');
    expect(component.mapEventActivityTypes).toEqual([]);

    component.onEditTileSelectionChange(1);
    expect(component.mapEventRange).toBe('3y');
    expect(component.mapEventActivityTypes).toEqual([ActivityTypes.Cycling]);

    component.customEventRange = '1y';
    component.customEventActivityTypes = [ActivityTypes.Swimming];
    component.onCategoryChange('custom');
    expect(component.customEventRange).toBe('90d');
    expect(component.customEventActivityTypes).toEqual([]);
  });

  it('resets event filters when returning to add mode', () => {
    dialogData.user.settings.dashboardSettings.tiles[0].eventFilters = {
      range: '2y',
      activityTypes: [ActivityTypes.Running],
    };
    component.initialize();

    component.onModeChange('edit');
    component.onEditTileSelectionChange(0);
    expect(component.customEventRange).toBe('2y');

    component.mapEventRange = '3y';
    component.mapEventActivityTypes = [ActivityTypes.Cycling];
    component.onModeChange('add');

    expect(component.category).toBe('custom');
    expect(component.customEventRange).toBe('90d');
    expect(component.customEventActivityTypes).toEqual([]);
    expect(component.mapEventRange).toBe('90d');
    expect(component.mapEventActivityTypes).toEqual([]);
  });

  it('requires confirmation before selecting all events in manager tile filters', async () => {
    component.customEventRange = '90d';
    dialogMock.open.mockReturnValueOnce({
      afterClosed: () => of(false),
    });

    await component.onCustomEventRangeChange('all');

    expect(component.customEventRange).toBe('90d');

    dialogMock.open.mockReturnValueOnce({
      afterClosed: () => of(true),
    });

    await component.onCustomEventRangeChange('all');

    expect(component.customEventRange).toBe('all');
  });

  it('restores dashboard settings when saving fails', async () => {
    dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile = true;

    const originalTiles = dialogData.user.settings.dashboardSettings.tiles.map((tile: any) => ({
      ...tile,
      size: tile.size ? { ...tile.size } : tile.size,
    }));

    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));
    component.mode = 'add';
    component.category = 'curated';
    component.curatedChartType = DASHBOARD_RECOVERY_NOW_CHART_TYPE;

    await component.save();

    expect(component.saveError).toBe('Could not save dashboard settings. Please try again.');
    expect(dialogData.user.settings.dashboardSettings.tiles).toStrictEqual(originalTiles);
    expect(dialogData.user.settings.dashboardSettings.tiles[0]).not.toHaveProperty('eventFilters');
    expect(dialogData.user.settings.dashboardSettings.dismissedCuratedRecoveryNowTile).toBe(true);
    expect(hapticsMock.error).toHaveBeenCalledTimes(1);
    expect(dialogRefMock.close).not.toHaveBeenCalledWith({ saved: true });
  });

  it('restores nested event filters when saving an edit fails', async () => {
    dialogData.user.settings.dashboardSettings.tiles[0].eventFilters = {
      range: '30d',
      activityTypes: [ActivityTypes.Running],
    };
    userServiceMock.updateUserProperties.mockRejectedValueOnce(new Error('network down'));
    component.initialize();
    component.mode = 'edit';
    component.editTileOrder = 0;
    component.category = 'custom';
    component.customChartType = ChartTypes.ColumnsVertical;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.DateType;
    component.customDataValueType = ChartDataValueTypes.Total;
    component.customTimeInterval = TimeIntervals.Auto;
    component.customEventRange = '1y';
    component.customEventActivityTypes = [ActivityTypes.Cycling];

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles[0].eventFilters).toEqual({
      range: '30d',
      activityTypes: [ActivityTypes.Running],
    });
    expect(dialogData.user.settings.dashboardSettings.tiles[0].eventFilters.activityTypes).toEqual([ActivityTypes.Running]);
  });

  it('triggers selection haptics for manager interaction changes and close', () => {
    component.onModeChange('edit');
    component.onWorkflowTabChange(1);
    component.onEditTileSelectionChange(0);
    component.onCategoryChange('custom');
    component.onPresetCategoryChange('custom');
    component.onKpiGroupChange('load');
    component.onPresetKpiGroupChange('load');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CUSTOM_WEEKLY_DISTANCE_TREND);
    component.onCustomChartTypeChange(ChartTypes.Pie);
    component.close();

    expect(hapticsMock.selection).toHaveBeenCalledTimes(10);
  });

  it('accepts chart and map sport filters without duplicating selector feedback', () => {
    component.onCustomEventActivityTypesChange([ActivityTypes.Running]);
    component.onMapEventActivityTypesChange([ActivityTypes.Hiking]);

    expect(component.customEventActivityTypes).toEqual([ActivityTypes.Running]);
    expect(component.mapEventActivityTypes).toEqual([ActivityTypes.Hiking]);
    expect(hapticsMock.selection).not.toHaveBeenCalled();
  });

  it('allows add save flow when dashboard already has many tiles', async () => {
    dialogData.user.settings.dashboardSettings.tiles = Array.from({ length: 12 }, (_value, index) => ({
      type: TileTypes.Chart,
      order: index,
      name: `Tile-${index}`,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    }));

    component.initialize();

    expect(component.isSaveDisabled).toBe(false);

    component.mode = 'add';
    component.category = 'custom';
    component.customChartType = ChartTypes.Pie;
    component.customDataType = DataDistance.type;
    component.customDataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.customDataValueType = ChartDataValueTypes.Maximum;
    component.customTimeInterval = TimeIntervals.Monthly;

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles).toHaveLength(13);
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('allows preset add flow when dashboard already has many tiles', async () => {
    dialogData.user.settings.dashboardSettings.tiles = Array.from({ length: 12 }, (_value, index) => ({
      type: TileTypes.Chart,
      order: index,
      name: `Tile-${index}`,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    }));

    component.initialize();
    component.onWorkflowTabChange(1);
    component.onPresetCategoryChange('custom');
    component.onPresetSelectionChange(DASHBOARD_MANAGER_PRESET_IDS.CUSTOM_DURATION_PIE);

    expect(component.selectedPresetDisabledReason).toBe(null);
    expect(component.isSaveDisabled).toBe(false);

    await component.save();

    expect(dialogData.user.settings.dashboardSettings.tiles).toHaveLength(13);
    expect(userServiceMock.updateUserProperties).toHaveBeenCalledTimes(1);
  });

  it('loads current chart values when edit mode selects a tile', () => {
    component.onModeChange('edit');
    component.onEditTileSelectionChange(0);

    expect(component.category).toBe('custom');
    expect(component.customChartType).toBe(ChartTypes.ColumnsVertical);
    expect(component.customDataType).toBe(DataDistance.type);
  });

  it('loads current custom event filters when edit mode selects a custom tile', () => {
    dialogData.user.settings.dashboardSettings.tiles[0].eventFilters = {
      range: '2y',
      activityTypes: [ActivityTypes.Running],
    };
    component.initialize();

    component.onModeChange('edit');
    component.onEditTileSelectionChange(0);

    expect(component.customEventRange).toBe('2y');
    expect(component.customEventActivityTypes).toEqual([ActivityTypes.Running]);
  });

  it('loads current map values when edit mode selects a map tile', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Map,
      order: 1,
      name: 'Map tile',
      mapStyle: 'outdoors',
      mapTheme: 'normal',
      showHeatMap: true,
      clusterMarkers: false,
      size: { columns: 1, rows: 1 },
      eventFilters: { range: '3y', activityTypes: [ActivityTypes.Cycling] },
    });
    component.initialize();
    component.onModeChange('edit');
    component.onEditTileSelectionChange(1);

    expect(component.category).toBe('map');
    expect(component.mapStyle).toBe('outdoors');
    expect(component.mapClusterMarkers).toBe(false);
    expect(component.mapEventRange).toBe('3y');
    expect(component.mapEventActivityTypes).toEqual([ActivityTypes.Cycling]);
  });

  it('initializes in edit mode when dialog receives initial edit state', () => {
    dialogData.user.settings.dashboardSettings.tiles.push({
      type: TileTypes.Chart,
      order: 1,
      name: 'Recovery',
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
      dataType: 'Recovery Time',
      dataValueType: ChartDataValueTypes.Total,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataTimeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    });
    (component as any).data.initialMode = 'edit';
    (component as any).data.initialEditTileOrder = 1;

    component.initialize();

    expect(component.mode).toBe('edit');
    expect(component.editTileOrder).toBe(1);
    expect(component.category).toBe('curated');
    expect(component.curatedChartType).toBe(DASHBOARD_RECOVERY_NOW_CHART_TYPE);
  });


});
