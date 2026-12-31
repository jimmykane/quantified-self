import {
  DataAirPower,
  DataCadence,
  DataDepth,
  DataDepthFeet,
  DataNextStopDepth,
  DataNextStopDepthFeet,
  DataHeartRate,
  DataPotentialStamina,
  DataPower,
  DataPowerLeft,
  DataPowerRight,
  DataStamina,
  DataStrokeRate,
} from '@sports-alliance/sports-lib';
import {
  EventChartPanelModel,
  EventChartPanelSeries,
  findFirstEventChartSeriesPointAfter,
  findFirstEventChartSeriesPointAtOrAfter,
  getEventChartSeriesPointCount,
  canConnectEventChartPoints,
  getEventChartLineGapPolicy,
  getEventChartSeriesX,
  getEventChartSeriesY,
} from './event-echarts-data.helper';
import { isEventPaceStreamType } from './event-echarts-style.helper';
import { EventChartRange, normalizeEventRange } from './event-chart-range.helper';

const DEFAULT_NON_POWER_EXTRA_MAX = 0.1;
const EVENT_POWER_EXTRA_MAX = 0;
const EVENT_PACE_EXTRA_MAX = 0;
const DEFAULT_NON_PACE_TARGET_TICK_COUNT = 6;
const NICE_INTERVAL_FACTORS = [1, 1.5, 2, 2.5, 3, 5, 7.5, 10];
const AXIS_INTERVAL_DIVISIBILITY_EPSILON = 1e-9;
const STAMINA_AXIS_MIN = 0;
const STAMINA_AXIS_MAX = 100;

const POWER_STREAM_TYPES = new Set<string>([
  DataPower.type,
  DataAirPower.type,
  DataPowerRight.type,
  DataPowerLeft.type,
]);

const CADENCE_STREAM_TYPES = new Set<string>([
  DataCadence.type,
  DataStrokeRate.type,
]);

const HEART_RATE_STREAM_TYPES = new Set<string>([
  DataHeartRate.type,
]);

const STAMINA_STREAM_TYPES = new Set<string>([
  DataStamina.type,
  DataPotentialStamina.type,
]);

const DEPTH_STREAM_TYPES = new Set<string>([
  DataDepth.type,
  DataDepthFeet.type,
  DataNextStopDepth.type,
  DataNextStopDepthFeet.type,
]);

export interface EventPanelYAxisConfig {
  inverse: boolean;
  min?: number;
  max?: number;
  interval?: number;
}

export type EventPanelYAxisCompatibilityFamily = 'power-watts' | 'stamina-percent';

export interface BuildEventPanelYAxisConfigInput {
  panel: EventChartPanelModel;
  visibleRange: EventChartRange | null;
}

export function resolveEventPanelYAxisCompatibilityFamily(
  panel: EventChartPanelModel | null | undefined
): EventPanelYAxisCompatibilityFamily | null {
  if (!panel) {
    return null;
  }

  const streamTypes = new Set<string>();

  if (panel.dataType) {
    streamTypes.add(panel.dataType);
  }

  panel.series.forEach((series) => {
    if (series.streamType) {
      streamTypes.add(series.streamType);
    }
  });

  let resolvedFamily: EventPanelYAxisCompatibilityFamily | null = null;

  for (const streamType of streamTypes) {
    const family = resolveEventStreamYAxisCompatibilityFamily(streamType);

    if (!family) {
      return null;
    }

    if (resolvedFamily && resolvedFamily !== family) {
      return null;
    }

    resolvedFamily = family;
  }

  return resolvedFamily;
}

export function canShareEventPanelYAxis(
  primaryPanel: EventChartPanelModel | null | undefined,
  overlayPanel: EventChartPanelModel | null | undefined
): boolean {
  const primaryFamily = resolveEventPanelYAxisCompatibilityFamily(primaryPanel);
  const overlayFamily = resolveEventPanelYAxisCompatibilityFamily(overlayPanel);

  return !!primaryFamily && primaryFamily === overlayFamily;
}

export function buildEventPanelYAxisConfig(input: BuildEventPanelYAxisConfigInput): EventPanelYAxisConfig {
  const streamTypes = input.panel.series.map((series) => series.streamType || '');
  const visibleExtrema = getVisibleExtrema(input.panel, input.visibleRange);
  const hasPaceStream = streamTypes.some((streamType) => isEventPaceStreamType(streamType));

  if (hasPaceStream) {
    return {
      ...buildDefaultAxis(visibleExtrema, false, EVENT_PACE_EXTRA_MAX),
      inverse: true,
    };
  }

  const hasDepthStream = streamTypes.some((streamType) => DEPTH_STREAM_TYPES.has(streamType));

  if (hasDepthStream) {
    return buildDepthAxis(visibleExtrema);
  }

  const hasCadenceStream = streamTypes.some((streamType) => CADENCE_STREAM_TYPES.has(streamType));

  if (hasCadenceStream) {
    return buildStepBasedAxis(visibleExtrema, {
      baseStep: 5,
      candidateIntervals: [5, 10, 15, 20],
      targetTickCount: 6,
      minFloor: 0,
    });
  }

  const hasHeartRateStream = streamTypes.some((streamType) => HEART_RATE_STREAM_TYPES.has(streamType));

  if (hasHeartRateStream) {
    return buildStepBasedAxis(visibleExtrema, {
      baseStep: 10,
      candidateIntervals: [10, 15, 20, 25],
      targetTickCount: 5,
      minFloor: 0,
    });
  }

  const hasStaminaStream = streamTypes.some((streamType) => STAMINA_STREAM_TYPES.has(streamType));

  if (hasStaminaStream) {
    return buildBoundedPercentAxis(visibleExtrema);
  }

  const hasPowerStream = streamTypes.some((streamType) => POWER_STREAM_TYPES.has(streamType));

  return buildDefaultAxis(visibleExtrema, hasPowerStream);
}

function resolveEventStreamYAxisCompatibilityFamily(streamType: string): EventPanelYAxisCompatibilityFamily | null {
  if (STAMINA_STREAM_TYPES.has(streamType)) {
    return 'stamina-percent';
  }

  if (POWER_STREAM_TYPES.has(streamType)) {
    return 'power-watts';
  }

  return null;
}

interface VisibleExtrema {
  min: number;
  max: number;
}

function getVisibleExtrema(panel: EventChartPanelModel, visibleRange: EventChartRange | null): VisibleExtrema | null {
  const normalizedRange = normalizeEventRange(visibleRange);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let foundValue = false;

  for (let seriesIndex = 0; seriesIndex < panel.series.length; seriesIndex += 1) {
    const series = panel.series[seriesIndex];
    const pointCount = getEventChartSeriesPointCount(series);

    if (!pointCount) {
      continue;
    }

    const startIndex = normalizedRange
      ? findFirstEventChartSeriesPointAtOrAfter(series, normalizedRange.start)
      : 0;

    const endExclusive = normalizedRange
      ? findFirstEventChartSeriesPointAfter(series, normalizedRange.end)
      : pointCount;

    for (let pointIndex = startIndex; pointIndex < endExclusive; pointIndex += 1) {
      const y = getEventChartSeriesY(series, pointIndex);

      if (typeof y !== 'number' || !Number.isFinite(y)) {
        continue;
      }

      if (y < min) {
        min = y;
      }

      if (y > max) {
        max = y;
      }

      foundValue = true;
    }

    if (normalizedRange) {
      // Native clipping retains connected line endpoints outside the viewport.
      // Include those endpoints in the scale so the visible segment is not cut
      // off vertically. They do not become tooltip readings or range statistics.
      for (const boundary of [normalizedRange.start, normalizedRange.end]) {
        for (const y of getLineBoundaryValues(series, boundary)) {
          min = Math.min(min, y);
          max = Math.max(max, y);
          foundValue = true;
        }
      }
    }
  }

  if (!foundValue) {
    return null;
  }

  return { min, max };
}

function getLineBoundaryValues(series: EventChartPanelSeries, boundary: number): number[] {
  if (getEventChartLineGapPolicy(series) === 'none') return [];
  const count = getEventChartSeriesPointCount(series);
  let right = findFirstEventChartSeriesPointAtOrAfter(series, boundary);
  let left = right - 1;

  if (left < 0 || right >= count) return [];

  // An exact recorded boundary value already participates in the visible range.
  if (getEventChartSeriesX(series, right) === boundary && getEventChartSeriesY(series, right) !== null) return [];

  // Match the renderer's treatment of empty rows, while retaining invalid-X
  // barriers. Only the nearest recorded readings can form the crossing segment.
  if (getEventChartLineGapPolicy(series) !== 'adjacent') {
    while (left >= 0 && Number.isFinite(getEventChartSeriesX(series, left)) && getEventChartSeriesY(series, left) === null) left--;

    while (right < count && Number.isFinite(getEventChartSeriesX(series, right)) && getEventChartSeriesY(series, right) === null) right++;
  }

  if (left < 0 || right >= count) return [];
  const leftX = getEventChartSeriesX(series, left);
  const rightX = getEventChartSeriesX(series, right);

  if (!Number.isFinite(leftX) || !Number.isFinite(rightX) || !(leftX < boundary && rightX > boundary)) return [];

  if (!canConnectEventChartPoints(series, left, right)) return [];
  const leftY = getEventChartSeriesY(series, left);
  const rightY = getEventChartSeriesY(series, right);

  return leftY === null || rightY === null ? [] : [leftY, rightY];
}

function buildDefaultAxis(
  extrema: VisibleExtrema | null,
  isPower: boolean,
  extraMaxForNonPowerOverride = DEFAULT_NON_POWER_EXTRA_MAX
): EventPanelYAxisConfig {
  if (!extrema) {
    return { inverse: false };
  }

  const { min, max } = extrema;

  if (max <= min) {
    return buildSingleValueRange(min, false);
  }

  const span = max - min;

  const topPaddingRatio = isPower
    ? sanitizeExtraMax(EVENT_POWER_EXTRA_MAX, 0)
    : sanitizeExtraMax(extraMaxForNonPowerOverride, DEFAULT_NON_POWER_EXTRA_MAX);

  const minPadding = span * 0.02;
  const maxPadding = span * topPaddingRatio;

  const paddedMin = min >= 0 ? Math.max(0, min - minPadding) : min - minPadding;
  const paddedMax = max + maxPadding;
  const safePaddedMax = paddedMax > paddedMin ? paddedMax : (paddedMin + Math.max(1, span * 0.1));
  const snappedRange = buildNiceAxisRange(paddedMin, safePaddedMax, DEFAULT_NON_PACE_TARGET_TICK_COUNT);

  return {
    inverse: false,
    min: snappedRange.min,
    max: snappedRange.max,
    interval: snappedRange.interval,
  };
}

function buildStepBasedAxis(
  extrema: VisibleExtrema | null,
  options: {
    baseStep: number;
    candidateIntervals: number[];
    targetTickCount: number;
    minFloor?: number;
    maxCeiling?: number;
  }
): EventPanelYAxisConfig {
  if (!extrema) {
    return { inverse: false };
  }

  const { min, max } = extrema;

  if (max <= min) {
    return buildSingleValueRange(min, false);
  }

  const baseStep = Math.max(1, options.baseStep);
  const minFloor = Number.isFinite(options.minFloor) ? (options.minFloor as number) : Number.NEGATIVE_INFINITY;
  const maxCeiling = Number.isFinite(options.maxCeiling) ? (options.maxCeiling as number) : Number.POSITIVE_INFINITY;
  const snappedMin = Math.max(minFloor, Math.floor(min / baseStep) * baseStep);
  const snappedMax = Math.min(maxCeiling, Math.ceil(max / baseStep) * baseStep);
  const range = Math.max(baseStep, snappedMax - snappedMin);

  const interval = selectPreferredAxisInterval(
    range,
    options.candidateIntervals,
    options.targetTickCount,
    baseStep
  );

  const intervalAlignedMin = Math.max(minFloor, Math.floor(snappedMin / interval) * interval);

  const intervalAlignedMax = Math.min(
    maxCeiling,
    Math.max(intervalAlignedMin + interval, Math.ceil(snappedMax / interval) * interval)
  );

  return {
    inverse: false,
    min: sanitizeSnappedAxisNumber(intervalAlignedMin),
    max: sanitizeSnappedAxisNumber(intervalAlignedMax),
    interval: sanitizeSnappedAxisNumber(interval),
  };
}

function buildBoundedPercentAxis(extrema: VisibleExtrema | null): EventPanelYAxisConfig {
  if (!extrema) {
    return {
      inverse: false,
      min: STAMINA_AXIS_MIN,
      max: STAMINA_AXIS_MAX,
      interval: 20,
    };
  }

  const { min, max } = extrema;
  const span = max > min ? max - min : Math.max(Math.abs(max) * 0.05, 1);
  const paddedMin = Math.max(STAMINA_AXIS_MIN, min - (span * 0.02));
  const paddedMax = Math.min(STAMINA_AXIS_MAX, max + (span * DEFAULT_NON_POWER_EXTRA_MAX));

  const safeMax = paddedMax > paddedMin
    ? paddedMax
    : Math.min(STAMINA_AXIS_MAX, paddedMin + Math.max(1, span));

  return buildStepBasedAxis(
    {
      min: paddedMin,
      max: safeMax,
    },
    {
      baseStep: 5,
      candidateIntervals: [5, 10, 20, 25],
      targetTickCount: 6,
      minFloor: STAMINA_AXIS_MIN,
      maxCeiling: STAMINA_AXIS_MAX,
    }
  );
}

function buildDepthAxis(extrema: VisibleExtrema | null): EventPanelYAxisConfig {
  if (!extrema) {
    return { inverse: true, min: 0, max: 1, interval: 0.2 };
  }

  const paddedMax = Math.max(1, extrema.max * 1.05);
  const range = buildNiceAxisRange(0, paddedMax, DEFAULT_NON_PACE_TARGET_TICK_COUNT);

  return {
    inverse: true,
    min: 0,
    max: range.max,
    interval: range.interval,
  };
}

function buildSingleValueRange(value: number, inverse: boolean): EventPanelYAxisConfig {
  const delta = Math.max(Math.abs(value) * 0.05, 1);
  const min = inverse ? Math.max(0, value - delta) : value - delta;

  return {
    inverse,
    min,
    max: value + delta,
  };
}

function sanitizeExtraMax(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(0, Math.min(0.75, value));
}

export function selectPreferredAxisInterval(
  range: number,
  candidateIntervals: number[],
  targetTickCount: number,
  fallbackInterval: number
): number {
  const candidates = candidateIntervals
    .filter((candidate) => {
      if (!Number.isFinite(candidate) || candidate <= 0) {
        return false;
      }

      const remainder = range % candidate;

      return Math.abs(remainder) < AXIS_INTERVAL_DIVISIBILITY_EPSILON
        || Math.abs(remainder - candidate) < AXIS_INTERVAL_DIVISIBILITY_EPSILON;
    });

  if (!candidates.length) {
    return fallbackInterval;
  }

  let best = candidates[0];
  let bestDistance = Math.abs((range / best) - targetTickCount);

  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const distance = Math.abs((range / candidate) - targetTickCount);

    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}

function buildNiceAxisRange(min: number, max: number, targetTickCount: number): { min: number; max: number; interval: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return {
      min,
      max,
      interval: 1,
    };
  }

  const safeTargetTickCount = Number.isFinite(targetTickCount)
    ? Math.max(2, Math.round(targetTickCount))
    : DEFAULT_NON_PACE_TARGET_TICK_COUNT;

  const rawInterval = (max - min) / safeTargetTickCount;
  const interval = getNiceInterval(rawInterval);
  const snappedMin = Math.floor(min / interval) * interval;
  const snappedMax = Math.ceil(max / interval) * interval;

  return {
    min: sanitizeSnappedAxisNumber(snappedMin),
    max: sanitizeSnappedAxisNumber(Math.max(snappedMin + interval, snappedMax)),
    interval: sanitizeSnappedAxisNumber(interval),
  };
}

function getNiceInterval(rawInterval: number): number {
  if (!Number.isFinite(rawInterval) || rawInterval <= 0) {
    return 1;
  }

  const magnitude = 10 ** Math.floor(Math.log10(rawInterval));
  const normalized = rawInterval / magnitude;

  for (let index = 0; index < NICE_INTERVAL_FACTORS.length; index += 1) {
    const factor = NICE_INTERVAL_FACTORS[index];

    if (normalized <= factor) {
      return factor * magnitude;
    }
  }

  return 10 * magnitude;
}

function sanitizeSnappedAxisNumber(value: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }

  if (Object.is(value, -0)) {
    return 0;
  }

  return Number(value.toFixed(6));
}
