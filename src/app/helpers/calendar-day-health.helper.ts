import { HEALTH_METRIC_IDS } from '@shared/health';
import { SLEEP_SPORTS_LIB_METRIC_FIELDS } from '@shared/sleep';
import { formatCanonicalSleepMetricSportsLibValue } from '@shared/sports-lib-health-data';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import type { HealthWorkspaceSeries, HealthWorkspaceSleepSession } from './health-workspace.helper';
import { formatHealthValue } from './health-workspace.helper';
import { buildDashboardSleepTrendContext, formatSleepDuration, type DashboardSleepTrendPoint } from './dashboard-sleep-chart.helper';
import { buildDashboardReadinessSignalsContext } from './dashboard-training-insights.helper';
import {
  resolveDashboardFormNowContextFromPoints,
  resolveDashboardRampRateContextFromPoints,
} from './dashboard-derived-metrics.helper';
import { buildDashboardRecoveryPresentation } from './dashboard-recovery-now.helper';
import type { DashboardDerivedMetricsState } from '../services/dashboard-derived-metrics.service';
import { isDerivedMetricPendingStatus } from './derived-metric-status.helper';
import { getDateTimeFormatter } from './date-time-format.helper';

export type CalendarDayMetricStatus = 'ready' | 'empty' | 'updating' | 'error';

export interface CalendarDayMetric {
  status: CalendarDayMetricStatus;
  value: string;
  detail: string;
}

export interface CalendarDayHealthSummary {
  readiness: CalendarDayMetric;
  sleep: CalendarDayMetric;
  hrv: CalendarDayMetric;
  recovery: CalendarDayMetric | null;
}

export interface CalendarDaySleepFacts {
  duration: string | null;
  window: string | null;
  averageHeartRate: string | null;
}

/** Keep the full-day sleep facts tied to the same overnight session as the stages. */
export function buildCalendarDaySleepFacts(
  dateKey: string,
  point: DashboardSleepTrendPoint | null,
  options: { locale?: string; unitSettings?: UserUnitSettingsInterface | null } = {},
): CalendarDaySleepFacts | null {
  if (!point || point.isPlaceholder || point.isNap || point.sleepDate !== dateKey) return null;

  const durationDisplay = Number.isFinite(point.totalSeconds) && point.totalSeconds > 0
    ? formatCanonicalSleepMetricSportsLibValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.Duration,
      point.totalSeconds, options.unitSettings, { compactDuration: true }) : null;

  const heartRateDisplay = point.averageHeartRateBpm !== null
    && Number.isFinite(point.averageHeartRateBpm) && point.averageHeartRateBpm > 0
    ? formatCanonicalSleepMetricSportsLibValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHeartRate,
      point.averageHeartRateBpm, options.unitSettings) : null;

  const window = Number.isFinite(point.startTimeMs) && Number.isFinite(point.endTimeMs)
    && point.endTimeMs > point.startTimeMs
    ? (() => {
      const clock = getDateTimeFormatter(options.locale, { hour: 'numeric', minute: '2-digit' });

      return `${clock.format(point.startTimeMs)}–${clock.format(point.endTimeMs)}`;
    })() : null;

  const display = (value: { value: string; unit: string } | null): string | null =>
    value ? [value.value, value.unit].filter(Boolean).join(' ') : null;

  const facts = { duration: display(durationDisplay), window, averageHeartRate: display(heartRateDisplay) };

  return facts.duration || facts.window || facts.averageHeartRate ? facts : null;
}

export interface CalendarDayHealthEvidence {
  sessions: readonly HealthWorkspaceSleepSession[];
  sleepPoint?: DashboardSleepTrendPoint | null;
  hrvSeries: readonly HealthWorkspaceSeries[];
  derived: DashboardDerivedMetricsState | null;
  derivedPending?: boolean;
  sleepError: boolean;
  hrvError: boolean;
  readinessError: boolean;
  recoveryError: boolean;
}

const empty = (detail: string): CalendarDayMetric => ({ status: 'empty', value: '—', detail });
const updating = (detail: string): CalendarDayMetric => ({ status: 'updating', value: '—', detail });
const error = (detail: string): CalendarDayMetric => ({ status: 'error', value: '—', detail });

/** The stored readiness series covers fourteen UTC dates; future local dates are not recorded days. */
export function isCalendarDayInReadinessHistory(dateKey: string, nowMs: number): boolean {
  const dayMs = Date.parse(`${dateKey}T00:00:00Z`);
  const now = new Date(nowMs);
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  return Number.isFinite(dayMs) && dateKey <= localDateKey(nowMs)
    && dayMs <= todayUtcMs && dayMs >= todayUtcMs - 13 * 24 * 60 * 60 * 1000;
}

/** Pick the same latest, date-matched overnight session for the summary and stage chart. */
export function selectCalendarDaySleepPoint(
  dateKey: string, sessions: readonly HealthWorkspaceSleepSession[],
): DashboardSleepTrendPoint | null {
  return buildDashboardSleepTrendContext(sessions).points
    .filter(point => !point.isPlaceholder && !point.isNap && point.sleepDate === dateKey)
    .sort((a, b) => b.endTimeMs - a.endTimeMs)[0] ?? null;
}

export function resolveCalendarDaySleepPoint(
  dateKey: string, evidence: CalendarDayHealthEvidence,
): DashboardSleepTrendPoint | null {
  const point = evidence.sleepPoint;

  if (point === null) return null;

  return point && !point.isPlaceholder && !point.isNap && point.sleepDate === dateKey
    ? point : selectCalendarDaySleepPoint(dateKey, evidence.sessions);
}

/** Date-key matching is deliberate: a nearby night or a last-known reading is not this day's data. */
export function buildCalendarDayHealthSummary(
  dateKey: string,
  evidence: CalendarDayHealthEvidence,
  options: { nowMs: number; locale?: string; unitSettings?: UserUnitSettingsInterface | null },
): CalendarDayHealthSummary {
  const todayKey = localDateKey(options.nowMs);
  const isToday = dateKey === todayKey;
  const night = resolveCalendarDaySleepPoint(dateKey, evidence);

  const sleep: CalendarDayMetric = evidence.sleepError
    ? error('Sleep could not be loaded')
    : night?.score != null
      ? { status: 'ready', value: `${Math.round(night.score)}/100`, detail: `${night.providerLabel} · overnight score` }
      : night && night.totalSeconds > 0
        ? { status: 'ready', value: formatSleepDuration(night.totalSeconds), detail: `${night.providerLabel} · overnight duration` }
        : empty(night ? 'No sleep duration or score recorded' : 'No sleep recorded for this day');

  const hrvReadings = evidence.hrvSeries
    .filter(series => series.metricId === HEALTH_METRIC_IDS.HeartRateVariability)
    .flatMap(series => series.points
      .filter(point => point.calendarDate === dateKey && typeof point.value === 'number' && Number.isFinite(point.value))
      .map(point => ({ series, point })))
    .sort((a, b) => b.point.timestampMs - a.point.timestampMs || a.series.id.localeCompare(b.series.id));

  const hrvReading = hrvReadings[0];

  const hrv: CalendarDayMetric = hrvReading
      ? {
        status: 'ready',
        value: formatHealthValue(HEALTH_METRIC_IDS.HeartRateVariability, hrvReading.point.value,
          hrvReading.series.unit, hrvReading.series.nativeOnly, options.unitSettings),
        detail: [hrvReading.series.sourceLabel, compactHrvReadingLabel(hrvReading.series.semanticLabel),
          evidence.hrvError ? 'Other HRV readings unavailable' : null].filter(Boolean).join(' · '),
      }
      : evidence.hrvError ? error('HRV could not be loaded') : empty('No HRV reading for this day');

  let readiness = empty(isToday ? 'No readiness score yet today' : 'No readiness score for this day');

  if (isToday && evidence.derived) {
    const formNow = resolveDashboardFormNowContextFromPoints(evidence.derived.formPoints, options.nowMs)
      || evidence.derived.formNow;

    const rampRate = resolveDashboardRampRateContextFromPoints(evidence.derived.formPoints, options.nowMs)
      || evidence.derived.rampRate;

    const current = buildDashboardReadinessSignalsContext({
      formNow, rampRate,
      sleepTrend: buildDashboardSleepTrendContext(evidence.sessions, { nowMs: options.nowMs }),
      nowMs: options.nowMs,
    });

    if (current) readiness = { status: 'ready', value: `${current.label} ${current.score}/100`,
      detail: evidence.readinessError ? "Today's score · some signals could not be refreshed" : "Today's score" };
  } else if (!isToday && evidence.derived?.trainingReadiness) {
    // The persistence boundary has already validated this payload. Today's freshness
    // must not hide an exact recorded day while its replacement is being prepared.
    const point = evidence.derived.trainingReadiness?.points.find(item =>
      new Date(item.dayMs).toISOString().slice(0, 10) === dateKey);

    if (point?.score != null && point.label) {
      const status = evidence.derived.trainingReadinessStatus;

      const refreshDetail = evidence.readinessError ? ' · could not refresh'
        : status === 'stale' ? ' · refresh needed'
        : isDerivedMetricPendingStatus(status) ? ' · updating' : '';

      readiness = { status: 'ready', value: `${point.label} ${point.score}/100`, detail: `Recorded for this day${refreshDetail}` };
    }
  }

  const canRefreshReadiness = isToday || isCalendarDayInReadinessHistory(dateKey, options.nowMs);

  if (readiness.status === 'empty' && evidence.derivedPending && canRefreshReadiness) {
    readiness = updating('Loading readiness for this day');
  } else if (readiness.status === 'empty' && evidence.readinessError) {
    readiness = error('Readiness could not be loaded');
  } else if (readiness.status === 'empty' && canRefreshReadiness && evidence.derived && (isToday
    ? [evidence.derived.formStatus, evidence.derived.formNowStatus, evidence.derived.rampRateStatus]
      .some(isDerivedMetricPendingStatus)
    : isDerivedMetricPendingStatus(evidence.derived.trainingReadinessStatus))) {
    const stale = isToday
      ? [evidence.derived.formStatus, evidence.derived.formNowStatus, evidence.derived.rampRateStatus].includes('stale')
      : evidence.derived.trainingReadinessStatus === 'stale';

    readiness = updating(stale ? 'Readiness needs a refresh' : 'Readiness is being updated');
  }

  let recovery: CalendarDayMetric | null = null;

  if (isToday) {
    const presentation = buildDashboardRecoveryPresentation(evidence.derived?.recoveryNow, {
      nowMs: options.nowMs, locale: options.locale, unitSettings: options.unitSettings,
    });

    recovery = presentation
      ? { status: 'ready', value: presentation.remainingText,
        detail: evidence.recoveryError ? `Until ${presentation.finishText} · could not refresh estimate` : `Until ${presentation.finishText}` }
      : evidence.derivedPending
        ? updating('Loading recovery estimate')
        : evidence.recoveryError
        ? error('Recovery could not be loaded')
        : isDerivedMetricPendingStatus(evidence.derived?.recoveryNowStatus)
          ? updating('Recovery is being updated')
          : empty('No active recovery estimate');
  }

  return { readiness, sleep, hrv, recovery };
}

function compactHrvReadingLabel(semanticLabel: string): string {
  const reading = semanticLabel.split(' · ')[0]?.trim() || '';

  if (semanticLabel.includes('Sleep session') && reading === 'Average HRV') return 'Sleep average';

  return reading;
}

function localDateKey(value: number): string {
  const date = new Date(value);

  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;
}
