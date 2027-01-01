import type { EventRead } from '@shared/event-read';
import type { UserUnitSettingsInterface } from '@sports-alliance/sports-lib';
import {
  ActivityTypeGroups,
  ActivityTypes,
  ActivityTypesHelper,
  DataAscent,
  DataDescent,
  DataDistance,
  DataDuration,
  DaysOfTheWeek,
  type ActivityTypeGroup,
} from '@sports-alliance/sports-lib';
import { getActivityTypeGroupLabel } from '@shared/activity-type-group.metadata';
import { formatUnitAwareDataValue } from '@shared/unit-aware-display';
import { AppActivityTypeGroupColors } from '../services/color/app.activity-type-group.colors';
import { AppEventUtilities } from '../utils/app.event.utilities';
import type { SummaryStatsSettingsLike } from './summary-stats.helper';
import { resolveTrainingEventDisplayLabel } from './training-event-label.helper';
import type { ActivityRange } from '../models/activity-range.interface';
import { getDateTimeFormatter } from './date-time-format.helper';

export type ActivityCalendarView = 'week' | 'month' | '30d' | 'year';

export type ActivityCalendarVolumeMetric = 'duration' | 'distance' | 'ascent' | 'descent';

/** Transient return context; dashboard preferences store only the view. */
export interface ActivityCalendarPeriodContext {
  view: ActivityCalendarView;
  anchor: string;
}

export interface ActivityCalendarRouteState {
  view: ActivityCalendarView;
  anchorDate: Date;
  selectedDate: Date;
}

export type ActivityCalendarQueryWindow = ActivityRange;

export interface ActivityCalendarFamilySummary {
  id: string;
  activityTypeGroup: ActivityTypeGroup;
  label: string;
  color: string;
  durationSeconds: number;
  durationLabel: string;
  eventCount: number;
  hasUnknownDuration: boolean;
  sizePercent: number;
  diameterPx: number;
  compactDiameterPx: number;
}

export interface ActivityCalendarDayViewModel {
  date: Date;
  dateKey: string;
  dayNumber: number;
  monthLabel: string;
  inPrimaryPeriod: boolean;
  isToday: boolean;
  isWeekend: boolean;
  eventCount: number;
  totalDurationSeconds: number;
  durationLabel: string;
  families: ActivityCalendarFamilySummary[];
  visibleFamilies: ActivityCalendarFamilySummary[];
  overflowFamilyCount: number;
  events: EventRead[];
  ariaLabel: string;
}

export interface ActivityCalendarWeekdayViewModel {
  label: string;
  dayOfWeek: number;
  isWeekend: boolean;
  isWeekStart: boolean;
}

export interface ActivityCalendarMonthViewModel {
  id: string;
  label: string;
  weekdays: ActivityCalendarWeekdayViewModel[];
  days: ActivityCalendarDayViewModel[];
}

export interface ActivityCalendarMetricAggregate {
  value: number;
  eligibleEventCount: number;
  recordedEventCount: number;
}

export interface ActivityCalendarPeriodFamilySummary {
  id: string;
  activityTypeGroup: ActivityTypeGroup;
  label: string;
  color: string;
  eventCount: number;
  metrics: Record<ActivityCalendarVolumeMetric, ActivityCalendarMetricAggregate>;
}

export interface ActivityCalendarPeriodSummary {
  totalDurationSeconds: number;
  totalDistanceMeters: number;
  totalAscentMeters: number;
  totalDescentMeters: number;
  families: ActivityCalendarPeriodFamilySummary[];
}

export interface ActivityCalendarSummaryMetric {
  label: 'Distance' | 'Duration' | 'Ascent';
  icon: 'route' | 'schedule' | 'landscape';
  value: string;
}

/** Share the same completed-activity totals and unit formatting across calendar surfaces. */
export function formatActivityCalendarSummaryMetrics(
  summary: ActivityCalendarPeriodSummary | null,
  unitSettings?: UserUnitSettingsInterface | null,
  locale?: string,
): ActivityCalendarSummaryMetric[] {
  if (!summary) return [
    { label: 'Distance', icon: 'route', value: '--' },
    { label: 'Duration', icon: 'schedule', value: '--' },
    { label: 'Ascent', icon: 'landscape', value: '--' },
  ];

  return [
    { label: 'Distance', icon: 'route', value: formatUnitAwareDataValue(
      DataDistance.type, summary.totalDistanceMeters, unitSettings, { stripRepeatedUnit: true, locale }) || '0' },
    { label: 'Duration', icon: 'schedule', value: formatActivityCalendarDuration(summary.totalDurationSeconds) },
    { label: 'Ascent', icon: 'landscape', value: formatUnitAwareDataValue(
      DataAscent.type, summary.totalAscentMeters, unitSettings, { stripRepeatedUnit: true, locale }) || '0' },
  ];
}

export interface ActivityCalendarViewModel {
  view: ActivityCalendarView;
  periodLabel: string;
  months: ActivityCalendarMonthViewModel[];
  summary: ActivityCalendarPeriodSummary;
}

export interface BuildActivityCalendarViewModelOptions {
  view: ActivityCalendarView;
  anchorDate: Date;
  startOfWeek?: DaysOfTheWeek | number | null;
  summariesSettings?: SummaryStatsSettingsLike | null;
  locale?: string;
  now?: Date;
  /** False preserves observed markers without claiming full-day coverage. */
  activitiesComplete?: boolean;
}

interface ActivityCalendarFamilyIdentity {
  id: string;
  activityTypeGroup: ActivityTypeGroup;
  label: string;
  color: string;
}

interface ActivityCalendarFamilyAccumulator extends ActivityCalendarFamilyIdentity {
  durationSeconds: number;
  eventCount: number;
  hasUnknownDuration: boolean;
}

interface ActivityCalendarPeriodFamilyAccumulator extends ActivityCalendarFamilyIdentity {
  eventCount: number;
  metrics: Record<ActivityCalendarVolumeMetric, ActivityCalendarMetricAggregate>;
}

interface ActivityCalendarElevationExclusions {
  ascent: ReadonlySet<ActivityTypes>;
  descent: ReadonlySet<ActivityTypes>;
}

const VALID_CALENDAR_VIEWS = new Set<ActivityCalendarView>(['week', 'month', '30d', 'year']);
const CALENDAR_MONTH_GRID_DAYS = 42;
const MAX_VISIBLE_FAMILIES = 3;
const MAX_MARKER_DURATION_SECONDS = 3 * 60 * 60;
const MIN_MARKER_SIZE_PERCENT = 24;
const MIN_CONCENTRIC_SIZE_DIFFERENCE_PERCENT = 14;

export function normalizeActivityCalendarView(
  value: unknown,
  fallback: ActivityCalendarView = 'month',
): ActivityCalendarView {
  const normalized = `${value || ''}`.toLowerCase() as ActivityCalendarView;

  return VALID_CALENDAR_VIEWS.has(normalized) ? normalized : fallback;
}

/** Month and 30 days share the same complete-week presentation. */
export function isActivityCalendarGridView(view: ActivityCalendarView): boolean {
  return view === 'month' || view === '30d';
}

export function resolveActivityCalendarViewAnchor(view: ActivityCalendarView, selected: Date, now = new Date()): Date {
  if (view !== '30d') return startOfLocalDay(selected);
  const latest = resolveActivityCalendarPrimaryRange('30d', now);

  return startOfLocalDay(selected.getTime() >= latest.startMs && selected.getTime() < latest.endExclusiveMs ? now : selected);
}

export function resolveActivityCalendarRouteState(
  params: { view?: unknown; date?: unknown; anchor?: unknown }, now = new Date(),
  startOfWeek?: DaysOfTheWeek | number | null,
): ActivityCalendarRouteState {
  const selectedDate = parseActivityCalendarDate(params.date, now);
  const view = normalizeActivityCalendarView(params.view);
  let anchorDate = parseActivityCalendarDate(params.anchor, selectedDate);
  const window = resolveActivityCalendarQueryWindow(view, anchorDate, startOfWeek);

  // A mismatched deep link must not extend note reads across unrelated months/years
  // or show an empty activity projection for a day outside the bounded reader.
  if (selectedDate.getTime() < window.startMs || selectedDate.getTime() >= window.endExclusiveMs) {
    anchorDate = resolveActivityCalendarViewAnchor(view, selectedDate, now);
  }

  return { view, selectedDate, anchorDate };
}

export function parseActivityCalendarDate(value: unknown, fallback = new Date()): Date {
  if (typeof value !== 'string') {
    return startOfLocalDay(fallback);
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());

  if (!match) {
    return startOfLocalDay(fallback);
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const parsed = new Date(year, monthIndex, day);

  if (
    parsed.getFullYear() !== year
    || parsed.getMonth() !== monthIndex
    || parsed.getDate() !== day
  ) {
    return startOfLocalDay(fallback);
  }

  return parsed;
}

export function formatActivityCalendarDateParam(date: Date): string {
  const normalized = isValidDate(date) ? date : new Date();

  return [
    normalized.getFullYear(),
    `${normalized.getMonth() + 1}`.padStart(2, '0'),
    `${normalized.getDate()}`.padStart(2, '0'),
  ].join('-');
}

export function resolveActivityCalendarDayRange(date: Date): ActivityRange {
  const day = startOfLocalDay(isValidDate(date) ? date : new Date());

  return {
    startMs: day.getTime(),
    endExclusiveMs: addLocalDays(day, 1).getTime(),
  };
}

export function navigateActivityCalendarDay(date: Date, direction: -1 | 1): Date {
  return addLocalDays(startOfLocalDay(isValidDate(date) ? date : new Date()), direction);
}

export function navigateActivityCalendarDate(
  anchorDate: Date,
  view: ActivityCalendarView,
  direction: -1 | 1,
): Date {
  const anchor = startOfLocalDay(isValidDate(anchorDate) ? anchorDate : new Date());

  if (view === 'week' || view === '30d') {
    return addLocalDays(anchor, direction * (view === '30d' ? 30 : 7));
  }

  const targetMonthIndex = view === 'month'
    ? anchor.getMonth() + direction
    : anchor.getMonth();

  const targetYear = view === 'year'
    ? anchor.getFullYear() + direction
    : anchor.getFullYear() + Math.floor(targetMonthIndex / 12);

  const normalizedMonthIndex = view === 'year'
    ? anchor.getMonth()
    : ((targetMonthIndex % 12) + 12) % 12;

  const lastTargetDay = new Date(targetYear, normalizedMonthIndex + 1, 0).getDate();

  return new Date(targetYear, normalizedMonthIndex, Math.min(anchor.getDate(), lastTargetDay));
}

/** A paged context date can fall just beyond the next boundary week. Keep six local
 * context dates on either side of 30 days so its exact shifted selection remains loaded. */
export function resolveActivityCalendarQueryWindow(
  view: ActivityCalendarView, anchorDate: Date, startOfWeek?: DaysOfTheWeek | number | null,
): ActivityCalendarQueryWindow {
  if (view !== '30d') return resolveActivityCalendarVisibleWindow(view, anchorDate, startOfWeek);
  const primary = resolveActivityCalendarPrimaryRange(view, anchorDate, startOfWeek);

  return { startMs: addLocalDays(new Date(primary.startMs), -6).getTime(),
    endExclusiveMs: addLocalDays(new Date(primary.endExclusiveMs), 6).getTime() };
}

export function resolveActivityCalendarVisibleWindow(
  view: ActivityCalendarView,
  anchorDate: Date,
  startOfWeek?: DaysOfTheWeek | number | null,
): ActivityCalendarQueryWindow {
  const normalizedView = normalizeActivityCalendarView(view);
  const primaryRange = resolveActivityCalendarPrimaryRange(normalizedView, anchorDate, startOfWeek);

  if (!isActivityCalendarGridView(normalizedView)) return primaryRange;
  const gridStart = startOfCalendarWeek(new Date(primaryRange.startMs), startOfWeek);
  const lastWeek = startOfCalendarWeek(addLocalDays(new Date(primaryRange.endExclusiveMs), -1), startOfWeek);

  return { startMs: gridStart.getTime(), endExclusiveMs: addLocalDays(lastWeek, 7).getTime() };
}

export function navigateActivityCalendarPeriod(state: ActivityCalendarRouteState, direction: -1 | 1): ActivityCalendarRouteState {
  const anchorDate = navigateActivityCalendarDate(state.anchorDate, state.view, direction);

  const selectedDate = state.view === 'month'
    ? new Date(anchorDate.getFullYear(), anchorDate.getMonth(), Math.min(state.selectedDate.getDate(),
      new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 0).getDate()))
    : navigateActivityCalendarDate(state.selectedDate, state.view, direction);

  return { view: state.view, anchorDate, selectedDate };
}

export function resolveActivityCalendarPrimaryRange(
  view: ActivityCalendarView,
  anchorDate: Date,
  startOfWeek?: DaysOfTheWeek | number | null,
): ActivityRange {
  const anchor = startOfLocalDay(isValidDate(anchorDate) ? anchorDate : new Date());
  const normalizedView = normalizeActivityCalendarView(view);

  if (normalizedView === 'week') {
    const start = startOfCalendarWeek(anchor, startOfWeek);

    return {
      startMs: start.getTime(),
      endExclusiveMs: addLocalDays(start, 7).getTime(),
    };
  }

  if (normalizedView === '30d') {
    return { startMs: addLocalDays(anchor, -29).getTime(), endExclusiveMs: addLocalDays(anchor, 1).getTime() };
  }

  if (normalizedView === 'year') {
    const start = new Date(anchor.getFullYear(), 0, 1);

    return {
      startMs: start.getTime(),
      endExclusiveMs: new Date(anchor.getFullYear() + 1, 0, 1).getTime(),
    };
  }

  const monthStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1);

  return {
    startMs: monthStart.getTime(),
    endExclusiveMs: new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1).getTime(),
  };
}

export function buildActivityCalendarViewModel(
  events: EventRead[] | null | undefined,
  options: BuildActivityCalendarViewModelOptions,
): ActivityCalendarViewModel {
  const view = normalizeActivityCalendarView(options.view);
  const anchorDate = startOfLocalDay(isValidDate(options.anchorDate) ? options.anchorDate : new Date());
  const locale = options.locale;
  const now = startOfLocalDay(options.now && isValidDate(options.now) ? options.now : new Date());
  const eventsByDay = groupEventsByLocalDay(events || []);
  const weekdays = buildWeekdays(options.startOfWeek, locale);

  if (view === 'year') {
    const year = anchorDate.getFullYear();

    const months = Array.from({ length: 12 }, (_, monthIndex) => buildMonthViewModel(
      new Date(year, monthIndex, 1),
      eventsByDay,
      weekdays,
      options.startOfWeek,
      locale,
      now,
      options.activitiesComplete,
    ));

    return {
      view,
      periodLabel: `${year}`,
      months,
      summary: buildActivityCalendarPeriodSummaryForMonths(months, options.summariesSettings),
    };
  }

  if (view === 'week') {
    const weekStart = startOfCalendarWeek(anchorDate, options.startOfWeek);

    const days = Array.from({ length: 7 }, (_, dayIndex) => buildDayViewModel(
      addLocalDays(weekStart, dayIndex),
      eventsByDay,
      true,
      locale,
      now,
      options.activitiesComplete,
    ));

    const months = [{
      id: `week-${formatActivityCalendarDateParam(weekStart)}`,
      label: formatWeekRange(weekStart, addLocalDays(weekStart, 6), locale),
      weekdays,
      days,
    }];

    return {
      view,
      periodLabel: formatWeekRange(weekStart, addLocalDays(weekStart, 6), locale),
      months,
      summary: buildActivityCalendarPeriodSummaryForMonths(months, options.summariesSettings),
    };
  }

  const primary = resolveActivityCalendarPrimaryRange(view, anchorDate, options.startOfWeek);
  const window = resolveActivityCalendarVisibleWindow(view, anchorDate, options.startOfWeek);

  const periodLabel = view === '30d'
    ? formatWeekRange(new Date(primary.startMs), addLocalDays(new Date(primary.endExclusiveMs), -1), locale)
    : formatMonthLabel(anchorDate, locale);

  const days: ActivityCalendarDayViewModel[] = [];

  for (let date = new Date(window.startMs); date.getTime() < window.endExclusiveMs; date = addLocalDays(date, 1)) {
    days.push(buildDayViewModel(date, eventsByDay,
      date.getTime() >= primary.startMs && date.getTime() < primary.endExclusiveMs, locale, now, options.activitiesComplete));
  }

  const months = [{ id: view === 'month' ? `${anchorDate.getFullYear()}-${`${anchorDate.getMonth() + 1}`.padStart(2, '0')}` : `30d-${formatActivityCalendarDateParam(anchorDate)}`, label: periodLabel, weekdays, days }];

  return { view, periodLabel, months, summary: buildActivityCalendarPeriodSummaryForMonths(months, options.summariesSettings) };
}

/** Project one exact selected date from the bounded period read, including paged context dates. */
export function buildActivityCalendarSelectedDay(events: EventRead[], date: Date, locale?: string, now = new Date(), activitiesComplete = true): ActivityCalendarDayViewModel {
  return buildDayViewModel(startOfLocalDay(date), groupEventsByLocalDay(events), false, locale, startOfLocalDay(now), activitiesComplete);
}

export function formatActivityCalendarDuration(durationSeconds: number, unknown = false): string {
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || (durationSeconds === 0 && unknown)) {
    return 'Duration unavailable';
  }

  if (durationSeconds < 60) {
    return durationSeconds === 0 ? '0m' : '<1m';
  }

  const totalMinutes = Math.round(durationSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (!hours) {
    return `${minutes}m`;
  }

  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function resolveActivityCalendarEventDurationSeconds(event: EventRead): number | null {
  return resolveActivityCalendarEventStatValue(event, DataDuration.type);
}

function resolveActivityCalendarEventStatValue(event: EventRead, dataType: string): number | null {
  const stat = event?.getStat?.(dataType);

  const rawValue = stat
    ? (stat as { getValue?: () => unknown }).getValue?.()
    : null;

  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return null;
  }

  const numericValue = Number(rawValue);

  return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : null;
}

export function resolveActivityCalendarEventLabel(event: EventRead): string {
  const candidateLabels = [
    event?.name,
    event?.description,
  ];

  for (const candidate of candidateLabels) {
    const label = resolveTrainingEventDisplayLabel(candidate);

    if (label) {
      return label;
    }
  }

  return `${event?.getActivityTypesAsString?.() || ''}`.trim() || 'Activity';
}

function buildMonthViewModel(
  monthStart: Date,
  eventsByDay: Map<string, EventRead[]>,
  weekdays: ActivityCalendarWeekdayViewModel[],
  startOfWeek: DaysOfTheWeek | number | null | undefined,
  locale: string | undefined,
  now: Date,
  activitiesComplete = true,
): ActivityCalendarMonthViewModel {
  const gridStart = startOfCalendarWeek(monthStart, startOfWeek);

  return {
    id: `${monthStart.getFullYear()}-${`${monthStart.getMonth() + 1}`.padStart(2, '0')}`,
    label: formatMonthLabel(monthStart, locale),
    weekdays,
    days: Array.from({ length: CALENDAR_MONTH_GRID_DAYS }, (_, dayIndex) => {
      const date = addLocalDays(gridStart, dayIndex);

      return buildDayViewModel(
        date,
        eventsByDay,
        date.getMonth() === monthStart.getMonth() && date.getFullYear() === monthStart.getFullYear(),
        locale,
        now,
        activitiesComplete,
      );
    }),
  };
}

function buildDayViewModel(
  date: Date,
  eventsByDay: Map<string, EventRead[]>,
  inPrimaryPeriod: boolean,
  locale: string | undefined,
  now: Date,
  activitiesComplete = true,
): ActivityCalendarDayViewModel {
  const dateKey = formatActivityCalendarDateParam(date);

  const events = [...(eventsByDay.get(dateKey) || [])].sort((left, right) => (
    (resolveEventStartDate(left)?.getTime() || 0) - (resolveEventStartDate(right)?.getTime() || 0)
  ));

  const familyAccumulators = new Map<string, ActivityCalendarFamilyAccumulator>();
  events.forEach((event) => {
    const family = resolveEventFamilyIdentity(event);
    const durationSeconds = resolveActivityCalendarEventDurationSeconds(event);

    const accumulator = familyAccumulators.get(family.id) || {
      ...family,
      durationSeconds: 0,
      eventCount: 0,
      hasUnknownDuration: false,
    };

    accumulator.durationSeconds += durationSeconds || 0;
    accumulator.eventCount += 1;
    accumulator.hasUnknownDuration = accumulator.hasUnknownDuration || durationSeconds === null;
    familyAccumulators.set(family.id, accumulator);
  });

  const sortedAccumulators = [...familyAccumulators.values()].sort((left, right) => (
    right.durationSeconds - left.durationSeconds
    || right.eventCount - left.eventCount
    || left.label.localeCompare(right.label)
  ));

  let maximumConcentricSizePercent = 100;

  const families = sortedAccumulators.map<ActivityCalendarFamilySummary>((family) => {
    const sizePercent = calculateMarkerSizePercent(family.durationSeconds);

    const concentricSizePercent = Math.max(
      MIN_MARKER_SIZE_PERCENT,
      Math.min(sizePercent, maximumConcentricSizePercent),
    );

    maximumConcentricSizePercent = Math.max(
      MIN_MARKER_SIZE_PERCENT,
      concentricSizePercent - MIN_CONCENTRIC_SIZE_DIFFERENCE_PERCENT,
    );

    return {
      ...family,
      durationLabel: formatActivityCalendarDuration(family.durationSeconds, family.hasUnknownDuration),
      sizePercent,
      diameterPx: Math.round(8 + ((30 - 8) * sizePercent / 100)),
      compactDiameterPx: Math.round(4 + ((18 - 4) * concentricSizePercent / 100)),
    };
  });

  const totalDurationSeconds = families.reduce((total, family) => total + family.durationSeconds, 0);
  const hasUnknownDuration = families.some(family => family.hasUnknownDuration);
  const durationLabel = formatActivityCalendarDuration(totalDurationSeconds, hasUnknownDuration && totalDurationSeconds === 0);

  const dateLabel = getDateTimeFormatter(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);

  const familySummary = families
    .map(family => `${family.label} ${family.durationLabel}`)
    .join(', ');

  const activitySummary = !activitiesComplete
    ? `Activity coverage unknown${events.length ? `. ${events.length} observed ${events.length === 1 ? 'activity' : 'activities'}, observed duration ${durationLabel}` : ''}`
    : events.length
    ? `${events.length} ${events.length === 1 ? 'activity' : 'activities'}, ${durationLabel}`
    : 'No activities';

  return {
    date,
    dateKey,
    dayNumber: date.getDate(),
    monthLabel: getDateTimeFormatter(locale, { month: 'short' }).format(date),
    inPrimaryPeriod,
    isToday: date.getTime() === now.getTime(),
    isWeekend: isWeekendDay(date.getDay()),
    eventCount: events.length,
    totalDurationSeconds,
    durationLabel,
    families,
    visibleFamilies: families.slice(0, MAX_VISIBLE_FAMILIES),
    overflowFamilyCount: Math.max(0, families.length - MAX_VISIBLE_FAMILIES),
    events,
    ariaLabel: `${dateLabel}. ${activitySummary}${familySummary ? `. ${familySummary}` : ''}`,
  };
}

function buildActivityCalendarPeriodSummaryForMonths(
  months: ActivityCalendarMonthViewModel[],
  summariesSettings?: SummaryStatsSettingsLike | null,
): ActivityCalendarPeriodSummary {
  return buildActivityCalendarPeriodSummary(
    months.flatMap(month => month.days.flatMap(day => day.inPrimaryPeriod ? day.events : [])),
    summariesSettings,
  );
}

export function buildActivityCalendarPeriodSummary(
  events: readonly EventRead[],
  summariesSettings?: SummaryStatsSettingsLike | null,
): ActivityCalendarPeriodSummary {
  const periodMetrics = createActivityCalendarMetricAggregates();
  const familyAccumulators = new Map<string, ActivityCalendarPeriodFamilyAccumulator>();
  const elevationExclusions = resolveActivityCalendarElevationExclusions(summariesSettings);

  events.forEach((event) => {
    const family = resolveEventFamilyIdentity(event);

    const accumulator = familyAccumulators.get(family.id) || {
      ...family,
      eventCount: 0,
      metrics: createActivityCalendarMetricAggregates(),
    };

    const metricValues: Record<ActivityCalendarVolumeMetric, number | null> = {
      duration: resolveActivityCalendarEventDurationSeconds(event),
      distance: resolveActivityCalendarEventStatValue(event, DataDistance.type),
      ascent: resolveActivityCalendarEventStatValue(event, DataAscent.type),
      descent: resolveActivityCalendarEventStatValue(event, DataDescent.type),
    };

    const elevationEligibility = resolveActivityCalendarElevationEligibility(event, elevationExclusions);

    const metricEligibility: Record<ActivityCalendarVolumeMetric, boolean> = {
      duration: true,
      distance: true,
      ascent: elevationEligibility.ascent,
      descent: elevationEligibility.descent,
    };

    accumulator.eventCount += 1;
    (Object.keys(metricValues) as ActivityCalendarVolumeMetric[]).forEach((metric) => {
      addActivityCalendarMetricValue(accumulator.metrics[metric], metricValues[metric], metricEligibility[metric]);
      addActivityCalendarMetricValue(periodMetrics[metric], metricValues[metric], metricEligibility[metric]);
    });
    familyAccumulators.set(family.id, accumulator);
  });

  const families = [...familyAccumulators.values()].sort((left, right) => (
    right.metrics.duration.value - left.metrics.duration.value
    || right.eventCount - left.eventCount
    || left.label.localeCompare(right.label)
  ));

  return {
    totalDurationSeconds: periodMetrics.duration.value,
    totalDistanceMeters: periodMetrics.distance.value,
    totalAscentMeters: periodMetrics.ascent.value,
    totalDescentMeters: periodMetrics.descent.value,
    families,
  };
}

function createActivityCalendarMetricAggregates(): Record<
  ActivityCalendarVolumeMetric,
  ActivityCalendarMetricAggregate
> {
  return {
    duration: createActivityCalendarMetricAggregate(),
    distance: createActivityCalendarMetricAggregate(),
    ascent: createActivityCalendarMetricAggregate(),
    descent: createActivityCalendarMetricAggregate(),
  };
}

function createActivityCalendarMetricAggregate(): ActivityCalendarMetricAggregate {
  return {
    value: 0,
    eligibleEventCount: 0,
    recordedEventCount: 0,
  };
}

function addActivityCalendarMetricValue(
  aggregate: ActivityCalendarMetricAggregate,
  value: number | null,
  eligible: boolean,
): void {
  if (!eligible) {
    return;
  }

  aggregate.eligibleEventCount += 1;

  if (value === null) {
    return;
  }

  aggregate.recordedEventCount += 1;
  aggregate.value += value;
}

function resolveActivityCalendarElevationEligibility(
  event: EventRead,
  exclusions: ActivityCalendarElevationExclusions,
): Pick<Record<ActivityCalendarVolumeMetric, boolean>, 'ascent' | 'descent'> {
  const activityTypes = resolveEventActivityTypes(event);

  if (!activityTypes.length) {
    return { ascent: true, descent: true };
  }

  return {
    ascent: !AppEventUtilities.shouldExcludeAscent(activityTypes)
      && !activityTypes.some(activityType => exclusions.ascent.has(activityType)),
    descent: !AppEventUtilities.shouldExcludeDescent(activityTypes)
      && !activityTypes.some(activityType => exclusions.descent.has(activityType)),
  };
}

function resolveActivityCalendarElevationExclusions(
  summariesSettings?: SummaryStatsSettingsLike | null,
): ActivityCalendarElevationExclusions {
  return {
    ascent: resolveConfiguredActivityTypes(summariesSettings?.removeAscentForEventTypes),
    descent: resolveConfiguredActivityTypes(summariesSettings?.removeDescentForEventTypes),
  };
}

function resolveConfiguredActivityTypes(values: string[] | null | undefined): ReadonlySet<ActivityTypes> {
  return new Set((values || [])
    .map(value => ActivityTypesHelper.resolveActivityType(value))
    .filter((activityType): activityType is ActivityTypes => !!activityType));
}

function groupEventsByLocalDay(events: EventRead[]): Map<string, EventRead[]> {
  const eventsByDay = new Map<string, EventRead[]>();
  events.forEach((event) => {
    const startDate = resolveEventStartDate(event);

    if (!startDate) {
      return;
    }

    const key = formatActivityCalendarDateParam(startDate);
    eventsByDay.set(key, [...(eventsByDay.get(key) || []), event]);
  });

  return eventsByDay;
}

export function resolveEventStartDate(event: EventRead): Date | null {
  const rawStartDate = (event as { startDate?: unknown } | null)?.startDate;

  if (rawStartDate instanceof Date && isValidDate(rawStartDate)) {
    return rawStartDate;
  }

  if (typeof rawStartDate === 'number' || typeof rawStartDate === 'string') {
    const parsed = new Date(rawStartDate);

    return isValidDate(parsed) ? parsed : null;
  }

  if (rawStartDate && typeof (rawStartDate as { toDate?: () => unknown }).toDate === 'function') {
    const parsed = (rawStartDate as { toDate: () => unknown }).toDate();

    return parsed instanceof Date && isValidDate(parsed) ? parsed : null;
  }

  return null;
}

export function resolveEventFamilyIdentity(event: EventRead): ActivityCalendarFamilyIdentity {
  const groups = new Set<ActivityTypeGroup>();
  const activityTypes = resolveEventActivityTypes(event);
  activityTypes.forEach((activityType) => {
    const group = resolveActivityTypeGroup(activityType);

    if (group) {
      groups.add(group);
    }
  });

  if (groups.size > 1) {
    return {
      id: 'multisport',
      activityTypeGroup: ActivityTypeGroups.UnspecifiedGroup,
      label: 'Multisport',
      color: AppActivityTypeGroupColors[ActivityTypeGroups.UnspecifiedGroup],
    };
  }

  const group = [...groups][0] || ActivityTypeGroups.UnspecifiedGroup;

  return {
    id: `${group}`,
    activityTypeGroup: group,
    label: getActivityTypeGroupLabel(group),
    color: AppActivityTypeGroupColors[group],
  };
}

function resolveEventActivityTypes(event: EventRead): ActivityTypes[] {
  const activityTypes = event?.getActivityTypesAsArray?.();

  if (!Array.isArray(activityTypes)) {
    return [];
  }

  return activityTypes
    .map(activityType => ActivityTypesHelper.resolveActivityType(activityType))
    .filter((activityType): activityType is ActivityTypes => !!activityType);
}

function resolveActivityTypeGroup(activityType: unknown): ActivityTypeGroup | null {
  if (activityType === ActivityTypes.Trekking) {
    return ActivityTypeGroups.OutdoorAdventuresGroup;
  }

  try {
    return ActivityTypesHelper.getActivityGroupForActivityType(activityType as ActivityTypes)
      || ActivityTypeGroups.UnspecifiedGroup;
  } catch {
    return ActivityTypeGroups.UnspecifiedGroup;
  }
}

function calculateMarkerSizePercent(durationSeconds: number): number {
  if (durationSeconds <= 0) {
    return MIN_MARKER_SIZE_PERCENT;
  }

  const ratio = Math.sqrt(Math.min(durationSeconds, MAX_MARKER_DURATION_SECONDS) / MAX_MARKER_DURATION_SECONDS);

  return MIN_MARKER_SIZE_PERCENT + ((100 - MIN_MARKER_SIZE_PERCENT) * ratio);
}

function buildWeekdays(
  startOfWeek: DaysOfTheWeek | number | null | undefined,
  locale: string | undefined,
): ActivityCalendarWeekdayViewModel[] {
  const normalizedStart = normalizeStartOfWeek(startOfWeek);
  const referenceSunday = new Date(2024, 0, 7);
  const formatter = getDateTimeFormatter(locale, { weekday: 'short' });

  return Array.from({ length: 7 }, (_, index) => {
    const dayOfWeek = (normalizedStart + index) % 7;

    return {
      label: formatter.format(addLocalDays(referenceSunday, dayOfWeek)),
      dayOfWeek,
      isWeekend: isWeekendDay(dayOfWeek),
      isWeekStart: index === 0,
    };
  });
}

function isWeekendDay(dayOfWeek: number): boolean {
  return dayOfWeek === 0 || dayOfWeek === 6;
}

function formatMonthLabel(date: Date, locale?: string): string {
  return getDateTimeFormatter(locale, { month: 'long', year: 'numeric' }).format(date);
}

function formatWeekRange(start: Date, end: Date, locale?: string): string {
  const sameMonth = start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();

  const startLabel = getDateTimeFormatter(locale, sameMonth
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: start.getFullYear() !== end.getFullYear() ? 'numeric' : undefined }
  ).format(start);

  const endLabel = getDateTimeFormatter(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(end);

  return `${startLabel} - ${endLabel}`;
}

function startOfCalendarWeek(
  date: Date,
  startOfWeek: DaysOfTheWeek | number | null | undefined,
): Date {
  const normalizedDate = startOfLocalDay(date);
  const normalizedStart = normalizeStartOfWeek(startOfWeek);
  const dayOffset = (normalizedDate.getDay() - normalizedStart + 7) % 7;

  return addLocalDays(normalizedDate, -dayOffset);
}

function normalizeStartOfWeek(value: DaysOfTheWeek | number | null | undefined): number {
  const numericValue = Number(value);

  return Number.isInteger(numericValue) && numericValue >= 0 && numericValue <= 6
    ? numericValue
    : Number(DaysOfTheWeek.Monday);
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function isValidDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}
