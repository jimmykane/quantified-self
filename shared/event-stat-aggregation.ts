
import {
  ActivityTypes,
  ActivityTypesHelper,
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  DataActivityTypes,
  DataAscent,
  DataDescent,
  TimeIntervals,
} from '@sports-alliance/sports-lib';
import type {
  EventStatAggregationBucket,
  EventStatAggregationEvent,
  EventStatAggregationEventInput,
  EventStatAggregationLogger,
  EventStatAggregationPreferences,
  EventStatAggregationRequest,
  EventStatAggregationResult,
} from './event-stat-aggregation.types';

const THIRTY_ONE_DAYS_MS = 31 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_ACTIVITY_KEY = '??';

const TIME_ZONE_OFFSET_PROBE_DELTAS_MS = [
  -7 * DAY_MS,
  -2 * DAY_MS,
  -36 * 60 * 60 * 1000,
  -12 * 60 * 60 * 1000,
  0,
  12 * 60 * 60 * 1000,
  36 * 60 * 60 * 1000,
  2 * DAY_MS,
  7 * DAY_MS,
] as const;

type ActivityTypeStatLike = {
  getValue?: () => unknown;
  getDisplayValue?: () => unknown;
};

interface EventStatAggregationAccumulator {
  bucketKey: string | number;
  time?: number;
  totalCount: number;
  sum: number;
  min: number | null;
  max: number | null;
  seriesAccumulators: Map<string, {
    sum: number;
    count: number;
    min: number | null;
    max: number | null;
  }>;
}

interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const zonedDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function normalizeIanaTimeZone(timeZone: string): string {
  return `${timeZone || ''}`.trim();
}

function getZonedDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  const existing = zonedDateTimeFormatters.get(timeZone);

  if (existing) {
    return existing;
  }

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  zonedDateTimeFormatters.set(timeZone, formatter);

  return formatter;
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  const normalized = normalizeIanaTimeZone(timeZone);

  if (!normalized) {
    return false;
  }

  try {
    getZonedDateTimeFormatter(normalized).format(new Date(0));

    return true;
  } catch {
    return false;
  }
}

function getZonedDateTimeParts(date: Date, timeZone: string): ZonedDateTimeParts {
  const values = Object.fromEntries(
    getZonedDateTimeFormatter(timeZone)
      .formatToParts(date)
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, Number(part.value)]),
  ) as Partial<ZonedDateTimeParts>;

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function calendarPartsToEpoch(parts: ZonedDateTimeParts): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

function zonedDateTimeToEpoch(parts: ZonedDateTimeParts, timeZone: string): number {
  const targetCalendarTime = calendarPartsToEpoch(parts);
  const offsets = new Set<number>();

  TIME_ZONE_OFFSET_PROBE_DELTAS_MS.forEach((deltaMs) => {
    const probeTime = targetCalendarTime + deltaMs;

    const probeCalendarTime = calendarPartsToEpoch(
      getZonedDateTimeParts(new Date(probeTime), timeZone),
    );

    offsets.add(probeCalendarTime - probeTime);
  });

  const candidates = [...offsets].map((offsetMs) => {
    const epochMs = targetCalendarTime - offsetMs;

    return {
      epochMs,
      calendarTimeMs: calendarPartsToEpoch(
        getZonedDateTimeParts(new Date(epochMs), timeZone),
      ),
    };
  });

  const exactCandidates = candidates
    .filter(candidate => candidate.calendarTimeMs === targetCalendarTime)
    .sort((left, right) => left.epochMs - right.epochMs);

  if (exactCandidates.length) {
    // During a fall-back overlap, use the earlier occurrence.
    return exactCandidates[0].epochMs;
  }

  const compatibleCandidate = candidates
    .filter(candidate => candidate.calendarTimeMs > targetCalendarTime)
    .sort((left, right) => (
      left.calendarTimeMs - right.calendarTimeMs
      || left.epochMs - right.epochMs
    ))[0];

  if (compatibleCandidate) {
    // During a spring-forward gap, use the first representable local time
    // after the requested boundary.
    return compatibleCandidate.epochMs;
  }

  throw new Error(`Could not resolve local date-time in IANA timezone: ${timeZone}`);
}

function getZonedCalendarDate(date: Date, timeZone: string): Date {
  const parts = getZonedDateTimeParts(date, timeZone);

  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour));
}

function zonedCalendarDateToEpoch(calendarDate: Date, timeZone: string): number {
  return zonedDateTimeToEpoch({
    year: calendarDate.getUTCFullYear(),
    month: calendarDate.getUTCMonth() + 1,
    day: calendarDate.getUTCDate(),
    hour: calendarDate.getUTCHours(),
    minute: 0,
    second: 0,
  }, timeZone);
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const numericValue = typeof value === 'number' ? value : Number(value);

  return Number.isFinite(numericValue) ? numericValue : null;
}

function resolveEventStatNumber(event: EventStatAggregationEvent, dataType: string): number | null {
  const stat = event?.getStat?.(dataType) as { getValue?: () => unknown } | null | undefined;

  return toFiniteNumber(stat?.getValue?.());
}

function sortEventsChronologically(events: EventStatAggregationEventInput): EventStatAggregationEvent[] {
  return [...(events || [])].sort((left, right) => {
    const leftTime = left?.startDate instanceof Date ? left.startDate.getTime() : Number.NEGATIVE_INFINITY;
    const rightTime = right?.startDate instanceof Date ? right.startDate.getTime() : Number.NEGATIVE_INFINITY;

    return leftTime - rightTime;
  });
}

function resolveEventActivityTypes(event: EventStatAggregationEvent): ActivityTypes[] {
  return Array.isArray(event?.getActivityTypesAsArray?.())
    ? (event.getActivityTypesAsArray() as ActivityTypes[])
    : [];
}

function shouldExcludeAscent(activityTypes: ActivityTypes[]): boolean {
  return activityTypes.every(type => ActivityTypesHelper.shouldExcludeAscent(type));
}

function shouldExcludeDescent(activityTypes: ActivityTypes[]): boolean {
  return activityTypes.every(type => ActivityTypesHelper.shouldExcludeDescent(type));
}

function shouldExcludeEventForMetric(
  event: EventStatAggregationEvent,
  dataType: string,
  preferences?: EventStatAggregationPreferences,
): boolean {
  const activityTypes = resolveEventActivityTypes(event);

  if (dataType === DataAscent.type) {
    const isAutoExcluded = shouldExcludeAscent(activityTypes);
    const isManuallyExcluded = preferences?.removeAscentForEventTypes?.some(type => activityTypes.includes(type)) === true;

    return isAutoExcluded || isManuallyExcluded;
  }

  if (dataType === DataDescent.type) {
    const isAutoExcluded = shouldExcludeDescent(activityTypes);
    const isManuallyExcluded = preferences?.removeDescentForEventTypes?.some(type => activityTypes.includes(type)) === true;

    return isAutoExcluded || isManuallyExcluded;
  }

  return false;
}

function resolveActivityTypeStat(event: EventStatAggregationEvent): ActivityTypeStatLike | null {
  const stat = event?.getStat?.(DataActivityTypes.type) as ActivityTypeStatLike | null | undefined;

  return stat || null;
}

function resolveActivityKey(event: EventStatAggregationEvent, logger?: EventStatAggregationLogger): string {
  const activityTypeStat = resolveActivityTypeStat(event);
  const activityTypes = resolveEventActivityTypes(event);
  const rawValue = activityTypeStat?.getValue?.();
  const statLength = Array.isArray(rawValue) ? rawValue.length : activityTypes.length;

  if (statLength > 1 || activityTypes.length > 1) {
    return ActivityTypes.Multisport;
  }

  const displayValueRaw = activityTypeStat?.getDisplayValue?.();

  const displayValue = typeof displayValueRaw === 'string'
    ? displayValueRaw.trim()
    : `${displayValueRaw ?? activityTypes[0] ?? ''}`.trim();

  if (!displayValue) {
    logger?.error?.('[event-stat-aggregation] Missing activity type display value', {
      eventID: event?.getID?.() || null,
    });

    return UNKNOWN_ACTIVITY_KEY;
  }

  const resolvedByAlias = ActivityTypesHelper.resolveActivityType(displayValue);

  if (resolvedByAlias) {
    return resolvedByAlias;
  }

  if (Object.values(ActivityTypes).includes(displayValue as ActivityTypes)) {
    return displayValue;
  }

  logger?.error?.('[event-stat-aggregation] Unknown activity type display value', {
    eventID: event?.getID?.() || null,
    displayValue,
  });

  return UNKNOWN_ACTIVITY_KEY;
}

function resolveDayBucketStart(date: Date): Date {
  const normalizedDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  normalizedDate.setHours(0, 0, 0, 0);

  return normalizedDate;
}

function resolveWeeklyBucketStartDate(date: Date): Date {
  const weekStart = resolveDayBucketStart(date);
  const day = weekStart.getDay() || 7;
  weekStart.setDate(weekStart.getDate() - day + 1);

  return weekStart;
}

function resolveWeeklyBucketStart(date: Date): number {
  return resolveWeeklyBucketStartDate(date).getTime();
}

function resolveIsoWeekOneStart(year: number): Date {
  return resolveWeeklyBucketStartDate(new Date(year, 0, 4));
}

function resolveUtcCalendarTime(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function resolveBiWeeklyBucketStart(date: Date): number {
  const weekStart = resolveWeeklyBucketStartDate(date);
  const weekReference = new Date(weekStart.getTime());
  weekReference.setDate(weekReference.getDate() + 3);
  const isoWeekYear = weekReference.getFullYear();
  const isoWeekOneStart = resolveIsoWeekOneStart(isoWeekYear);

  const weeksFromIsoWeekOne = Math.floor(
    (resolveUtcCalendarTime(weekStart) - resolveUtcCalendarTime(isoWeekOneStart)) / WEEK_MS,
  );

  if (weeksFromIsoWeekOne % 2 === 0) {
    return weekStart.getTime();
  }

  const biWeeklyStart = new Date(weekStart.getTime());
  biWeeklyStart.setDate(biWeeklyStart.getDate() - 7);

  return biWeeklyStart.getTime();
}

function resolveQuarterlyBucketStart(date: Date): number {
  return new Date(date.getFullYear(), Math.floor(date.getMonth() / 3) * 3, 1).getTime();
}

function resolveSemesterlyBucketStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth() < 6 ? 0 : 6, 1).getTime();
}

function resolveZonedDateBucketKey(date: Date, timeInterval: TimeIntervals, timeZone: string): number {
  const calendarDate = getZonedCalendarDate(date, timeZone);
  calendarDate.setUTCMinutes(0, 0, 0);

  switch (timeInterval) {
    case TimeIntervals.Yearly:
      calendarDate.setUTCMonth(0, 1);
      calendarDate.setUTCHours(0);
      break;
    case TimeIntervals.Monthly:
      calendarDate.setUTCDate(1);
      calendarDate.setUTCHours(0);
      break;
    case TimeIntervals.Weekly: {
      calendarDate.setUTCHours(0);
      const day = calendarDate.getUTCDay() || 7;
      calendarDate.setUTCDate(calendarDate.getUTCDate() - day + 1);
      break;
    }

    case TimeIntervals.BiWeekly: {
      calendarDate.setUTCHours(0);
      const day = calendarDate.getUTCDay() || 7;
      calendarDate.setUTCDate(calendarDate.getUTCDate() - day + 1);
      const weekReference = new Date(calendarDate.getTime());
      weekReference.setUTCDate(weekReference.getUTCDate() + 3);
      const isoWeekYear = weekReference.getUTCFullYear();
      const isoWeekOneReference = new Date(Date.UTC(isoWeekYear, 0, 4));
      const isoWeekOneDay = isoWeekOneReference.getUTCDay() || 7;
      isoWeekOneReference.setUTCDate(isoWeekOneReference.getUTCDate() - isoWeekOneDay + 1);

      const weeksFromIsoWeekOne = Math.floor(
        (calendarDate.getTime() - isoWeekOneReference.getTime()) / WEEK_MS,
      );

      if (weeksFromIsoWeekOne % 2 !== 0) {
        calendarDate.setUTCDate(calendarDate.getUTCDate() - 7);
      }

      break;
    }

    case TimeIntervals.Quarterly:
      calendarDate.setUTCMonth(Math.floor(calendarDate.getUTCMonth() / 3) * 3, 1);
      calendarDate.setUTCHours(0);
      break;
    case TimeIntervals.Semesterly:
      calendarDate.setUTCMonth(calendarDate.getUTCMonth() < 6 ? 0 : 6, 1);
      calendarDate.setUTCHours(0);
      break;
    case TimeIntervals.Daily:
      calendarDate.setUTCHours(0);
      break;
    case TimeIntervals.Hourly:
      break;
    default:
      return date.getTime();
  }

  return zonedCalendarDateToEpoch(calendarDate, timeZone);
}

function resolveDateBucketKey(date: Date, timeInterval: TimeIntervals, timeZone?: string): number {
  if (timeZone) {
    return resolveZonedDateBucketKey(date, timeInterval, timeZone);
  }

  switch (timeInterval) {
    case TimeIntervals.Yearly:
      return new Date(date.getFullYear(), 0).getTime();
    case TimeIntervals.Monthly:
      return new Date(date.getFullYear(), date.getMonth()).getTime();
    case TimeIntervals.Weekly:
      return resolveWeeklyBucketStart(date);
    case TimeIntervals.BiWeekly:
      return resolveBiWeeklyBucketStart(date);
    case TimeIntervals.Quarterly:
      return resolveQuarterlyBucketStart(date);
    case TimeIntervals.Semesterly:
      return resolveSemesterlyBucketStart(date);
    case TimeIntervals.Daily:
      return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    case TimeIntervals.Hourly:
      return new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        date.getHours(),
        0,
        0,
        0,
      ).getTime();
    default:
      return date.getTime();
  }
}

export function resolveDateAggregationBucketStart(
  date: Date,
  timeInterval: TimeIntervals,
  timeZone?: string,
): number {
  const hasExplicitTimeZone = timeZone !== undefined;

  const normalizedTimeZone = hasExplicitTimeZone
    ? normalizeIanaTimeZone(timeZone)
    : undefined;

  if (
    hasExplicitTimeZone
    && (!normalizedTimeZone || !isValidIanaTimeZone(normalizedTimeZone))
  ) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }

  return resolveDateBucketKey(date, timeInterval, normalizedTimeZone);
}

function resolveAggregateValue(
  accumulator: EventStatAggregationAccumulator,
  valueType: ChartDataValueTypes,
): number | null {
  switch (valueType) {
    case ChartDataValueTypes.Total:
      return accumulator.sum;
    case ChartDataValueTypes.Average:
      if (accumulator.totalCount <= 0) {
        return null;
      }

      return accumulator.sum / accumulator.totalCount;
    case ChartDataValueTypes.Minimum:
      return accumulator.min;
    case ChartDataValueTypes.Maximum:
      return accumulator.max;
    default:
      return null;
  }
}

function resolveSeriesAggregateValue(
  accumulator: {
    sum: number;
    count: number;
    min: number | null;
    max: number | null;
  },
  valueType: ChartDataValueTypes,
): number | null {
  switch (valueType) {
    case ChartDataValueTypes.Total:
      return accumulator.sum;
    case ChartDataValueTypes.Average:
      if (accumulator.count <= 0) {
        return null;
      }

      return accumulator.sum / accumulator.count;
    case ChartDataValueTypes.Minimum:
      return accumulator.min;
    case ChartDataValueTypes.Maximum:
      return accumulator.max;
    default:
      return null;
  }
}

function normalizeAccumulatorMaps(
  accumulator: EventStatAggregationAccumulator,
  valueType: ChartDataValueTypes,
): Pick<EventStatAggregationBucket, 'seriesValues' | 'seriesCounts'> {
  const seriesValues = new Map<string, number>();
  const seriesCounts = new Map<string, number>();
  accumulator.seriesAccumulators.forEach((seriesAccumulator, seriesKey) => {
    const aggregatedValue = resolveSeriesAggregateValue(seriesAccumulator, valueType);

    if (aggregatedValue !== null && Number.isFinite(aggregatedValue)) {
      seriesValues.set(seriesKey, aggregatedValue);
    }

    seriesCounts.set(seriesKey, seriesAccumulator.count);
  });

  return {
    seriesValues: Object.fromEntries(seriesValues.entries()),
    seriesCounts: Object.fromEntries(seriesCounts.entries()),
  };
}

export function filterEventStatsForAggregation(
  events: EventStatAggregationEventInput,
  dataType: string,
  preferences?: EventStatAggregationPreferences,
): EventStatAggregationEvent[] {
  return sortEventsChronologically(events).filter(event => !shouldExcludeEventForMetric(event, dataType, preferences));
}

export function resolveAutoAggregationTimeInterval(
  events: EventStatAggregationEventInput,
  timeZone?: string,
): TimeIntervals {
  const hasExplicitTimeZone = timeZone !== undefined;

  const normalizedTimeZone = hasExplicitTimeZone
    ? normalizeIanaTimeZone(timeZone)
    : undefined;

  if (
    hasExplicitTimeZone
    && (!normalizedTimeZone || !isValidIanaTimeZone(normalizedTimeZone))
  ) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }

  // Only the endpoints are needed; sorting the complete input is unnecessary.
  let startDate: Date | undefined;
  let endDate: Date | undefined;

  for (const event of events || []) {
    const date = event?.startDate;

    if (!(date instanceof Date) || !Number.isFinite(+date)) continue;

    if (!startDate || +date < +startDate) startDate = date;

    if (!endDate || +date > +endDate) endDate = date;
  }

  if (!startDate || !endDate) return TimeIntervals.Daily;

  const startParts = normalizedTimeZone
    ? getZonedDateTimeParts(startDate, normalizedTimeZone)
    : null;

  const endParts = normalizedTimeZone
    ? getZonedDateTimeParts(endDate, normalizedTimeZone)
    : null;

  const startYear = startParts?.year ?? startDate.getFullYear();
  const endYear = endParts?.year ?? endDate.getFullYear();
  const startMonth = startParts?.month ?? startDate.getMonth();
  const endMonth = endParts?.month ?? endDate.getMonth();
  const startDay = startParts?.day ?? startDate.getDate();
  const endDay = endParts?.day ?? endDate.getDate();

  if (endYear !== startYear) {
    return TimeIntervals.Yearly;
  }

  if (endMonth !== startMonth) {
    if (endDate.getTime() <= startDate.getTime() + THIRTY_ONE_DAYS_MS) {
      return TimeIntervals.Daily;
    }

    return TimeIntervals.Monthly;
  }

  if (endDay !== startDay) {
    return TimeIntervals.Daily;
  }

  return TimeIntervals.Hourly;
}

export function resolveAggregationCategoryKey(
  event: EventStatAggregationEvent,
  categoryType: ChartDataCategoryTypes,
  resolvedTimeInterval: TimeIntervals,
  logger?: EventStatAggregationLogger,
  timeZone?: string,
): string | number {
  if (categoryType === ChartDataCategoryTypes.ActivityType) {
    return resolveActivityKey(event, logger);
  }

  if (
    !(event?.startDate instanceof Date)
    || !Number.isFinite(event.startDate.getTime())
  ) {
    logger?.warn?.('[event-stat-aggregation] Event is missing a valid startDate', {
      eventID: event?.getID?.() || null,
    });

    return NaN;
  }

  return resolveDateAggregationBucketStart(event.startDate, resolvedTimeInterval, timeZone);
}

/** One synchronous chart/request build. Discard after that build so mutable inputs never outlive it. */
export class EventStatAggregationContext {
  private readonly sorted = new WeakMap<readonly EventStatAggregationEvent[], EventStatAggregationEvent[]>();
  private readonly categories = new WeakMap<EventStatAggregationEvent, Map<string, string | number>>();
  private readonly activities = new WeakMap<EventStatAggregationEvent, string>();

  sortedEvents(events: EventStatAggregationEventInput): EventStatAggregationEvent[] {
    if (!events) return [];
    let sorted = this.sorted.get(events);

    if (!sorted) {
      sorted = sortEventsChronologically(events);
      this.sorted.set(events, sorted);
    }

    return sorted;
  }

  category(event: EventStatAggregationEvent, request: EventStatAggregationRequest, interval: TimeIntervals,
    logger?: EventStatAggregationLogger, timeZone?: string): string | number {
    let keys = this.categories.get(event);

    if (!keys) this.categories.set(event, keys = new Map());
    const key = JSON.stringify([request.categoryType, interval, timeZone ?? null]);

    if (!keys.has(key)) keys.set(key, resolveAggregationCategoryKey(event, request.categoryType, interval, logger, timeZone));

    return keys.get(key)!;
  }

  activity(event: EventStatAggregationEvent, logger?: EventStatAggregationLogger): string {
    if (!this.activities.has(event)) this.activities.set(event, resolveActivityKey(event, logger));

    return this.activities.get(event)!;
  }
}

export function buildEventStatAggregation(
  events: EventStatAggregationEventInput,
  request: EventStatAggregationRequest,
  logger?: EventStatAggregationLogger,
  context?: EventStatAggregationContext,
): EventStatAggregationResult {
  const requestedTimeZone = request.timeZone;
  const hasExplicitTimeZone = requestedTimeZone !== undefined;

  const timeZone = requestedTimeZone !== undefined
    ? normalizeIanaTimeZone(requestedTimeZone)
    : undefined;

  if (
    hasExplicitTimeZone
    && (!timeZone || !isValidIanaTimeZone(timeZone))
  ) {
    throw new Error(`Invalid IANA timezone: ${requestedTimeZone}`);
  }

  const sortedEvents = context ? context.sortedEvents(events) : sortEventsChronologically(events);
  const filteredEvents = sortedEvents.filter(event => !shouldExcludeEventForMetric(event, request.dataType, request.preferences));

  const resolvedTimeInterval = request.requestedTimeInterval === undefined || request.requestedTimeInterval === TimeIntervals.Auto
    ? resolveAutoAggregationTimeInterval(filteredEvents, timeZone)
    : request.requestedTimeInterval;

  const accumulators = filteredEvents.reduce((bucketMap, event) => {
    const statValue = resolveEventStatNumber(event, request.dataType);

    if (statValue === null) {
      return bucketMap;
    }

    const bucketKey = context ? context.category(event, request, resolvedTimeInterval, logger, timeZone) : resolveAggregationCategoryKey(
      event,
      request.categoryType,
      resolvedTimeInterval,
      logger,
      timeZone,
    );

    if (typeof bucketKey === 'number' && !Number.isFinite(bucketKey)) {
      return bucketMap;
    }

    const seriesKey = context ? context.activity(event, logger) : resolveActivityKey(event, logger);

    const existing = bucketMap.get(bucketKey) || {
      bucketKey,
      time: request.categoryType === ChartDataCategoryTypes.DateType && typeof bucketKey === 'number' ? bucketKey : undefined,
      totalCount: 0,
      sum: 0,
      min: null,
      max: null,
      seriesAccumulators: new Map<string, {
        sum: number;
        count: number;
        min: number | null;
        max: number | null;
      }>(),
    };

    existing.totalCount += 1;
    existing.sum += statValue;
    existing.min = existing.min === null ? statValue : Math.min(existing.min, statValue);
    existing.max = existing.max === null ? statValue : Math.max(existing.max, statValue);

    const seriesAccumulator = existing.seriesAccumulators.get(seriesKey) || {
      sum: 0,
      count: 0,
      min: null,
      max: null,
    };

    seriesAccumulator.sum += statValue;
    seriesAccumulator.count += 1;
    seriesAccumulator.min = seriesAccumulator.min === null ? statValue : Math.min(seriesAccumulator.min, statValue);
    seriesAccumulator.max = seriesAccumulator.max === null ? statValue : Math.max(seriesAccumulator.max, statValue);
    existing.seriesAccumulators.set(seriesKey, seriesAccumulator);
    bucketMap.set(bucketKey, existing);

    return bucketMap;
  }, new Map<string | number, EventStatAggregationAccumulator>());

  const buckets = Array.from(accumulators.values())
    .map((accumulator) => {
      const aggregateValue = resolveAggregateValue(accumulator, request.valueType);

      if (aggregateValue === null || !Number.isFinite(aggregateValue)) {
        return null;
      }

      if (request.valueType === ChartDataValueTypes.Total && aggregateValue === 0) {
        return null;
      }

      return {
        bucketKey: accumulator.bucketKey,
        ...(accumulator.time !== undefined ? { time: accumulator.time } : {}),
        totalCount: accumulator.totalCount,
        aggregateValue,
        ...normalizeAccumulatorMaps(accumulator, request.valueType),
      } satisfies EventStatAggregationBucket;
    })
    .filter((bucket): bucket is EventStatAggregationBucket => bucket !== null)
    .sort((left, right) => {
      if (request.categoryType === ChartDataCategoryTypes.DateType) {
        return Number(left.time ?? 0) - Number(right.time ?? 0);
      }

      return `${left.bucketKey}`.localeCompare(`${right.bucketKey}`);
    });

  return {
    dataType: request.dataType,
    valueType: request.valueType,
    categoryType: request.categoryType,
    resolvedTimeInterval,
    buckets,
  };
}
