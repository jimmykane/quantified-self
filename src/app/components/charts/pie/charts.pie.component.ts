import { DASHBOARD_CATEGORY_PALETTE } from '../../../helpers/dashboard-chart-series.helper';
import { dashboardChartFrameGrid } from '../../../helpers/dashboard-chart-layout.helper';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Inject,
  Input,
  LOCALE_ID,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild
} from '@angular/core';
import type { EChartsType } from 'echarts/core';
import {
  ActivityTypesHelper,
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  DataRecoveryTime,
  TimeIntervals,
  type UserUnitSettingsInterface,
} from '@sports-alliance/sports-lib';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { AppColors } from '../../../services/color/app.colors';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { normalizeUnitDerivedTypeLabel } from '../../../helpers/stat-label.helper';
import {
  DashboardPieChartData,
  DashboardPieSlice,
  buildDashboardPieChartData,
  getDashboardPieSliceDisplayLabel
} from '../../../helpers/dashboard-pie-chart-data.helper';
import {
  ECHARTS_SERIES_IMMEDIATE_UPDATE_SETTINGS,
  EChartsHostController
} from '../../../helpers/echarts-host-controller';
import {
  buildDashboardEChartsTooltipChrome,
  buildDashboardEChartsStyleTokens,
  renderDashboardEChartsTooltipCard,
} from '../../../helpers/dashboard-echarts-style.helper';
import {
  type EChartsMobileTapFeedbackOptions,
  isEChartsMobileTooltipViewport,
  resolveEChartsTooltipSurfaceConfig,
  resolveEChartsTooltipTriggerOn
} from '../../../helpers/echarts-tooltip-interaction.helper';
import {
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY,
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE,
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT,
  ECHARTS_GLOBAL_FONT_FAMILY,
  resolveEChartsThemeName
} from '../../../helpers/echarts-theme.helper';
import {
  formatDashboardDataDisplay,
  formatDashboardNumericValue,
  getDashboardAggregateData,
  getDashboardChartSortComparator,
  getDashboardSummaryMetaLabel
} from '../../../helpers/dashboard-chart-data.helper';
import {
  buildDashboardRecoveryPresentation,
  RECOVERY_NOW_REFRESH_INTERVAL_MS,
  resolveActiveRecoveryTotalSeconds,
  resolveRemainingRecoverySeconds,
  type DashboardRecoveryNowContext,
} from '../../../helpers/dashboard-recovery-now.helper';
import {
  type DashboardDerivedMetricStatus,
  isDerivedMetricPendingStatus,
} from '../../../helpers/derived-metric-status.helper';

type ChartOption = Parameters<EChartsType['setOption']>[0];
type ChartSetOptionSettings = Parameters<EChartsType['setOption']>[1];
type RecoverySummaryOverride = {
  label: string;
  value: string;
  meta: string;
  layoutMode: 'default' | 'fully-recovered';
};
@Component({
  selector: 'app-pie-chart',
  templateUrl: './charts.pie.component.html',
  styleUrls: ['./charts.pie.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})
export class ChartsPieComponent implements AfterViewInit, OnChanges, OnDestroy {

  @Input() data: any;
  @Input() chartDataType?: string;
  @Input() chartDataValueType?: ChartDataValueTypes;
  @Input() chartDataCategoryType?: ChartDataCategoryTypes;
  @Input() chartDataTimeInterval?: TimeIntervals;
  @Input() darkTheme = false;
  @Input() useAnimations = false;
  @Input() isLoading = false;
  @Input() userUnitSettings?: UserUnitSettingsInterface | null;
  @Input() recoveryNow?: DashboardRecoveryNowContext | null;
  @Input() recoveryNowStatus?: DashboardDerivedMetricStatus | null;
  // Curated recovery is a dedicated dashboard chart type. Keep generic pie behavior isolated.
  @Input() enableRecoveryNowMode = false;
  @Input() mobileTapFeedbackOptions?: EChartsMobileTapFeedbackOptions | null;

  @ViewChild('chartDiv', { static: true }) chartDiv!: ElementRef<HTMLDivElement>;

  private readonly chartHost: EChartsHostController;
  private layoutSize: { width: number; height: number } | null = null;
  private readonly dateTypePalette = DASHBOARD_CATEGORY_PALETTE;
  private static readonly EMPTY_DATA_UPDATE_SETTINGS: ChartSetOptionSettings = {
    notMerge: true,
    lazyUpdate: false
  };
  private recoveryRefreshIntervalHandle: ReturnType<typeof setInterval> | null = null;
  public showNoDataError = false;
  public noDataErrorMessage = 'No data yet';
  public noDataErrorHint = 'Try a different date range or metric';
  public noDataErrorIcon = 'pie_chart';

  constructor(
    private eChartsLoader: EChartsLoaderService,
    private eventColorService: AppEventColorService,
    private logger: LoggerService,
    @Inject(LOCALE_ID) private readonly locale: string,
  ) {
    this.chartHost = new EChartsHostController({
      deferUntilNearViewport: true,
      resizeBeforePaint: true,
      eChartsLoader: this.eChartsLoader,
      logger: this.logger,
      logPrefix: '[ChartsPieComponent]',
      // Resizing the canvas does not rebuild the legend or donut-center typography.
      onContainerResize: size => {
        if (this.layoutSize?.width !== size.width || this.layoutSize.height !== size.height) void this.refreshChart();
      },
      mobileTapFeedbackOptions: () => ({ ...this.mobileTapFeedbackOptions,
        legendScrollFeedback: !!this.chartDiv?.nativeElement?.closest('.dashboard-chart-frame') }),
    });
  }

  async ngAfterViewInit(): Promise<void> {
    this.updateNoDataErrorState();
    await this.refreshChart();
  }

  ngOnChanges(changes: SimpleChanges): void {
    this.updateNoDataErrorState();
    if (!this.chartDiv?.nativeElement) {
      return;
    }

    if (
      changes.data ||
      changes.darkTheme ||
      changes.useAnimations ||
      changes.chartDataType ||
      changes.chartDataValueType ||
      changes.chartDataCategoryType ||
      changes.chartDataTimeInterval ||
      changes.userUnitSettings ||
      changes.recoveryNow
    ) {
      this.updateRecoveryRefreshTimer();
      void this.refreshChart();
    }
  }

  ngOnDestroy(): void {
    this.clearRecoveryRefreshTimer();
    this.chartHost.dispose();
  }

  private async refreshChart(): Promise<void> {
    this.updateNoDataErrorState();
    const chart = await this.chartHost.init(
      this.chartDiv?.nativeElement,
      resolveEChartsThemeName(this.darkTheme)
    );
    if (!chart) {
      return;
    }

    const sortedData = Array.isArray(this.data)
      ? [...this.data].sort(getDashboardChartSortComparator(this.chartDataCategoryType, this.chartDataValueType))
      : [];

    const pieData = buildDashboardPieChartData({
      data: sortedData,
      chartDataValueType: this.chartDataValueType,
      chartDataCategoryType: this.chartDataCategoryType,
      thresholdPercent: 0
    });

    const aggregate = getDashboardAggregateData(
      sortedData,
      this.chartDataValueType,
      this.chartDataType,
      this.logger
    );
    const option = this.buildChartOption(pieData, aggregate);
    this.chartHost.hideTooltip();
    this.chartHost.setOption(
      option,
      hasRenderableSeries(option)
        ? ECHARTS_SERIES_IMMEDIATE_UPDATE_SETTINGS
        : ChartsPieComponent.EMPTY_DATA_UPDATE_SETTINGS
    );
    this.chartHost.scheduleResize();
    this.updateRecoveryRefreshTimer();
  }

  private buildChartOption(
    pieData: DashboardPieChartData,
    aggregateData: ReturnType<typeof getDashboardAggregateData>
  ): ChartOption {
    const chartWidth = this.chartDiv?.nativeElement?.clientWidth || 0;
    this.layoutSize = { width: chartWidth, height: this.chartDiv?.nativeElement?.clientHeight || 0 };
    const chartStyle = buildDashboardEChartsStyleTokens(this.darkTheme, chartWidth);
    const textColor = chartStyle.textColor;
    const isCompactLayout = chartStyle.isCompactLayout;
    const isMobileTooltipViewport = isEChartsMobileTooltipViewport();
    const recoverySeriesData = this.buildRecoverySeriesData(
      chartStyle.subtleBorderColor,
      chartStyle.errorColor,
    );
    const seriesData = recoverySeriesData || pieData.slices.map((slice, index) => ({
      name: getDashboardPieSliceDisplayLabel(
        slice,
        this.chartDataCategoryType,
        this.chartDataTimeInterval
      ),
      value: slice.value,
      count: slice.count,
      percent: slice.percent,
      itemStyle: {
        color: this.getSliceColor(slice, index),
        borderColor: chartStyle.subtleBorderColor,
        borderWidth: 1.2
      }
    }));
    const showLegend = seriesData.length > 1;
    const frame = dashboardChartFrameGrid(this.chartDiv.nativeElement, { legendBottom: showLegend ? 32 : 0 });
    const framed = 'top' in frame;
    const pieCenterY = framed
      ? Math.max(0, (this.chartDiv.nativeElement.clientHeight - (showLegend ? 32 : 0)) / 2)
      : isCompactLayout ? (showLegend ? '44%' : '50%') : '50%';

    if (!seriesData.length) {
      return {
        animation: this.useAnimations === true,
        tooltip: { show: false },
        legend: { show: false },
        series: [],
        graphic: []
      };
    }

    const recoverySummary = this.getRecoverySummaryOverride();
    const centerLabel = recoverySummary?.label ?? (aggregateData
      ? normalizeUnitDerivedTypeLabel(aggregateData.getType(), aggregateData.getDisplayType())
      : (this.chartDataValueType || 'Value'));
    const centerValue = recoverySummary?.value ?? formatDashboardDataDisplay(aggregateData, this.getNormalizedUnitSettings());
    const centerSubLabel = recoverySummary?.meta ?? getDashboardSummaryMetaLabel(
      this.chartDataCategoryType,
      this.chartDataValueType,
      this.chartDataTimeInterval
    );
    const isFullyRecoveredLayout = recoverySummary?.layoutMode === 'fully-recovered';
    const compactRecovery = isCompactLayout && !!recoverySummary;
    // Fit the summary inside the donut using its shorter dimension, including shallow previews.
    const recoveryTextWidth = Math.min(120, Math.min(chartWidth, this.chartDiv.nativeElement.clientHeight || chartWidth) * 0.42);

    return {
      animation: this.useAnimations === true,
      backgroundColor: 'transparent',
      textStyle: {
        color: textColor,
        fontFamily: "'Barlow Condensed', sans-serif"
      },
      tooltip: {
        show: true,
        trigger: 'item',
        triggerOn: resolveEChartsTooltipTriggerOn(true, isMobileTooltipViewport),
        renderMode: 'html',
        ...resolveEChartsTooltipSurfaceConfig(isMobileTooltipViewport),
        ...buildDashboardEChartsTooltipChrome(chartStyle),
        formatter: (params: { data?: any }) => {
          const entry = params?.data;
          if (!entry) {
            return '';
          }
          const valueText = formatDashboardNumericValue(
            this.chartDataType,
            entry.value,
            this.logger,
            this.getNormalizedUnitSettings(),
          );
          const percent = Number(entry.percent || 0).toFixed(1);
          const valueTypeLabel = this.chartDataValueType || 'Value';
          const recovery = buildDashboardRecoveryPresentation(this.recoveryNow, {
            locale: this.locale,
            unitSettings: this.userUnitSettings,
          });

          return renderDashboardEChartsTooltipCard(chartStyle, {
            title: entry.name,
            subtitle: `${percent}%`,
            rows: recovery && this.enableRecoveryNowMode && this.chartDataType === DataRecoveryTime.type
              ? [
                { label: 'Duration', value: valueText },
                { label: 'Active total', value: recovery.activeTotalText },
                { label: 'Expected by', value: recovery.finishText },
              ]
              : [
                { label: valueTypeLabel, value: valueText },
                ...(entry.count > 0 ? [{ label: 'Activities', value: `${entry.count}` }] : []),
              ],
          });
        }
      },
      legend: {
        show: showLegend,
        orient: isCompactLayout ? 'horizontal' : 'vertical',
        left: isCompactLayout ? 'center' : undefined,
        right: isCompactLayout ? undefined : 6,
        top: isCompactLayout ? 'bottom' : 'middle',
        textStyle: {
          fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
          fontSize: isCompactLayout ? 12 : 13
        },
        itemGap: isCompactLayout ? 10 : 8,
        ...(framed ? { type: 'scroll', left: 8, right: 8, top: undefined, bottom: 0, orient: 'horizontal' } : {}),
      },
      series: [
        {
          type: 'pie',
          radius: compactRecovery ? ['54%', '74%'] : isCompactLayout ? ['42%', '64%'] : ['52%', '72%'],
          center: ['50%', pieCenterY],
          avoidLabelOverlap: true,
          minAngle: 1.5,
          label: {
            show: false,
            color: textColor,
            fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
            formatter: '{b}\n{d}%'
          },
          labelLine: {
            show: false
          },
          data: seriesData
        }
      ],
      graphic: [
        {
          type: 'group',
          left: '50%',
          top: pieCenterY,
          bounding: 'raw',
          children: isFullyRecoveredLayout
            ? [
              {
                type: 'text',
                style: {
                  text: centerLabel,
                  width: isCompactLayout ? 120 : 146,
                  overflow: 'break',
                  lineHeight: 17,
                  fontSize: ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE,
                  fontWeight: ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT,
                  fill: textColor,
                  opacity: 0.9,
                  textAlign: 'center',
                  fontFamily: ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY,
                },
                left: 'center',
                top: isCompactLayout ? -24 : -28
              },
              {
                type: 'text',
                style: {
                  text: centerSubLabel,
                  width: isCompactLayout ? 120 : 146,
                  overflow: 'break',
                  lineHeight: isCompactLayout ? 13 : 15,
                  fontSize: isCompactLayout ? 10 : 11,
                  fontWeight: 500,
                  fill: textColor,
                  opacity: 0.72,
                  textAlign: 'center',
                  fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
                },
                left: 'center',
                top: isCompactLayout ? 8 : 10
              }
            ]
            : [
              {
                type: 'text',
                style: {
                  text: centerLabel,
                  fontSize: compactRecovery ? 12 : ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE,
                  width: compactRecovery ? recoveryTextWidth : undefined,
                  overflow: compactRecovery ? 'break' : undefined,
                  fontWeight: ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT,
                  fill: textColor,
                  opacity: 0.86,
                  textAlign: 'center',
                  fontFamily: ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY,
                },
                left: 'center',
                top: compactRecovery ? -30 : isCompactLayout ? -22 : -24
              },
              {
                type: 'text',
                style: {
                  text: centerValue,
                  fontSize: compactRecovery ? 18 : isCompactLayout ? 22 : 26,
                  fontWeight: 700,
                  fill: textColor,
                  textAlign: 'center',
                  fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
                },
                left: 'center',
                top: compactRecovery ? -10 : isCompactLayout ? -2 : -4
              },
              {
                type: 'text',
                style: {
                  text: compactRecovery ? centerSubLabel.replace(': ', ':\n') : centerSubLabel,
                  width: compactRecovery ? recoveryTextWidth : undefined,
                  overflow: compactRecovery ? 'break' : undefined,
                  lineHeight: compactRecovery ? 12 : undefined,
                  fontSize: compactRecovery ? 10 : isCompactLayout ? 11 : 12,
                  fontWeight: 500,
                  fill: textColor,
                  opacity: 0.7,
                  textAlign: 'center',
                  fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
                },
                left: 'center',
                top: compactRecovery ? 14 : isCompactLayout ? 20 : 24
              }
            ]
        }
      ]
    };
  }

  private getRecoverySummaryOverride(): RecoverySummaryOverride | null {
    if (!this.enableRecoveryNowMode || this.chartDataType !== DataRecoveryTime.type) {
      return null;
    }

    const recovery = buildDashboardRecoveryPresentation(this.recoveryNow, {
      locale: this.locale,
      unitSettings: this.userUnitSettings,
    });
    if (!recovery) {
      if (this.recoveryNowStatus === 'ready') {
        return {
          label: 'No active recovery now',
          value: '',
          meta: 'You are fully recovered based on your latest activities.',
          layoutMode: 'fully-recovered',
        };
      }
      return null;
    }

    return {
      label: 'Recovery left',
      value: recovery.remainingText,
      meta: `Expected by: ${recovery.finishDateText} · ${recovery.finishClockText}`,
      layoutMode: 'default',
    };
  }

  private shouldEnableRecoveryRefreshTimer(): boolean {
    if (!this.enableRecoveryNowMode || this.chartDataType !== DataRecoveryTime.type) {
      return false;
    }
    const remainingSeconds = resolveRemainingRecoverySeconds(this.recoveryNow, Date.now());
    return remainingSeconds !== null && remainingSeconds > 0;
  }

  private updateRecoveryRefreshTimer(): void {
    if (!this.shouldEnableRecoveryRefreshTimer()) {
      this.clearRecoveryRefreshTimer();
      return;
    }

    if (this.recoveryRefreshIntervalHandle !== null) {
      return;
    }

    this.recoveryRefreshIntervalHandle = setInterval(() => {
      void this.refreshChart();
    }, RECOVERY_NOW_REFRESH_INTERVAL_MS);
  }

  private clearRecoveryRefreshTimer(): void {
    if (this.recoveryRefreshIntervalHandle === null) {
      return;
    }
    clearInterval(this.recoveryRefreshIntervalHandle);
    this.recoveryRefreshIntervalHandle = null;
  }

  private getSliceColor(slice: DashboardPieSlice, index: number): string {
    if (this.chartDataCategoryType === ChartDataCategoryTypes.ActivityType) {
      if (slice.isOther) {
        return AppColors.DarkGray;
      }

      const activityType = ActivityTypesHelper.resolveActivityType(slice.label);
      if (activityType !== undefined) {
        return this.eventColorService.getColorForActivityTypeByActivityTypeGroup(activityType);
      }
    }

    return this.dateTypePalette[index % this.dateTypePalette.length];
  }

  private getNormalizedUnitSettings(): UserUnitSettingsInterface {
    return normalizeUserUnitSettings(this.userUnitSettings);
  }

  private buildRecoverySeriesData(subtleBorderColor: string, recoveryColor: string): Array<{
    name: string;
    value: number;
    count: number;
    percent: number;
    itemStyle: { color: string; borderColor: string; borderWidth: number };
  }> | null {
    if (!this.enableRecoveryNowMode || this.chartDataType !== DataRecoveryTime.type) {
      return null;
    }

    const nowMs = Date.now();
    const activeTotalSeconds = resolveActiveRecoveryTotalSeconds(this.recoveryNow, nowMs);
    const remainingSeconds = resolveRemainingRecoverySeconds(this.recoveryNow, nowMs);
    const hasRenderableRecovery = activeTotalSeconds !== null
      && activeTotalSeconds > 0
      && remainingSeconds !== null;
    if (!hasRenderableRecovery) {
      if (this.recoveryNowStatus === 'ready') {
        return [
          {
            name: 'Recovered',
            value: 1,
            count: 0,
            percent: 100,
            itemStyle: {
              color: AppColors.DarkGray,
              borderColor: subtleBorderColor,
              borderWidth: 1.2
            }
          }
        ];
      }
      return null;
    }

    const elapsedSeconds = Math.max(0, activeTotalSeconds! - remainingSeconds!);
    const leftPercent = activeTotalSeconds! > 0 ? (remainingSeconds! / activeTotalSeconds!) * 100 : 0;
    const elapsedPercent = activeTotalSeconds! > 0 ? (elapsedSeconds / activeTotalSeconds!) * 100 : 0;

    return [
      {
        name: 'Recovery left',
        value: remainingSeconds!,
        count: 0,
        percent: leftPercent,
        itemStyle: {
          color: recoveryColor,
          borderColor: subtleBorderColor,
          borderWidth: 1.2
        }
      },
      {
        name: 'Elapsed',
        value: elapsedSeconds,
        count: 0,
        percent: elapsedPercent,
        itemStyle: {
          color: AppColors.DarkGray,
          borderColor: subtleBorderColor,
          borderWidth: 1.2
        }
      }
    ];
  }

  private updateNoDataErrorState(): void {
    this.applyNoDataOverlayState('default');

    const hasArrayData = Array.isArray(this.data);
    if (!hasArrayData) {
      this.showNoDataError = false;
      return;
    }

    if (this.data.length > 0) {
      this.showNoDataError = false;
      return;
    }

    if (!this.enableRecoveryNowMode || this.chartDataType !== DataRecoveryTime.type) {
      this.showNoDataError = true;
      return;
    }

    const nowMs = Date.now();
    const activeTotalSeconds = resolveActiveRecoveryTotalSeconds(this.recoveryNow, nowMs);
    const remainingSeconds = resolveRemainingRecoverySeconds(this.recoveryNow, nowMs);
    const hasRenderableRecovery = activeTotalSeconds !== null
      && activeTotalSeconds > 0
      && remainingSeconds !== null;
    if (hasRenderableRecovery) {
      this.showNoDataError = false;
      return;
    }

    const status = this.recoveryNowStatus;
    if (status === 'ready') {
      this.showNoDataError = false;
      return;
    }
    if (isDerivedMetricPendingStatus(status)) {
      this.applyNoDataOverlayState('updating');
      this.showNoDataError = true;
      return;
    }

    this.showNoDataError = true;
  }

  private applyNoDataOverlayState(
    state: 'default' | 'updating',
  ): void {
    if (state === 'updating') {
      this.noDataErrorMessage = 'Recovery is updating';
      this.noDataErrorHint = 'We are recalculating your current recovery window.';
      this.noDataErrorIcon = 'autorenew';
      return;
    }

    this.noDataErrorMessage = 'No data yet';
    this.noDataErrorHint = 'Try a different date range or metric';
    this.noDataErrorIcon = 'pie_chart';
  }
}

function hasRenderableSeries(option: ChartOption): boolean {
  const series = (option as { series?: unknown }).series;
  return Array.isArray(series) && series.length > 0;
}
