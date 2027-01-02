import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import type { CustomSeriesOption } from 'echarts/charts';
import type { EChartsType } from 'echarts/core';
import { AppColors } from '../services/color/app.colors';
import { buildDashboardEChartsStyleTokens } from './dashboard-echarts-style.helper';
import { ECHARTS_GLOBAL_FONT_FAMILY } from './echarts-theme.helper';
import { buildPaceAxisConfig } from './pace-axis.helper';
import { formatWorkoutProfileAxis, workoutProfilePaceUnitFactor, workoutProfileSpeedUnitFactor, WORKOUT_PROFILE_PURPOSE_SHORT_LABELS, type WorkoutProfileMetric, type WorkoutProfileModel } from './workout-profile.helper';

function speedAxis(maximum: number): { min: number; max: number; interval: number; inverse: boolean } {
  const paddedMax = Number.isFinite(maximum * 1.05) ? maximum * 1.05 : maximum;
  const rawInterval = paddedMax / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawInterval));
  const factor = [1, 2, 5, 10].find(value => value * magnitude >= rawInterval) ?? 10;
  const interval = factor * magnitude;
  const snappedMax = Math.ceil(paddedMax / interval) * interval;

  return { min: 0, max: Number.isFinite(snappedMax) ? snappedMax : paddedMax, interval, inverse: false };
}

export function buildWorkoutProfileChartOption(model: WorkoutProfileModel, metric: WorkoutProfileMetric | null,
  selectedKey: string | null, changedStepIds: readonly string[], dark: boolean, width: number,
  units?: UserUnitSettingsInterface | null, locale?: string, preview = false): Parameters<EChartsType['setOption']>[0] {
  const style = buildDashboardEChartsStyleTokens(dark, width);

  const metricBands = (step: WorkoutProfileModel['occurrences'][number]) => step.targets
    .filter(t => t.metric === metric && t.minimum !== null && t.maximum !== null);

  const bandValues = model.occurrences.flatMap(metricBands);

  const unitFactor = metric === 'pace' ? workoutProfilePaceUnitFactor(model.structure, units)
    : metric === 'speed' ? workoutProfileSpeedUnitFactor(units) : 1;

  const maximum = Math.max(1, ...bandValues.map(t => t.maximum * unitFactor));
  const upper = Number.isFinite(maximum * 1.05) ? maximum * 1.05 : maximum;

  const { tickValues, ...axis } = metric === 'pace'
    ? buildPaceAxisConfig(bandValues.flatMap(t => [t.minimum * unitFactor, t.maximum * unitFactor]))
    : metric === 'speed' ? { ...speedAxis(maximum), tickValues: undefined }
      : { min: 0, max: upper, inverse: false, splitNumber: 3, tickValues: undefined };

  const purposeGrid = metric ? 1 : 0;

  const stepColor = (index: number) => model.occurrences[index].purpose === 'work'
    ? (dark ? AppColors.LightBlue : AppColors.DeepBlue) : (dark ? AppColors.LightOrange : AppColors.StrongOrange);

  const series: CustomSeriesOption[] = [];

  if (metric) {
    series.push({ type: 'custom', name: 'Target range', xAxisIndex: 0, yAxisIndex: 0, clip: true,
      encode: { x: 0, y: [1, 2] },
      data: model.occurrences.flatMap((step, i) => metricBands(step)
        .map(t => ({ value: [i, t.minimum * unitFactor, t.maximum * unitFactor], occurrenceKey: step.occurrenceKey }))),
      renderItem: (params, api) => {
        const index = Number(api.value(0));
        const step = model.occurrences[index];
        const low = api.coord([index, Number(api.value(1))]);
        const high = api.coord([index, Number(api.value(2))]);
        const size = api.size([1, 0]) as number[];
        const selected = step.occurrenceKey === selectedKey;
        const relative = bandValues[params.dataIndex]?.relative;
        const height = Math.abs(low[1] - high[1]);

        return { type: 'rect', shape: { x: low[0] - size[0] * .4, y: Math.min(low[1], high[1]) - (height === 0 ? 2 : 0),
          width: size[0] * .8, height: height || 4 },
        style: { fill: preview ? stepColor(index) : style.trendLineColor,
          opacity: selected ? .85 : preview ? .75 : .5, stroke: preview && !selected ? stepColor(index) : style.textColor,
          lineWidth: selected ? 3 : 1, lineDash: relative ? [5, 3] : undefined } };
      },
    });
  }

  series.push({ type: 'custom', name: 'Step purpose', xAxisIndex: purposeGrid, yAxisIndex: purposeGrid,
    encode: { x: 0, y: 1 }, data: model.occurrences.map((step, i) => ({ value: [i, .5], occurrenceKey: step.occurrenceKey })),
    renderItem: (_params, api) => {
      const index = Number(api.value(0));
      const step = model.occurrences[index];
      const point = api.coord([index, .5]);
      const size = api.size([1, 0]) as number[];
      const selected = step.occurrenceKey === selectedKey;
      const changed = changedStepIds.includes(step.stepId) || changedStepIds.includes(step.repeatId);

      return { type: 'group', children: [
        { type: 'rect', shape: { x: point[0] - size[0] * .4, y: point[1] - 15, width: size[0] * .8, height: 30 },
          style: { fill: style.gridColor, stroke: style.textColor, lineWidth: selected ? 3 : 1,
            lineDash: changed ? [2, 2] : undefined } },
        { type: 'text', style: { x: point[0], y: point[1],
          text: preview && size[0] < 30 ? String(step.ordinal) : WORKOUT_PROFILE_PURPOSE_SHORT_LABELS[step.purpose],
          align: 'center', verticalAlign: 'middle', fill: style.textColor, fontSize: 12,
          fontWeight: selected ? 'bold' : 'normal', fontFamily: ECHARTS_GLOBAL_FONT_FAMILY } },
      ] };
    },
  });

  const xAxis = { type: 'category' as const, data: model.occurrences.map(step => String(step.ordinal)),
    axisTick: { show: false }, axisLine: { show: false }, splitLine: { show: false },
    axisLabel: { color: style.secondaryTextColor, interval: 0, show: !preview } };

  const left = preview ? 64 : 88;

  return {
    animation: false, backgroundColor: 'transparent', textStyle: { fontFamily: ECHARTS_GLOBAL_FONT_FAMILY },
    grid: metric ? [{ left, right: 8, top: 12, height: preview ? 94 : 170 },
      { left, right: 8, top: preview ? 126 : 202, height: 36 }]
      : [{ left: 8, right: 8, top: 16, height: 36 }],
    xAxis: metric ? [{ ...xAxis, axisLabel: { show: false } }, { ...xAxis, gridIndex: 1 }] : [xAxis],
    yAxis: metric ? [{ type: 'value', ...axis,
      axisLine: { show: false }, axisTick: { show: false, customValues: tickValues }, splitLine: { lineStyle: { color: style.gridColor } },
      axisLabel: { color: style.secondaryTextColor, fontSize: preview ? 10 : 12, hideOverlap: preview, customValues: tickValues,
        formatter: (value: number) => formatWorkoutProfileAxis(value / unitFactor, metric, model.structure, units, locale) } },
    { type: 'value', gridIndex: 1, min: 0, max: 1, show: false }]
      : [{ type: 'value', min: 0, max: 1, show: false }],
    // Selection already exposes all step details below the chart without obscuring the editor.
    tooltip: { show: false, showContent: false, triggerOn: 'none' },
    series,
  };
}
