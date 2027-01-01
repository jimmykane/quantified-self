import { dashboardChartFrameGrid } from '../../../helpers/dashboard-chart-layout.helper';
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
import {
  ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS,
  EChartsHostController,
} from '../../../helpers/echarts-host-controller';
import {
  buildDashboardEChartsTooltipChrome,
  buildDashboardEChartsStyleTokens,
  renderDashboardEChartsTooltipCard,
} from '../../../helpers/dashboard-echarts-style.helper';
import { buildDashboardValueAxisConfig } from '../../../helpers/dashboard-echarts-yaxis.helper';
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
  DashboardEfficiencyTrendContext,
  DashboardEfficiencyTrendPoint,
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

type AxisTooltipParam = {
  data?: [number, number | null];
};

type EfficiencyXAxisLabelMode = 'year' | 'month-year' | 'day-month';

const DAY_MS = 24 * 60 * 60 * 1000;
const YEAR_MS = 365 * DAY_MS;

@Component({
  selector: 'app-efficiency-trend-chart',
  templateUrl: './charts.efficiency-trend.component.html',
  styleUrls: ['./charts.efficiency-trend.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class ChartsEfficiencyTrendComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() darkTheme = false;
  @Input() isLoading = false;
  @Input() trend?: DashboardEfficiencyTrendContext | null;
  @Input() status?: DashboardDerivedMetricStatus | null;
  @Input() infoTooltip?: string | null;
  @Input() reserveTitleActionSpace = false;
  @Input() mobileTapFeedbackOptions?: EChartsMobileTapFeedbackOptions | null;
  @Input() showMobileAxisPointerHandle = true;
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

  public latestValueText = '--';
  public showNoDataError = false;
  public noDataErrorMessage = 'No data yet';
  public noDataErrorHint = 'This chart needs derived efficiency trend data.';
  public noDataErrorIcon = 'show_chart';
  public selectedRange: DashboardDerivedChartRange = DASHBOARD_DERIVED_CHART_DEFAULT_RANGE;

  constructor(
    private eChartsLoader: EChartsLoaderService,
    private logger: LoggerService,
  ) {
    this.chartHost = new EChartsHostController({
      deferUntilNearViewport: true,
      eChartsLoader: this.eChartsLoader,
      logger: this.logger,
      logPrefix: '[ChartsEfficiencyTrendComponent]',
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

    if (changes.darkTheme || changes.isLoading || changes.trend || changes.status || changes.showMobileAxisPointerHandle) {
      void this.refreshChart();
    }
  }

  ngOnDestroy(): void {
    this.chartHost.dispose();
  }

  private async refreshChart(): Promise<void> {
    const points = this.getVisiblePoints();
    this.updateHeaderAndErrorState(points);

    const chart = await this.chartHost.init(
      this.chartDiv?.nativeElement,
      resolveEChartsThemeName(this.darkTheme),
    );

    if (!chart) {
      return;
    }

    this.chartHost.hideTooltip();
    this.chartHost.setOption(this.buildOption(points), ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS);
    this.chartHost.scheduleResize();
  }

  private getSortedPoints(): DashboardEfficiencyTrendPoint[] {
    return [...(this.trend?.points || [])]
      .filter(point => Number.isFinite(point.weekStartMs) && Number.isFinite(point.value))
      .sort((left, right) => left.weekStartMs - right.weekStartMs);
  }

  private getVisiblePoints(): DashboardEfficiencyTrendPoint[] {
    return filterDashboardDerivedWeeklyRange(this.getSortedPoints(), this.selectedRange);
  }

  private updateHeaderAndErrorState(points: DashboardEfficiencyTrendPoint[] = this.getVisiblePoints()): void {
    const latest = points[points.length - 1] || null;
    this.latestValueText = this.formatValue(latest?.value ?? null);

    this.showNoDataError = points.length === 0;
    this.noDataErrorMessage = 'No data yet';
    this.noDataErrorHint = 'This chart needs derived efficiency trend data.';
    this.noDataErrorIcon = 'show_chart';

    if (this.showNoDataError && isDerivedMetricPendingStatus(this.status)) {
      this.noDataErrorMessage = 'Efficiency trend is updating';
      this.noDataErrorHint = 'Derived efficiency trend is being recalculated.';
      this.noDataErrorIcon = 'autorenew';
    }
  }

  private buildOption(points: DashboardEfficiencyTrendPoint[]): ChartOption {
    if (!points.length) {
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

    const values = points.map(point => point.value);
    const valueAxis = buildDashboardValueAxisConfig(values, { rangeMode: 'data' });
    const labelMode = this.resolveXAxisLabelMode(points);
    const xAxisSplitNumber = style.isCompactLayout ? 4 : 7;

    return {
      animation: false,
      backgroundColor: 'transparent',
      textStyle: {
        color: style.textColor,
        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
      },
      grid: {
        left: 6,
        right: 6,
        top: 8,
        bottom: 6,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
        ...dashboardChartFrameGrid(this.chartDiv.nativeElement),
      },
      tooltip: {
        show: true,
        trigger: 'axis',
        triggerOn: resolveEChartsTooltipTriggerOn(true, isMobileTooltipViewport),
        axisPointer: { type: 'line' },
        renderMode: 'html',
        ...resolveEChartsTooltipSurfaceConfig(isMobileTooltipViewport),
        ...buildDashboardEChartsTooltipChrome(style),
        formatter: (params: AxisTooltipParam[]) => {
          const entry = Array.isArray(params) ? params[0]?.data : null;

          if (!entry) {
            return '';
          }

          return renderDashboardEChartsTooltipCard(style, {
            title: formatDashboardWeekRangeLabel(entry[0], undefined, 'UTC'),
            rows: [{ label: 'Efficiency', value: this.formatValue(entry[1]) }],
          });
        },
      },
      xAxis: {
        type: 'time',
        splitNumber: xAxisSplitNumber,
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
          color: style.textColor,
          fontSize: style.axisFontSize,
          hideOverlap: true,
          margin: 3,
          formatter: (value: number) => this.formatXAxisLabel(Number(value), labelMode),
        },
      },
      yAxis: {
        type: 'value',
        min: valueAxis.min,
        max: valueAxis.max,
        interval: valueAxis.interval,
        axisTick: { show: false },
        axisLine: { show: false },
        splitLine: { lineStyle: { color: style.gridColor } },
        axisLabel: {
          show: true,
          color: style.secondaryTextColor,
          fontSize: style.axisFontSize,
          hideOverlap: true,
        },
      },
      series: [
        {
          name: 'Efficiency',
          type: 'line',
          data: points.map(point => [point.weekStartMs, point.value] as const),
          // A single observed week has no segment to draw. Keep it visible.
          showSymbol: points.length === 1,
          symbol: points.length === 1 ? 'circle' : 'none',
          symbolSize: 6,
          itemStyle: { color: style.trendLineColor },
          lineStyle: {
            width: 1.3,
            color: style.trendLineColor,
          },
          areaStyle: {
            color: style.trendLineColor,
            opacity: 0.16,
          },
        },
      ],
    };
  }

  private resolveXAxisLabelMode(points: readonly DashboardEfficiencyTrendPoint[]): EfficiencyXAxisLabelMode {
    if (points.length < 2) {
      return 'day-month';
    }

    const minTime = points[0]?.weekStartMs ?? 0;
    const maxTime = points[points.length - 1]?.weekStartMs ?? minTime;
    const spanMs = Math.max(0, maxTime - minTime);

    if (spanMs >= (2 * YEAR_MS)) {
      return 'year';
    }

    if (spanMs >= (120 * DAY_MS)) {
      return 'month-year';
    }

    return 'day-month';
  }

  private formatXAxisLabel(value: number, mode: EfficiencyXAxisLabelMode): string {
    if (!Number.isFinite(value)) {
      return '';
    }

    const date = new Date(value);

    if (mode === 'year') {
      return getDateTimeFormatter(undefined, { year: 'numeric' }).format(date);
    }

    if (mode === 'month-year') {
      return getDateTimeFormatter(undefined, { month: 'short', year: '2-digit' }).format(date);
    }

    return getDateTimeFormatter(undefined, { month: 'short', day: 'numeric' }).format(date);
  }

  private formatValue(value: unknown): string {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return '--';
    }

    const numericValue = Number(value);

    return `${Math.round(numericValue * 100) / 100}`;
  }
}
