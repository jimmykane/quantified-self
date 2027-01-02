import { healthChartReadingLabel, healthChartSourceChoice } from './chart-source.helper';
import { getDateTimeFormatter } from './date-time-format.helper';
import { getNumberFormatter } from './number-format.helper';
import {
  HEALTH_COVERAGE_STATUSES,
  HEALTH_METRIC_CATALOG,
  HEALTH_METRIC_IDS,
  HEALTH_NORMALIZATION_STATUSES,
  HEALTH_PROVIDERS,
  HEALTH_QUALITY_STATUSES,
  HEALTH_RECORDING_METHODS,
  HEALTH_SLEEP_REFERENCE_METRIC_IDS,
  HEALTH_UNITS,
  HEALTH_VALUE_ORIGINS,
  HEALTH_VALUE_TYPES,
  HealthCoverageStatus,
  HealthMetricDefinition,
  HealthMetricId,
  HealthMetricValue,
  HealthObservation,
  HealthProvider,
  HealthRangeResult,
  HealthRecordingMethod,
  HealthSampleChunk,
  HealthSleepMetricReference,
  HealthSleepReferenceField,
  HealthValueOrigin,
  HealthValueType,
  getHealthMetricDefinition,
} from '@shared/health';
import {
  ACTIVITY_HEALTH_SOURCE_KINDS,
  type ActivityHealthObservation,
  type ActivityHealthMetricId,
} from '@shared/activity-health';
import {
  MANUAL_HEALTH_AGGREGATION,
  MANUAL_HEALTH_SOURCE_RECORD_TYPE,
  MANUAL_VO2_CONTEXTS,
  MANUAL_VO2_METHODS,
  manualHealthEntryMetric,
  type ManualHealthMetricId,
  type ManualVo2Context,
  type ManualVo2Method,
} from '@shared/manual-health';
import {
  groupCanonicalSleepNightFragments,
  SLEEP_PROVIDERS,
  SLEEP_SPORTS_LIB_METRIC_FIELDS,
  SleepSession,
  normalizeSleepProvider,
  resolveSleepEffectiveStartTimeMs,
  resolveSleepTimezoneOffsetSeconds,
} from '@shared/sleep';
import {
  aggregateNightlyHrvEvidence,
  sleepEvidenceSourceKey,
} from '@shared/nightly-hrv';
import {
  formatCanonicalHealthMetricSportsLibValue,
  formatCanonicalSleepMetricSportsLibValue,
} from '@shared/sports-lib-health-data';
import {
  APP_HEALTH_WORKSPACE_METRICS,
  APP_HEALTH_WORKSPACE_RANGES,
  APP_HEALTH_WORKSPACE_SAMPLE_MAX_DAYS,
  APP_HEALTH_WORKSPACE_SAMPLE_RANGE,
  AppHealthWorkspaceMetric,
  AppHealthWorkspaceRange,
} from '../models/app-user.interface';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import {
  buildDashboardSleepTrendContext,
  resolveSleepTrendDate,
  type DashboardSleepTrendPoint,
} from './dashboard-sleep-chart.helper';
import { formatDashboardRelativeDay } from './dashboard-relative-date.helper';
import { heartRateSemanticLabel } from './health-heart-rate-summary.helper';
import type { HealthWorkspaceSleepSession } from './health-sleep-account.helper';
import {
  resolveHrvPersonalRangeTone,
  calculatePersonalMetricPointRange,
  calculatePersonalMetricRange,
  calculatePersonalMetricRangeTimeline,
  HRV_PERSONAL_RANGE_OPTIONS,
  HRV_PERSONAL_RANGE_VARIANTS,
  type PersonalMetricPointRangeResult,
  type PersonalMetricRangeResult,
  type PersonalMetricRangeTone,
} from './personal-metric-range.helper';

export const HEALTH_WORKSPACE_RANGES = APP_HEALTH_WORKSPACE_RANGES;

export type HealthWorkspaceRange = AppHealthWorkspaceRange;

export type HealthWorkspaceMetricSelection = AppHealthWorkspaceMetric;

export type { HealthWorkspaceSleepSession } from './health-sleep-account.helper';

interface CanonicalHealthSleepRecord {
  point: DashboardSleepTrendPoint;
  sessions: HealthWorkspaceSleepSession[];
  latestSession: HealthWorkspaceSleepSession;
  provider: HealthProvider;
  accountKey: string;
}

export const HEALTH_WORKSPACE_DEFAULT_METRIC = HEALTH_METRIC_IDS.RestingHeartRate;
export const HEALTH_WORKSPACE_DEFAULT_RANGE: HealthWorkspaceRange = '30d';
export const HEALTH_WORKSPACE_SAMPLE_RANGE = APP_HEALTH_WORKSPACE_SAMPLE_RANGE;
export const HEALTH_WORKSPACE_SAMPLE_MAX_DAYS = APP_HEALTH_WORKSPACE_SAMPLE_MAX_DAYS;

const HEALTH_WORKSPACE_METRICS = new Set<HealthWorkspaceMetricSelection>([
  ...APP_HEALTH_WORKSPACE_METRICS,
].filter(metric => metric !== HEALTH_METRIC_IDS.Distance
  && metric !== HEALTH_METRIC_IDS.ActiveDuration
  && metric !== HEALTH_METRIC_IDS.Altitude));

export interface HealthWorkspaceRouteState {
  metric: HealthWorkspaceMetricSelection;
  range: HealthWorkspaceRange;
  endDate: string;
}

export interface HealthWorkspaceWindow extends HealthWorkspaceRouteState {
  startDate: string;
  startTimeMs: number;
  endTimeMs: number;
  dayCount: number;
  includeSamples: boolean;
  canNavigateNewer: boolean;
  label: string;
}

export interface HealthMetricCatalogGroup {
  id: HealthMetricDefinition['category'];
  label: string;
  metrics: ReadonlyArray<Readonly<HealthMetricDefinition>>;
}

export interface HealthWorkspaceSeriesPoint {
  timestampMs: number;
  calendarDate: string;
  timezoneOffsetSeconds?: number | null;
  value: number | string | boolean;
  qualityCode: string | null;
}

export type HealthWorkspaceChartKind = 'bar' | 'line' | 'point' | 'step';

export interface HealthWorkspaceSeries {
  id: string;
  /** Stable provider/account identity for display selection, independent of metric semantics. */
  sourceSelectionKey?: string;
  /** Exact same-account daytime/daily-average counterpart; presentation only, never saved. */
  alternateResolutionKey?: string;
  metricId: HealthMetricId;
  provider: HealthProvider;
  providerLabel: string;
  sourceLabel: string;
  accountLabel: string | null;
  semanticLabel: string;
  aggregation: string;
  semanticVariant: string;
  origin: HealthValueOrigin;
  recordingMethod: HealthRecordingMethod;
  unit: string;
  normalizationStatus: string;
  nativeOnly: boolean;
  valueType: HealthValueType;
  chartKind: HealthWorkspaceChartKind;
  sampleBased: boolean;
  points: HealthWorkspaceSeriesPoint[];
  deviceLabel: string | null;
  coverageText: string;
  freshnessText: string;
  hasConflict: boolean;
}

export interface HealthObservationTableRow {
  id: string;
  dateText: string;
  sourceLabel: string;
  deviceLabel: string;
  valueText: string;
  semanticsText: string;
  coverageText: string;
  freshnessText: string;
  conflict: boolean;
  manualMeasurement: ManualHealthObservationEdit | null;
}

export interface ManualHealthObservationEdit {
  sourceRecordId: string;
  expectedRevisionOrder: number;
  metricId: ManualHealthMetricId;
  canonicalValue: number;
  observedAtMs: number;
  timezoneOffsetSeconds: number;
  vo2Context?: ManualVo2Context;
  vo2Method?: ManualVo2Method;
}

export interface WorkoutWeightContextFallback {
  sourceLabel: string;
  valueText: string;
  observedText: string;
}

export interface HealthMetricWorkspaceView {
  series: HealthWorkspaceSeries[];
  rows: HealthObservationTableRow[];
  totalRowCount: number;
  hasCanonicalSeries: boolean;
  hasNativeOnlySeries: boolean;
  conflictCount: number;
  providers: HealthProvider[];
}

export interface HealthPriorityRow {
  id: string;
  sourceSelectionKey?: string;
  provider: HealthProvider;
  providerLabel: string;
  sourceLabel: string;
  valueText: string;
  contextText: string;
  observedAtMs: number;
  details?: readonly HealthPriorityDetail[];
  sleepScores?: readonly { sleepDate: string; score: number | null; valueText: string }[];
  sleepPoint?: Omit<DashboardSleepTrendPoint,
    'sourceKey' | 'hrvSourceKey' | 'hrvObservations' | 'sourceSessionIds'>;
}

export interface HealthPriorityTrendSelectionOptions {
  startTimeMs?: number;
  endTimeMs?: number;
  minimumPointCount?: number;
  semanticVariants?: readonly string[];
  semanticVariantPriority?: readonly string[];
}

type HealthMetricProjectionWindow = Pick<HealthPriorityTrendSelectionOptions, 'startTimeMs' | 'endTimeMs'>;

export const HEALTH_HRV_PERSONAL_RANGE_SEMANTIC_VARIANTS = HRV_PERSONAL_RANGE_VARIANTS;

type HealthHrvPersonalRangeSemanticVariant = typeof HEALTH_HRV_PERSONAL_RANGE_SEMANTIC_VARIANTS[number];

export type HealthHrvPersonalRangeTone = PersonalMetricRangeTone;

export interface HealthHrvPersonalRangePointStatus {
  timestampMs: number;
  tone: HealthHrvPersonalRangeTone;
  label: string;
  normalRange: { min: number; max: number } | null;
}

export interface HealthHrvPersonalRangeStatus {
  rangePoints?: readonly { timestampMs: number; normalRange: { min: number; max: number } | null }[];
  tone: HealthHrvPersonalRangeTone;
  label: string;
  detailText: string;
  observationDayCount: number;
  requiredObservationDayCount: number;
  currentAverage: number | null;
  normalRange: { min: number; max: number } | null;
  pointStatuses: readonly HealthHrvPersonalRangePointStatus[];
}

export interface HealthPriorityDetail {
  label: string;
  valueText: string;
}

export interface HealthSleepObservationRow {
  id: string;
  dateText: string;
  sourceLabel: string;
  durationText: string;
  scoreText: string;
  hrvText: string;
  heartRateText: string;
}

interface MetricDatum {
  metricId: HealthMetricId;
  provider: HealthProvider;
  accountKey: string;
  aggregation: string;
  semanticVariant: string;
  origin: HealthValueOrigin;
  recordingMethod: HealthRecordingMethod;
  unit: string;
  normalizationStatus: string;
  nativeOnly: boolean;
  semanticLabel: string | null;
  valueType: HealthValueType;
  timestampMs: number;
  calendarDate: string;
  timezoneOffsetSeconds: number | null;
  value: number | string | boolean;
  deviceLabel: string | null;
  qualityCode: string | null;
  observationId: string | null;
  rowId: string;
  rowKind: 'observation' | 'chunk' | 'activity' | 'sleep';
  sampleCount: number;
  coverageStatus: HealthCoverageStatus;
  expectedUpdateIntervalMs: number | null;
  manualMeasurement: ManualHealthObservationEdit | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SLEEP_HRV_EXPECTED_UPDATE_INTERVAL_MS = 36 * 60 * 60 * 1000;
const HRV_PERSONAL_RANGE_DAYS = HRV_PERSONAL_RANGE_OPTIONS.baselineWindowDays;
const HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS = HRV_PERSONAL_RANGE_OPTIONS.baselineMinimumObservationDays;
const HRV_CURRENT_AVERAGE_DAYS = HRV_PERSONAL_RANGE_OPTIONS.currentWindowDays;
const HRV_CURRENT_AVERAGE_MINIMUM_OBSERVATION_DAYS = HRV_PERSONAL_RANGE_OPTIONS.currentMinimumObservationDays;

const SLEEP_HRV_SEMANTIC_VARIANTS = new Set([
  'sleep_session_average_hrv',
  'sleep_overnight_hrv',
]);

const TABLE_ROW_LIMIT = 250;

const CATEGORY_ORDER: readonly HealthMetricDefinition['category'][] = [
  'cardiovascular',
  'sleep',
  'wellness',
  'movement',
  'energy',
  'body',
  'fitness',
];

const CATEGORY_LABELS: Record<HealthMetricDefinition['category'], string> = {
  cardiovascular: 'Cardiovascular',
  sleep: 'Sleep',
  wellness: 'Wellness & recovery',
  movement: 'Movement',
  energy: 'Energy',
  body: 'Body',
  fitness: 'Fitness',
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseCalendarDate(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const timestamp = Date.parse(`${value}T00:00:00.000Z`);

  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp
    : null;
}

function localCalendarDateStartMs(value: string): number | null {
  const utcTimestamp = parseCalendarDate(value);

  if (utcTimestamp === null) {
    return null;
  }

  const utcDate = new Date(utcTimestamp);

  const localDate = new Date(
    utcDate.getUTCFullYear(),
    utcDate.getUTCMonth(),
    utcDate.getUTCDate(),
  );

  return Number.isFinite(localDate.getTime()) ? localDate.getTime() : null;
}

export function localCalendarDate(nowMs = Date.now()): string {
  const date = new Date(nowMs);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');

  return `${year}-${month}-${day}`;
}

export function normalizeHealthWorkspaceRange(value: unknown): HealthWorkspaceRange {
  return HEALTH_WORKSPACE_RANGES.includes(value as HealthWorkspaceRange)
    ? value as HealthWorkspaceRange
    : HEALTH_WORKSPACE_DEFAULT_RANGE;
}

export function normalizeHealthWorkspaceMetric(value: unknown): HealthWorkspaceMetricSelection {
  return HEALTH_WORKSPACE_METRICS.has(value as HealthWorkspaceMetricSelection)
    ? value as HealthWorkspaceMetricSelection
    : HEALTH_WORKSPACE_DEFAULT_METRIC;
}

export function healthWorkspaceRangeDays(range: HealthWorkspaceRange): number {
  switch (range) {
    case 'today': return 1;
    case '14d': return 14;
    case '30d': return 30;
    case '90d': return 90;
    case '1y': return 365;
  }
}

export function resolveHealthWorkspaceWindow(
  state: HealthWorkspaceRouteState,
  todayDate = localCalendarDate(),
): HealthWorkspaceWindow {
  const dayCount = healthWorkspaceRangeDays(state.range);
  const endDayMs = parseCalendarDate(state.endDate) ?? parseCalendarDate(todayDate) ?? Date.now();
  const endDate = new Date(endDayMs).toISOString().slice(0, 10);
  const todayDayMs = parseCalendarDate(todayDate) ?? endDayMs;
  const yesterdayDate = new Date(todayDayMs - DAY_MS).toISOString().slice(0, 10);
  const startDayMs = endDayMs - ((dayCount - 1) * DAY_MS);
  const startDate = new Date(startDayMs).toISOString().slice(0, 10);
  const nextEndDate = new Date(endDayMs + DAY_MS).toISOString().slice(0, 10);
  const startTimeMs = localCalendarDateStartMs(startDate) ?? startDayMs;
  const endTimeMs = (localCalendarDateStartMs(nextEndDate) ?? (endDayMs + DAY_MS)) - 1;
  const explicitWindowLabel = formatWindowLabel(startDayMs, endDayMs);

  const oneDayLabel = state.range !== 'today'
    ? null
    : endDate === todayDate
      ? `Today · ${formatRelativeDayDate(endDayMs)}`
      : endDate === yesterdayDate
        ? `Yesterday · ${formatRelativeDayDate(endDayMs)}`
        : null;

  return {
    ...state,
    endDate,
    startDate,
    startTimeMs,
    endTimeMs,
    dayCount,
    includeSamples: dayCount <= HEALTH_WORKSPACE_SAMPLE_MAX_DAYS,
    canNavigateNewer: endDate < todayDate,
    label: oneDayLabel || explicitWindowLabel,
  };
}

export function navigateHealthWorkspaceWindow(
  state: HealthWorkspaceRouteState,
  direction: 'older' | 'newer',
  todayDate = localCalendarDate(),
): HealthWorkspaceRouteState {
  const endDayMs = parseCalendarDate(state.endDate) ?? parseCalendarDate(todayDate) ?? Date.now();
  const offset = healthWorkspaceRangeDays(state.range) * DAY_MS * (direction === 'older' ? -1 : 1);
  const todayMs = parseCalendarDate(todayDate) ?? Date.now();
  const nextEndMs = Math.min(todayMs, endDayMs + offset);

  return { ...state, endDate: new Date(nextEndMs).toISOString().slice(0, 10) };
}

export function buildHealthMetricCatalogGroups(
  availableMetricIds?: readonly HealthMetricId[],
): HealthMetricCatalogGroup[] {
  // Keep collection and the shared metric contract intact; this is an explorer display choice.
  const definitions = Object.values(HEALTH_METRIC_CATALOG)
    .filter(definition => HEALTH_WORKSPACE_METRICS.has(definition.id));

  const available = availableMetricIds === undefined ? null : new Set(availableMetricIds);

  return CATEGORY_ORDER.map(category => ({
    id: category,
    label: CATEGORY_LABELS[category],
    metrics: definitions
      .filter(definition => definition.category === category && (!available || available.has(definition.id)))
      .sort((left, right) => compareText(left.label, right.label)),
  })).filter(group => group.metrics.length > 0);
}

export type HealthOverviewCategoryId = 'body' | 'vitals' | 'movement' | 'recovery' | 'fitness';

export interface HealthOverviewMetric {
  id: HealthWorkspaceMetricSelection;
  label: string;
}

export interface HealthOverviewCategory {
  id: HealthOverviewCategoryId;
  label: string;
  icon: string;
  metrics: readonly HealthOverviewMetric[];
}

/** Presentation groups only: keep the stored catalog and its metric semantics unchanged. */
export function buildHealthOverviewCategories(
  groups: readonly HealthMetricCatalogGroup[],
  includeSleep: boolean,
): HealthOverviewCategory[] {
  const definitions: readonly { id: HealthOverviewCategoryId; label: string; icon: string; groups: readonly string[] }[] = [
    { id: 'body', label: 'Body', icon: 'monitor_weight', groups: ['body'] },
    { id: 'vitals', label: 'Vitals', icon: 'cardiology', groups: ['cardiovascular'] },
    { id: 'movement', label: 'Movement & energy', icon: 'directions_walk', groups: ['movement', 'energy'] },
    { id: 'recovery', label: 'Recovery & sleep', icon: 'bedtime', groups: ['wellness', 'sleep'] },
    { id: 'fitness', label: 'Fitness', icon: 'directions_run', groups: ['fitness'] },
  ];

  return definitions.map(category => ({
    id: category.id, label: category.label, icon: category.icon,
    metrics: [
      ...(category.id === 'recovery' && includeSleep ? [{ id: 'sleep' as const, label: 'Sleep overview' }] : []),
      ...groups.filter(group => category.groups.includes(group.id)).flatMap(group =>
        group.metrics.map(metric => ({ id: metric.id, label: metric.label }))),
    ],
  })).filter(category => category.metrics.length > 0);
}

/** Curated landing selection; category filters reveal every available catalog entry. */
export function selectHealthOverviewMetrics(categories: readonly HealthOverviewCategory[]): HealthOverviewMetric[] {
  const available = new Map(categories.flatMap(category => category.metrics).map(metric => [metric.id, metric]));

  const preferred: readonly HealthWorkspaceMetricSelection[] = [
    'sleep', HEALTH_METRIC_IDS.HeartRateVariability, HEALTH_METRIC_IDS.RestingHeartRate,
    HEALTH_METRIC_IDS.Vo2Max, HEALTH_METRIC_IDS.BodyWeight, HEALTH_METRIC_IDS.Steps,
  ];

  return preferred.flatMap(id => available.has(id) ? [available.get(id)!] : []);
}

export function filterHealthRangeResultByProviders(
  result: HealthRangeResult,
  selectedProviders: readonly HealthProvider[],
): HealthRangeResult {
  if (selectedProviders.length === 0) {
    return result;
  }

  const allowed = new Set(selectedProviders);
  const observations = result.observations.filter(item => allowed.has(item.provider));
  const observationIds = new Set(observations.map(item => item.id));
  const sampleChunks = result.sampleChunks.filter(item => allowed.has(item.provider));

  const conflicts = result.conflicts.flatMap(conflict => {
    const sources = conflict.sources.filter(source => allowed.has(source.provider));
    const sourceKeys = new Set(sources.map(source => JSON.stringify([source.provider, source.accountKey])));

    if (sourceKeys.size < 2) {
      return [];
    }

    return [{
      ...conflict,
      observationIds: conflict.observationIds.filter(id => observationIds.has(id)),
      providers: conflict.providers.filter(provider => allowed.has(provider)),
      sources,
    }];
  });

  const dailySummaries = result.dailySummaries.flatMap(summary => {
    const summaryObservationIds = summary.observationIds.filter(id => observationIds.has(id));
    const providers = summary.providers.filter(provider => allowed.has(provider));

    if (!summaryObservationIds.length && !providers.length) {
      return [];
    }

    const sleepReferenceIds = observations
      .filter(item => item.calendarDate === summary.calendarDate && item.entry.kind === 'sleep_reference')
      .map(item => (item.entry as HealthSleepMetricReference).reference.documentId);

    return [{ ...summary, observationIds: summaryObservationIds, providers, sleepReferenceIds }];
  });

  return {
    ...result,
    observations,
    sampleChunks,
    conflicts,
    dailySummaries,
    discovery: result.discovery.flatMap(item => {
      const providers = item.providers.filter(provider => allowed.has(provider));

      return providers.length ? [{ ...item, providers }] : [];
    }),
    coverage: result.coverage.filter(item => allowed.has(item.provider)),
    freshness: result.freshness.filter(item => allowed.has(item.provider)),
  };
}

export function buildHealthMetricWorkspaceView(
  result: HealthRangeResult,
  sleepSessions: readonly SleepSession[] = [],
  activityObservations: readonly ActivityHealthObservation[] = [],
  unitSettings: UserUnitSettingsInterface | null = null,
  window: HealthMetricProjectionWindow = {},
  sleepAccountObservations: readonly HealthObservation[] = result.observations,
): HealthMetricWorkspaceView {
  const sleepById = new Map(sleepSessions.flatMap(session => session.id ? [[session.id, session] as const] : []));
  // Visible and baseline projections can share identity evidence without sharing readings.
  const canonicalSleepRecords = buildCanonicalHealthSleepRecords(sleepSessions, sleepAccountObservations);

  const canonicalSleepById = new Map(canonicalSleepRecords.flatMap(record => record.sessions.flatMap(session =>
    session.id ? [[session.id, record] as const] : [])));

  const datums: MetricDatum[] = [];

  for (const observation of result.observations) {
    const datum = observationDatum(observation, sleepById, canonicalSleepById);

    if (datum) {
      datums.push(datum);
    }
  }

  for (const chunk of result.sampleChunks) {
    datums.push(...chunkDatums(chunk));
  }

  if (result.query.metricIds.includes(HEALTH_METRIC_IDS.HeartRateVariability)) {
    datums.push(...sleepHrvDatums(canonicalSleepRecords, result, window));
  }

  datums.push(...sleepSummaryDatums(canonicalSleepRecords, result, window));

  for (const observation of activityObservations) {
    datums.push(activityObservationDatum(observation));
  }

  const accountLabels = buildAccountLabels(datums.map(item => ({
    provider: item.provider,
    accountKey: item.accountKey,
    timestampMs: item.timestampMs,
  })));

  const mixedVo2SourceLabels = buildMixedVo2SourceLabels(datums);
  const conflictingObservationIds = new Set(result.conflicts.flatMap(conflict => conflict.observationIds));
  const grouped = new Map<string, MetricDatum[]>();

  for (const datum of datums) {
    const key = metricDatumSeriesIdentity(datum);
    const items = grouped.get(key);

    if (items) items.push(datum);
    else grouped.set(key, [datum]);
  }

  const projectionNowMs = resolveProjectionNowMs(result);
  const freshnessStatusByRowId = new Map<string, string>();

  const series = [...grouped.entries()].map(([seriesIdentity, items]): HealthWorkspaceSeries => {
    const first = items[0];

    const sourceLabel = mixedVo2SourceLabels.get(mixedVo2SourceIdentity(first))
      || accountLabels.get(accountIdentity(first.provider, first.accountKey))
      || providerLabel(first.provider);

    const deviceLabels = [...new Set(items.map(item => item.deviceLabel).filter((item): item is string => !!item))];
    const coverageText = exactSeriesCoverageText(items, result.query.startDate, result.query.endDate);
    const freshness = exactSeriesFreshness(items, projectionNowMs);
    items.forEach(item => freshnessStatusByRowId.set(item.rowId, freshness.statusLabel));

    const points = items
      .map(item => ({
        timestampMs: item.timestampMs,
        calendarDate: item.calendarDate,
        timezoneOffsetSeconds: item.timezoneOffsetSeconds,
        value: item.value,
        qualityCode: item.qualityCode,
      }))
      .sort((left, right) => left.timestampMs - right.timestampMs);

    return {
      id: opaqueHealthSeriesId(seriesIdentity),
      sourceSelectionKey: opaqueHealthSeriesId(accountIdentity(first.provider, first.accountKey)),
      alternateResolutionKey: heartRateAlternateResolutionKey(first),
      metricId: first.metricId,
      provider: first.provider,
      providerLabel: providerLabel(first.provider),
      sourceLabel,
      accountLabel: sourceLabel === providerLabel(first.provider) ? null : sourceLabel,
      semanticLabel: first.semanticLabel
        || `${humanize(first.aggregation)} · ${humanize(first.semanticVariant)} · ${humanize(first.origin)} · ${humanize(first.recordingMethod)}`,
      aggregation: first.aggregation,
      semanticVariant: first.semanticVariant,
      origin: first.origin,
      recordingMethod: first.recordingMethod,
      unit: first.unit,
      normalizationStatus: first.normalizationStatus,
      nativeOnly: first.nativeOnly,
      valueType: first.valueType,
      chartKind: resolveChartKind(first, points.length),
      sampleBased: items.every(item => item.rowKind === 'chunk'),
      points,
      deviceLabel: deviceLabels.length === 1 ? deviceLabels[0] : deviceLabels.length > 1 ? 'Multiple devices' : null,
      coverageText,
      freshnessText: freshness.text,
      hasConflict: items.some(item => !!item.observationId && conflictingObservationIds.has(item.observationId)),
    };
  }).sort((left, right) => Number(isNapSleepSummary(left)) - Number(isNapSleepSummary(right))
    || compareText(left.providerLabel, right.providerLabel)
    || Number(left.nativeOnly) - Number(right.nativeOnly)
    || compareText(left.semanticLabel, right.semanticLabel)
    || compareText(left.unit, right.unit));

  const latestByRow = new Map<string, MetricDatum>();

  for (const datum of datums) {
    const current = latestByRow.get(datum.rowId);

    if (!current || datum.timestampMs > current.timestampMs) {
      latestByRow.set(datum.rowId, datum);
    }
  }

  const allRows = [...latestByRow.values()]
    .sort((left, right) => right.timestampMs - left.timestampMs
      || compareText(left.provider, right.provider)
      || compareText(left.rowId, right.rowId));

  // Only format the bounded table page. All readings remain available to charts.
  const rows = allRows.slice(0, TABLE_ROW_LIMIT).map((datum): HealthObservationTableRow => {
    const sourceLabel = mixedVo2SourceLabels.get(mixedVo2SourceIdentity(datum))
      || accountLabels.get(accountIdentity(datum.provider, datum.accountKey))
      || providerLabel(datum.provider);

    return {
      id: datum.rowId,
      dateText: formatCalendarDate(datum.calendarDate),
      sourceLabel,
      deviceLabel: datum.deviceLabel || 'Not reported',
      valueText: datum.rowKind === 'chunk'
        ? `${getNumberFormatter().format(datum.sampleCount)} readings · latest ${formatHealthValue(datum.metricId, datum.value, datum.unit, datum.nativeOnly, unitSettings)}`
        : formatHealthValue(datum.metricId, datum.value, datum.unit, datum.nativeOnly, unitSettings),
      semanticsText: [healthChartReadingLabel({ ...datum, semanticLabel: datum.semanticLabel
        || `${humanize(datum.aggregation)} · ${humanize(datum.semanticVariant)}` }),
        datum.origin === HEALTH_VALUE_ORIGINS.QuantifiedSelfDerived ? 'Calculated by QS' : null,
        datum.nativeOnly ? 'Original source format' : null].filter(Boolean).join(' · '),
      coverageText: datum.rowKind === 'activity'
        ? 'Not applicable'
        : datum.rowKind === 'sleep'
          ? 'Sleep session'
        : coverageStatusLabel(datum.coverageStatus),
      freshnessText: datum.rowKind === 'activity' || datum.rowKind === 'sleep'
        ? `Last recorded ${formatCalendarDate(datum.calendarDate)}`
        : freshnessStatusByRowId.get(datum.rowId) || 'Update frequency not reported',
      conflict: !!datum.observationId && conflictingObservationIds.has(datum.observationId),
      manualMeasurement: datum.manualMeasurement,
    };
    });

  return {
    series,
    rows,
    totalRowCount: allRows.length,
    hasCanonicalSeries: series.some(item => !item.nativeOnly),
    hasNativeOnlySeries: series.some(item => item.nativeOnly),
    conflictCount: result.conflicts.length,
    providers: [...new Set(series.map(item => item.provider))].sort((left, right) =>
      compareText(providerLabel(left), providerLabel(right))),
  };
}

export function selectActivityHealthObservations(
  metricId: ActivityHealthMetricId,
  _result: HealthRangeResult,
  observations: readonly ActivityHealthObservation[],
  selectedProviders: readonly HealthProvider[] = [],
): ActivityHealthObservation[] {
  const allowed = selectedProviders.length ? new Set(selectedProviders) : null;
  const filtered = observations.filter(observation => !allowed || allowed.has(observation.provider));

  // Workout Weight is profile context, not a weigh-in. It is presented only as
  // a fallback note and never enters the Health chart or observation table.
  return metricId === HEALTH_METRIC_IDS.BodyWeight ? [] : filtered;
}

export function selectWorkoutWeightContextFallback(
  result: HealthRangeResult,
  observations: readonly ActivityHealthObservation[],
  selectedProviders: readonly HealthProvider[] = [],
  unitSettings: UserUnitSettingsInterface | null = null,
): WorkoutWeightContextFallback | null {
  const hasActualWeight = result.observations.some(observation =>
    observation.entry.metricId === HEALTH_METRIC_IDS.BodyWeight)
    || result.sampleChunks.some(chunk => chunk.metricId === HEALTH_METRIC_IDS.BodyWeight);

  if (hasActualWeight) return null;
  const allowed = selectedProviders.length ? new Set(selectedProviders) : null;

  const latest = observations
    .filter(observation => observation.metricId === HEALTH_METRIC_IDS.BodyWeight
      && observation.sourceKind === ACTIVITY_HEALTH_SOURCE_KINDS.WorkoutProfileContext
      && (!allowed || allowed.has(observation.provider)))
    .sort((left, right) => right.observedAtMs - left.observedAtMs)[0];

  if (!latest) return null;

  return {
    sourceLabel: providerLabel(latest.provider),
    valueText: formatHealthValue(
      HEALTH_METRIC_IDS.BodyWeight,
      latest.value,
      latest.unit,
      false,
      unitSettings,
    ),
    observedText: formatCalendarDate(localCalendarDate(latest.observedAtMs)),
  };
}

export function sleepSessionHasHrv(session: SleepSession | null | undefined): boolean {
  return sleepSessionsHaveCanonicalHrv(session ? [session] : []);
}

export function sleepSessionsHaveCanonicalHrv(sessions: readonly SleepSession[]): boolean {
  return buildCanonicalHealthSleepRecords(sessions).some(record => !record.point.isNap
    && (canonicalSleepHrvValue(record, 'vitals.averageHrvMs') !== null
      || canonicalSleepHrvValue(record, 'vitals.overnightHrvMs') !== null));
}

export function isSleepHrvSemanticVariant(semanticVariant: string): boolean {
  return SLEEP_HRV_SEMANTIC_VARIANTS.has(semanticVariant);
}

export function buildHealthPriorityRows(
  result: HealthRangeResult | null | undefined,
  sleepSessions: readonly SleepSession[] = [],
  unitSettings: UserUnitSettingsInterface | null = null,
): HealthPriorityRow[] {
  if (!result) {
    return [];
  }

  const view = buildHealthMetricWorkspaceView(result, sleepSessions, [], unitSettings);

  return view.series.flatMap((series, index) => {
    const latest = series.points.at(-1);

    if (!latest) {
      return [];
    }

    return [{
      id: `health-priority-${index + 1}`,
      sourceSelectionKey: series.sourceSelectionKey,
      provider: series.provider,
      providerLabel: series.providerLabel,
      sourceLabel: series.sourceLabel,
      valueText: formatHealthValue(series.metricId, latest.value, series.unit, series.nativeOnly, unitSettings),
      contextText: `${formatCalendarDate(latest.calendarDate)} · ${healthChartSourceChoice(series).detail}`,
      observedAtMs: latest.timestampMs,
    }];
  }).sort((left, right) => right.observedAtMs - left.observedAtMs
    || compareText(left.sourceLabel, right.sourceLabel)
    || compareText(left.id, right.id));
}

function comparePriorityTrendSeries(
  left: HealthWorkspaceSeries,
  right: HealthWorkspaceSeries,
  semanticVariantPriorities: ReadonlyMap<string, number>,
): number {
  return (semanticVariantPriorities.get(right.semanticVariant) || 0)
    - (semanticVariantPriorities.get(left.semanticVariant) || 0)
    || priorityTrendSeriesRank(right) - priorityTrendSeriesRank(left)
    || latestSeriesTimestamp(right) - latestSeriesTimestamp(left)
    || compareText(left.semanticLabel, right.semanticLabel);
}

function priorityTrendSeriesRank(series: HealthWorkspaceSeries): number {
  if (series.aggregation === 'sample') {
    return 3;
  }

  if (series.aggregation === 'average') {
    return 2;
  }

  return 1;
}

function latestSeriesTimestamp(series: HealthWorkspaceSeries): number {
  return Number(series.points.at(-1)?.timestampMs) || 0;
}

export function selectHealthPriorityTrendSeries(
  result: HealthRangeResult | null | undefined,
  sleepSessions: readonly SleepSession[] = [],
  unitSettings: UserUnitSettingsInterface | null = null,
  options: HealthPriorityTrendSelectionOptions = {},
): HealthWorkspaceSeries[] {
  if (!result) {
    return [];
  }

  const grouped = new Map<string, HealthWorkspaceSeries[]>();
  const minimumPointCount = Math.max(1, Math.floor(options.minimumPointCount || 1));
  const semanticVariantValues = options.semanticVariants;

  const semanticVariants = semanticVariantValues === undefined
    ? null
    : new Set(semanticVariantValues);

  const semanticVariantPriority = options.semanticVariantPriority || [];
  const semanticVariantCount = semanticVariantPriority.length;

  const semanticVariantPriorities = new Map(
    semanticVariantPriority.map((semanticVariant, index) => [
      semanticVariant,
      semanticVariantCount - index,
    ]),
  );

  for (const sourceSeries of buildHealthMetricWorkspaceView(result, sleepSessions, [], unitSettings, options).series) {
    if (semanticVariants && !semanticVariants.has(sourceSeries.semanticVariant)) {
      continue;
    }

    const points = sourceSeries.points.filter(point =>
      (options.startTimeMs === undefined || point.timestampMs >= options.startTimeMs)
      && (options.endTimeMs === undefined || point.timestampMs <= options.endTimeMs));

    if (points.length < minimumPointCount || sourceSeries.valueType !== HEALTH_VALUE_TYPES.Number) {
      continue;
    }

    const series = points.length === sourceSeries.points.length
      ? sourceSeries
      : { ...sourceSeries, points };

    const key = accountIdentity(series.provider, series.sourceLabel);
    grouped.set(key, [...(grouped.get(key) || []), series]);
  }

  return [...grouped.values()]
    .map(seriesValues => [...seriesValues].sort((left, right) =>
      comparePriorityTrendSeries(left, right, semanticVariantPriorities))[0])
    .sort((left, right) => latestSeriesTimestamp(right) - latestSeriesTimestamp(left)
      || compareText(left.sourceLabel, right.sourceLabel));
}

/** Recorded all-day HR only: never substitute Sleep, HRV-associated HR, or daily summaries. */
export function selectTodayHeartRateHighlightSeries(
  result: HealthRangeResult | null | undefined,
  window: Pick<HealthWorkspaceWindow, 'startTimeMs' | 'endTimeMs'>,
  unitSettings: UserUnitSettingsInterface | null = null,
): HealthWorkspaceSeries[] {
  if (!result) return [];

  const sampleChunks = result.sampleChunks.filter(chunk =>
    chunk.metricId === HEALTH_METRIC_IDS.HeartRate
    && chunk.normalizationStatus === HEALTH_NORMALIZATION_STATUSES.Canonical
    && chunk.origin === HEALTH_VALUE_ORIGINS.Recorded
    && chunk.recordingMethod === HEALTH_RECORDING_METHODS.Device
    && ((chunk.provider === HEALTH_PROVIDERS.GarminAPI
      && chunk.semanticVariant === 'daily_15_second' && chunk.aggregation === 'representative_sample')
      || (chunk.provider === HEALTH_PROVIDERS.SuuntoApp
        && chunk.semanticVariant === 'activity_interval_average' && chunk.aggregation === 'average')));

  return selectHealthPriorityTrendSeries({ ...result, observations: [], sampleChunks }, [], unitSettings, window);
}

/**
 * Builds a source-specific HRV status inspired by Suunto's personal-range UI.
 * The provider's proprietary range calculation is not public, so Health uses a
 * deterministic 60-day mean and population standard deviation. One standard
 * deviation is the personal range. Below-range values retain caution/negative
 * grades; above-range values are informational. Daily medians prevent dense
 * intraday samples from outweighing daily measurements.
 */
export function buildHealthHrvPersonalRangeStatus(
  series: HealthWorkspaceSeries,
  endTimeMs: number,
  unitSettings: UserUnitSettingsInterface | null = null,
  pointTimestampsMs: readonly number[] = series.points.map(point => point.timestampMs),
  startTimeMs?: number,
  nowMs: number = Date.now(),
): HealthHrvPersonalRangeStatus | null {
  if (!isHealthHrvPersonalRangeSemanticVariant(series.semanticVariant)) {
    return null;
  }

  // Today's range control ends at local midnight. Evaluate at now, like Readiness,
  // so morning evidence does not fall out of the rolling windows hours too soon.
  endTimeMs = Math.min(endTimeMs, nowMs);

  const observations = series.points.flatMap(point =>
    typeof point.value === 'number' && Number.isFinite(point.value)
      ? [{ timestampMs: point.timestampMs, calendarDate: point.calendarDate, value: point.value }]
      : []);

  const rangeOptions = {
    baselineWindowDays: HRV_PERSONAL_RANGE_DAYS,
    baselineMinimumObservationDays: HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS,
    currentWindowDays: HRV_CURRENT_AVERAGE_DAYS,
    currentMinimumObservationDays: HRV_CURRENT_AVERAGE_MINIMUM_OBSERVATION_DAYS,
  };

  const status = calculatePersonalMetricRange(observations, endTimeMs, rangeOptions);
  // The baseline exists independently of a reading on the inspected day.
  // Include actual reading times too, keeping the band and point grades aligned.
  const rangeTimes = new Set(pointTimestampsMs.filter(time => Number.isFinite(time) && time <= endTimeMs));

  const firstTime = Math.max(Number.isFinite(startTimeMs) ? startTimeMs!
    : [...rangeTimes].reduce((first, time) => Math.min(first, time), Infinity), endTimeMs - 366 * 86400000);

  const rangePoints = calculatePersonalMetricRangeTimeline(observations, firstTime, endTimeMs, rangeOptions, [...rangeTimes]);
  const observationsByTimestamp = new Map(observations.map(observation => [observation.timestampMs, observation]));

  const pointStatuses = [...new Set(pointTimestampsMs)]
    .filter(timestampMs => Number.isFinite(timestampMs)
      && timestampMs <= endTimeMs
      && observationsByTimestamp.has(timestampMs))
    .sort((left, right) => left - right)
    .map(timestampMs => {
      const observation = observationsByTimestamp.get(timestampMs);

      if (!observation) {
        return null;
      }

      const pointStatus = calculatePersonalMetricPointRange(
        observations,
        observation,
        {
          baselineWindowDays: HRV_PERSONAL_RANGE_DAYS,
          baselineMinimumObservationDays: HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS,
        },
      );

      return {
        timestampMs,
        tone: resolveHrvPersonalRangeTone(pointStatus.pointValue, pointStatus.normalRange, pointStatus.tone),
        label: pointStatus.normalRange && pointStatus.pointValue !== null && pointStatus.pointValue > pointStatus.normalRange.max
          ? 'Above personal range' : healthHrvPersonalRangeLabel(pointStatus.reason),
        normalRange: pointStatus.normalRange
          ? { min: Math.max(0, pointStatus.normalRange.min), max: pointStatus.normalRange.max }
          : null,
      };
    })
    .filter((pointStatus): pointStatus is HealthHrvPersonalRangePointStatus => pointStatus !== null);

  if (status.reason === 'building_baseline') {
    return {
      tone: 'neutral',
      label: 'Building personal range',
      detailText: `${status.observationDayCount}/${status.requiredObservationDayCount} nights`,
      observationDayCount: status.observationDayCount,
      requiredObservationDayCount: HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS,
      currentAverage: null,
      normalRange: null,
      pointStatuses,
      rangePoints,
    };
  }

  if (status.reason === 'insufficient_current') {
    return {
      tone: 'neutral',
      label: 'Not enough recent HRV',
      detailText: `${status.currentObservationDayCount}/${status.requiredCurrentObservationDayCount} nights for a 7-day average`,
      observationDayCount: status.observationDayCount,
      requiredObservationDayCount: HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS,
      currentAverage: null,
      normalRange: null,
      pointStatuses,
      rangePoints,
    };
  }

  const currentAverage = status.currentAverage;

  const normalRange = {
    min: Math.max(0, status.normalRange.min),
    max: status.normalRange.max,
  };

  const label = currentAverage > normalRange.max ? 'Above personal range' : healthHrvPersonalRangeLabel(status.reason);

  return {
    tone: resolveHrvPersonalRangeTone(currentAverage, normalRange, status.tone),
    label,
    detailText: `7-day average ${formatHealthValue(
      series.metricId,
      currentAverage,
      series.unit,
      series.nativeOnly,
      unitSettings,
    )} · 60-day range ${formatHealthValue(
      series.metricId,
      normalRange.min,
      series.unit,
      series.nativeOnly,
      unitSettings,
    )}–${formatHealthValue(
      series.metricId,
      normalRange.max,
      series.unit,
      series.nativeOnly,
      unitSettings,
    )}`,
    observationDayCount: status.observationDayCount,
    requiredObservationDayCount: HRV_PERSONAL_RANGE_MINIMUM_OBSERVATION_DAYS,
    currentAverage,
    normalRange,
    pointStatuses,
    rangePoints,
  };
}

function healthHrvPersonalRangeLabel(
  reason: PersonalMetricRangeResult['reason'] | PersonalMetricPointRangeResult['reason'],
): string {
  switch (reason) {
    case 'building_baseline': return 'Building personal range';
    case 'insufficient_current': return 'Not enough recent HRV';
    case 'within_range': return 'Within personal range';
    case 'outside_range': return 'Outside personal range';
    case 'far_outside_range': return 'Far outside personal range';
  }
}

export function isHealthHrvPersonalRangeSemanticVariant(
  semanticVariant: string,
): semanticVariant is HealthHrvPersonalRangeSemanticVariant {
  return (HEALTH_HRV_PERSONAL_RANGE_SEMANTIC_VARIANTS as readonly string[]).includes(semanticVariant);
}

function buildCanonicalHealthSleepRecords(
  sessions: readonly HealthWorkspaceSleepSession[],
  observations: readonly HealthObservation[] = [],
): CanonicalHealthSleepRecord[] {
  const sessionsById = new Map(sessions.flatMap(session => session.id ? [[session.id, session] as const] : []));
  const referencedAccounts = new Map<string, Set<string>>();

  for (const observation of observations) {
    if (observation.entry.kind !== 'sleep_reference' || !observation.accountKey) continue;
    const session = sessionsById.get(observation.entry.reference.documentId);

    if (!session || observation.provider !== session.source?.provider) continue;
    const identity = sleepReferenceAccountIdentity(session);

    if (!identity) continue;
    const keys = referencedAccounts.get(identity) || new Set<string>();
    keys.add(observation.accountKey);
    referencedAccounts.set(identity, keys);
  }

  const candidates = sessions.flatMap(session => {
    const provider = normalizeSleepProvider(session.source?.provider);
    const sleepDate = resolveSleepTrendDate(session);
    const endTimeMs = Number(session.endTimeMs);

    if (!provider || !sleepDate || !Number.isFinite(endTimeMs)) return [];

    return [{
      session,
      provider,
      providerUserId: typeof session.source?.providerUserId === 'string'
        ? session.source.providerUserId.trim() || null
        : null,
      sleepDate,
      isNap: session.isNap === true,
      startTimeMs: resolveSleepEffectiveStartTimeMs(session),
      endTimeMs,
    }];
  });

  return groupCanonicalSleepNightFragments(candidates).flatMap(group => {
    const groupSessions = group.map(candidate => candidate.session);
    const point = buildDashboardSleepTrendContext(groupSessions).latestPoint;

    if (!point || !point.provider) return [];

    const latestSession = [...groupSessions].sort((left, right) => right.endTimeMs - left.endTimeMs
      || right.startTimeMs - left.startTimeMs || `${right.id || ''}`.localeCompare(`${left.id || ''}`))[0];

    const references = groupSessions.map(session => {
      const identity = sleepReferenceAccountIdentity(session);

      return identity ? referencedAccounts.get(identity) : undefined;
    });

    const referencedKeys = new Set(references.flatMap(keys => keys ? [...keys] : []));

    const referencedAccountKey = references.every(keys => keys?.size === 1) && referencedKeys.size === 1
      ? [...referencedKeys][0] : null;

    return [{
      point,
      sessions: groupSessions,
      latestSession,
      provider: point.provider as HealthProvider,
      accountKey: groupSessions.map(session => session.healthAccountKey).find((value): value is string => !!value)
        || referencedAccountKey || latestSession.source.providerUserId || 'default',
    }];
  });
}

/** Only a typed reference proves an alias; unidentified sessions cannot alias other documents. */
function sleepReferenceAccountIdentity(session: SleepSession): string | null {
  const provider = normalizeSleepProvider(session.source?.provider);

  if (!provider) return null;
  const providerAccountId = session.source.providerUserId;

  if (typeof providerAccountId === 'string' && providerAccountId.trim()) {
    return JSON.stringify(['account', provider, providerAccountId]);
  }

  return session.id ? JSON.stringify(['sleep-document', provider, session.id]) : null;
}

function canonicalSleepHrvValue(
  record: CanonicalHealthSleepRecord,
  field: 'vitals.averageHrvMs' | 'vitals.overnightHrvMs',
): number | null {
  if (record.point.isNap || (record.provider === SLEEP_PROVIDERS.SuuntoApp
    && record.sessions.some(session => !session.source.providerUserId?.trim()))) {
    return null;
  }

  const points = record.sessions.map(session => ({
    averageHrvMs: positiveNumberOrNull(resolveSleepReferenceValue(session, field)),
    hrvSampleCount: field === 'vitals.averageHrvMs'
      ? positiveNumberOrNull(session.vitals?.hrvSampleCount)
      : null,
    hrvSourceKey: field === 'vitals.overnightHrvMs' && session.nightlyHrvSourceKey
      ? session.nightlyHrvSourceKey
      : JSON.stringify(['sleep', sleepEvidenceSourceKey(session), field]),
  }));

  return aggregateNightlyHrvEvidence(points, {
    requireEveryPoint: record.provider === SLEEP_PROVIDERS.SuuntoApp
      && field === 'vitals.averageHrvMs',
  }).averageHrvMs;
}

function resolveCanonicalSleepReferenceValue(
  record: CanonicalHealthSleepRecord,
  field: HealthSleepReferenceField,
): number | null {
  switch (field) {
    case 'durationSeconds': return record.point.totalSeconds > 0 ? record.point.totalSeconds : null;
    case 'score.value': return record.point.score;
    case 'vitals.averageHeartRateBpm': return record.point.averageHeartRateBpm;
    case 'vitals.minimumHeartRateBpm': return record.point.minimumHeartRateBpm;
    case 'vitals.restingHeartRateBpm': return record.point.restingHeartRateBpm;
    case 'vitals.averageHrvMs': return canonicalSleepHrvValue(record, field);
    case 'vitals.overnightHrvMs': return canonicalSleepHrvValue(record, field);
    case 'vitals.maxSpo2Percent': return record.point.maxSpo2Percent;
    case 'vitals.averageRespirationBrpm': return record.point.averageRespirationBrpm;
  }
}

export function buildSleepPriorityRows(
  sessions: readonly SleepSession[],
  unitSettings: UserUnitSettingsInterface | null = null,
  nowMs = Date.now(),
): HealthPriorityRow[] {
  const normalized = buildCanonicalHealthSleepRecords(sessions).filter(record => !record.point.isNap);

  const accountLabels = buildAccountLabels(normalized.map(({ latestSession, provider, accountKey }) => ({
    provider,
    accountKey,
    timestampMs: latestSession.endTimeMs,
  })));

  const latestBySource = new Map<string, CanonicalHealthSleepRecord>();

  for (const item of normalized) {
    const key = accountIdentity(item.provider, item.accountKey);
    const current = latestBySource.get(key);

    if (!current || item.point.endTimeMs > current.point.endTimeMs) {
      latestBySource.set(key, item);
    }
  }

  return [...latestBySource.entries()].map(([key, { point, provider }], index) => {
    const id = `sleep-priority-${index + 1}`;

    const { sourceKey: _sourceKey, hrvSourceKey: _hrvSourceKey, hrvObservations: _hrvObservations,
      averageHeartRateSourceKey: _averageHeartRateSourceKey, minimumHeartRateSourceKey: _minimumHeartRateSourceKey,
      sourceSessionIds: _sourceSessionIds, ...publicPoint } = point;

    void _sourceKey;
    void _hrvSourceKey;
    void _hrvObservations;
    void _averageHeartRateSourceKey;
    void _minimumHeartRateSourceKey;
    void _sourceSessionIds;
    const sleepPoint = { ...publicPoint, id };
    // Each column belongs to a recorded night on this account. Keep unscored nights as gaps.
    const nights = new Map<string, DashboardSleepTrendPoint>();

    for (const record of normalized) {
      if (accountIdentity(record.provider, record.accountKey) !== key) continue;
      const night = record.point;
      const previous = nights.get(night.sleepDate);

      if (!previous || previous.endTimeMs < night.endTimeMs) nights.set(night.sleepDate, night);
    }

    const sleepScores = [...nights.values()].sort((a, b) => a.endTimeMs - b.endTimeMs).slice(-7)
      .map(night => ({
        sleepDate: night.sleepDate,
        score: finiteSleepMetricNumber(night.score),
        valueText: formatSleepMetricValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.Score, night.score, unitSettings),
      }));

    const scoreText = formatSleepMetricValue(
      SLEEP_SPORTS_LIB_METRIC_FIELDS.Score,
      point.score,
      unitSettings,
    );

    const hrvText = formatSleepMetricValue(
      SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHrv,
      point.averageHrvMs,
      unitSettings,
    );

    const heartRateText = formatSleepMetricValue(
      SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHeartRate,
      point.averageHeartRateBpm,
      unitSettings,
    );

    const details = [
      scoreText !== '—' ? { label: 'Score', valueText: scoreText } : null,
      hrvText !== '—' ? { label: 'Sleep HRV', valueText: hrvText } : null,
      heartRateText !== '—' ? { label: point.averageHeartRateSourceKey ? 'Average sleep HR · Calculated by QS' : 'Average sleep HR', valueText: heartRateText } : null,
    ].filter((detail): detail is HealthPriorityDetail => detail !== null);

    return {
      id,
      sourceSelectionKey: opaqueHealthSeriesId(key),
      provider,
      providerLabel: providerLabel(provider),
      sourceLabel: accountLabels.get(key) || providerLabel(provider),
      valueText: formatSleepMetricValue(
        SLEEP_SPORTS_LIB_METRIC_FIELDS.Duration,
        point.totalSeconds,
        unitSettings,
        true,
      ),
      contextText: formatDashboardRelativeDay(point.endTimeMs, { nowMs }),
      observedAtMs: point.endTimeMs,
      details,
      sleepScores: sleepScores.filter(night => night.score !== null).length > 1 ? sleepScores : [],
      sleepPoint,
    };
  }).sort((left, right) => right.observedAtMs - left.observedAtMs
    || compareText(left.sourceLabel, right.sourceLabel));
}

export function buildSleepObservationRows(
  sessions: readonly SleepSession[],
  unitSettings: UserUnitSettingsInterface | null = null,
): HealthSleepObservationRow[] {
  const normalized = buildCanonicalHealthSleepRecords(sessions);

  const accountLabels = buildAccountLabels(normalized.map(({ point, provider, accountKey }) => ({
    provider,
    accountKey,
    timestampMs: point.endTimeMs,
  })));

  return normalized
    .sort((left, right) => right.point.endTimeMs - left.point.endTimeMs)
    .map(({ point, provider, accountKey }, index) => ({
      id: `sleep-row-${index + 1}`,
      dateText: formatDateTime(point.endTimeMs),
      sourceLabel: accountLabels.get(accountIdentity(provider, accountKey))
        || providerLabel(provider),
      durationText: formatSleepMetricValue(
        SLEEP_SPORTS_LIB_METRIC_FIELDS.Duration,
        point.totalSeconds,
        unitSettings,
        true,
      ),
      scoreText: formatSleepMetricValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.Score, point.score, unitSettings),
      hrvText: formatSleepMetricValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHrv, point.averageHrvMs, unitSettings),
      heartRateText: formatSleepMetricValue(
        SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHeartRate,
        point.averageHeartRateBpm,
        unitSettings,
      ),
    }));
}

export function resolveSleepReferenceValue(
  session: SleepSession | null | undefined,
  field: HealthSleepReferenceField,
): number | null {
  if (!session) {
    return null;
  }

  let value: unknown;

  switch (field) {
    case 'durationSeconds': value = session.durationSeconds; break;
    case 'score.value': value = session.score?.value; break;
    case 'vitals.averageHeartRateBpm': value = session.vitals?.averageHeartRateBpm; break;
    case 'vitals.minimumHeartRateBpm': value = session.vitals?.minimumHeartRateBpm; break;
    case 'vitals.restingHeartRateBpm': value = session.vitals?.restingHeartRateBpm; break;
    case 'vitals.averageHrvMs': value = session.vitals?.averageHrvMs; break;
    case 'vitals.overnightHrvMs': value = session.vitals?.overnightHrvMs; break;
    case 'vitals.maxSpo2Percent': value = session.vitals?.maxSpo2Percent; break;
    case 'vitals.averageRespirationBrpm': value = session.vitals?.averageRespirationBrpm; break;
  }

  return finiteSleepMetricNumber(value);
}

export function providerLabel(provider: HealthProvider): string {
  switch (provider) {
    case HEALTH_PROVIDERS.GarminAPI: return 'Garmin';
    case HEALTH_PROVIDERS.SuuntoApp: return 'Suunto';
    case HEALTH_PROVIDERS.COROSAPI: return 'COROS';
    case HEALTH_PROVIDERS.WahooAPI: return 'Wahoo';
    case HEALTH_PROVIDERS.QuantifiedSelf: return 'Manual';
  }
}

export function formatHealthValue(
  metricId: HealthMetricId,
  value: number | string | boolean,
  unit: string,
  nativeOnly = false,
  unitSettings: UserUnitSettingsInterface | null = null,
): string {
  if (!nativeOnly) {
    const display = formatCanonicalHealthMetricSportsLibValue(metricId, value, unitSettings);

    return display ? [display.value, display.unit].filter(Boolean).join(' ') : '—';
  }

  return formatNativeHealthValue(value, unit);
}

export function formatHealthUnit(
  metricId: HealthMetricId,
  value: number | string | boolean,
  unit: string,
  nativeOnly = false,
  unitSettings: UserUnitSettingsInterface | null = null,
): string {
  if (!nativeOnly) {
    return formatCanonicalHealthMetricSportsLibValue(metricId, value, unitSettings)?.unit || '';
  }

  return humanize(unit);
}

export function formatHealthAxisValue(
  metricId: HealthMetricId,
  value: number,
  unit: string,
  nativeOnly = false,
  unitSettings: UserUnitSettingsInterface | null = null,
): string {
  if (!nativeOnly) {
    const display = formatCanonicalHealthMetricSportsLibValue(metricId, value, unitSettings);

    return display ? (display.unit === '%' ? `${display.value}${display.unit}` : display.value) : '';
  }

  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10;

  return unit === HEALTH_UNITS.Percent ? `${rounded}%` : getNumberFormatter(undefined, {
    maximumFractionDigits: 1,
  }).format(rounded);
}

function formatNativeHealthValue(value: number | string | boolean, unit: string): string {
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }

  if (typeof value === 'string') {
    return humanize(value);
  }

  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 10) / 10;

  switch (unit) {
    case HEALTH_UNITS.Second: return formatDuration(value);
    case HEALTH_UNITS.Percent: return `${rounded}%`;
    case HEALTH_UNITS.BeatsPerMinute: return `${rounded} bpm`;
    case HEALTH_UNITS.Millisecond: return `${rounded} ms`;
    case HEALTH_UNITS.Meter: return Math.abs(value) >= 1_000 ? `${Math.round((value / 1_000) * 10) / 10} km` : `${rounded} m`;
    case HEALTH_UNITS.Kilocalorie: return `${getNumberFormatter().format(rounded)} kcal`;
    case HEALTH_UNITS.Kilogram: return `${rounded} kg`;
    case HEALTH_UNITS.MillimetersMercury: return `${rounded} mmHg`;
    case HEALTH_UNITS.Celsius: return `${rounded} °C`;
    case HEALTH_UNITS.BreathsPerMinute: return `${rounded} brpm`;
    case HEALTH_UNITS.MillilitersPerKilogramPerMinute: return `${rounded} ml/kg/min`;
    case HEALTH_UNITS.Years: return `${rounded} years`;
    case HEALTH_UNITS.Count: return getNumberFormatter().format(rounded);
    default: return unit ? `${rounded} ${humanize(unit)}` : `${rounded}`;
  }
}

function formatSleepMetricValue(
  field: typeof SLEEP_SPORTS_LIB_METRIC_FIELDS[keyof typeof SLEEP_SPORTS_LIB_METRIC_FIELDS],
  value: unknown,
  unitSettings: UserUnitSettingsInterface | null,
  compactDuration = false,
): string {
  const numericValue = finiteSleepMetricNumber(value);

  if (numericValue === null) {
    return '—';
  }

  const display = formatCanonicalSleepMetricSportsLibValue(field, numericValue, unitSettings, {
    compactDuration,
  });

  return display ? [display.value, display.unit].filter(Boolean).join(' ') : '—';
}

function finiteSleepMetricNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const numericValue = Number(value);

  return Number.isFinite(numericValue) ? numericValue : null;
}

function observationDatum(
  observation: HealthObservation,
  sleepById: ReadonlyMap<string, SleepSession>,
  canonicalSleepById: ReadonlyMap<string, CanonicalHealthSleepRecord>,
): MetricDatum | null {
  const entry = observation.entry;
  let value: number | string | boolean;
  let unit: string;
  let normalizationStatus: string;
  let nativeOnly: boolean;

  if (entry.kind === 'sleep_reference') {
    const canonicalRecord = canonicalSleepById.get(entry.reference.documentId);

    const resolved = canonicalRecord
      ? resolveCanonicalSleepReferenceValue(canonicalRecord, entry.reference.field)
      : resolveSleepReferenceValue(sleepById.get(entry.reference.documentId), entry.reference.field);

    if (resolved === null) {
      return null;
    }

    value = resolved;
    unit = getHealthMetricDefinition(entry.metricId).canonicalUnit;
    normalizationStatus = HEALTH_NORMALIZATION_STATUSES.Canonical;
    nativeOnly = false;
  } else {
    const metricValue: HealthMetricValue = entry;

    const canonical = metricValue.normalizationStatus === HEALTH_NORMALIZATION_STATUSES.Canonical
      ? metricValue.canonical
      : null;

    value = canonical?.value ?? metricValue.native.value;
    unit = `${canonical?.unit || metricValue.native.unit || metricValue.native.metric || ''}`;
    normalizationStatus = metricValue.normalizationStatus;
    nativeOnly = metricValue.normalizationStatus !== HEALTH_NORMALIZATION_STATUSES.Canonical || !canonical;
  }

  return {
    metricId: entry.metricId,
    provider: observation.provider,
    accountKey: observation.accountKey,
    aggregation: entry.aggregation,
    semanticVariant: entry.semanticVariant,
    origin: entry.origin,
    recordingMethod: entry.recordingMethod,
    unit,
    normalizationStatus,
    nativeOnly,
    semanticLabel: entry.metricId === HEALTH_METRIC_IDS.HeartRate && !nativeOnly
      ? heartRateSemanticLabel(entry.semanticVariant, entry.aggregation) : null,
    valueType: entry.valueType,
    timestampMs: observation.endTimeMs,
    calendarDate: observation.calendarDate,
    timezoneOffsetSeconds: observation.timezoneOffsetSeconds ?? null,
    value,
    deviceLabel: resolveDeviceLabel(observation.device),
    qualityCode: entry.quality.nativeCode || entry.quality.status,
    observationId: observation.id,
    rowId: `observation:${observation.id}`,
    rowKind: 'observation',
    sampleCount: 1,
    coverageStatus: observation.coverage.status,
    expectedUpdateIntervalMs: positiveNumberOrNull(observation.coverage.expectedUpdateIntervalMs),
    manualMeasurement: manualObservationEdit(observation, value, nativeOnly),
  };
}

function activityObservationDatum(observation: ActivityHealthObservation): MetricDatum {
  const isWeightContext = observation.sourceKind === ACTIVITY_HEALTH_SOURCE_KINDS.WorkoutProfileContext;

  return {
    metricId: observation.metricId,
    provider: observation.provider,
    accountKey: observation.sourceAccountKey,
    aggregation: 'point',
    semanticVariant: observation.semanticVariant,
    origin: HEALTH_VALUE_ORIGINS.ProviderSummary,
    recordingMethod: isWeightContext
      ? HEALTH_RECORDING_METHODS.Unknown
      : HEALTH_RECORDING_METHODS.ProviderCalculated,
    unit: observation.unit,
    normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
    nativeOnly: false,
    semanticLabel: null,
    valueType: HEALTH_VALUE_TYPES.Number,
    timestampMs: observation.observedAtMs,
    calendarDate: localCalendarDate(observation.observedAtMs),
    timezoneOffsetSeconds: null,
    value: observation.value,
    deviceLabel: null,
    qualityCode: HEALTH_QUALITY_STATUSES.Valid,
    observationId: null,
    rowId: `activity:${observation.id}`,
    rowKind: 'activity',
    sampleCount: 1,
    coverageStatus: HEALTH_COVERAGE_STATUSES.Unknown,
    expectedUpdateIntervalMs: null,
    manualMeasurement: null,
  };
}

function chunkDatums(chunk: HealthSampleChunk): MetricDatum[] {
  const useCanonical = chunk.normalizationStatus === HEALTH_NORMALIZATION_STATUSES.Canonical
    && Array.isArray(chunk.canonicalValues)
    && !!chunk.canonicalUnit;

  const values = useCanonical ? chunk.canonicalValues || [] : chunk.nativeValues;
  const unit = `${useCanonical ? chunk.canonicalUnit : chunk.nativeUnit || chunk.nativeMetric || ''}`;

  return values.flatMap((value, index) => {
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') {
      return [];
    }

    return [{
      metricId: chunk.metricId,
      provider: chunk.provider,
      accountKey: chunk.accountKey,
      aggregation: chunk.aggregation,
      semanticVariant: chunk.semanticVariant,
      origin: chunk.origin,
      recordingMethod: chunk.recordingMethod,
      unit,
      normalizationStatus: chunk.normalizationStatus,
      nativeOnly: !useCanonical,
      semanticLabel: chunk.metricId === HEALTH_METRIC_IDS.HeartRate && useCanonical
        ? heartRateSemanticLabel(chunk.semanticVariant, chunk.aggregation) : null,
      valueType: chunk.valueType,
      timestampMs: chunk.startTimeMs + (Number(chunk.offsetMs[index]) || 0),
      calendarDate: chunk.calendarDate,
      timezoneOffsetSeconds: chunk.timezoneOffsetSeconds ?? null,
      value,
      deviceLabel: resolveDeviceLabel(chunk.device),
      qualityCode: chunk.qualityCodes?.[index] || null,
      observationId: null,
      rowId: `chunk:${chunk.id}`,
      rowKind: 'chunk',
      sampleCount: values.length,
      coverageStatus: chunk.coverage.status,
      expectedUpdateIntervalMs: positiveNumberOrNull(chunk.coverage.expectedUpdateIntervalMs),
      manualMeasurement: null,
    } satisfies MetricDatum];
  });
}

function sleepHrvDatums(
  records: readonly CanonicalHealthSleepRecord[],
  result: HealthRangeResult,
  window: HealthMetricProjectionWindow,
): MetricDatum[] {
  const representedReferences = new Set(result.observations.flatMap(observation => {
    const entry = observation.entry;

    return entry.kind === 'sleep_reference'
      && entry.metricId === HEALTH_METRIC_IDS.HeartRateVariability
      && healthObservationInProjectionWindow(observation, window)
      ? [sleepHrvReferenceIdentity(entry.reference.documentId, entry.reference.field)]
      : [];
  }));

  return records.flatMap((record, recordIndex) => {
    if (record.point.isNap) {
      return [];
    }

    const { provider, point, latestSession } = record;
    const timestampMs = point.endTimeMs;
    const calendarDate = point.sleepDate;

    if (calendarDate < result.query.startDate
      || calendarDate > result.query.endDate) {
      return [];
    }

    const documentId = point.sourceSessionIds.join('|') || `loaded-${recordIndex + 1}`;

    const values = [
      {
        field: 'vitals.averageHrvMs' as const,
        value: canonicalSleepHrvValue(record, 'vitals.averageHrvMs'),
        semanticVariant: 'sleep_session_average_hrv',
        semanticLabel: 'Average HRV · Sleep session · Provider summary · Provider calculated',
      },
      {
        field: 'vitals.overnightHrvMs' as const,
        value: canonicalSleepHrvValue(record, 'vitals.overnightHrvMs'),
        semanticVariant: 'sleep_overnight_hrv',
        semanticLabel: 'Overnight HRV · Sleep session · Provider summary · Provider calculated',
      },
    ].filter((item): item is typeof item & { value: number } => item.value !== null);

    return values.flatMap(({ field, value, semanticVariant, semanticLabel }) => {
      if (record.sessions.some(session => session.id
        && representedReferences.has(sleepHrvReferenceIdentity(session.id, field)))) {
        return [];
      }

      if (field === 'vitals.overnightHrvMs' && representedNightlyHealthHrv(record, result, value, window)) {
        return [];
      }

      return [{
        metricId: HEALTH_METRIC_IDS.HeartRateVariability,
        provider,
        // HealthMetricQueryService derives the same opaque account identity as
        // the Health writer. Reuse it so Sleep HRV and all-day Health evidence
        // from one provider account do not appear as two connected accounts.
        accountKey: record.accountKey,
        aggregation: 'average',
        semanticVariant,
        origin: HEALTH_VALUE_ORIGINS.ProviderSummary,
        recordingMethod: HEALTH_RECORDING_METHODS.ProviderCalculated,
        unit: HEALTH_UNITS.Millisecond,
        normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
        nativeOnly: false,
        semanticLabel,
        valueType: HEALTH_VALUE_TYPES.Number,
        timestampMs,
        calendarDate,
        timezoneOffsetSeconds: resolveSleepTimezoneOffsetSeconds(latestSession),
        value,
        deviceLabel: null,
        qualityCode: HEALTH_QUALITY_STATUSES.Valid,
        observationId: null,
        rowId: `sleep:${documentId}:${field}`,
        rowKind: 'sleep',
        sampleCount: 1,
        coverageStatus: HEALTH_COVERAGE_STATUSES.Unknown,
        expectedUpdateIntervalMs: SLEEP_HRV_EXPECTED_UPDATE_INTERVAL_MS,
        manualMeasurement: null,
      } satisfies MetricDatum];
    });
  });
}

/** An enriched Sleep value is a copy, while independently recorded Sleep HRV stays separate. */
function representedNightlyHealthHrv(
  record: CanonicalHealthSleepRecord,
  result: HealthRangeResult,
  value: number,
  window: HealthMetricProjectionWindow,
): boolean {
  if (!record.sessions.some(session => session.nightlyHrvSourceKey)) return false;

  return result.observations.some(observation => {
    const entry = observation.entry;

    if (observation.provider !== record.provider || observation.accountKey !== record.accountKey
      || !healthObservationInProjectionWindow(observation, window)
      || observation.calendarDate !== record.point.sleepDate || entry.kind !== 'value'
      || entry.metricId !== HEALTH_METRIC_IDS.HeartRateVariability
      || entry.normalizationStatus !== HEALTH_NORMALIZATION_STATUSES.Canonical
      || entry.canonical?.unit !== HEALTH_UNITS.Millisecond || entry.canonical.value !== value) return false;

    return record.sessions.some(session => session.nightlyHrvSourceKey === JSON.stringify([
      'health', sleepEvidenceSourceKey(session), entry.semanticVariant,
      entry.aggregation, entry.origin, entry.recordingMethod,
    ]) && observation.startTimeMs < session.endTimeMs
      && observation.endTimeMs > resolveSleepEffectiveStartTimeMs(session));
  });
}

function healthObservationInProjectionWindow(observation: HealthObservation, window: HealthMetricProjectionWindow): boolean {
  return (window.startTimeMs === undefined || observation.endTimeMs >= window.startTimeMs)
    && (window.endTimeMs === undefined || observation.endTimeMs <= window.endTimeMs);
}

/** Recorded Sleep summaries do not require a separate provider Health record. */
function isNapSleepSummary(series: HealthWorkspaceSeries): boolean {
  return series.semanticVariant.startsWith('nap_');
}

const SLEEP_SUMMARY_FIELDS: readonly {
  field: HealthSleepReferenceField; metricId: HealthMetricId; aggregation: string; variant: string; label?: string; max?: number;
}[] = [
  { field: 'durationSeconds', metricId: HEALTH_METRIC_IDS.SleepDuration, aggregation: 'total', variant: 'duration' },
  { field: 'score.value', metricId: HEALTH_METRIC_IDS.SleepScore, aggregation: 'score', variant: 'score', max: 100 },
  { field: 'vitals.averageHeartRateBpm', metricId: HEALTH_METRIC_IDS.HeartRate, aggregation: 'average', variant: 'average_heart_rate', label: 'Average heart rate' },
  { field: 'vitals.minimumHeartRateBpm', metricId: HEALTH_METRIC_IDS.HeartRate, aggregation: 'minimum', variant: 'minimum_heart_rate', label: 'Minimum heart rate' },
  { field: 'vitals.restingHeartRateBpm', metricId: HEALTH_METRIC_IDS.RestingHeartRate, aggregation: 'average', variant: 'resting_heart_rate', label: 'Resting heart rate' },
  { field: 'vitals.maxSpo2Percent', metricId: HEALTH_METRIC_IDS.BloodOxygenSaturation, aggregation: 'maximum', variant: 'maximum_spo2', label: 'Maximum blood oxygen', max: 100 },
  { field: 'vitals.averageRespirationBrpm', metricId: HEALTH_METRIC_IDS.RespirationRate, aggregation: 'average', variant: 'average_respiration', label: 'Average respiration' },
];

export function healthMetricUsesSleep(metric: HealthWorkspaceMetricSelection): boolean {
  return metric === 'sleep' || Object.values(HEALTH_SLEEP_REFERENCE_METRIC_IDS).some(metrics => metrics.includes(metric));
}

function sleepSummaryValues(session: SleepSession) {
  if (!normalizeSleepProvider(session.source?.provider)
    || !Number.isFinite(session.startTimeMs) || !Number.isFinite(session.endTimeMs)
    || session.endTimeMs <= session.startTimeMs) return [];

  return SLEEP_SUMMARY_FIELDS.flatMap(definition => {
    const value = resolveSleepReferenceValue(session, definition.field);

    if (value === null || (definition.field === 'score.value' ? value < 0 : value <= 0)
      || (definition.max !== undefined && value > definition.max)) return [];

    return [{ ...definition, value }];
  });
}

export function sleepSummaryMetricIds(session: SleepSession): HealthMetricId[] {
  return [...new Set(sleepSummaryValues(session).map(value => value.metricId))];
}

function canonicalSleepSummaryValues(record: CanonicalHealthSleepRecord) {
  return SLEEP_SUMMARY_FIELDS.flatMap(definition => {
    const value = resolveCanonicalSleepReferenceValue(record, definition.field);

    if (value === null || (definition.field === 'score.value' ? value < 0 : value <= 0)
      || (definition.max !== undefined && value > definition.max)) return [];

    return [{ ...definition, value }];
  });
}

function sleepSummaryDatums(
  records: readonly CanonicalHealthSleepRecord[], result: HealthRangeResult, window: HealthMetricProjectionWindow,
): MetricDatum[] {
  const requested = new Set<HealthMetricId>(result.query.metricIds.filter(metric =>
    SLEEP_SUMMARY_FIELDS.some(definition => definition.metricId === metric)));

  if (!requested.size) return [];
  const represented = new Set<string>();

  for (const observation of result.observations) {
    const entry = observation.entry;

    if (entry.kind !== 'sleep_reference' || !requested.has(entry.metricId)
      || !healthObservationInProjectionWindow(observation, window)) continue;
    represented.add(JSON.stringify([entry.reference.documentId, entry.reference.field]));
  }

  return records.flatMap((record, index) => {
    const { point, latestSession, provider } = record;
    const values = canonicalSleepSummaryValues(record).filter(value => requested.has(value.metricId));

    if (!values.length) return [];
    const calendarDate = point.sleepDate;

    if (calendarDate < result.query.startDate || calendarDate > result.query.endDate) return [];

    return values.flatMap(({ metricId, field, aggregation, variant, label, value }) => {
      if (record.sessions.some(session => session.id
        && represented.has(JSON.stringify([session.id, field])))) return [];
      const period = point.isNap ? 'nap' : 'session';

      const calculated = field === 'vitals.averageHeartRateBpm' ? !!point.averageHeartRateSourceKey
        : field === 'vitals.minimumHeartRateBpm' && !!point.minimumHeartRateSourceKey;

      return [{
        metricId,
        provider,
        accountKey: record.accountKey,
        aggregation,
        semanticVariant: `${calculated ? 'qs_' : ''}${!point.isNap && label ? 'sleep_' : ''}${period}_${variant}`,
        origin: calculated ? HEALTH_VALUE_ORIGINS.QuantifiedSelfDerived : HEALTH_VALUE_ORIGINS.ProviderSummary,
        recordingMethod: calculated ? HEALTH_RECORDING_METHODS.QuantifiedSelfCalculated : HEALTH_RECORDING_METHODS.ProviderCalculated,
        unit: getHealthMetricDefinition(metricId).canonicalUnit,
        normalizationStatus: HEALTH_NORMALIZATION_STATUSES.Canonical,
        nativeOnly: false,
        semanticLabel: `${label ? `${label} · ` : ''}${point.isNap ? 'Nap' : 'Sleep session'} · ${calculated ? 'Calculated by QS from recorded heart rate' : 'Provider summary · Provider calculated'}`,
        valueType: HEALTH_VALUE_TYPES.Number,
        timestampMs: point.endTimeMs,
        calendarDate,
        timezoneOffsetSeconds: resolveSleepTimezoneOffsetSeconds(latestSession),
        value,
        deviceLabel: null,
        qualityCode: HEALTH_QUALITY_STATUSES.Valid,
        observationId: null,
        rowId: `sleep:${point.sourceSessionIds.join('|') || `loaded-${index + 1}`}:${field}`,
        rowKind: 'sleep',
        sampleCount: 1,
        coverageStatus: HEALTH_COVERAGE_STATUSES.Unknown,
        expectedUpdateIntervalMs: point.isNap ? null : SLEEP_HRV_EXPECTED_UPDATE_INTERVAL_MS,
        manualMeasurement: null,
      } satisfies MetricDatum];
    });
  });
}

function manualObservationEdit(
  observation: HealthObservation,
  value: number | string | boolean,
  nativeOnly: boolean,
): ManualHealthObservationEdit | null {
  const entry = observation.entry;

  if (observation.provider !== HEALTH_PROVIDERS.QuantifiedSelf
    || observation.sourceRecordType !== MANUAL_HEALTH_SOURCE_RECORD_TYPE
    || entry.kind !== 'value'
    || entry.aggregation !== MANUAL_HEALTH_AGGREGATION
    || entry.origin !== HEALTH_VALUE_ORIGINS.Recorded
    || entry.recordingMethod !== HEALTH_RECORDING_METHODS.Manual
    || !manualHealthEntryMetric(entry.metricId)
    || nativeOnly
    || typeof value !== 'number'
    || !Number.isFinite(value)) {
    return null;
  }

  const base: ManualHealthObservationEdit = {
    sourceRecordId: observation.sourceRecordId,
    expectedRevisionOrder: observation.sourceRevisionOrder,
    // BP rows all address one record. The editor re-reads the complete paired
    // values under this revision fence before opening, never this single value.
    metricId: manualHealthEntryMetric(entry.metricId)!,
    canonicalValue: value,
    observedAtMs: observation.endTimeMs,
    timezoneOffsetSeconds: observation.timezoneOffsetSeconds || 0,
  };

  if (entry.metricId !== HEALTH_METRIC_IDS.Vo2Max) return base;
  const qualifiers = entry.native.qualifiers;
  const context = qualifiers?.['context'];
  const method = qualifiers?.['method'];

  if (!MANUAL_VO2_CONTEXTS.includes(context as ManualVo2Context)
    || !MANUAL_VO2_METHODS.includes(method as ManualVo2Method)) {
    return null;
  }

  return {
    ...base,
    vo2Context: context as ManualVo2Context,
    vo2Method: method as ManualVo2Method,
  };
}

function sleepHrvReferenceIdentity(documentId: string, field: HealthSleepReferenceField): string {
  return JSON.stringify([documentId, field]);
}

function buildAccountLabels(
  values: readonly { provider: HealthProvider; accountKey: string; timestampMs: number }[],
): Map<string, string> {
  const sources = new Map<string, { provider: HealthProvider; accountKey: string; firstMs: number }>();

  for (const value of values) {
    const key = accountIdentity(value.provider, value.accountKey);
    const current = sources.get(key);

    if (!current || value.timestampMs < current.firstMs) {
      sources.set(key, { provider: value.provider, accountKey: value.accountKey, firstMs: value.timestampMs });
    }
  }

  const labels = new Map<string, string>();

  for (const provider of [...new Set([...sources.values()].map(item => item.provider))]) {
    const providerSources = [...sources.values()]
      .filter(item => item.provider === provider)
      .sort((left, right) => left.firstMs - right.firstMs || compareText(left.accountKey, right.accountKey));

    providerSources.forEach((source, index) => {
      labels.set(
        accountIdentity(source.provider, source.accountKey),
        providerSources.length > 1 ? `${providerLabel(provider)} account ${index + 1}` : providerLabel(provider),
      );
    });
  }

  return labels;
}

function accountIdentity(provider: HealthProvider, accountKey: string): string {
  return JSON.stringify([provider, accountKey]);
}

function mixedVo2SourceIdentity(datum: Pick<MetricDatum, 'provider' | 'accountKey' | 'rowKind'>): string {
  return JSON.stringify([
    datum.provider,
    datum.accountKey,
    datum.rowKind === 'activity' ? 'workout' : 'health',
  ]);
}

/**
 * Workout VO2 and provider Health VO2 use intentionally different source keys.
 * When both exist, describe their provenance instead of implying that the user
 * connected two provider accounts. Genuine multiple accounts remain numbered
 * within their own Health or workout evidence group.
 */
function buildMixedVo2SourceLabels(datums: readonly MetricDatum[]): Map<string, string> {
  const sources = new Map<string, {
    provider: HealthProvider;
    accountKey: string;
    kind: 'health' | 'workout';
    firstMs: number;
  }>();

  for (const datum of datums) {
    if (datum.metricId !== HEALTH_METRIC_IDS.Vo2Max) continue;
    const kind = datum.rowKind === 'activity' ? 'workout' : 'health';
    const key = mixedVo2SourceIdentity(datum);
    const current = sources.get(key);

    if (!current || datum.timestampMs < current.firstMs) {
      sources.set(key, {
        provider: datum.provider,
        accountKey: datum.accountKey,
        kind,
        firstMs: datum.timestampMs,
      });
    }
  }

  const labels = new Map<string, string>();

  for (const provider of [...new Set([...sources.values()].map(source => source.provider))]) {
    const providerSources = [...sources.values()].filter(source => source.provider === provider);
    const kinds = new Set(providerSources.map(source => source.kind));

    if (!kinds.has('health') || !kinds.has('workout')) continue;

    for (const kind of ['health', 'workout'] as const) {
      const matching = providerSources
        .filter(source => source.kind === kind)
        .sort((left, right) => left.firstMs - right.firstMs || compareText(left.accountKey, right.accountKey));

      const baseLabel = `${providerLabel(provider)} ${kind === 'health' ? 'Health summary' : 'workout VO₂'}`;
      matching.forEach((source, index) => {
        labels.set(
          JSON.stringify([source.provider, source.accountKey, source.kind]),
          matching.length > 1 ? `${baseLabel} · account ${index + 1}` : baseLabel,
        );
      });
    }
  }

  return labels;
}

function heartRateAlternateResolutionKey(datum: MetricDatum): string | undefined {
  if (datum.metricId !== HEALTH_METRIC_IDS.HeartRate || datum.nativeOnly
    || datum.normalizationStatus !== HEALTH_NORMALIZATION_STATUSES.Canonical
    || datum.unit !== HEALTH_UNITS.BeatsPerMinute || datum.valueType !== HEALTH_VALUE_TYPES.Number) return undefined;

  const pairs: Record<string, readonly [string, string]> = {
    activity_interval_average: ['qs_daily_interval_mean', 'average'],
    qs_daily_interval_mean: ['activity_interval_average', 'average'],
    daily_15_second: ['qs_daily_sample_mean', 'average'],
    qs_daily_sample_mean: ['daily_15_second', 'representative_sample'],
  };

  const pair = pairs[datum.semanticVariant];

  if (!pair) return undefined;
  const derived = datum.semanticVariant.startsWith('qs_');

  if (datum.aggregation !== (datum.semanticVariant === 'daily_15_second' ? 'representative_sample' : 'average')
    || datum.origin !== (derived ? HEALTH_VALUE_ORIGINS.QuantifiedSelfDerived : HEALTH_VALUE_ORIGINS.Recorded)
    || datum.recordingMethod !== (derived ? HEALTH_RECORDING_METHODS.QuantifiedSelfCalculated : HEALTH_RECORDING_METHODS.Device)) return undefined;

  return opaqueHealthSeriesId(metricDatumSeriesIdentity({ ...datum, semanticVariant: pair[0], aggregation: pair[1],
    origin: derived ? HEALTH_VALUE_ORIGINS.Recorded : HEALTH_VALUE_ORIGINS.QuantifiedSelfDerived,
    recordingMethod: derived ? HEALTH_RECORDING_METHODS.Device : HEALTH_RECORDING_METHODS.QuantifiedSelfCalculated }));
}

function metricDatumSeriesIdentity(datum: MetricDatum): string {
  return JSON.stringify([
    datum.metricId,
    datum.provider,
    datum.accountKey,
    datum.aggregation,
    datum.semanticVariant,
    datum.origin,
    datum.recordingMethod,
    datum.unit,
    datum.normalizationStatus,
    datum.valueType,
  ]);
}

/**
 * Keeps the source-series identity stable across adjacent range loads without
 * exposing the underlying account key to the rendered workspace model.
 */
export function opaqueHealthSeriesId(identity: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;

  for (let index = 0; index < identity.length; index += 1) {
    const code = identity.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ (code + index), 0x85ebca6b);
  }

  return `health-series-${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

function exactSeriesCoverageText(
  items: readonly MetricDatum[],
  startDate: string,
  endDate: string,
): string {
  const dates = new Set(items.map(item => item.calendarDate));

  if (items.every(item => item.rowKind === 'activity')) {
    return `${getNumberFormatter().format(dates.size)} workout ${dates.size === 1 ? 'date' : 'dates'} · recording completeness does not apply`;
  }

  const partialDates = new Set(items
    .filter(item => item.coverageStatus === 'partial')
    .map(item => item.calendarDate));

  const unknownDates = new Set(items
    .filter(item => item.coverageStatus === 'unknown' && !partialDates.has(item.calendarDate))
    .map(item => item.calendarDate));

  const requestedDays = calendarDayCount(startDate, endDate);

  const qualifiers = [
    partialDates.size ? `${partialDates.size} ${partialDates.size === 1 ? 'day' : 'days'} with recording gaps` : null,
    unknownDates.size ? 'Recording completeness not reported' : null,
  ].filter((item): item is string => !!item);

  return `${dates.size} of ${requestedDays} days with readings${qualifiers.length ? ` · ${qualifiers.join(' · ')}` : ''}`;
}

function exactSeriesFreshness(
  items: readonly MetricDatum[],
  nowMs: number,
): { text: string; statusLabel: string } {
  const lastObservedAtMs = Math.max(...items.map(item => item.timestampMs));
  const latestItems = items.filter(item => item.timestampMs === lastObservedAtMs);

  const lastCalendarDate = latestItems
    .map(item => item.calendarDate)
    .sort(compareText)
    .at(-1) || '';

  const staleAfterMs = latestItems.reduce<number | null>(
    (current, item) => item.expectedUpdateIntervalMs ?? current,
    null,
  );

  const status = staleAfterMs === null
    ? 'unknown'
    : Math.max(0, nowMs - lastObservedAtMs) > staleAfterMs ? 'stale' : 'fresh';

  return {
    text: status === 'unknown'
      ? `Last recorded ${formatCalendarDate(lastCalendarDate)}`
      : `Last recorded ${formatCalendarDate(lastCalendarDate)}${status === 'stale' ? ' · Older reading' : ''}`,
    statusLabel: status === 'fresh' ? 'Recent reading' : status === 'stale' ? 'Older reading' : 'Update frequency not reported',
  };
}

function resolveProjectionNowMs(result: HealthRangeResult): number {
  const candidates = result.freshness
    .map(item => item.lastObservedAtMs + item.ageMs)
    .filter(Number.isFinite);

  return candidates.length ? Math.max(...candidates) : Date.now();
}

function calendarDayCount(startDate: string, endDate: string): number {
  const startMs = parseCalendarDate(startDate);
  const endMs = parseCalendarDate(endDate);

  return startMs === null || endMs === null
    ? 1
    : Math.max(1, Math.floor((endMs - startMs) / DAY_MS) + 1);
}

function positiveNumberOrNull(value: unknown): number | null {
  const numeric = Number(value);

  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function resolveChartKind(datum: MetricDatum, pointCount: number): HealthWorkspaceChartKind {
  if (isProviderBodyEnergyDatum(datum)) {
    return 'bar';
  }

  if (datum.valueType === 'category' || typeof datum.value === 'string' || typeof datum.value === 'boolean') {
    return 'step';
  }

  if (/total/i.test(datum.aggregation)) {
    return 'bar';
  }

  return pointCount <= 1 ? 'point' : 'line';
}

function isProviderBodyEnergyDatum(datum: MetricDatum): boolean {
  if (datum.metricId !== HEALTH_METRIC_IDS.BodyEnergy) {
    return false;
  }

  return (datum.provider === HEALTH_PROVIDERS.SuuntoApp && datum.semanticVariant === 'recovery_balance')
    || (datum.provider === HEALTH_PROVIDERS.GarminAPI && datum.semanticVariant === 'garmin_body_battery');
}

function resolveDeviceLabel(device: HealthObservation['device'] | HealthSampleChunk['device']): string | null {
  const displayName = `${device?.displayName || ''}`.trim();

  if (displayName) {
    return displayName;
  }

  const manufacturer = `${device?.manufacturer || ''}`.trim();
  const model = `${device?.model || ''}`.trim();

  return [manufacturer, model].filter(Boolean).join(' ') || null;
}

function coverageStatusLabel(status: HealthCoverageStatus): string {
  switch (status) {
    case 'complete': return 'Complete';
    case 'partial': return 'Recording gaps';
    case 'unknown': return 'Completeness not reported';
  }
}

function humanize(value: string): string {
  const normalized = `${value || ''}`.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

  return normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Unknown';
}

function formatWindowLabel(startMs: number, endMs: number): string {
  const rangeFormatter = getDateTimeFormatter(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const startLabel = rangeFormatter.format(new Date(startMs));
  const endLabel = rangeFormatter.format(new Date(endMs));

  if (startLabel !== endLabel) {
    return `${startLabel} – ${endLabel}`;
  }

  return getDateTimeFormatter(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(startMs));
}

function formatRelativeDayDate(timestampMs: number): string {
  return getDateTimeFormatter(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(timestampMs));
}

function formatCalendarDate(calendarDate: string): string {
  const timestampMs = parseCalendarDate(calendarDate);

  return timestampMs === null
    ? 'Unknown date'
    : getDateTimeFormatter(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(timestampMs));
}

function formatDateTime(timestampMs: number): string {
  return getDateTimeFormatter(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestampMs));
}

function formatDuration(secondsValue: number): string {
  const totalMinutes = Math.max(0, Math.round(Number(secondsValue) / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return hours > 0 ? `${hours}h ${minutes.toString().padStart(2, '0')}m` : `${minutes}m`;
}
