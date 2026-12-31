import {
  ActivityInterface,
  ActivityTypes,
  DataDistance,
  DataStrydDistance,
  EventInterface,
  UserUnitSettingsInterface,
  XAxisTypes,
} from '@sports-alliance/sports-lib';
import { getAppLocale } from '../shared/adapters/app-locale';
import { formatUnitAwareDataValue } from '@shared/unit-aware-display';
import { normalizeEventRange } from './event-chart-range.helper';
import type { EventChartRange } from './event-chart-range.helper';
import { getDateTimeFormatter } from './date-time-format.helper';

export { normalizeEventRange } from './event-chart-range.helper';

export type { EventChartRange } from './event-chart-range.helper';

export interface EventXAxisFormatOptions {
  includeDateForTime?: boolean;
  locale?: string;
  unitSettings?: UserUnitSettingsInterface | null;
}

export interface EventXAxisScaleOptions {
  splitNumber: number;
  interval?: number;
  minInterval?: number;
  maxInterval?: number;
}

const EVENT_X_AXIS_TARGET_TICK_COUNT = 6;
const EVENT_X_AXIS_MOBILE_TARGET_TICK_COUNT = 4;

const CANONICAL_DURATION_INTERVALS_SECONDS = [
  1,
  2,
  5,
  10,
  15,
  30,
  60,
  120,
  300,
  600,
  900,
  1800,
  3600,
  7200,
  10800,
  21600,
  43200,
  86400,
  172800,
  604800,
];

export function resolveEventChartXAxisType(
  event: EventInterface | null | undefined,
  configuredType: XAxisTypes,
  selectedActivities: ActivityInterface[] | null | undefined = []
): XAxisTypes {
  if (event?.isMultiSport && event.isMultiSport()) {
    return XAxisTypes.Time;
  }

  if (configuredType === XAxisTypes.Distance && !canSelectEventChartDistanceXAxis(selectedActivities)) {
    return XAxisTypes.Duration;
  }

  return configuredType;
}

export function canSelectEventChartDistanceXAxis(activities: ActivityInterface[] | null | undefined): boolean {
  const selectedActivities = Array.isArray(activities) ? activities : [];

  return !selectedActivities.some((activity) => activity?.type === ActivityTypes.Swimming
    || !activityHasFiniteDistanceData(activity));
}

/** Match a distance cursor to a recorded pair without coercing or filling missing readings. */
export function resolveEventDistanceCursorSeconds(
  distanceValues: unknown,
  timeValues: unknown,
  targetDistance: number,
): number | null {
  if (!Number.isFinite(targetDistance) || !Array.isArray(distanceValues) || !Array.isArray(timeValues)) {
    return null;
  }

  let closestSeconds: number | null = null;
  let smallestDelta = Number.POSITIVE_INFINITY;
  const length = Math.min(distanceValues.length, timeValues.length);

  for (let index = 0; index < length; index += 1) {
    const distance = distanceValues[index];
    const seconds = timeValues[index];

    if (typeof distance !== 'number' || !Number.isFinite(distance)
      || typeof seconds !== 'number' || !Number.isFinite(seconds)) {
      continue;
    }

    const delta = Math.abs(targetDistance - distance);

    if (delta < smallestDelta) {
      smallestDelta = delta;
      closestSeconds = seconds;
    }
  }

  return closestSeconds;
}

export function formatEventXAxisValue(value: number, axisType: XAxisTypes, options?: EventXAxisFormatOptions): string {
  if (!Number.isFinite(value)) {
    return '';
  }

  const locale = options?.locale || getAppLocale();

  switch (axisType) {
    case XAxisTypes.Time: {
      const date = new Date(value);

      if (!Number.isFinite(date.getTime())) {
        return '';
      }

      const includeDate = options?.includeDateForTime !== false;

      if (includeDate) {
        return getDateTimeFormatter(locale, {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          day: '2-digit',
          month: 'short'
        }).format(date);
      }

      return getDateTimeFormatter(locale, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(date);
    }

    case XAxisTypes.Duration:
      return formatDurationSeconds(value);
    case XAxisTypes.Distance:
      return formatDistance(value, options?.unitSettings);
    default:
      return `${value}`;
  }
}

export function buildEventCanonicalXAxisScaleOptions(
  axisType: XAxisTypes,
  range: EventChartRange | null | undefined,
  isMobile = false
): EventXAxisScaleOptions | null {
  const normalizedRange = normalizeEventRange(range);

  if (!normalizedRange) {
    return null;
  }

  const span = normalizedRange.end - normalizedRange.start;

  if (!Number.isFinite(span) || span <= 0) {
    return null;
  }

  if (isMobile) {
    if (axisType !== XAxisTypes.Time && axisType !== XAxisTypes.Duration && axisType !== XAxisTypes.Distance) {
      return null;
    }

    return {
      splitNumber: EVENT_X_AXIS_MOBILE_TARGET_TICK_COUNT,
    };
  }

  const interval = getCanonicalEventXAxisInterval(axisType, normalizedRange);

  if (!Number.isFinite(interval)) {
    return null;
  }

  return {
    interval: interval as number,
    minInterval: interval as number,
    maxInterval: interval as number,
    splitNumber: EVENT_X_AXIS_TARGET_TICK_COUNT,
  };
}

export function getCanonicalEventXAxisInterval(
  axisType: XAxisTypes,
  range: EventChartRange | null | undefined
): number | null {
  const normalized = normalizeEventRange(range);

  if (!normalized) {
    return null;
  }

  const span = normalized.end - normalized.start;

  if (!Number.isFinite(span) || span <= 0) {
    return null;
  }

  switch (axisType) {
    case XAxisTypes.Duration:
      return pickCanonicalInterval(span, CANONICAL_DURATION_INTERVALS_SECONDS);
    case XAxisTypes.Time:
      return pickCanonicalInterval(
        span,
        CANONICAL_DURATION_INTERVALS_SECONDS.map((seconds) => seconds * 1000)
      );
    default:
      return null;
  }
}

export function clampEventRange(range: EventChartRange | null | undefined, domainStart: number, domainEnd: number): EventChartRange | null {
  const normalized = normalizeEventRange(range);

  if (!normalized) {
    return null;
  }

  if (!Number.isFinite(domainStart) || !Number.isFinite(domainEnd) || domainEnd <= domainStart) {
    return normalized;
  }

  const start = Math.max(domainStart, Math.min(domainEnd, normalized.start));
  const end = Math.max(domainStart, Math.min(domainEnd, normalized.end));

  if (end <= start) {
    return {
      start: domainStart,
      end: domainEnd
    };
  }

  return {
    start,
    end
  };
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) {
    return '';
  }

  const totalSeconds = Math.max(0, Math.round(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(secs)}`;
  }

  return `${pad2(minutes)}:${pad2(secs)}`;
}

export function formatDistance(
  distanceMeters: number,
  unitSettings?: UserUnitSettingsInterface | null
): string {
  try {
    const display = formatUnitAwareDataValue(DataDistance.type, distanceMeters, unitSettings, {
      stripRepeatedUnit: true,
    });

    return display ? compactUnitSpacing(display) : `${distanceMeters.toFixed(0)}m`;
  } catch {
    return `${distanceMeters.toFixed(0)}m`;
  }
}

function compactUnitSpacing(display: string): string {
  return display.trim().replace(/\s+(?=\S+$)/, '');
}

function pad2(value: number): string {
  return `${value}`.padStart(2, '0');
}

function pickCanonicalInterval(span: number, candidates: number[]): number | null {
  if (!Number.isFinite(span) || span <= 0 || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }

  let bestCandidate: number | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];

    if (!Number.isFinite(candidate) || candidate <= 0) {
      continue;
    }

    const tickCount = span / candidate;
    const score = Math.abs(tickCount - EVENT_X_AXIS_TARGET_TICK_COUNT);

    if (score < bestScore || (score === bestScore && (bestCandidate === null || candidate < bestCandidate))) {
      bestCandidate = candidate;
      bestScore = score;
    }
  }

  return bestCandidate;
}

function activityHasFiniteDistanceData(activity: ActivityInterface | null | undefined): boolean {
  if (!activity) {
    return false;
  }

  const distanceStream = getActivityStream(activity, DataDistance.type);
  const strydDistanceStream = getActivityStream(activity, DataStrydDistance.type);

  return streamHasFiniteData(distanceStream?.getData?.()) || streamHasFiniteData(strydDistanceStream?.getData?.());
}

function getActivityStream(activity: ActivityInterface, streamType: string): { getData?: () => unknown } | null {
  if (!activity || !streamType) {
    return null;
  }

  if (typeof activity.getStream === 'function') {
    try {
      const stream = activity.getStream(streamType);

      if (stream) {
        return stream as { getData?: () => unknown };
      }
    } catch {
      // Providers may throw for unavailable streams.
    }
  }

  const streams = activity.getAllStreams?.() || [];
  const matchingStream = streams.find((stream) => stream?.type === streamType);

  return matchingStream
    ? matchingStream as { getData?: () => unknown }
    : null;
}

function streamHasFiniteData(rawData: unknown): boolean {
  if (!Array.isArray(rawData) || rawData.length === 0) {
    return false;
  }

  for (let index = 0; index < rawData.length; index += 1) {
    const numericValue = normalizeNumber(rawData[index] as unknown);

    if (Number.isFinite(numericValue)) {
      return true;
    }
  }

  return false;
}

function normalizeNumber(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed.length) {
      return Number.NaN;
    }

    return Number(trimmed);
  }

  return Number.NaN;
}
