import { dashboardChartFrameGrid } from '../../../helpers/dashboard-chart-layout.helper';
import { trainingStateChartGrid, TRAINING_STATE_AXIS_LABEL } from '../../../helpers/training-state-chart-layout.helper';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import type { EChartsType } from 'echarts/core';
import { DataDuration, type UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { formatUnitAwareDataValue } from '@shared/unit-aware-display';
import {
  ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS,
  EChartsHostController,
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
  resolveEChartsTooltipTriggerOn,
} from '../../../helpers/echarts-tooltip-interaction.helper';
import {
  type DashboardDerivedMetricStatus,
  isDerivedMetricPendingStatus,
} from '../../../helpers/derived-metric-status.helper';
import { ECHARTS_GLOBAL_FONT_FAMILY, resolveEChartsThemeName } from '../../../helpers/echarts-theme.helper';
import { getDateTimeFormatter } from '../../../helpers/date-time-format.helper';
import type {
  DashboardIntensityDistributionContext,
  DashboardIntensityDistributionWeek,
} from '../../../helpers/dashboard-derived-metrics.helper';
import {
  DASHBOARD_DERIVED_CHART_DEFAULT_RANGE,
  filterDashboardDerivedWeeklyRange,
  normalizeDashboardDerivedChartRange,
  type DashboardDerivedChartRange,
} from '../../../helpers/dashboard-derived-chart-range.helper';
import { formatDashboardWeekRangeLabel } from '../../../helpers/dashboard-chart-data.helper';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';

type ChartOption = Parameters<EChartsType['setOption']>[0];

type IntensityXAxisLabelMode = 'day-month' | 'month-year' | 'year';

@Component({
  selector: 'app-intensity-distribution-chart',
  templateUrl: './charts.intensity-distribution.component.html',
  styleUrls: ['./charts.intensity-distribution.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class ChartsIntensityDistributionComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() darkTheme = false;
  @Input() unitSettings: UserUnitSettingsInterface | null | undefined = null;
  @Input() isLoading = false;
  @Input() distribution?: DashboardIntensityDistributionContext | null;
  @Input() status?: DashboardDerivedMetricStatus | null;
  @Input() infoTooltip?: string | null;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: EChartsMobileTapFeedbackOptions | null;
  @Input() showMobileAxisPointerHandle = true;
  @Input() weekContextTextOverride?: string | null;
  @Input()
  set range(value: DashboardDerivedChartRange | null | undefined) {
    const nextRange = normalizeDashboardDerivedChartRange(value);

    if (nextRange === this.selectedRange) {
      return;
    }

    this.selectedRange = nextRange;

    if (this.chartDiv?.nativeElement) {
      void this.refreshChart();
    } else {
      this.updateHeaderAndErrorState();
    }
  }
  @ViewChild('chartDiv', { static: true }) chartDiv!: ElementRef<HTMLDivElement>;

  private readonly chartHost: EChartsHostController;

  public easyText = '--';
  public moderateText = '--';
  public hardText = '--';
  public easyPercentText = '';
  public moderatePercentText = '';
  public hardPercentText = '';
  public weekContextText = 'Current week';
  public weekZoneTimeText = '';
  public showNoDataError = false;
  public noDataErrorMessage = 'No data yet';
  public noDataErrorHint = 'This chart needs derived intensity distribution data.';
  public noDataErrorIcon = 'query_stats';
  public selectedRange: DashboardDerivedChartRange = DASHBOARD_DERIVED_CHART_DEFAULT_RANGE;

  constructor(
    private eChartsLoader: EChartsLoaderService,
    private logger: LoggerService,
  ) {
    this.chartHost = new EChartsHostController({
      deferUntilNearViewport: true,
      eChartsLoader: this.eChartsLoader,
      logger: this.logger,
      logPrefix: '[ChartsIntensityDistributionComponent]',
      mobileTapFeedbackOptions: () => this.mobileTapFeedbackOptions,
    });
  }

  async ngAfterViewInit(): Promise<void> {
    await this.refreshChart();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.chartDiv?.nativeElement) {
      this.updateHeaderAndErrorState();

      return;
    }

    if (changes.darkTheme || changes.unitSettings || changes.isLoading || changes.distribution || changes.status
      || changes.showMobileAxisPointerHandle || changes.weekContextTextOverride) {
      void this.refreshChart();
    }
  }

  ngOnDestroy(): void {
    this.chartHost.dispose();
  }

  private async refreshChart(): Promise<void> {
    const weeks = this.getVisibleWeeks();
    this.updateHeaderAndErrorState(weeks);

    const chart = await this.chartHost.init(
      this.chartDiv?.nativeElement,
      resolveEChartsThemeName(this.darkTheme),
    );

    if (!chart) {
      return;
    }

    this.chartHost.hideTooltip();
    this.chartHost.setOption(this.buildOption(weeks), ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS);
    this.chartHost.scheduleResize();
  }

  private getSortedWeeks(): DashboardIntensityDistributionWeek[] {
    return [...(this.distribution?.weeks || [])]
      .filter(week => Number.isFinite(week.weekStartMs))
      .sort((left, right) => left.weekStartMs - right.weekStartMs);
  }

  private getVisibleWeeks(): DashboardIntensityDistributionWeek[] {
    return filterDashboardDerivedWeeklyRange(this.getSortedWeeks(), this.selectedRange);
  }

  private updateHeaderAndErrorState(weeks: DashboardIntensityDistributionWeek[] = this.getVisibleWeeks()): void {
    const latest = weeks[weeks.length - 1] || null;

    if (latest) {
      const total = latest.easySeconds + latest.moderateSeconds + latest.hardSeconds;
      this.easyText = this.formatZoneDuration(latest.easySeconds);
      this.moderateText = this.formatZoneDuration(latest.moderateSeconds);
      this.hardText = this.formatZoneDuration(latest.hardSeconds);
      this.easyPercentText = total > 0 ? this.formatPercent((latest.easySeconds / total) * 100) : '';
      this.moderatePercentText = total > 0 ? this.formatPercent((latest.moderateSeconds / total) * 100) : '';
      this.hardPercentText = total > 0 ? this.formatPercent((latest.hardSeconds / total) * 100) : '';
      this.weekContextText = this.resolveWeekContextText(latest.weekStartMs);
      this.weekZoneTimeText = total > 0 ? this.formatZoneDuration(total) : '';
    } else {
      this.easyText = '--';
      this.moderateText = '--';
      this.hardText = '--';
      this.easyPercentText = '';
      this.moderatePercentText = '';
      this.hardPercentText = '';
      this.weekContextText = 'Current week';
      this.weekZoneTimeText = '';
    }

    this.showNoDataError = weeks.length === 0;
    this.noDataErrorMessage = 'No data yet';
    this.noDataErrorHint = 'This chart needs derived intensity distribution data.';
    this.noDataErrorIcon = 'query_stats';

    if (this.showNoDataError && isDerivedMetricPendingStatus(this.status)) {
      this.noDataErrorMessage = 'Intensity distribution is updating';
      this.noDataErrorHint = 'Derived intensity distribution is being recalculated.';
      this.noDataErrorIcon = 'autorenew';
    }
  }

  private buildOption(weeks: DashboardIntensityDistributionWeek[]): ChartOption {
    if (!weeks.length) {
      return {
        animation: false,
        tooltip: { show: false },
        xAxis: [],
        yAxis: [],
        series: [],
      };
    }

    const chartWidth = this.chartDiv?.nativeElement?.clientWidth || 0;
    const style = buildDashboardEChartsStyleTokens(this.darkTheme, chartWidth);
    const isMobileTooltipViewport = isEChartsMobileTooltipViewport();

    const mobileAxisPointerHandle = isMobileTooltipViewport && this.showMobileAxisPointerHandle
      ? {
        show: true,
        size: 20,
        margin: 4,
        throttle: 16,
        color: style.axisColor,
      }
      : { show: false };

    const categories = weeks.map((week) => week.weekStartMs);
    const xAxisLabelMode = this.resolveXAxisLabelMode(weeks);
    const xAxisLabelInterval = this.buildXAxisLabelInterval(weeks.length, style.isCompactLayout);

    return {
      animation: false,
      backgroundColor: 'transparent',
      textStyle: {
        color: style.textColor,
        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
      },
      grid: {
        left: 8,
        right: 6,
        top: 6,
        ...trainingStateChartGrid(),
        ...dashboardChartFrameGrid(this.chartDiv.nativeElement),
      },
      tooltip: {
        show: true,
        trigger: 'axis',
        triggerOn: resolveEChartsTooltipTriggerOn(true, isMobileTooltipViewport),
        axisPointer: { type: 'shadow' },
        renderMode: 'html',
        // Coverage can exceed compact plot height; use the shared viewport host on phones too.
        ...resolveEChartsTooltipSurfaceConfig(false),
        ...buildDashboardEChartsTooltipChrome(style),
        formatter: (params: Array<{ axisValue?: string | number; seriesName?: string; value?: number }>) => {
          if (!Array.isArray(params) || params.length === 0) {
            return '';
          }

          const axisHeading = this.formatTooltipWeekLabel(params[0]?.axisValue ?? null);
          const week = weeks.find(candidate => candidate.weekStartMs === Number(params[0]?.axisValue));

          const total = week
            ? week.easySeconds + week.moderateSeconds + week.hardSeconds
            : 0;

          const rows = params
            .map((entry) => {
              const seriesName = `${entry?.seriesName || ''}`.trim();
              const valueText = this.formatZoneDurationWithPercent(entry?.value ?? null, total);
              return seriesName
                ? { label: seriesName, value: valueText }
                : { label: 'Value', value: valueText };
            })
            .filter((row) => row.value.trim().length > 0);

          const coverage = this.distribution?.coverageWeeks?.find(candidate => candidate.weekStartMs === week?.weekStartMs);

          if (coverage) {
            rows.push({
              label: 'Zone sources',
              value: coverage.powerActivityCount > 0 && coverage.heartRateActivityCount > 0
                ? 'Power and heart rate'
                : coverage.powerActivityCount > 0 ? 'Power' : 'Heart rate',
            });

            for (const [label, count, seconds] of [
              ['Power', coverage.powerActivityCount, coverage.powerZoneSeconds],
              ['Heart rate', coverage.heartRateActivityCount, coverage.heartRateZoneSeconds],
            ] as const) {
              if (count > 0) {
                rows.push({ label, value: `${count} ${count === 1 ? 'activity' : 'activities'} · ${this.formatZoneDuration(seconds)}` });
              }
            }

            rows.push({ label: 'Without usable zones', value: `${coverage.excludedActivityCount} ${coverage.excludedActivityCount === 1 ? 'activity' : 'activities'}` });
          }

          return renderDashboardEChartsTooltipCard(style, {
            title: axisHeading,
            rows,
          });
        },
      },
      xAxis: {
        type: 'category',
        data: categories,
        axisPointer: {
          show: true,
          snap: true,
          triggerTooltip: true,
          label: { show: false },
          handle: mobileAxisPointerHandle,
        },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: style.axisColor } },
        splitLine: { show: false },
        axisLabel: {
          color: style.secondaryTextColor,
          hideOverlap: true,
          interval: xAxisLabelInterval,
          ...TRAINING_STATE_AXIS_LABEL,
          formatter: (value: string | number) => this.formatXAxisLabel(value, xAxisLabelMode),
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        splitNumber: 3,
        axisTick: { show: false },
        axisLine: { show: false },
        splitLine: { lineStyle: { color: style.gridColor } },
        axisLabel: {
          show: true,
          color: style.textColor,
          fontSize: style.axisFontSize,
          formatter: (value: string | number) => this.formatZoneDuration(value),
        },
      },
      series: [
        {
          name: 'Easy',
          type: 'bar',
          stack: 'intensity',
          data: weeks.map(week => week.easySeconds),
          itemStyle: { color: '#43a047' },
          barMaxWidth: 28,
        },
        {
          name: 'Moderate',
          type: 'bar',
          stack: 'intensity',
          data: weeks.map(week => week.moderateSeconds),
          itemStyle: { color: '#fb8c00' },
          barMaxWidth: 28,
        },
        {
          name: 'Hard',
          type: 'bar',
          stack: 'intensity',
          data: weeks.map(week => week.hardSeconds),
          itemStyle: { color: '#e53935' },
          barMaxWidth: 28,
        },
      ],
    };
  }

  private formatPercent(value: unknown): string {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return '--';
    }

    return `${Math.round(Number(value))}%`;
  }

  private formatZoneDuration(value: unknown): string {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return '--';
    }

    return formatUnitAwareDataValue(DataDuration.type, Math.max(0, Number(value)), this.unitSettings, {
      compactDuration: true,
    }) ?? '--';
  }

  private formatZoneDurationWithPercent(value: unknown, totalSeconds: number): string {
    const duration = this.formatZoneDuration(value);

    if (!Number.isFinite(Number(value)) || totalSeconds <= 0) {
      return duration;
    }

    return `${duration} · ${this.formatPercent((Number(value) / totalSeconds) * 100)}`;
  }

  private resolveWeekContextText(weekStartMs: number): string {
    const override = `${this.weekContextTextOverride || ''}`.trim();

    if (override) {
      return override;
    }

    const currentWeekStartMs = this.resolveUtcWeekStartMs(Date.now());
    const contextPrefix = weekStartMs === currentWeekStartMs ? 'Current week' : 'Latest week';
    const weekEndMs = weekStartMs + (6 * 24 * 60 * 60 * 1000);

    const startLabel = getDateTimeFormatter(undefined, {
      month: 'short',
      day: 'numeric',
    }).format(new Date(weekStartMs));

    const endLabel = getDateTimeFormatter(undefined, {
      month: 'short',
      day: 'numeric',
    }).format(new Date(weekEndMs));

    return `${contextPrefix} (${startLabel} - ${endLabel})`;
  }

  private resolveUtcWeekStartMs(timeMs: number): number {
    const date = new Date(timeMs);
    const dayIndexMondayFirst = (date.getUTCDay() + 6) % 7;

    return Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - dayIndexMondayFirst,
    );
  }

  private resolveXAxisLabelMode(weeks: DashboardIntensityDistributionWeek[]): IntensityXAxisLabelMode {
    if (weeks.length < 2) {
      return 'day-month';
    }

    const firstWeekMs = weeks[0]?.weekStartMs ?? 0;
    const lastWeekMs = weeks[weeks.length - 1]?.weekStartMs ?? firstWeekMs;
    const spanMs = Math.max(0, lastWeekMs - firstWeekMs);
    const spanDays = spanMs / (24 * 60 * 60 * 1000);
    const spansMultipleYears = new Date(firstWeekMs).getFullYear() !== new Date(lastWeekMs).getFullYear();

    if (spanDays >= 730) {
      return 'year';
    }

    if (spansMultipleYears || spanDays >= 180) {
      return 'month-year';
    }

    return 'day-month';
  }

  private buildXAxisLabelInterval(
    weekCount: number,
    isCompactLayout: boolean,
  ): 0 | ((index: number) => boolean) {
    const normalizedWeekCount = Math.max(0, Math.floor(weekCount));
    const maximumLabels = isCompactLayout ? 6 : 8;

    if (normalizedWeekCount <= maximumLabels) {
      return 0;
    }

    const lastIndex = normalizedWeekCount - 1;
    const step = Math.max(1, Math.ceil(lastIndex / Math.max(1, maximumLabels - 1)));

    return (index: number) => index === 0 || index === lastIndex || index % step === 0;
  }

  private formatXAxisLabel(value: string | number | null | undefined, mode: IntensityXAxisLabelMode): string {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return '';
    }

    const date = new Date(Number(value));

    switch (mode) {
      case 'year':
        return getDateTimeFormatter(undefined, { year: 'numeric' }).format(date);
      case 'month-year':
        return getDateTimeFormatter(undefined, { month: 'short', year: 'numeric' }).format(date);
      case 'day-month':
      default:
        return getDateTimeFormatter(undefined, { month: 'short', day: 'numeric' }).format(date);
    }
  }

  private formatTooltipWeekLabel(value: string | number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return '';
    }

    return formatDashboardWeekRangeLabel(Number(value), undefined, 'UTC');
  }
}
