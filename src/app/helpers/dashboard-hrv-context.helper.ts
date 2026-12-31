import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import { HEALTH_METRIC_IDS, type HealthRangeResult } from '@shared/health';
import type { SleepSession } from '@shared/sleep';
import type { AppDashboardSleepTrendRange } from '../models/app-user.interface';
import { buildHealthHrvStabilityText } from './hrv-stability.helper';
import {
  buildHealthHrvPersonalRangeStatus, buildHealthMetricWorkspaceView, formatHealthValue,
  localCalendarDate, resolveHealthWorkspaceWindow, type HealthWorkspaceSeries,
} from './health-workspace.helper';
import {
  buildHealthChartModels, buildHealthHrvChartStatusOverlay, healthHrvChartStatusDescription,
} from './health-metric-chart.helper';

const DAY_MS = 86_400_000;

/** Match Health's calendar windows; project the visible and 60-day baseline windows separately. */
export function dashboardHrvWindows(range: AppDashboardSleepTrendRange = '14d', endMs = Date.now()) {
  const visible = resolveHealthWorkspaceWindow({ metric: HEALTH_METRIC_IDS.HeartRateVariability, range, endDate: localCalendarDate(endMs) });
  const startDayMs = Date.parse(visible.startDate);

  const history = {
    startDate: new Date(startDayMs - 60 * DAY_MS).toISOString().slice(0, 10),
    endDate: new Date(startDayMs - DAY_MS).toISOString().slice(0, 10),
  };

  const historyStartMs = resolveHealthWorkspaceWindow({ metric: HEALTH_METRIC_IDS.HeartRateVariability, range: 'today', endDate: history.startDate }).startTimeMs;

  return { visible, history, historyStartMs };
}

/** Use the same normalized sources, personal-range calculation and chart models as Health. */
export function buildDashboardHrvContext(
  visibleResult: HealthRangeResult,
  historyResult: HealthRangeResult,
  sessions: readonly SleepSession[],
  window: ReturnType<typeof dashboardHrvWindows>['visible'],
  unitSettings: UserUnitSettingsInterface | null = null,
) {
  const accountObservations = [...visibleResult.observations, ...historyResult.observations];

  const visibleSeries = buildHealthMetricWorkspaceView(visibleResult, sessions, [], unitSettings, window, accountObservations).series
    .map(series => ({ ...series, points: series.points.filter(point =>
      point.timestampMs >= window.startTimeMs && point.timestampMs <= window.endTimeMs) }))
    .filter(series => series.points.length > 0);

  const historySeries = buildHealthMetricWorkspaceView(historyResult, sessions, [], unitSettings, {}, accountObservations).series;
  const historyById = new Map(historySeries.map(series => [series.id, series]));
  const stabilityWindow = { ...window, readComplete: visibleResult.pageInfo.sourceRecordAggregateComplete };

  const charts = buildHealthChartModels(visibleSeries, window.startTimeMs, window.endTimeMs, unitSettings).map(model => {
    const history = historyById.get(model.series.id);
    const points = new Map<string, HealthWorkspaceSeries['points'][number]>();

    for (const point of [...(history?.points || []), ...model.series.points]) points.set(`${point.timestampMs}:${point.calendarDate}`, point);
    const fullSeries = { ...model.series, points: [...points.values()].sort((a, b) => a.timestampMs - b.timestampMs) };

    const status = buildHealthHrvPersonalRangeStatus(fullSeries, window.endTimeMs, unitSettings,
      model.series.points.map(point => point.timestampMs), window.startTimeMs);

    const latest = model.series.points.at(-1);

    return {
      model, status, key: model.series.id,
      hrvStabilityText: buildHealthHrvStabilityText(model.series, stabilityWindow),
      latestValueText: latest ? formatHealthValue(model.series.metricId, latest.value, model.series.unit, model.series.nativeOnly, unitSettings) : '—',
      statusOverlay: buildHealthHrvChartStatusOverlay(status),
      statusDescription: healthHrvChartStatusDescription(status),
    };
  });

  return { charts, window, loading: false, error: false };
}

export type DashboardHrvContext = ReturnType<typeof buildDashboardHrvContext> & {
  /** While updating, window and charts still describe the last complete result. */
  requestedWindow?: ReturnType<typeof dashboardHrvWindows>['visible'];
};
