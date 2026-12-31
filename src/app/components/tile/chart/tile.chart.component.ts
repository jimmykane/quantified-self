import {
  isDashboardPerformanceChartType,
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
  DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_NOW_CHART_TYPE,
  DASHBOARD_SLEEP_TREND_CHART_TYPE,
  DASHBOARD_HRV_TREND_CHART_TYPE,
  DASHBOARD_POWER_CURVE_CHART_TYPE,
  DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
  type DashboardChartType,
  isDashboardEventBackedSpecialChartType,
  isDashboardSpecialChartType,
} from '../../../helpers/dashboard-special-chart-types';
import type { DashboardPerformanceTrendContext } from '../../../helpers/dashboard-performance-trend.helper';
import type { AppDashboardHealthMetricSettings } from '../../../models/app-user.interface';
import type { DashboardHrvContext } from '../../../helpers/dashboard-hrv-context.helper';
import { ChangeDetectionStrategy, Component, computed, EventEmitter, input, Input, Output, type Signal } from '@angular/core';
import type { TimelineNoteChartContext } from '../../../helpers/timeline-notes-chart.helper';
import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes, TimeIntervals,
  ActivityTypes,
} from '@sports-alliance/sports-lib';
import { TileAbstractDirective } from '../tile-abstract.directive';
import type { DashboardFormPoint } from '../../../helpers/dashboard-form.helper';
import type { DashboardRecoveryNowContext } from '../../../helpers/dashboard-recovery-now.helper';
import type {
  DashboardAcwrContext,
  DashboardEasyPercentContext,
  DashboardEfficiencyDelta4wContext,
  DashboardEfficiencyTrendContext,
  DashboardFatigueAtlContext,
  DashboardFitnessCtlContext,
  DashboardFreshnessForecastContext,
  DashboardFormNowContext,
  DashboardFormPlus7dContext,
  DashboardHardPercentContext,
  DashboardIntensityDistributionContext,
  DashboardMonotonyStrainContext,
  DashboardRampRateContext,
} from '../../../helpers/dashboard-derived-metrics.helper';
import type { DashboardSleepTrendContext } from '../../../helpers/dashboard-sleep-chart.helper';
import type { DashboardPowerCurveContext } from '../../../helpers/dashboard-power-curve.helper';
import type {
  DashboardAerobicCapacityContext,
  DashboardAerobicDurabilityContext,
} from '../../../helpers/dashboard-training-insights.helper';
import type {
  DashboardSleepTrendNavigationDirection,
} from '../../../helpers/dashboard-sleep-range.helper';

import {
  DASHBOARD_DERIVED_CHART_DEFAULT_RANGE,
  DASHBOARD_DERIVED_CHART_RANGE_OPTIONS,
  normalizeDashboardDerivedChartRange,
} from '../../../helpers/dashboard-derived-chart-range.helper';
import {
  DASHBOARD_FORM_TIMELINE_DEFAULT_WINDOW,
  normalizeDashboardFormTimelineWindow,
} from '../../../helpers/dashboard-chart-display-settings.helper';
import { resolveDashboardChartInfoTooltip } from '../../../helpers/dashboard-chart-info.helper';
import type { DerivedMetricSnapshotStatus } from '@shared/derived-metrics';
import type { DashboardDerivedMetricStatus } from '../../../helpers/derived-metric-status.helper';
import type {
  AppDashboardDerivedChartRange,
  AppDashboardFormTimelineWindow,
  AppDashboardPowerCurveCompareMode,
  AppDashboardSleepTrendRange,
} from '../../../models/app-user.interface';
import {
  DASHBOARD_SLEEP_TREND_RANGE_OPTIONS,
  normalizeDashboardSleepTrendRange,
} from '../../../helpers/dashboard-sleep-range.helper';
import type {
  AppDashboardTileEventFilterRange,
  AppDashboardTileEventFiltersInterface,
} from '../../../models/app-user.interface';
import {
  DASHBOARD_TILE_EVENT_RANGE_OPTIONS,
  normalizeDashboardTileEventFilterRange,
  type DashboardTileEventNavigationDirection,
} from '../../../helpers/dashboard-tile-event-filters.helper';
import type { ChartRangeSelectorOption } from '../../charts/shared/chart-range-selector/chart-range-selector.component';
import { DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS } from '../../../helpers/echarts-tooltip-interaction.helper';
import {
  DASHBOARD_POWER_CURVE_COMPARE_MODE_OPTIONS,
  DASHBOARD_POWER_CURVE_DEFAULT_COMPARE_MODE,
  normalizeDashboardPowerCurveCompareMode,
} from '../../../helpers/dashboard-power-curve.helper';

type DashboardRecoveryNowSnapshotStatus = DerivedMetricSnapshotStatus | 'missing' | 'queued' | 'processing';

@Component({
  selector: 'app-tile-chart',
  templateUrl: './tile.chart.component.html',
  styleUrls: ['../tile.abstract.css', './tile.chart.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})

export class TileChartComponent extends TileAbstractDirective {
  /** Explicit workspace source; shared and library previews default to no private notes. */
  readonly timelineNotes = input<Signal<TimelineNoteChartContext | null> | null>(null);
  readonly timelineNotesStatus = input<Signal<'loading' | 'ready' | 'error'> | null>(null);
  @Input() healthMetric: AppDashboardHealthMetricSettings | null = null;
  @Input() healthSettingsSaving = false;
  @Output() healthMetricChange = new EventEmitter<{settings:AppDashboardHealthMetricSettings; initial:boolean}>();
  @Output() healthSectionChange = new EventEmitter<'health'|'trainingState'>();
  @Input() calendarView: 'month' | '30d' = 'month';
  @Input() calendarViewSaving = false;
  @Output() calendarViewChange = new EventEmitter<'month' | '30d'>();
  @Output() calendarStateChange = new EventEmitter<{ view: 'month' | '30d'; anchor: string; date: string }>();
  @Output() calendarDateChange = new EventEmitter<string>();
  readonly notesContext = computed(() => this.timelineNotes()?.() ?? null);

  @Input() tileName = '';
  @Input() previewMode = false;
  @Input() chartType: DashboardChartType;
  @Input() dataType: string;
  @Input() dataValueType: ChartDataValueTypes;
  @Input() dataCategoryType: ChartDataCategoryTypes;
  @Input() darkTheme = false;
  @Input() showActions: boolean;
  @Input() enableDesktopDrag = false;
  @Input() compactKpiRow = false;
  @Input() dataTimeInterval: TimeIntervals;
  @Input() data: any;
  @Input() eventFilters?: AppDashboardTileEventFiltersInterface | null;
  @Input() canNavigateTileEventsNewer = false;
  @Input() recoveryNow?: DashboardRecoveryNowContext | null;
  @Input() recoveryNowStatus?: DashboardRecoveryNowSnapshotStatus | null;
  @Input() formStatus?: DashboardDerivedMetricStatus | null;
  @Input() acwr?: DashboardAcwrContext | null;
  @Input() rampRate?: DashboardRampRateContext | null;
  @Input() monotonyStrain?: DashboardMonotonyStrainContext | null;
  @Input() formNow?: DashboardFormNowContext | null;
  @Input() fitnessCtl?: DashboardFitnessCtlContext | null;
  @Input() fatigueAtl?: DashboardFatigueAtlContext | null;
  @Input() formPlus7d?: DashboardFormPlus7dContext | null;
  @Input() easyPercent?: DashboardEasyPercentContext | null;
  @Input() hardPercent?: DashboardHardPercentContext | null;
  @Input() efficiencyDelta4w?: DashboardEfficiencyDelta4wContext | null;
  @Input() freshnessForecast?: DashboardFreshnessForecastContext | null;
  @Input() intensityDistribution?: DashboardIntensityDistributionContext | null;
  @Input() efficiencyTrend?: DashboardEfficiencyTrendContext | null;
  @Input() hrvTrend?: DashboardHrvContext | null;
  @Input() sleepTrend?: DashboardSleepTrendContext | null;
  @Input() performanceSettingsSaving = false;
  @Input() performanceControlsDisabled = false;
  @Input() performanceTrend?: DashboardPerformanceTrendContext | null;
  @Input() performanceStatus?: DashboardDerivedMetricStatus | null;
  @Output() performanceContextChange = new EventEmitter<string>();
  get isPerformanceTrend(): boolean { return isDashboardPerformanceChartType(this.chartType); }
  @Input() powerCurve?: DashboardPowerCurveContext | null;
  @Input() aerobicCapacity?: DashboardAerobicCapacityContext | null;
  @Input() aerobicDurability?: DashboardAerobicDurabilityContext | null;
  @Input() hrvTrendRange?: AppDashboardSleepTrendRange;
  @Input() hrvTrendCanNavigateNewer = false;
  @Input() sleepTrendRange?: AppDashboardSleepTrendRange;
  @Input() sleepTrendWindowLabel?: string | null;
  @Input() sleepTrendCanNavigateOlder = false;
  @Input() sleepTrendCanNavigateNewer = false;
  @Input() acwrStatus?: DashboardDerivedMetricStatus | null;
  @Input() rampRateStatus?: DashboardDerivedMetricStatus | null;
  @Input() monotonyStrainStatus?: DashboardDerivedMetricStatus | null;
  @Input() formNowStatus?: DashboardDerivedMetricStatus | null;
  @Input() fitnessCtlStatus?: DashboardDerivedMetricStatus | null;
  @Input() fatigueAtlStatus?: DashboardDerivedMetricStatus | null;
  @Input() formPlus7dStatus?: DashboardDerivedMetricStatus | null;
  @Input() easyPercentStatus?: DashboardDerivedMetricStatus | null;
  @Input() hardPercentStatus?: DashboardDerivedMetricStatus | null;
  @Input() efficiencyDelta4wStatus?: DashboardDerivedMetricStatus | null;
  @Input() freshnessForecastStatus?: DashboardDerivedMetricStatus | null;
  @Input() intensityDistributionStatus?: DashboardDerivedMetricStatus | null;
  @Input() efficiencyTrendStatus?: DashboardDerivedMetricStatus | null;
  @Input() aerobicCapacityStatus?: DashboardDerivedMetricStatus | null;
  @Input() aerobicDurabilityStatus?: DashboardDerivedMetricStatus | null;
  @Input() absoluteLatestFormPoint?: DashboardFormPoint | null;
  @Input()
  set derivedChartRange(value: AppDashboardDerivedChartRange | null | undefined) {
    this.selectedDerivedChartRange = normalizeDashboardDerivedChartRange(value) as AppDashboardDerivedChartRange;
  }
  get derivedChartRange(): AppDashboardDerivedChartRange {
    return this.selectedDerivedChartRange;
  }
  @Input()
  set formTimelineWindow(value: AppDashboardFormTimelineWindow | null | undefined) {
    this.selectedFormTimelineWindow = normalizeDashboardFormTimelineWindow(value);
  }
  get formTimelineWindow(): AppDashboardFormTimelineWindow {
    return this.selectedFormTimelineWindow;
  }
  @Input()
  set powerCurveCompareMode(value: AppDashboardPowerCurveCompareMode | null | undefined) {
    this.selectedPowerCurveCompareMode = normalizeDashboardPowerCurveCompareMode(value);
  }
  get powerCurveCompareMode(): AppDashboardPowerCurveCompareMode {
    return this.selectedPowerCurveCompareMode;
  }
  @Output() editTile = new EventEmitter<number>();
  @Output() derivedChartRangeChange = new EventEmitter<AppDashboardDerivedChartRange>();
  @Output() formTimelineWindowChange = new EventEmitter<AppDashboardFormTimelineWindow>();
  @Output() powerCurveCompareModeChange = new EventEmitter<AppDashboardPowerCurveCompareMode>();
  @Output() hrvTrendRangeChange = new EventEmitter<AppDashboardSleepTrendRange>();
  @Output() hrvTrendNavigate = new EventEmitter<DashboardSleepTrendNavigationDirection>();
  @Output() sleepTrendRangeChange = new EventEmitter<AppDashboardSleepTrendRange>();
  @Output() sleepTrendNavigate = new EventEmitter<DashboardSleepTrendNavigationDirection>();
  @Output() eventFilterRangeChange = new EventEmitter<AppDashboardTileEventFilterRange>();
  @Output() eventFilterActivityTypesChange = new EventEmitter<ActivityTypes[]>();
  @Output() eventFilterNavigate = new EventEmitter<DashboardTileEventNavigationDirection>();

  public chartTypes = ChartTypes;
  public activityCalendarChartType = DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE;
  public recoveryNowChartType = DASHBOARD_RECOVERY_NOW_CHART_TYPE;
  public formChartType = DASHBOARD_FORM_CHART_TYPE;
  public acwrKpiChartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
  public rampRateKpiChartType = DASHBOARD_RAMP_RATE_KPI_CHART_TYPE;
  public monotonyStrainKpiChartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE;
  public loadStatusKpiChartType = DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE;
  public formNowKpiChartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE;
  public fitnessCtlKpiChartType = DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE;
  public fatigueAtlKpiChartType = DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE;
  public fitnessTrendKpiChartType = DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE;
  public fatigueTrendKpiChartType = DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE;
  public recoveryDebtKpiChartType = DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE;
  public formPlus7dKpiChartType = DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE;
  public trainingBalanceKpiChartType = DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE;
  public easyPercentKpiChartType = DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE;
  public hardPercentKpiChartType = DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE;
  public efficiencyDelta4wKpiChartType = DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE;
  public aerobicCapacityKpiChartType = DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE;
  public aerobicDurabilityKpiChartType = DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE;
  public freshnessForecastChartType = DASHBOARD_FRESHNESS_FORECAST_CHART_TYPE;
  public intensityDistributionChartType = DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE;
  public efficiencyTrendChartType = DASHBOARD_EFFICIENCY_TREND_CHART_TYPE;
  public sleepTrendChartType = DASHBOARD_SLEEP_TREND_CHART_TYPE;
  public hrvTrendChartType = DASHBOARD_HRV_TREND_CHART_TYPE;
  public powerCurveChartType = DASHBOARD_POWER_CURVE_CHART_TYPE;
  public isTileActionSaving = false;
  private selectedDerivedChartRange: AppDashboardDerivedChartRange = DASHBOARD_DERIVED_CHART_DEFAULT_RANGE as AppDashboardDerivedChartRange;
  private selectedFormTimelineWindow: AppDashboardFormTimelineWindow = DASHBOARD_FORM_TIMELINE_DEFAULT_WINDOW;
  private selectedPowerCurveCompareMode: AppDashboardPowerCurveCompareMode = DASHBOARD_POWER_CURVE_DEFAULT_COMPARE_MODE;
  public readonly derivedRangeSelectorOptions: ReadonlyArray<ChartRangeSelectorOption> = DASHBOARD_DERIVED_CHART_RANGE_OPTIONS.map(option => ({
    value: option.range,
    label: option.label,
    shortLabel: option.shortLabel,
    menuLabel: option.menuLabel,
  }));
  public readonly formTimelineWindowOptions: ReadonlyArray<ChartRangeSelectorOption> = [
    { value: 'w', label: 'Week', shortLabel: 'W', menuLabel: 'Week' },
    { value: 'm', label: 'Month', shortLabel: 'M', menuLabel: 'Month' },
    { value: 'y', label: 'Year', shortLabel: 'Y', menuLabel: 'Year' },
  ];
  public readonly sleepRangeSelectorOptions: ReadonlyArray<ChartRangeSelectorOption> = DASHBOARD_SLEEP_TREND_RANGE_OPTIONS.map(option => ({
    value: option.range,
    label: option.label,
    shortLabel: option.shortLabel,
    menuLabel: option.menuLabel,
  }));
  public readonly powerCurveCompareModeOptions: ReadonlyArray<ChartRangeSelectorOption> = DASHBOARD_POWER_CURVE_COMPARE_MODE_OPTIONS.map(option => ({
    value: option.mode,
    label: option.label,
    shortLabel: option.shortLabel,
    menuLabel: option.menuLabel,
  }));
  // Power Curve reads prepared snapshots, which do not include these activity-query ranges.
  public readonly powerCurveRangeSelectorOptions: ReadonlyArray<ChartRangeSelectorOption> = DASHBOARD_TILE_EVENT_RANGE_OPTIONS
    .filter(option => option.range !== '7d' && option.range !== 'lastMonth')
    .map(option => ({
      value: option.range,
      label: option.label,
      shortLabel: option.shortLabel,
      menuLabel: option.label,
    }));
  public readonly dashboardMobileTapFeedbackOptions = DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS;

  get chartInfoTooltip(): string | null {
    return resolveDashboardChartInfoTooltip(this.chartType);
  }

  get showEventFilters(): boolean {
    return this.chartType !== undefined && (
      !isDashboardSpecialChartType(this.chartType)
      || isDashboardEventBackedSpecialChartType(this.chartType)
    );
  }

  get showDerivedRangeSelector(): boolean {
    return this.chartType === this.intensityDistributionChartType || this.chartType === this.efficiencyTrendChartType;
  }

  get showFormRangeSelector(): boolean {
    return this.chartType === this.formChartType;
  }

  get showSleepRangeControls(): boolean {
    return !this.healthMetric && (this.chartType === this.sleepTrendChartType || this.chartType === this.hrvTrendChartType);
  }

  get showPowerCurveCompareSelector(): boolean {
    return this.chartType === this.powerCurveChartType;
  }

  get showPowerCurveRangeSelector(): boolean {
    return this.chartType === this.powerCurveChartType;
  }

  get powerCurveRange(): AppDashboardTileEventFilterRange {
    return normalizeDashboardTileEventFilterRange(this.eventFilters?.range, '1y');
  }

  get showSharedRangeControls(): boolean {
    return this.showEventFilters
      || this.showDerivedRangeSelector
      || this.showFormRangeSelector
      || this.showSleepRangeControls
      || this.showPowerCurveRangeSelector
      || this.showPowerCurveCompareSelector;
  }

  get showHeaderControls(): boolean {
    return !this.previewMode && (this.showCalendarRouteAction || this.showSharedRangeControls || this.showActions);
  }

  get showCalendarRouteAction(): boolean {
    return this.chartType === this.activityCalendarChartType && !this.showActions;
  }

  get showStackedMobileHeaderControls(): boolean {
    return !this.previewMode && this.showPowerCurveCompareSelector && this.showPowerCurveRangeSelector;
  }

  onDerivedRangeSelection(value: unknown): void {
    const nextRange = normalizeDashboardDerivedChartRange(value) as AppDashboardDerivedChartRange;

    if (nextRange === this.selectedDerivedChartRange) {
      return;
    }

    this.selectedDerivedChartRange = nextRange;
    this.derivedChartRangeChange.emit(nextRange);
  }

  onFormTimelineWindowSelection(value: unknown): void {
    const nextWindow = normalizeDashboardFormTimelineWindow(value);

    if (nextWindow === this.selectedFormTimelineWindow) {
      return;
    }

    this.selectedFormTimelineWindow = nextWindow;
    this.formTimelineWindowChange.emit(nextWindow);
  }

  onSleepRangeSelection(value: unknown): void {
    const output = this.chartType === this.hrvTrendChartType ? this.hrvTrendRangeChange : this.sleepTrendRangeChange;
    output.emit(normalizeDashboardSleepTrendRange(value));
  }

  onPowerCurveCompareModeSelection(value: unknown): void {
    const nextMode = normalizeDashboardPowerCurveCompareMode(value);

    if (nextMode === this.selectedPowerCurveCompareMode) {
      return;
    }

    this.selectedPowerCurveCompareMode = nextMode;
    this.powerCurveCompareModeChange.emit(nextMode);
  }

  onPowerCurveRangeSelection(value: unknown): void {
    this.eventFilterRangeChange.emit(normalizeDashboardTileEventFilterRange(value, '1y'));
  }

  onTileActionSaving(isSaving: boolean): void {
    this.isTileActionSaving = isSaving === true;
  }

  onEditTile(order: number): void {
    this.editTile.emit(order);
  }

}
