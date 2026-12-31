import { HEALTH_METRIC_IDS } from '@shared/health';
import { calculateHrvStability, HRV_PERSONAL_RANGE_VARIANTS, type HrvStability } from '@shared/personal-metric-range';
import type { HealthWorkspaceSeries, HealthWorkspaceWindow } from './health-workspace.helper';
import { getNumberFormatter } from './number-format.helper';

export type HrvStabilityChartWindow = Pick<HealthWorkspaceWindow, 'dayCount' | 'endDate' | 'endTimeMs'> & {
  readComplete: boolean;
};

export function formatHrvStability(stability: HrvStability, locale?: string): string | null {
  if (stability.percent === null) return null;

  const percentage = getNumberFormatter(locale, {
    style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1,
  }).format(stability.percent / 100);

  return `${stability.windowDays}-day stability ${percentage} · ${stability.observedNights} of ${stability.windowDays} nights`;
}

export function buildHealthHrvStabilityText(
  series: HealthWorkspaceSeries,
  window: HrvStabilityChartWindow,
  nowMs = Date.now(),
): string | null {
  if (window.dayCount < 7 || series.metricId !== HEALTH_METRIC_IDS.HeartRateVariability
    || series.nativeOnly || series.sampleBased
    || !(HRV_PERSONAL_RANGE_VARIANTS as readonly string[]).includes(series.semanticVariant)) return null;

  const windowDays = window.dayCount >= 30 ? 30 : 7;

  if (!window.readComplete) return `${windowDays}-day stability unavailable`;

  const observations = series.points.flatMap(point => typeof point.value === 'number'
    ? [{ timestampMs: point.timestampMs, calendarDate: point.calendarDate, value: point.value }]
    : []);

  const stability = calculateHrvStability(observations, window.endDate, Math.min(window.endTimeMs, nowMs), windowDays);

  return formatHrvStability(stability)
    ?? `${windowDays}-day stability · Not enough nights · ${stability.observedNights} of ${windowDays} recorded`;
}
