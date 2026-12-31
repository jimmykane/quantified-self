import { getRejectedSwimTiming } from '@shared/swim-timing';
import {
  ActivityInterface,
  ActivityTypeGroups,
  ActivityTypesHelper,
  DataAccumulatedPower,
  DataAscent,
  DataAscentTime,
  DataCadenceAvg,
  DataDescent,
  DataDescentTime,
  DataDistance,
  DataDuration,
  DataElapsedTime, DataTimerTime, DataPause,
  DataEnergy,
  DataEffortPaceAvg,
  DataEHPE,
  DataEHPEAvg,
  DataEHPEMax,
  DataEHPEMin,
  DataEVPE,
  DataEVPEAvg,
  DataEVPEMax,
  DataEVPEMin,
  DataHeartRateAvg,
  DataHeartRate,
  DataHeartRateMax,
  DataHeartRateMin,
  DataInterface,
  DataGNSSDistance,
  DataGradeAdjustedPaceAvg,
  DataGradeAdjustedSpeedAvg,
  DataMovingTime,
  DataMetabolicCalories,
  DataAvgRespirationRate,
  DataMinRespirationRate,
  DataMaxRespirationRate,
  DataNumberOfSatellites,
  DataNumberOfSatellitesAvg,
  DataNumberOfSatellitesMax,
  DataNumberOfSatellitesMin,
  DataPaceAvg,
  DataPaceMax,
  DataPaceMin,
  DataPowerAvg,
  DataPowerWork,
  DataSatellite5BestSNR,
  DataSatellite5BestSNRAvg,
  DataSatellite5BestSNRMax,
  DataSatellite5BestSNRMin,
  DataSpeedAvg,
  DataSpeedMax,
  DataSpeedMin,
  DataStrydDistance,
  DataStrokeRateAvg,
  DataStrokeRateMin,
  DataStrokeRateMax,
  DataSwimPaceAvg,
  DataTemperatureAvg,
  DataTemperatureMin,
  DataTemperatureMax,
  DataTotalGrit,
  DataTotalCycles,
  DynamicDataLoader,
  LapInterface,
  type UserUnitSettingsInterface,
} from '@sports-alliance/sports-lib';
import { resolvePrimaryUnitAwareDisplayStat } from './summary-display.helper';
import { createSwimDistanceDisplayStat, resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import { getNominalSwimDistanceDisplayContext, NominalSwimDistanceDisplayContext } from './event-swim-distance-display.helper';
import { resolvePreferredSpeedDerivedAverageTypeForActivity, shouldHideDefaultSpeedSummary } from './summary-stats.helper';
import { EVENT_SUMMARY_METRIC_GROUPS } from '../constants/event-summary-metric-groups';
import {
  AppEventDetailsSettingsInterface,
  AppEventLapSportFamily,
} from '../models/app-user.interface';

import {
  DataNormalizedSwolf, EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN,
  getSwimLapAnalytics, getSwimLapDisplayMetric, isRestSwimLap, SwimLapAnalytics,
} from './event-swim-analytics.helper';
import { getSwimLapStrokeLabels } from './event-swim-length.helper';
import { getEventLapContextLabel } from './event-lap-type.helper';

export interface EventLapMetricOption {
  type: string;
  label: string;
}

export interface EventLapMetricOptionGroup {
  id: string;
  label: string;
  metrics: EventLapMetricOption[];
}

/** Picker ordering is independent of catalog grouping and current data availability. */
export const getEventLapColumnPickerOptions = (
  metricGroups: readonly EventLapMetricOptionGroup[],
  selectedMetricTypes: readonly string[],
): { selectedMetrics: EventLapMetricOption[]; availableMetricGroups: EventLapMetricOptionGroup[] } => {
  const options = new Map(metricGroups.flatMap(group => group.metrics.map(metric => [metric.type, metric] as const)));
  const selected = new Set(selectedMetricTypes);

  return {
    selectedMetrics: selectedMetricTypes.map(type => {
      const option = options.get(type);
      return { type, label: !option || ['Average', 'Maximum', 'Minimum'].includes(option.label) ? type : option.label };
    }),
    availableMetricGroups: metricGroups.map(group => ({
      ...group,
      metrics: group.metrics.filter(metric => !selected.has(metric.type)),
    })).filter(group => group.metrics.length > 0),
  };
};

export const moveEventLapMetricType = (
  metricTypes: readonly string[],
  metricType: string,
  direction: -1 | 1,
): string[] => {
  const next = [...metricTypes];
  const index = next.indexOf(metricType);
  const destination = index + direction;

  if ((direction !== -1 && direction !== 1) || index < 0 || destination < 0 || destination >= next.length) {
    return next;
  }

  [next[index], next[destination]] = [next[destination], next[index]];

  return next;
};

export interface EventLapSportFamilyPresentation {
  family: AppEventLapSportFamily;
  label: string;
  icon: string;
}

export interface EventLapAverageMetric {
  type: string;
  display: string;
}

export interface EventLapSelectedSummaryMetric extends EventLapAverageMetric {
  availableCount: number;
  selectedCount: number;
}

const SPORT_FAMILY_PRESENTATIONS: EventLapSportFamilyPresentation[] = [
  { family: 'running', label: 'Running', icon: 'directions_run' },
  { family: 'cycling', label: 'Cycling', icon: 'directions_bike' },
  { family: 'swimming', label: 'Swimming', icon: 'pool' },
  { family: 'other', label: 'Other activities', icon: 'sports' },
];

const EVENT_LAP_SPORT_FAMILIES: readonly AppEventLapSportFamily[] = [
  'running',
  'cycling',
  'swimming',
  'other',
];

const EXCLUDED_EVENT_LAP_METRIC_TYPES = new Set([
  DataEHPE.type,
  DataEHPEAvg.type,
  DataEHPEMin.type,
  DataEHPEMax.type,
  DataEVPE.type,
  DataEVPEAvg.type,
  DataEVPEMin.type,
  DataEVPEMax.type,
  DataNumberOfSatellites.type,
  DataNumberOfSatellitesAvg.type,
  DataNumberOfSatellitesMin.type,
  DataNumberOfSatellitesMax.type,
  DataSatellite5BestSNR.type,
  DataSatellite5BestSNRAvg.type,
  DataSatellite5BestSNRMin.type,
  DataSatellite5BestSNRMax.type,
]);

interface EventLapCatalogMetric {
  type: string;
  parentGroupID: string;
  parentGroupLabel: string;
  order: number;
}

interface EventLapMetricVariant {
  family: string;
  label: string;
}

interface OrderedEventLapMetricOptionGroup extends EventLapMetricOptionGroup {
  order: number;
}

const EVENT_LAP_METRIC_TYPES = new Set<string>();

/** Recorded categorical metadata, derived from the lap's swim lengths. */
export const EVENT_LAP_STROKE_COLUMN = 'Stroke';
const SWIM_ONLY_LAP_METRIC_TYPES = new Set([EVENT_LAP_STROKE_COLUMN, EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN]);

// Presentation policy only: keep the full catalog authoritative for saved layouts.
const SWIMMING_LAP_METRIC_TYPES = new Set([
  DataDuration.type, DataMovingTime.type, DataDistance.type, DataSwimPaceAvg.type,
  ...SWIM_ONLY_LAP_METRIC_TYPES,
  DataStrokeRateAvg.type, DataStrokeRateMin.type, DataStrokeRateMax.type,
  DataHeartRateAvg.type, DataHeartRateMin.type, DataHeartRateMax.type,
  DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type,
  DataEnergy.type, DataMetabolicCalories.type,
  DataTemperatureAvg.type, DataTemperatureMin.type, DataTemperatureMax.type,
  DataAvgRespirationRate.type, DataMinRespirationRate.type, DataMaxRespirationRate.type,
]);

const EVENT_LAP_CATALOG_METRICS: EventLapCatalogMetric[] = [];

const resolveEventLapMetricVariant = (type: string): EventLapMetricVariant | null => {
  const prefixMatch = /^(Average|Avg|Maximum|Max|Minimum|Min)\s+(.+)$/i.exec(type);
  const suffixMatch = /^(.+)\s+(Average|Avg|Maximum|Max|Minimum|Min)$/i.exec(type);
  const variantMatch = prefixMatch || suffixMatch;

  if (!variantMatch) {
    return null;
  }

  const token = (prefixMatch ? prefixMatch[1] : suffixMatch?.[2] || '').toLowerCase();
  const family = (prefixMatch ? prefixMatch[2] : suffixMatch?.[1] || '').trim();

  if (!family) {
    return null;
  }

  return {
    family,
    label: token === 'avg' || token === 'average'
      ? 'Average'
      : token === 'max' || token === 'maximum'
        ? 'Maximum'
        : 'Minimum',
  };
};

EVENT_SUMMARY_METRIC_GROUPS.forEach((summaryGroup) => {
  summaryGroup.metricTypes.forEach((type) => {
    if (EXCLUDED_EVENT_LAP_METRIC_TYPES.has(type) || EVENT_LAP_METRIC_TYPES.has(type)) {
      return;
    }

    EVENT_LAP_METRIC_TYPES.add(type);
    EVENT_LAP_CATALOG_METRICS.push({
      type,
      parentGroupID: summaryGroup.id,
      parentGroupLabel: summaryGroup.label,
      order: EVENT_LAP_CATALOG_METRICS.length,
    });
  });
});

[
  DataSpeedMin.type,
  DataSpeedMax.type,
  DataPaceMin.type,
  DataPaceMax.type,
  EVENT_LAP_STROKE_COLUMN,
  EVENT_LAP_STROKES_COLUMN,
  EVENT_LAP_SWOLF_COLUMN,
].forEach((type) => {
  if (EXCLUDED_EVENT_LAP_METRIC_TYPES.has(type) || EVENT_LAP_METRIC_TYPES.has(type)) {
    return;
  }

  EVENT_LAP_METRIC_TYPES.add(type);
  EVENT_LAP_CATALOG_METRICS.push({
    type,
    parentGroupID: 'performance',
    parentGroupLabel: 'Performance',
    order: EVENT_LAP_CATALOG_METRICS.length,
  });
});

const metricVariantCounts = new Map<string, number>();

EVENT_LAP_CATALOG_METRICS.forEach(({ type }) => {
  const variant = resolveEventLapMetricVariant(type);

  if (variant) {
    metricVariantCounts.set(variant.family, (metricVariantCounts.get(variant.family) || 0) + 1);
  }
});

const EVENT_LAP_METRIC_OPTION_GROUPS: EventLapMetricOptionGroup[] = Array
  .from(EVENT_LAP_CATALOG_METRICS.reduce((groups, metric) => {
    const variant = resolveEventLapMetricVariant(metric.type);
    const isVariantFamily = variant && (metricVariantCounts.get(variant.family) || 0) > 1;

    const id = isVariantFamily
      ? `metric-${variant.family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
      : metric.parentGroupID;

    const label = isVariantFamily ? variant.family : metric.parentGroupLabel;
    const existing = groups.get(id);

    const option = {
      type: metric.type,
      label: isVariantFamily ? variant.label : metric.type,
    };

    if (existing) {
      existing.metrics.push(option);

      return groups;
    }

    groups.set(id, {
      id,
      label,
      metrics: [option],
      order: metric.order,
    });

    return groups;
  }, new Map<string, OrderedEventLapMetricOptionGroup>()).values())
  .sort((left, right) => left.order - right.order)
  .map(({ order: _order, ...group }) => group);

const CORE_LAP_METRIC_TYPES = [
  DataDuration.type,
  DataDistance.type,
  DataHeartRateAvg.type,
  DataHeartRateMax.type,
  DataCadenceAvg.type,
  DataStrokeRateAvg.type,
  DataPowerAvg.type,
  DataAscent.type,
  DataDescent.type,
  DataEnergy.type,
];

const ACCUMULATED_LAP_METRIC_TYPES = new Set([
  DataDuration.type,
  DataMovingTime.type,
  DataDistance.type,
  DataGNSSDistance.type,
  DataStrydDistance.type,
  DataAscent.type,
  DataAscentTime.type,
  DataDescent.type,
  DataDescentTime.type,
  DataEnergy.type,
  DataAccumulatedPower.type,
  DataPowerWork.type,
  DataTotalGrit.type,
  EVENT_LAP_STROKES_COLUMN,
]);

const DISTANCE_WEIGHTED_LAP_METRIC_TYPES = new Set([
  DataPaceAvg.type,
  DataSwimPaceAvg.type,
  DataGradeAdjustedPaceAvg.type,
  DataEffortPaceAvg.type,
]);

const DURATION_WEIGHTED_LAP_METRIC_TYPES = new Set([
  DataSpeedAvg.type,
  DataGradeAdjustedSpeedAvg.type,
]);

export const EVENT_LAP_TABLE_FIXED_COLUMN = '#';

const filterEventLapMetricOptionGroups = (
  include: (type: string) => boolean,
): EventLapMetricOptionGroup[] => (
  EVENT_LAP_METRIC_OPTION_GROUPS.map((group) => ({
    ...group,
    metrics: group.metrics.filter(metric => include(metric.type)),
  })).filter(group => group.metrics.length > 0)
);

export const getEventLapMetricOptionGroups = (family?: AppEventLapSportFamily): EventLapMetricOptionGroup[] => (
  filterEventLapMetricOptionGroups(type => !family || (family === 'swimming'
    ? SWIMMING_LAP_METRIC_TYPES.has(type) : !SWIM_ONLY_LAP_METRIC_TYPES.has(type)))
);

export const getEventLapAdditionalMetricOptionGroups = (family: AppEventLapSportFamily): EventLapMetricOptionGroup[] => (
  family === 'swimming' ? filterEventLapMetricOptionGroups(type => !SWIMMING_LAP_METRIC_TYPES.has(type)) : []
);

export const getEventLapSportFamilyPresentation = (
  family: AppEventLapSportFamily,
): EventLapSportFamilyPresentation => (
  SPORT_FAMILY_PRESENTATIONS.find((presentation) => presentation.family === family)
    || SPORT_FAMILY_PRESENTATIONS[SPORT_FAMILY_PRESENTATIONS.length - 1]
);

export const isEventLapSportFamily = (value: unknown): value is AppEventLapSportFamily => (
  typeof value === 'string'
  && EVENT_LAP_SPORT_FAMILIES.includes(value as AppEventLapSportFamily)
);

export const resolveEventLapSportFamily = (activityType: unknown): AppEventLapSportFamily => {
  const resolvedActivityType = ActivityTypesHelper.resolveActivityType(activityType);

  if (!resolvedActivityType) {
    return 'other';
  }

  const group = ActivityTypesHelper.getActivityGroupForActivityType(resolvedActivityType);

  if (group === ActivityTypeGroups.RunningGroup || group === ActivityTypeGroups.TrailRunningGroup) {
    return 'running';
  }

  if (group === ActivityTypeGroups.CyclingGroup || group === ActivityTypeGroups.MountainBikingGroup) {
    return 'cycling';
  }

  if (group === ActivityTypeGroups.SwimmingGroup) {
    return 'swimming';
  }

  return 'other';
};

export const getDefaultEventLapMetricTypes = (
  family: AppEventLapSportFamily,
  activityTypes: readonly unknown[] = [],
): string[] => {
  if (family === 'swimming') {
    return [
      DataDuration.type, DataDistance.type, DataSwimPaceAvg.type,
      EVENT_LAP_STROKE_COLUMN, EVENT_LAP_STROKES_COLUMN, EVENT_LAP_SWOLF_COLUMN,
      DataHeartRateAvg.type, DataHeartRateMax.type, DataStrokeRateAvg.type, DataEnergy.type,
    ];
  }

  const effortType = resolvePreferredSpeedDerivedAverageTypeForActivity(
    family === 'running' ? 'Running' : family === 'cycling' ? 'Cycling' : 'Other',
  ) || DataSpeedAvg.type;

  return [
    DataDuration.type,
    DataDistance.type,
    ...(shouldHideDefaultSpeedSummary(activityTypes) ? [] : [effortType]),
    ...CORE_LAP_METRIC_TYPES.filter((type) => type !== DataDuration.type && type !== DataDistance.type),
  ].filter((type, index, values) => values.indexOf(type) === index);
};

export const normalizeEventLapMetricTypes = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }

  const normalizedMetricTypes: string[] = [];
  const seenMetricTypes = new Set<string>();
  value.forEach((entry) => {
    if (typeof entry !== 'string') {
      return;
    }

    const metricType = entry.trim();

    if (!metricType || !EVENT_LAP_METRIC_TYPES.has(metricType) || seenMetricTypes.has(metricType)) {
      return;
    }

    seenMetricTypes.add(metricType);
    normalizedMetricTypes.push(metricType);
  });

  return value.length > 0 && normalizedMetricTypes.length === 0 ? null : normalizedMetricTypes;
};

export const normalizeEventDetailsSettings = (value: unknown): AppEventDetailsSettingsInterface => {
  const rawSettings = value && typeof value === 'object' && !Array.isArray(value)
    ? value as { lapTableColumnsBySportFamily?: unknown }
    : {};

  const rawColumnsBySportFamily = rawSettings.lapTableColumnsBySportFamily;

  const columnsBySportFamily = rawColumnsBySportFamily
    && typeof rawColumnsBySportFamily === 'object'
    && !Array.isArray(rawColumnsBySportFamily)
    ? rawColumnsBySportFamily as Record<string, unknown>
    : {};

  const normalizedColumnsBySportFamily: Partial<Record<AppEventLapSportFamily, string[]>> = {};

  EVENT_LAP_SPORT_FAMILIES.forEach((family) => {
    const normalizedMetricTypes = normalizeEventLapMetricTypes(columnsBySportFamily[family]);

    if (normalizedMetricTypes !== null) {
      normalizedColumnsBySportFamily[family] = normalizedMetricTypes;
    }
  });

  return {
    lapTableColumnsBySportFamily: normalizedColumnsBySportFamily,
  };
};

export const getSelectedEventLapMetricTypes = (
  settings: AppEventDetailsSettingsInterface | null | undefined,
  family: AppEventLapSportFamily,
  activityTypes: readonly unknown[] = [],
): string[] => {
  const normalizedSettings = normalizeEventDetailsSettings(settings);
  const selectedMetricTypes = normalizedSettings.lapTableColumnsBySportFamily?.[family];

  return (selectedMetricTypes === undefined
    ? getDefaultEventLapMetricTypes(family, activityTypes)
    : selectedMetricTypes).filter(type => family === 'swimming' || !SWIM_ONLY_LAP_METRIC_TYPES.has(type));
};

export const formatEventLapMetric = (
  stat: DataInterface | null | undefined,
  metricType: string,
  unitSettings: UserUnitSettingsInterface | null | undefined,
  activityType: unknown,
  nominalDistanceDisplayMeters?: number,
): string => {
  if (!stat) {
    return '';
  }

  const rawValue = stat.getValue?.();

  if (typeof rawValue === 'number' && !Number.isFinite(rawValue)) {
    return '';
  }

  if (metricType === DataDistance.type && typeof rawValue === 'number'
    && nominalDistanceDisplayMeters !== undefined && resolveEventLapSportFamily(activityType) === 'swimming') {
    return resolveUnitAwareDisplayStat(createSwimDistanceDisplayStat(rawValue, unitSettings, nominalDistanceDisplayMeters), unitSettings)?.text || '';
  }

  if (metricType === DataDuration.type) {
    const duration = stat as DataInterface & {
      getStopwatchDisplayValue?: () => string;
    };

    if (typeof duration.getStopwatchDisplayValue === 'function') {
      return duration.getStopwatchDisplayValue();
    }

    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      const centiseconds = Math.round(rawValue * 100);
      const sign = centiseconds < 0 ? '-' : '';
      const absoluteCentiseconds = Math.abs(centiseconds);
      const minutes = Math.floor(absoluteCentiseconds / 6000);
      const seconds = Math.floor((absoluteCentiseconds % 6000) / 100);
      const fraction = (absoluteCentiseconds % 100).toString().padStart(2, '0');

      return `${sign}${minutes}:${seconds.toString().padStart(2, '0')}.${fraction}`;
    }
  }

  const display = resolvePrimaryUnitAwareDisplayStat(stat, unitSettings, metricType, [activityType]);

  return display?.text || '';
};

export const getEventLapMetricStat = (
  lap: LapInterface,
  metricType: string,
): DataInterface | null => {
  const rejected = getRejectedSwimTiming(lap);

  if (rejected && (metricType === DataPause.type
    || rejected.timerTime !== undefined && [DataDuration.type, DataTimerTime.type, DataMovingTime.type].includes(metricType)
    || rejected.elapsedTime !== undefined && metricType === DataElapsedTime.type)) return null;

  if (metricType === EVENT_LAP_STROKE_COLUMN) {
    return null;
  }

  try {
    if (metricType === DataDuration.type) {
      return lap.getDuration?.() || null;
    }

    if (metricType === DataDistance.type) {
      return lap.getDistance?.() || null;
    }

    return lap.getStat?.(metricType === EVENT_LAP_STROKES_COLUMN ? DataTotalCycles.type : metricType) || null;
  } catch {
    return null;
  }
};

/** Discover displayed lap values, including the Max HR summary, independently of selected columns. */
export const getAvailableEventLapMetricTypes = (
  activity: ActivityInterface,
  laps: readonly LapInterface[],
  metricTypes: readonly string[],
  unitSettings: UserUnitSettingsInterface | null | undefined,
  eventActivities: readonly ActivityInterface[] = [],
): Set<string> => {
  const swimming = resolveEventLapSportFamily(activity.type) === 'swimming';
  const analytics = swimming ? getSwimLapAnalytics(activity, unitSettings) : new Map();

  const strokeLabels = swimming && metricTypes.includes(EVENT_LAP_STROKE_COLUMN)
    ? getSwimLapStrokeLabels(activity) : null;

  const availableTypes = new Set(metricTypes.filter(type => EVENT_LAP_METRIC_TYPES.has(type)
    && (swimming || !SWIM_ONLY_LAP_METRIC_TYPES.has(type))
    && laps.some(lap => {
      if (type === EVENT_LAP_STROKE_COLUMN) {
        return !!strokeLabels?.get(lap);
      }

      const derived = getSwimLapDisplayMetric(analytics.get(lap), type);
      const stat = derived === undefined ? getEventLapMetricStat(lap, type) : derived;

      if (!stat || stat.isValueTypeValid?.(stat.getValue()) === false) {
        return false;
      }

      return formatEventLapMetric(stat, type, unitSettings, activity.type).trim().length > 0;
    })));

  if (laps.length > 1 && metricTypes.includes(DataHeartRateMax.type) && !availableTypes.has(DataHeartRateMax.type)) {
    const localLaps = laps.filter(lap => !getEventLapContextLabel(activity, lap, eventActivities));

    // The table can show this column from its session summary even when every
    // individual lap cell is empty. Single-lap tables have no Summary row.
    if (getAverageEventLapMetrics(localLaps, [DataHeartRateMax.type], unitSettings, activity.type, activity, eventActivities).length) {
      availableTypes.add(DataHeartRateMax.type);
    }
  }

  return availableTypes;
};

interface LapSummaryContext {
  swimming: boolean;
  analytics: Map<LapInterface, SwimLapAnalytics>;
  nominalDistanceDisplay: NominalSwimDistanceDisplayContext | null;
  activity?: ActivityInterface;
  eventActivities: readonly ActivityInterface[];
}

const createSummaryContext = (
  activityType: unknown, activity: ActivityInterface | undefined, units: UserUnitSettingsInterface | null | undefined,
  eventActivities: readonly ActivityInterface[] = [],
): LapSummaryContext => {
  const swimming = resolveEventLapSportFamily(activityType) === 'swimming';

  return { swimming, analytics: swimming && activity ? getSwimLapAnalytics(activity, units) : new Map(),
    nominalDistanceDisplay: swimming ? getNominalSwimDistanceDisplayContext(activity) : null,
    activity, eventActivities };
};

const getNominalSelectionDistanceDisplay = (laps: readonly LapInterface[], context: LapSummaryContext): number | undefined => {
  const values = laps.map(lap => context.nominalDistanceDisplay?.lapMeters.get(lap)
    ?? (getFiniteEventLapMetricValue(lap, DataDistance.type, context) === 0 ? 0 : undefined));

  return values.length && values.every(value => value !== undefined)
    ? values.reduce((total, value) => total + value, 0) / values.length : undefined;
};

const getFiniteEventLapMetricValue = (
  lap: LapInterface, metricType: string, context: LapSummaryContext,
): number | null => {
  const derived = getSwimLapDisplayMetric(context.analytics.get(lap), metricType);
  const value = (derived === undefined ? getEventLapMetricStat(lap, metricType) : derived)?.getValue?.();

  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const getSummaryStat = (type: string, value: number): DataInterface => (
  type === EVENT_LAP_SWOLF_COLUMN ? new DataNormalizedSwolf(value)
    : type === EVENT_LAP_STROKES_COLUMN ? new DataTotalCycles(value)
      : DynamicDataLoader.getDataInstanceFromDataType(type, value)
);

const getHeartRatePeak = (
  laps: readonly LapInterface[], context: LapSummaryContext, selected: boolean,
): { value: number; availableCount: number } | null => {
  let peak: number | null = null;
  let availableCount = 0;

  const include = (value: unknown): boolean => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return false;
    peak = peak === null ? value : Math.max(peak, value);

    return true;
  };

  laps.forEach(lap => {
    if (include(getFiniteEventLapMetricValue(lap, DataHeartRateMax.type, context))) availableCount++;
  });

  // A selection describes only its contributing original laps, including rest.
  // The persistent summary uses the whole activity, independently of the lap tab.
  if (!selected && context.activity) {
    const activity = context.activity;
    const nativeMaximum = activity.getStat?.(DataHeartRateMax.type);

    if (nativeMaximum) include(nativeMaximum.getValue());
    (activity.getLaps?.() || []).forEach(lap => {
      if (!getEventLapContextLabel(activity, lap, context.eventActivities)) {
        include(getFiniteEventLapMetricValue(lap, DataHeartRateMax.type, context));
      }
    });

    if (activity.hasStreamData?.(DataHeartRate.type)) {
      // Inspect full hydrated samples, never downsampled chart points. Iterate to
      // keep long recordings safe from the argument limit of Math.max(...values).
      activity.getStreamData(DataHeartRate.type).forEach(include);
    }
  }

  return peak === null ? null : { value: peak, availableCount };
};

const getEventLapSummaryValue = (
  laps: readonly LapInterface[], metricType: string, context: LapSummaryContext, selected: boolean,
): { value: number; availableCount: number } | null => {
  if (metricType === DataHeartRateMax.type) return getHeartRatePeak(laps, context, selected);

  // Keep accumulated selection averages (and their coverage) unchanged. Swim performance
  // averages use only recorded active rows, including zero-stroke drills.
  const eligibleLaps = context.swimming && !ACCUMULATED_LAP_METRIC_TYPES.has(metricType)
    ? laps.filter(lap => !(context.analytics.get(lap)?.isRest ?? isRestSwimLap(lap))) : laps;

  const distanceWeighted = ((selected || context.swimming) && DISTANCE_WEIGHTED_LAP_METRIC_TYPES.has(metricType))
    || (context.swimming && metricType === EVENT_LAP_SWOLF_COLUMN);

  const durationWeighted = ((selected || context.swimming) && DURATION_WEIGHTED_LAP_METRIC_TYPES.has(metricType))
    || (context.swimming && [DataStrokeRateAvg.type, DataCadenceAvg.type].includes(metricType));

  const weightingMetricType = distanceWeighted ? DataDistance.type : durationWeighted ? DataDuration.type : null;

  let weightedTotal = 0;
  let totalWeight = 0;
  let availableCount = 0;
  eligibleLaps.forEach(lap => {
    const value = getFiniteEventLapMetricValue(lap, metricType, context);
    const analytics = context.analytics.get(lap);
    let weight = 1;

    if (weightingMetricType) {
      weight = !analytics ? getFiniteEventLapMetricValue(lap, weightingMetricType, context)
        : distanceWeighted ? analytics.activeDistance
          : [DataStrokeRateAvg.type, DataCadenceAvg.type].includes(metricType) ? analytics.cadenceDuration : analytics.activeDuration;
    }

    if (value === null || weight === null || weight <= 0) {
      return;
    }

    weightedTotal += value * weight;
    totalWeight += weight;
    availableCount++;
  });

  return totalWeight > 0 ? { value: weightedTotal / totalWeight, availableCount } : null;
};

export const getAverageEventLapMetrics = (
  laps: readonly LapInterface[], metricTypes: readonly string[],
  unitSettings: UserUnitSettingsInterface | null | undefined, activityType: unknown,
  activity?: ActivityInterface,
  eventActivities: readonly ActivityInterface[] = [],
): EventLapAverageMetric[] => {
  if (!laps.length) return [];
  const context = createSummaryContext(activityType, activity, unitSettings, eventActivities);

  return metricTypes.reduce<EventLapAverageMetric[]>((averages, metricType) => {
    if (ACCUMULATED_LAP_METRIC_TYPES.has(metricType)) {
      return averages;
    }

    const result = getEventLapSummaryValue(laps, metricType, context, false);

    if (!result) {
      return averages;
    }

    try {
      const display = formatEventLapMetric(getSummaryStat(metricType, result.value), metricType, unitSettings, activityType);

      if (display) {
        averages.push({ type: metricType, display });
      }
    } catch {
      // Malformed or unsupported metrics must not prevent other columns from rendering.
    }

    return averages;
  }, []);
};

/**
 * Summarizes a temporary selection of rows in the Event Details Laps table.
 * Unlike the persistent Summary row, accumulated metrics are intentionally
 * averaged. Max HR is the selected lap peak, and every result reports coverage.
 */
export const getSelectedEventLapSummaryMetrics = (
  laps: readonly LapInterface[],
  metricTypes: readonly string[],
  unitSettings: UserUnitSettingsInterface | null | undefined,
  activityType: unknown,
  activity?: ActivityInterface,
): EventLapSelectedSummaryMetric[] => {
  const context = createSummaryContext(activityType, activity, unitSettings);

  return metricTypes.reduce<EventLapSelectedSummaryMetric[]>((summaries, metricType) => {
    const summaryValue = getEventLapSummaryValue(laps, metricType, context, true);

    if (!summaryValue) {
      return summaries;
    }

    try {
      const summaryStat = getSummaryStat(
        metricType,
        summaryValue.value,
      );

      const display = formatEventLapMetric(summaryStat, metricType, unitSettings, activityType,
        metricType === DataDistance.type ? getNominalSelectionDistanceDisplay(laps, context) : undefined);

      if (display) {
        summaries.push({
          type: metricType,
          display,
          availableCount: summaryValue.availableCount,
          selectedCount: laps.length,
        });
      }
    } catch {
      // A malformed or non-numeric sports-lib metric should not block the Laps table.
    }

    return summaries;
  }, []);
};
