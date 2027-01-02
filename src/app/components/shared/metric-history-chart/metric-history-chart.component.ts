import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, viewChild } from '@angular/core';
import { AppColors } from '../../../services/color/app.colors';
import { buildFeaturedHistoryOption, buildMetricHistoryChartOption, normalizeMetricHistoryPoints, type MetricHistory } from '../../../helpers/metric-history-chart.helper';
import { buildDashboardEChartsStyleTokens, buildDashboardEChartsTooltipChrome, renderDashboardEChartsTooltipCard } from '../../../helpers/dashboard-echarts-style.helper';
import { ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS, EChartsHostController } from '../../../helpers/echarts-host-controller';
import { isEChartsMobileTooltipViewport, resolveEChartsMiniChartTooltipSurfaceConfig, resolveEChartsTooltipTriggerOn } from '../../../helpers/echarts-tooltip-interaction.helper';
import { resolveEChartsThemeName } from '../../../helpers/echarts-theme.helper';
import { formatDashboardWeekRangeLabel } from '../../../helpers/dashboard-chart-data.helper';
import { getDateTimeFormatter } from '../../../helpers/date-time-format.helper';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';

@Component({
  selector: 'app-metric-history-chart', standalone: true,
  template: `
    @if (history().featured; as feature) {
      <div class="history-legend">
        <span [style.--series-color]="feature.kind === 'score' ? feature.color : lineColor()">{{ label() }}</span>
        @if (feature.kind === 'comparison') {
          <span [style.--series-color]="feature.color">{{ feature.label }}</span>
        } @else {
          {{ history().caption }}
        }
        <ng-content />
      </div>
    }
    <div #chartDiv class="metric-history-plot" [class.featured-plot]="history().featured" role="img" [attr.aria-label]="accessibleSummary()"></div>
    @if (!history().featured) { <small>{{ history().caption }}</small> }
  `,
  styleUrl: './metric-history-chart.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MetricHistoryChartComponent {
  readonly history = input.required<MetricHistory>();
  readonly label = input.required<string>();
  readonly darkTheme = input(false);
  readonly lineColor = computed(() => this.darkTheme() ? AppColors.LightBlue : AppColors.DeepBlue);
  private readonly container = viewChild<ElementRef<HTMLElement>>('chartDiv');
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = new EChartsHostController({
    deferUntilNearViewport: true,
    eChartsLoader: inject(EChartsLoaderService), logger: inject(LoggerService), logPrefix: '[MetricHistoryChart]',
    onContainerResize: () => this.refreshChart(),
  });
  private renderVersion = 0;

  readonly accessibleSummary = computed(() => {
    const history = this.history();
    const points = history.featured ? history.points : normalizeMetricHistoryPoints(history.points);

    if (history.featured) {
      return history.caption + '. ' + points.map(point => this.dateLabel(point.time, history) + ' ' +
        this.rows(history, this.label(), point.time).map(row => row.label + ' ' + row.value).join(', ')).join('; ');
    }

    return `${this.label()} · ${history.caption}. ${points.map(point => `${this.dateLabel(point.time, history)}: ${point.value === null ? 'Unavailable' : history.points.find(source => source.time === point.time)?.valueText || 'Unavailable'}`).join('; ')}`;
  });

  constructor() {
    effect(() => this.refreshChart());
    this.destroyRef.onDestroy(() => { this.renderVersion++; this.host.dispose(); });
  }

  private refreshChart(): void {
    if (this.destroyRef.destroyed) return;
    const container = this.container()?.nativeElement;
    const history = this.history();
    const dark = this.darkTheme();
    const label = this.label();

    if (container) void this.render(container, history, dark, label);
  }

  private async render(container: HTMLElement, history: MetricHistory, dark: boolean, label: string): Promise<void> {
    const version = ++this.renderVersion;
    const chart = await this.host.init(container, resolveEChartsThemeName(dark));

    if (!chart || this.destroyRef.destroyed || version !== this.renderVersion) return;
    const style = buildDashboardEChartsStyleTokens(dark, container.clientWidth);
    const mobile = isEChartsMobileTooltipViewport();

    const shortDate = getDateTimeFormatter(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

    const option = history.featured
      ? buildFeaturedHistoryOption(history, label, { ...style, trendLineColor: this.lineColor() }, time => shortDate.format(time))
      : buildMetricHistoryChartOption(history.points, {
        color: style.trendLineColor, mutedColor: style.gridColor, baselineColor: style.axisColor, mode: history.mode,
      });

    option.tooltip = {
      trigger: 'axis', triggerOn: resolveEChartsTooltipTriggerOn(true, mobile), renderMode: 'html',
      ...resolveEChartsMiniChartTooltipSurfaceConfig(container), ...buildDashboardEChartsTooltipChrome(style),
      formatter: params => {
        const data = (Array.isArray(params) ? params[0] : params)?.data;
        const point = history.points.find(point => Array.isArray(data) && point.time === Number(data[0]));

        return point ? renderDashboardEChartsTooltipCard(style, {
          title: this.dateLabel(point.time, history), stackHeader: true,
          rows: this.rows(history, label, point.time),
        }) : '';
      },
    };
    this.host.hideTooltip();
    this.host.setOption(option, ECHARTS_CARTESIAN_IMMEDIATE_UPDATE_SETTINGS);
    this.host.scheduleResize();
  }

  private rows(history: MetricHistory, label: string, time: number) {
    const value = (points: MetricHistory['points']) => {
      const point = points.find(item => item.time === time);

      return Number.isFinite(point?.value) ? point.valueText : 'Unavailable';
    };

    const rows = [{ label, value: value(history.points),
      detail: history.mode === 'forecast' ? 'No additional training load; a scenario, not a prediction.' : undefined }];

    if (history.featured?.kind === 'comparison') {
      rows.push({ label: history.featured.label, value: value(history.featured.points), detail: undefined });
    }

    return rows;
  }

  private dateLabel(time: number, history: MetricHistory): string {
    return history.mode === 'forecast' || history.featured?.kind === 'score'
      ? getDateTimeFormatter(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(time)
      : formatDashboardWeekRangeLabel(time, undefined, 'UTC');
  }
}
