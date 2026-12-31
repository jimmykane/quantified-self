import type { EventRead } from '@shared/event-read';
import { TimeIntervals } from '@sports-alliance/sports-lib';
import {
  normalizeDerivedFormDailyLoads,
  normalizeDerivedFormDailyLoadsWithActivityCounts,
  type DerivedFormDailyLoadEntry,
  type DerivedFormDailyLoadEntryWithActivityCount,
  type LegacyDerivedFormDailyLoadEntry,
} from '@shared/derived-metrics';
import {
  buildTrainingLoadPoints,
  TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS,
  TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS,
} from '@shared/training-load';

const UTC_DAY_MS = 24 * 60 * 60 * 1000;

export const DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE = 'Training Stress Score';
export const DASHBOARD_FORM_LEGACY_TRAINING_STRESS_SCORE_TYPE = 'Power Training Stress Score';

export type DashboardFormMode = 'same-day' | 'prior-day';

export interface DashboardFormPoint {
  time: number;
  trainingStressScore: number;
  activityCount: number;
  ctl: number;
  atl: number;
  formSameDay: number;
  formPriorDay: number | null;
}

export type DashboardFormStatusKey =
  | 'high-fatigue'
  | 'building-fitness'
  | 'maintaining-fitness'
  | 'fresh';

export interface DashboardFormStatus {
  key: DashboardFormStatusKey;
  title: string;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const numericValue = typeof value === 'number' ? value : Number(value);

  return Number.isFinite(numericValue) ? numericValue : null;
}

function resolveDayStartLocalTime(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function resolveDayStartUtcTime(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function buildDashboardFormPointsFromDailyLoadMap(
  dailyTrainingStressScores: Map<number, number>,
  dailyActivityCounts: ReadonlyMap<number, number>,
  daySequenceBuilder: (startDay: number, endDay: number) => number[],
): DashboardFormPoint[] {
  if (!dailyTrainingStressScores.size) {
    return [];
  }

  const sortedDays = [...dailyTrainingStressScores.keys()].sort((left, right) => left - right);
  const startDay = sortedDays[0];
  const endDay = sortedDays[sortedDays.length - 1];

  if (!Number.isFinite(startDay) || !Number.isFinite(endDay)) {
    return [];
  }

  const daySequence = daySequenceBuilder(startDay, endDay);

  if (!daySequence.length) {
    return [];
  }

  const points: DashboardFormPoint[] = [];
  let previousCtl = 0;
  let previousAtl = 0;

  daySequence.forEach((dayTime) => {
    const trainingStressScore = dailyTrainingStressScores.get(dayTime) || 0;

    const ctl = previousCtl
      + ((trainingStressScore - previousCtl) / TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS);

    const atl = previousAtl
      + ((trainingStressScore - previousAtl) / TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS);

    points.push({
      time: dayTime,
      trainingStressScore,
      activityCount: dailyActivityCounts.get(dayTime) || 0,
      ctl,
      atl,
      formSameDay: ctl - atl,
      formPriorDay: points.length ? previousCtl - previousAtl : null,
    });

    previousCtl = ctl;
    previousAtl = atl;
  });

  return points;
}

export function resolveDashboardFormTrainingStressScore(event: EventRead): number | null {
  const statTypes = [
    DASHBOARD_FORM_TRAINING_STRESS_SCORE_TYPE,
    DASHBOARD_FORM_LEGACY_TRAINING_STRESS_SCORE_TYPE,
  ];

  for (const statType of statTypes) {
    const stat = event?.getStat?.(statType) as
      { getValue?: () => unknown } | null | undefined;

    const value = toFiniteNumber(stat?.getValue?.());

    if (value !== null && value >= 0) {
      return value;
    }
  }

  return null;
}

export function buildDashboardFormPoints(events: readonly EventRead[] | null | undefined): DashboardFormPoint[] {
  const normalizedEvents = Array.isArray(events) ? [...events] : [];

  if (!normalizedEvents.length) {
    return [];
  }

  const dailyTrainingStressScores = new Map<number, number>();
  const dailyActivityCounts = new Map<number, number>();
  normalizedEvents.forEach((event) => {
    const startDate = event?.startDate;

    if (!(startDate instanceof Date) || !Number.isFinite(startDate.getTime())) {
      return;
    }

    const stressScore = resolveDashboardFormTrainingStressScore(event);

    if (stressScore === null) {
      return;
    }

    const dayStart = resolveDayStartLocalTime(startDate);
    dailyTrainingStressScores.set(
      dayStart,
      (dailyTrainingStressScores.get(dayStart) || 0) + stressScore,
    );
    dailyActivityCounts.set(dayStart, (dailyActivityCounts.get(dayStart) || 0) + 1);
  });

  return buildDashboardFormPointsFromDailyLoadMap(
    dailyTrainingStressScores,
    dailyActivityCounts,
    (startDay, endDay) => {
      const daySequence: number[] = [];

      for (
        let currentDay = new Date(startDay);
        currentDay.getTime() <= endDay;
        currentDay = new Date(currentDay.getFullYear(), currentDay.getMonth(), currentDay.getDate() + 1)
      ) {
        daySequence.push(currentDay.getTime());
      }

      return daySequence;
    },
  );
}

export function buildDashboardFormPointsFromDailyLoads(
  dailyLoads: readonly (
    DerivedFormDailyLoadEntry
    | DerivedFormDailyLoadEntryWithActivityCount
    | LegacyDerivedFormDailyLoadEntry
  )[] | null | undefined,
): DashboardFormPoint[] {
  const normalizedDailyLoads = normalizeDerivedFormDailyLoads(dailyLoads);

  const activityCountByDayMs = new Map(
    normalizeDerivedFormDailyLoadsWithActivityCounts(dailyLoads)
      .map(entry => [entry.dayMs, entry.activityCount] as const),
  );

  if (!normalizedDailyLoads.length) {
    return [];
  }

  return buildTrainingLoadPoints(normalizedDailyLoads).map(point => ({
    time: point.dayMs,
    trainingStressScore: point.load,
    activityCount: activityCountByDayMs.get(point.dayMs) || 0,
    ctl: point.ctl,
    atl: point.atl,
    formSameDay: point.formSameDay,
    formPriorDay: point.formPriorDay,
  }));
}

export function extendDashboardFormPointsWithZeroLoadUntil(
  points: readonly DashboardFormPoint[] | null | undefined,
  endTimeMs: number,
): DashboardFormPoint[] {
  const normalizedPoints = Array.isArray(points) ? [...points] : [];

  if (!normalizedPoints.length || !Number.isFinite(endTimeMs)) {
    return normalizedPoints;
  }

  const lastPoint = normalizedPoints[normalizedPoints.length - 1];

  if (!lastPoint || !Number.isFinite(lastPoint.time)) {
    return normalizedPoints;
  }

  const endDate = new Date(endTimeMs);
  const endDayTimeMs = Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate());

  if (!Number.isFinite(endDayTimeMs) || endDayTimeMs <= lastPoint.time) {
    return normalizedPoints;
  }

  const extendedPoints = [...normalizedPoints];
  let previousCtl = Number(lastPoint.ctl) || 0;
  let previousAtl = Number(lastPoint.atl) || 0;

  for (let dayMs = lastPoint.time + UTC_DAY_MS; dayMs <= endDayTimeMs; dayMs += UTC_DAY_MS) {
    const trainingStressScore = 0;

    const ctl = previousCtl
      + ((trainingStressScore - previousCtl) / TRAINING_LOAD_CTL_TIME_CONSTANT_DAYS);

    const atl = previousAtl
      + ((trainingStressScore - previousAtl) / TRAINING_LOAD_ATL_TIME_CONSTANT_DAYS);

    extendedPoints.push({
      time: dayMs,
      trainingStressScore,
      activityCount: 0,
      ctl,
      atl,
      formSameDay: ctl - atl,
      formPriorDay: previousCtl - previousAtl,
    });

    previousCtl = ctl;
    previousAtl = atl;
  }

  return extendedPoints;
}

export function resolveDashboardFormValue(
  point: DashboardFormPoint | null | undefined,
  mode: DashboardFormMode,
): number | null {
  if (!point) {
    return null;
  }

  const value = mode === 'prior-day' ? point.formPriorDay : point.formSameDay;

  return Number.isFinite(value as number) ? Number(value) : null;
}

export function resolveDashboardFormLatestPoint(
  points: readonly DashboardFormPoint[] | null | undefined,
): DashboardFormPoint | null {
  if (!Array.isArray(points) || !points.length) {
    return null;
  }

  return points[points.length - 1] || null;
}

/**
 * Resolves the shared current-day Form state used by Dashboard and Training.
 *
 * Form snapshots end on the latest day that has recorded TSS. Empty UTC days
 * are still meaningful: CTL and ATL decay at different rates, so their
 * difference (TSB) changes even when no new workout is recorded.
 */
export function resolveDashboardFormCurrentPoint(
  points: readonly DashboardFormPoint[] | null | undefined,
  nowMs = Date.now(),
): DashboardFormPoint | null {
  return resolveDashboardFormLatestPoint(
    extendDashboardFormPointsWithZeroLoadUntil(points, nowMs),
  );
}

function resolveFormBucketTime(time: number, timeInterval: TimeIntervals): number {
  const date = new Date(time);

  if (!Number.isFinite(date.getTime())) {
    return time;
  }

  switch (timeInterval) {
    case TimeIntervals.Yearly:
      return Date.UTC(date.getUTCFullYear(), 0, 1);
    case TimeIntervals.Monthly:
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    case TimeIntervals.Weekly: {
      const dayIndexMondayFirst = (date.getUTCDay() + 6) % 7;

      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() - dayIndexMondayFirst,
      );
    }

    default:
      return resolveDayStartUtcTime(date);
  }
}

export function resolveDashboardFormRenderTimeInterval(
  points: readonly DashboardFormPoint[] | null | undefined,
): TimeIntervals {
  if (!Array.isArray(points) || !points.length) {
    return TimeIntervals.Weekly;
  }

  return TimeIntervals.Weekly;
}

export function buildDashboardFormRenderPoints(
  points: readonly DashboardFormPoint[] | null | undefined,
  timeInterval: TimeIntervals,
): DashboardFormPoint[] {
  const normalizedPoints = Array.isArray(points) ? [...points] : [];

  if (!normalizedPoints.length) {
    return [];
  }

  if (
    timeInterval !== TimeIntervals.Weekly
    && timeInterval !== TimeIntervals.Monthly
    && timeInterval !== TimeIntervals.Yearly
  ) {
    return normalizedPoints;
  }

  const bucketedPoints = new Map<number, {
    trainingStressScore: number;
    lastPoint: DashboardFormPoint;
  }>();

  normalizedPoints.forEach((point) => {
    const bucketTime = resolveFormBucketTime(point.time, timeInterval);
    const existingBucket = bucketedPoints.get(bucketTime);

    if (!existingBucket) {
      bucketedPoints.set(bucketTime, {
        trainingStressScore: point.trainingStressScore,
        lastPoint: point,
      });

      return;
    }

    existingBucket.trainingStressScore += point.trainingStressScore;
    existingBucket.lastPoint = point;
  });

  return [...bucketedPoints.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, bucket]) => ({
      ...bucket.lastPoint,
      // Plot aggregated buckets at their latest included day so ongoing
      // week/month buckets render up to "today" instead of bucket start.
      time: bucket.lastPoint.time,
      trainingStressScore: bucket.trainingStressScore,
    }));
}

export function resolveDashboardFormStatus(formValue: number | null | undefined): DashboardFormStatus {
  const value = toFiniteNumber(formValue);

  if (value !== null && value <= -20) {
    return {
      key: 'high-fatigue',
      title: 'High fatigue',
    };
  }

  if (value !== null && value < -5) {
    return {
      key: 'building-fitness',
      title: 'Building fitness',
    };
  }

  if (value !== null && value <= 5) {
    return {
      key: 'maintaining-fitness',
      title: 'Maintaining fitness',
    };
  }

  return {
    key: 'fresh',
    title: 'Fresh',
  };
}
