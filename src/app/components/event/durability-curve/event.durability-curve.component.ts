import { EventChartExportActionsComponent } from '../chart-export/event-chart-export-actions.component';
import { applyChartExportLegend, type ChartExportSnapshot } from '../../../services/event-chart-export.service';
import {
  AfterViewInit,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  TemplateRef,
  ViewChild,
} from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Subscription } from 'rxjs';
import type { EChartsType } from 'echarts/core';

import {
  ActivityInterface,
  DataDuration,
  DataHeartRate,
  DataPower,
} from '@sports-alliance/sports-lib';
import { AppBreakpoints } from '../../../constants/breakpoints';
import { AppColors } from '../../../services/color/app.colors';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import {
  PerformanceCurveBestEffortMarker,
  PerformanceCurveDataService,
  PerformanceCurveDurabilityActivitySummary,
  PerformanceCurveDurabilitySeries,
} from '../../../services/performance-curve-data.service';
import {
  ECHARTS_CARTESIAN_MERGE_UPDATE_SETTINGS,
  EChartsHostController
} from '../../../helpers/echarts-host-controller';
import {
  buildEventEChartsVisualTokens,
  calculateEventEChartsAxisRange,
  toFiniteEventEChartsNumber
} from '../../../helpers/event-echarts-common.helper';
import {
  type EChartsMobileTapFeedbackOptions,
  resolveEChartsTooltipSurfaceConfig,
  resolveEChartsTooltipTriggerOn
} from '../../../helpers/echarts-tooltip-interaction.helper';
import { ECHARTS_GLOBAL_FONT_FAMILY, resolveEChartsThemeName } from '../../../helpers/echarts-theme.helper';
import { SharedModule } from '../../../modules/shared.module';

type ChartOption = Parameters<EChartsType['setOption']>[0];

const BEST_EFFORT_WINDOWS = [5, 30, 60, 300, 1200, 3600, 7200];
const DURATION_TICK_CANDIDATES_SECONDS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200];
const EFFICIENCY_TICK_CANDIDATES = [0.05, 0.1, 0.2, 0.25, 0.5];
const EFFORT_MARKER_COLORS = ['#ff7043', '#ffa726', '#ffd54f', '#66bb6a', '#42a5f5', '#ab47bc'];
const DURABILITY_FALLBACK_COLORS = ['#16B4EA', '#FF7043', '#66BB6A', '#AB47BC', '#FFA726', '#42A5F5', '#EC407A'];

interface EventDurabilitySummaryViewModel {
  activityId: string;
  label: string;
  eligibilityText: string;
  contextText: string;
  evidenceText: string | null;
  isEligible: boolean;
}

@Component({
  selector: 'app-event-durability-curve',
  templateUrl: './event.durability-curve.component.html',
  styleUrls: ['./event.durability-curve.component.css', '../performance-charts/performance-chart-header.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [EventChartExportActionsComponent, SharedModule],
})
export class EventDurabilityCurveComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() activities: ActivityInterface[] = [];
  @Input() darkTheme = false;
  @Input() useAnimations = false;
  @Input() isMerge = false;
  @Input() previewMode = false;
  @Input() chartExportEnabled = false;
  @Input() headerActions: TemplateRef<unknown> | null = null;
  @Input() mobileTapFeedbackOptions?: EChartsMobileTapFeedbackOptions | null;

  @ViewChild('chartDiv', { static: true }) chartDiv!: ElementRef<HTMLDivElement>;

  public chartDescription = 'Aerobic efficiency over time. Downward drift can indicate fatigue.';
  public summaryViewModels: EventDurabilitySummaryViewModel[] = [];
  public isMobile = false;
  public summaryDetailsExpanded = true;

  private chartHost: EChartsHostController;
  private breakpointSubscription: Subscription;

  constructor(
    private breakpointObserver: BreakpointObserver,
    private eChartsLoader: EChartsLoaderService,
    private eventColorService: AppEventColorService,
    private logger: LoggerService,
    private performanceCurveDataService: PerformanceCurveDataService,
    private changeDetector: ChangeDetectorRef,
  ) {
    this.chartHost = new EChartsHostController({
      eChartsLoader: this.eChartsLoader,
      logger: this.logger,
      logPrefix: '[EventDurabilityCurveComponent]',
      initOptions: {
        useDirtyRect: true,
      },
      mobileTapFeedbackOptions: () => this.mobileTapFeedbackOptions,
    });

    this.breakpointSubscription = this.breakpointObserver
      .observe([AppBreakpoints.XSmall])
      .subscribe((result) => {
        const wasMobile = this.isMobile;
        this.isMobile = result.matches;

        if (wasMobile !== this.isMobile) {
          this.summaryDetailsExpanded = !this.isMobile;
          this.changeDetector.markForCheck();
          if (this.chartDiv?.nativeElement) {
            void this.refreshChart();
          }
        }
      });
  }

  async ngAfterViewInit(): Promise<void> {
    await this.refreshChart();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.chartDiv?.nativeElement) {
      return;
    }

    if (changes.activities || changes.darkTheme || changes.useAnimations || changes.isMerge) {
      void this.refreshChart();
    }
  }

  ngOnDestroy(): void {
    if (this.breakpointSubscription) {
      this.breakpointSubscription.unsubscribe();
    }
    this.chartHost.dispose();
  }

  toggleSummaryDetails(): void {
    this.summaryDetailsExpanded = !this.summaryDetailsExpanded;
    this.changeDetector.markForCheck();
    requestAnimationFrame(() => this.chartHost.scheduleResize());
  }

  private async refreshChart(): Promise<void> {
    const chart = await this.chartHost.init(
      this.chartDiv?.nativeElement,
      resolveEChartsThemeName(this.darkTheme)
    );
    if (!chart) {
      return;
    }

    const { renderSeries, activitySummaries, markers } = this.buildRenderData(this.isMobile);
    this.summaryViewModels = this.buildSummaryViewModels(activitySummaries);
    this.chartDescription = this.resolveChartDescription(renderSeries);
    this.changeDetector.markForCheck();
    const option = this.buildChartOption(renderSeries, markers);
    this.chartHost.setOption(option, ECHARTS_CARTESIAN_MERGE_UPDATE_SETTINGS);
    this.chartHost.scheduleResize();
  }

  private buildRenderData(isMobile: boolean) {
    const data = this.performanceCurveDataService.buildDurabilitySeriesWithMarkerSource(this.activities, {
      isMerge: this.isMerge,
      maxPointsPerSeries: isMobile ? 220 : 640,
    });
    const markers = this.performanceCurveDataService.buildBestEffortMarkers(data.markerSourceSeries, {
      windowDurations: BEST_EFFORT_WINDOWS,
      maxMarkersPerWindow: isMobile ? 3 : 6,
    });
    return { renderSeries: data.renderSeries, activitySummaries: data.activitySummaries, markers };
  }

  readonly captureChartForExport = (): ChartExportSnapshot | null => {
    const chart = this.chartHost.getChart();
    if (!chart) return null;
    const data = this.buildRenderData(false);
    if (!data.renderSeries.length) return null;
    const option = this.buildChartOption(data.renderSeries, data.markers, false);
    return {
      title: 'Durability',
      darkTheme: this.darkTheme,
      option: applyChartExportLegend(option, chart),
    };
  };

  private buildChartOption(
    durabilitySeries: PerformanceCurveDurabilitySeries[],
    bestEffortMarkers: PerformanceCurveBestEffortMarker[],
    isMobile = this.isMobile,
  ): ChartOption {
    const chartStyle = buildEventEChartsVisualTokens(this.darkTheme, isMobile);
    const textColor = chartStyle.textColor;
    const axisColor = chartStyle.axisColor;
    const axisLabelFontSize = chartStyle.axisLabelFontSize;
    const tooltipExtraCssText = chartStyle.tooltipExtraCssText;

    if (durabilitySeries.length === 0) {
      return {
        animation: this.useAnimations === true,
        backgroundColor: 'transparent',
        legend: { show: false },
        xAxis: [],
        yAxis: [],
        series: [],
      };
    }

    const activityLabels = new Set<string>(durabilitySeries.map((seriesEntry) => seriesEntry.label));
    const markerLabels = new Set<string>(bestEffortMarkers.map((marker) => marker.windowLabel));
    const singleActivity = activityLabels.size <= 1;
    const legendData = singleActivity
      ? [...markerLabels.values()]
      : [...new Set([...activityLabels.values(), ...markerLabels.values()]).values()];
    const showLegend = legendData.length > 0;

    const durabilityPoints = durabilitySeries.flatMap((seriesEntry) => seriesEntry.points);
    const durations = durabilityPoints.map((point) => point.duration);
    const efficiencyValues = durabilityPoints.map((point) => point.efficiency);
    const maxDuration = durations.length > 0 ? Math.max(...durations) : 1;
    const durationAxis = this.buildDurationAxisConfig(maxDuration, isMobile);
    const [efficiencyMin, efficiencyMax] = calculateEventEChartsAxisRange(efficiencyValues, {
      fallbackMin: 1,
      fallbackMax: 2.5,
    });
    const efficiencyAxis = this.buildEfficiencyAxisConfig(efficiencyMin, efficiencyMax, isMobile);
    const efficiencyUnitLabel = this.resolveEfficiencyUnitLabel(durabilitySeries);

    const usedSeriesColors = new Set<string>();
    const series: Array<Record<string, unknown>> = durabilitySeries.map((seriesEntry, seriesIndex) => {
      const baseColor = this.eventColorService.getActivityColor(this.activities, seriesEntry.activity) || AppColors.Blue;
      const seriesColor = this.resolveUniqueColor(baseColor, usedSeriesColors, seriesIndex, DURABILITY_FALLBACK_COLORS);
      return {
        type: 'line',
        id: `durability:${seriesEntry.activityId}`,
        name: seriesEntry.label,
        data: seriesEntry.points.map((point) => ({
          value: [point.duration, point.efficiency],
          duration: point.duration,
          efficiency: point.efficiency,
          output: point.output,
          outputUnit: point.outputUnit,
          heartRate: point.heartRate,
        })),
        showSymbol: false,
        smooth: 0.2,
        lineStyle: {
          width: 2,
          color: seriesColor,
        },
        itemStyle: {
          color: seriesColor,
        },
        emphasis: {
          focus: activityLabels.size > 1 ? 'series' : 'none',
          scale: true,
        },
        z: 15,
      };
    });

    const markersByWindow = bestEffortMarkers.reduce((map, marker) => {
      const collection = map.get(marker.windowLabel) ?? [];
      collection.push(marker);
      map.set(marker.windowLabel, collection);
      return map;
    }, new Map<string, PerformanceCurveBestEffortMarker[]>());

    [...markersByWindow.entries()].forEach(([windowLabel, markerEntries], index) => {
      const preferredMarkerColor = EFFORT_MARKER_COLORS[index % EFFORT_MARKER_COLORS.length];
      const markerColor = this.resolveUniqueColor(
        preferredMarkerColor,
        usedSeriesColors,
        index,
        [...EFFORT_MARKER_COLORS, ...DURABILITY_FALLBACK_COLORS]
      );
      series.push({
        type: 'scatter',
        id: `effort:${windowLabel}`,
        name: windowLabel,
        symbol: 'diamond',
        symbolSize: isMobile ? 6 : 8,
        itemStyle: {
          color: markerColor,
          borderColor: chartStyle.subtleBorderColor,
          borderWidth: 1,
        },
        data: markerEntries.map((marker) => ({
          value: [marker.duration, marker.efficiency],
          duration: marker.duration,
          efficiency: marker.efficiency,
          markerOutput: marker.output,
          outputUnit: marker.outputUnit,
          startDuration: marker.startDuration,
          endDuration: marker.endDuration,
          windowLabel: marker.windowLabel,
          activityLabel: marker.activityLabel,
        })),
        z: 40,
      });
    });

    return {
      animation: this.useAnimations === true,
      backgroundColor: 'transparent',
      textStyle: {
        color: textColor,
        fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
      },
      legend: {
        show: showLegend,
        data: legendData,
        icon: 'circle',
        itemWidth: isMobile ? 8 : 10,
        itemHeight: isMobile ? 8 : 10,
        type: legendData.length > 5 ? 'scroll' : 'plain',
        top: 2,
        left: 'center',
        textStyle: {
          color: textColor,
          fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
          fontSize: isMobile ? 12 : 13,
        },
      },
      grid: {
        left: isMobile ? 46 : 54,
        right: isMobile ? 10 : 14,
        top: showLegend ? 18 : 0,
        bottom: isMobile ? 20 : 16,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: durationAxis.max,
        interval: durationAxis.interval,
        axisLine: {
          lineStyle: { color: axisColor },
        },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          hideOverlap: true,
          color: textColor,
          fontSize: axisLabelFontSize,
          formatter: (value: number) => this.formatDurationLabel(value),
        },
      },
      yAxis: {
        type: 'value',
        min: efficiencyAxis.min,
        max: efficiencyAxis.max,
        interval: efficiencyAxis.interval,
        name: efficiencyUnitLabel,
        nameLocation: 'middle',
        nameGap: isMobile ? 36 : 42,
        nameTextStyle: {
          color: textColor,
          fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
        },
        axisLine: {
          lineStyle: { color: axisColor },
        },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          hideOverlap: true,
          color: textColor,
          fontSize: axisLabelFontSize,
          formatter: (value: number) => this.formatEfficiencyAxisLabel(value),
        },
      },
      tooltip: {
        trigger: isMobile ? 'axis' : 'item',
        triggerOn: resolveEChartsTooltipTriggerOn(true, isMobile),
        alwaysShowContent: isMobile,
        axisPointer: isMobile
          ? {
            type: 'line',
            snap: true,
            label: { show: false },
            handle: {
              show: true,
              size: 22,
              margin: 8,
              color: chartStyle.dataZoomHandleColor,
              shadowBlur: 3,
              shadowColor: chartStyle.emphasisShadowColor,
            },
          }
          : undefined,
        renderMode: 'html',
        ...resolveEChartsTooltipSurfaceConfig(isMobile),
        extraCssText: tooltipExtraCssText,
        backgroundColor: chartStyle.tooltipBackgroundColor,
        borderColor: chartStyle.tooltipBorderColor,
        borderWidth: 1,
        textStyle: {
          color: chartStyle.tooltipTextColor,
          fontFamily: ECHARTS_GLOBAL_FONT_FAMILY,
        },
        formatter: (params: unknown) => this.formatTooltip(params, activityLabels.size > 1),
      },
      series,
    };
  }

  private formatTooltip(params: unknown, hasMultipleActivities: boolean): string {
    const resolved = Array.isArray(params)
      ? params.find((item: any) => item && item.data)
      : params;

    const entry = resolved as {
      seriesId?: string;
      seriesName?: string;
      data?: any;
      value?: unknown;
    };

    if (!entry || !entry.seriesId) {
      return '';
    }

    const paneType = `${entry.seriesId}`.split(':')[0];
    const data = entry.data ?? {};

    if (paneType === 'durability') {
      const duration = toFiniteEventEChartsNumber(data.duration) ?? this.extractTupleValue(entry.value, 0) ?? 0;
      const efficiency = toFiniteEventEChartsNumber(data.efficiency) ?? this.extractTupleValue(entry.value, 1);
      const output = toFiniteEventEChartsNumber(data.output);
      const outputUnit = data.outputUnit === 'm/s' ? 'm/s' : 'W';
      const heartRate = toFiniteEventEChartsNumber(data.heartRate);

      if (efficiency === null) {
        return '';
      }

      const lines = [`<b>${this.formatDurationLabel(duration)}</b>`];
      if (hasMultipleActivities) {
        lines.push(`${entry.seriesName}`);
      }

      lines.push(`Efficiency: <b>${efficiency.toFixed(outputUnit === 'W' ? 2 : 4)} ${outputUnit}/bpm</b>`);
      if (output !== null && heartRate !== null) {
        lines.push(`Rolling: <b>${this.formatOutputLabel(output, outputUnit)}</b> / <b>${this.formatHeartRateLabel(heartRate, true)}</b>`);
      }

      return lines.join('<br/>');
    }

    if (paneType === 'effort') {
      const windowLabel = `${data.windowLabel ?? entry.seriesName ?? ''}`;
      const activityLabel = `${data.activityLabel ?? ''}`;
      const output = toFiniteEventEChartsNumber(data.markerOutput);
      const outputUnit = data.outputUnit === 'm/s' ? 'm/s' : 'W';
      const startDuration = toFiniteEventEChartsNumber(data.startDuration);
      const endDuration = toFiniteEventEChartsNumber(data.endDuration);

      if (!windowLabel || output === null) {
        return '';
      }

      const intervalLabel = (startDuration !== null && endDuration !== null)
        ? `${this.formatDurationLabel(startDuration)} - ${this.formatDurationLabel(endDuration)}`
        : '';

      const lines = [`<b>${windowLabel} Best Effort</b>`];
      if (activityLabel.length > 0) {
        lines.push(activityLabel);
      }

      lines.push(`Output: <b>${this.formatOutputLabel(output, outputUnit)}</b>`);
      if (intervalLabel.length > 0) {
        lines.push(`Window: <b>${intervalLabel}</b>`);
      }

      return lines.join('<br/>');
    }

    return '';
  }

  private extractTupleValue(value: unknown, index: number): number | null {
    if (!Array.isArray(value)) {
      return null;
    }

    return toFiniteEventEChartsNumber(value[index]);
  }

  private resolveUniqueColor(
    preferredColor: string,
    usedColors: Set<string>,
    seriesIndex: number,
    palette: string[]
  ): string {
    const normalizedPreferred = `${preferredColor}`.trim().toLowerCase();
    if (normalizedPreferred.length > 0 && !usedColors.has(normalizedPreferred)) {
      usedColors.add(normalizedPreferred);
      return preferredColor;
    }

    for (let i = 0; i < palette.length; i += 1) {
      const candidate = palette[(seriesIndex + i) % palette.length];
      const normalizedCandidate = candidate.toLowerCase();
      if (!usedColors.has(normalizedCandidate)) {
        usedColors.add(normalizedCandidate);
        return candidate;
      }
    }

    const fallback = palette[seriesIndex % palette.length];
    usedColors.add(fallback.toLowerCase());
    return fallback;
  }

  private buildDurationAxisConfig(maxDuration: number, isMobile = this.isMobile): { max: number; interval: number } {
    if (!Number.isFinite(maxDuration) || maxDuration <= 0) {
      return { max: 60, interval: 10 };
    }

    const targetTicks = isMobile ? 6 : 9;
    let bestInterval = DURATION_TICK_CANDIDATES_SECONDS[0];
    let bestScore = Number.POSITIVE_INFINITY;

    DURATION_TICK_CANDIDATES_SECONDS.forEach((candidate) => {
      const roundedMax = Math.ceil(maxDuration / candidate) * candidate;
      const ticks = Math.floor(roundedMax / candidate) + 1;
      const score = Math.abs(ticks - targetTicks);
      if (score < bestScore) {
        bestInterval = candidate;
        bestScore = score;
      }
    });

    const roundedMax = Math.ceil(maxDuration / bestInterval) * bestInterval;
    return {
      max: Math.max(bestInterval, roundedMax),
      interval: bestInterval,
    };
  }

  private buildEfficiencyAxisConfig(minValue: number, maxValue: number, isMobile = this.isMobile): { min: number; max: number; interval: number } {
    if (!Number.isFinite(minValue) || !Number.isFinite(maxValue) || maxValue <= minValue) {
      return { min: 1, max: 2.5, interval: 0.25 };
    }

    const targetTicks = isMobile ? 5 : 7;
    let bestInterval = EFFICIENCY_TICK_CANDIDATES[0];
    let bestScore = Number.POSITIVE_INFINITY;

    EFFICIENCY_TICK_CANDIDATES.forEach((candidate) => {
      const snappedMin = Math.floor(minValue / candidate) * candidate;
      const snappedMax = Math.ceil(maxValue / candidate) * candidate;
      const tickCount = Math.floor((snappedMax - snappedMin) / candidate) + 1;
      const score = Math.abs(tickCount - targetTicks);
      if (score < bestScore) {
        bestScore = score;
        bestInterval = candidate;
      }
    });

    const snappedMin = Math.floor(minValue / bestInterval) * bestInterval;
    const snappedMax = Math.ceil(maxValue / bestInterval) * bestInterval;
    return {
      min: snappedMin,
      max: Math.max(snappedMin + bestInterval, snappedMax),
      interval: bestInterval,
    };
  }

  private formatDurationLabel(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return '';
    }

    return new DataDuration(seconds).getDisplayValue(false, false).trim();
  }

  private formatEfficiencyAxisLabel(value: number): string {
    if (!Number.isFinite(value)) {
      return '';
    }

    return value.toFixed(2).replace(/\.?0+$/, '');
  }

  private formatPowerLabel(power: number, includeUnit = false): string {
    if (!Number.isFinite(power)) {
      return '';
    }

    const dataPower = new DataPower(power);
    const value = `${dataPower.getDisplayValue()}`.trim();
    if (!includeUnit) {
      return value;
    }

    const unit = `${dataPower.getDisplayUnit()}`.trim();
    return unit.length > 0
      ? `${value} ${unit}`
      : value;
  }

  private formatOutputLabel(output: number, unit: 'W' | 'm/s'): string {
    if (unit === 'W') {
      return this.formatPowerLabel(output, true);
    }
    return `${output.toFixed(2)} m/s`;
  }

  private formatHeartRateLabel(heartRate: number, includeUnit = false): string {
    if (!Number.isFinite(heartRate)) {
      return '';
    }

    const dataHeartRate = new DataHeartRate(heartRate);
    const value = `${dataHeartRate.getDisplayValue()}`.trim();
    if (!includeUnit) {
      return value;
    }

    const unit = `${dataHeartRate.getDisplayUnit()}`.trim();
    return unit.length > 0
      ? `${value} ${unit}`
      : value;
  }

  private resolveEfficiencyUnitLabel(series: PerformanceCurveDurabilitySeries[]): string {
    const units = new Set(series.map(item => item.outputUnit));
    if (units.size !== 1) {
      return 'Output/HR';
    }
    return `${series[0]?.outputUnit || 'Output'}/bpm`;
  }

  private resolveChartDescription(series: PerformanceCurveDurabilitySeries[]): string {
    const units = new Set(series.map(item => item.outputUnit));
    if (units.size === 1 && units.has('W')) {
      return 'How consistently you held power for your heart rate. Lower later values can indicate fatigue.';
    }
    if (units.size === 1 && units.has('m/s')) {
      return 'How consistently you held speed for your heart rate. Lower later values can indicate fatigue.';
    }
    return 'How consistently your output matched your heart rate. Lower later values can indicate fatigue.';
  }

  private buildSummaryViewModels(
    summaries: PerformanceCurveDurabilityActivitySummary[] | undefined,
  ): EventDurabilitySummaryViewModel[] {
    return (summaries || []).map((item) => {
      const { summary } = item;
      const coveragePercent = Math.round(summary.coverageRatio * 100);
      const durationText = this.formatDurationLabel(summary.durationSeconds) || 'Unknown duration';
      const qualifyingDurationText = this.formatDurationLabel(summary.qualifyingDurationSeconds) || 'No';
      const outputLabel = summary.outputSource === 'power' ? 'power' : 'speed';
      const matchedDataText = summary.qualifyingDurationSeconds > 0
        ? `${qualifyingDurationText} of matched ${outputLabel} and heart-rate data (${coveragePercent}% coverage)`
        : `No matched ${outputLabel} and heart-rate data`;
      const contextText = summary.context
        ? `${summary.context.poolLengthMeters} m · ${summary.context.stroke} · ${summary.eligibility.validSampleCount} comparable lengths`
        : `${durationText} total · ${matchedDataText} · warm-up and cool-down excluded`;
      let evidenceText: string | null = null;
      if (summary.evidence?.kind === 'aerobic-efficiency') {
        evidenceText = `${this.describeEfficiencyChange(summary.evidence.decouplingPercent)}. Second-half ${outputLabel} was ${summary.evidence.outputRetentionPercent.toFixed(1)}% of the first half; ${this.describeHeartRateChange(summary.evidence.heartRateDriftBpm)}.`;
      } else if (summary.evidence?.kind === 'pool-consistency') {
        const swolfText = summary.evidence.swolfChange === null
          ? ''
          : ` · ${this.formatSigned(summary.evidence.swolfChange)} SWOLF`;
        evidenceText = `${summary.evidence.paceRetentionPercent.toFixed(1)}% pace retained · ${summary.evidence.firstPaceSecondsPer100m.toFixed(1)}s → ${summary.evidence.finalPaceSecondsPer100m.toFixed(1)}s / 100 m${swolfText}`;
      }
      return {
        activityId: item.activityId,
        label: item.label,
        eligibilityText: summary.eligibility.eligible
          ? 'Steady-effort comparison available'
          : item.eligibilityLabel,
        contextText,
        evidenceText,
        isEligible: summary.eligibility.eligible,
      };
    });
  }

  private formatSigned(value: number): string {
    const formatted = Math.abs(value).toFixed(1).replace(/\.0$/, '');
    return value > 0 ? `+${formatted}` : value < 0 ? `−${formatted}` : formatted;
  }

  private describeEfficiencyChange(decouplingPercent: number): string {
    const magnitude = Math.abs(decouplingPercent).toFixed(1).replace(/\.0$/, '');
    if (decouplingPercent > 0) {
      return `Power relative to heart rate was ${magnitude}% lower in the second half`;
    }
    if (decouplingPercent < 0) {
      return `Power relative to heart rate was ${magnitude}% higher in the second half`;
    }
    return 'Power relative to heart rate was unchanged between halves';
  }

  private describeHeartRateChange(heartRateDriftBpm: number): string {
    const magnitude = Math.abs(heartRateDriftBpm).toFixed(1).replace(/\.0$/, '');
    if (heartRateDriftBpm > 0) {
      return `average heart rate was ${magnitude} bpm higher`;
    }
    if (heartRateDriftBpm < 0) {
      return `average heart rate was ${magnitude} bpm lower`;
    }
    return 'average heart rate was unchanged';
  }

}
