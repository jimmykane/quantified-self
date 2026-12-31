import { resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import {
  DataAltitude,
  DataGPSAltitude,
  DataStrydAltitude,
  DynamicDataLoader,
  type UserUnitSettingsInterface,
  XAxisTypes
} from '@sports-alliance/sports-lib';
import {
  EventChartPanelModel,
  findFirstEventChartSeriesPointAfter,
  findFirstEventChartSeriesPointAtOrAfter,
  getEventChartSeriesPointCount,
  getEventChartSeriesY,
} from './event-echarts-data.helper';
import { EventChartRange, normalizeEventRange } from './event-chart-range.helper';

export interface EventPanelRangeStat {
  activityID: string;
  activityName: string;
  color: string;
  min: { value: string; unit: string };
  avg: { value: string; unit: string };
  max: { value: string; unit: string };
  gain?: { value: string; unit: string };
  loss?: { value: string; unit: string };
  slope?: string;
  entries: Array<{ label: string; value: string }>;
}

export interface ComputeEventPanelRangeStatsInput {
  panel: EventChartPanelModel;
  range: EventChartRange | null;
  xAxisType: XAxisTypes;
  gainAndLossThreshold: number;
  userUnitSettings?: UserUnitSettingsInterface | null;
}

export function computeEventPanelRangeStats(input: ComputeEventPanelRangeStatsInput): EventPanelRangeStat[] {
  const range = normalizeEventRange(input.range);

  if (!range) {
    return [];
  }

  const boundedRange = normalizeEventRange({
    start: Math.max(input.panel.minX, range.start),
    end: Math.min(input.panel.maxX, range.end),
  });

  if (!boundedRange || boundedRange.end <= boundedRange.start) {
    return [];
  }

  return input.panel.series.reduce<EventPanelRangeStat[]>((stats, series) => {
    const aggregates = computeSeriesRangeAggregates(series, boundedRange, supportsGainLoss(series.streamType), input.gainAndLossThreshold);

    if (!aggregates) {
      return stats;
    }

    const stat: EventPanelRangeStat = {
      activityID: series.activityID,
      activityName: series.activityName,
      color: series.color,
      min: formatDataTypeValue(series.streamType, aggregates.min, input.userUnitSettings),
      avg: formatDataTypeValue(series.streamType, aggregates.sum / aggregates.count, input.userUnitSettings),
      max: formatDataTypeValue(series.streamType, aggregates.max, input.userUnitSettings),
      entries: [],
    };

    if (aggregates.gain !== undefined && aggregates.loss !== undefined) {
      stat.gain = formatDataTypeValue(
        series.streamType,
        aggregates.gain, input.userUnitSettings
      );
      stat.loss = formatDataTypeValue(
        series.streamType,
        aggregates.loss, input.userUnitSettings
      );
    }

    if (supportsSlope(series.streamType) && input.xAxisType === XAxisTypes.Distance) {
      const span = boundedRange.end - boundedRange.start;

      if (span > 0) {
        const slope = ((aggregates.max - aggregates.min) / span) * 100;
        stat.slope = `${slope.toFixed(2)}%`;
      }
    }

    const entries = [
      { label: 'Min', value: `${stat.min.value}${stat.min.unit}` },
      { label: 'Avg', value: `${stat.avg.value}${stat.avg.unit}` },
      { label: 'Max', value: `${stat.max.value}${stat.max.unit}` },
    ];

    if (stat.gain) {
      entries.push({ label: 'Gain', value: `${stat.gain.value}${stat.gain.unit}` });
    }

    if (stat.loss) {
      entries.push({ label: 'Loss', value: `${stat.loss.value}${stat.loss.unit}` });
    }

    if (stat.slope) {
      entries.push({ label: 'Slope', value: stat.slope });
    }

    stat.entries = entries;

    stats.push(stat as EventPanelRangeStat);

    return stats;
  }, []);
}

function computeSeriesRangeAggregates(
  series: EventChartPanelModel['series'][number],
  range: EventChartRange,
  includeGainLoss: boolean,
  gainAndLossThreshold: number
): { min: number; max: number; sum: number; count: number; gain?: number; loss?: number } | null {
  const pointCount = getEventChartSeriesPointCount(series);

  if (!pointCount) {
    return null;
  }

  const startIndex = findFirstEventChartSeriesPointAtOrAfter(series, range.start);
  const endExclusive = findFirstEventChartSeriesPointAfter(series, range.end);

  if (startIndex >= endExclusive) {
    return null;
  }

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  let count = 0;
  let gain = 0;
  let loss = 0;
  let previousValue: number | null = null;

  for (let index = startIndex; index < endExclusive; index += 1) {
    const y = getEventChartSeriesY(series, index);

    if (typeof y !== 'number' || !Number.isFinite(y)) {
      continue;
    }

    if (y < min) {
      min = y;
    }

    if (y > max) {
      max = y;
    }

    sum += y;
    count += 1;

    if (includeGainLoss && previousValue !== null) {
      const delta = y - previousValue;

      if (delta >= gainAndLossThreshold) {
        gain += delta;
      } else if (delta <= -gainAndLossThreshold) {
        loss += Math.abs(delta);
      }
    }

    previousValue = y;
  }

  if (count === 0) {
    return null;
  }

  return includeGainLoss
    ? { min, max, sum, count, gain, loss }
    : { min, max, sum, count };
}

function supportsGainLoss(streamType: string): boolean {
  return [
    DataAltitude.type,
    DataGPSAltitude.type,
    DataStrydAltitude.type,
  ].includes(streamType);
}

function supportsSlope(streamType: string): boolean {
  return supportsGainLoss(streamType);
}

function formatDataTypeValue(streamType: string, value: unknown, settings?: UserUnitSettingsInterface | null): { value: string; unit: string } {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return {
      value: '--',
      unit: '',
    };
  }

  try {
    const dataInstance = DynamicDataLoader.getDataInstanceFromDataType(streamType, numericValue);
    const display = settings ? resolveUnitAwareDisplayStat(dataInstance, settings, { preferredType: streamType }) : null;
    const displayValue = sanitizeDisplayValue(display?.value ?? dataInstance.getDisplayValue?.());

    if (!displayValue) {
      return {
        value: `${numericValue.toFixed(2)}`,
        unit: display?.unit ?? `${dataInstance.getDisplayUnit?.() ?? ''}`,
      };
    }

    return {
      value: displayValue,
      unit: display?.unit ?? `${dataInstance.getDisplayUnit?.() ?? ''}`,
    };
  } catch {
    return {
      value: `${numericValue.toFixed(2)}`,
      unit: '',
    };
  }
}

function sanitizeDisplayValue(value: unknown): string {
  const displayValue = `${value ?? ''}`.trim();

  if (!displayValue) {
    return '';
  }

  return /nan|infinity/i.test(displayValue)
    ? ''
    : displayValue;
}
