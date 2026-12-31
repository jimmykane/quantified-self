import {
  ActivityTypes,
  ActivityTypesHelper,
  DataAscent,
  DataDescent,
  DataEffortPace,
  DataGradeAdjustedPaceAvg,
  DataGradeAdjustedSpeedAvg,
  DataPaceAvg,
  DataSpeed,
  DataPace,
  DataSpeedAvg,
  DataSwimPaceAvg,
} from '@sports-alliance/sports-lib';
import {
  EVENT_SUMMARY_DEFAULT_STAT_TYPES,
  EVENT_SUMMARY_TERRAIN_STAT_TYPES,
  EVENT_SUMMARY_GRADE_ADJUSTED_PACE_TYPES,
  EVENT_SUMMARY_GRADE_ADJUSTED_SPEED_TYPES,
} from '../constants/event-summary-metric-groups';
import { AppEventUtilities } from '../utils/app.event.utilities';

export interface SummaryStatsSettingsLike {
  removeAscentForEventTypes?: string[];
  removeDescentForEventTypes?: string[];
}

const ACTIVITY_TYPE_KEY_TO_CANONICAL = Object.keys(ActivityTypes).reduce((acc, key) => {
  const canonical = ActivityTypes[key as keyof typeof ActivityTypes];

  if (!canonical || typeof canonical !== 'string') {
    return acc;
  }

  acc.set(key.trim().toLowerCase(), canonical as ActivityTypes);

  return acc;
}, new Map<string, ActivityTypes>());

const ACTIVITY_TYPE_VALUE_TO_CANONICAL = Array
  .from(new Set(Object.values(ActivityTypes) as ActivityTypes[]).values())
  .reduce((acc, value) => {
    acc.set(value.trim().toLowerCase(), value as ActivityTypes);

    return acc;
  }, new Map<string, ActivityTypes>());

const normalizeActivityType = (activityType: ActivityTypes): ActivityTypes => {
  if (typeof activityType !== 'string') {
    return activityType;
  }

  const normalizedInput = activityType.trim();

  if (!normalizedInput) {
    return activityType;
  }

  const exactKeyMatch = ActivityTypes[normalizedInput as keyof typeof ActivityTypes];

  if (exactKeyMatch) {
    return exactKeyMatch as ActivityTypes;
  }

  const normalizedLookupKey = normalizedInput.toLowerCase();

  return ACTIVITY_TYPE_KEY_TO_CANONICAL.get(normalizedLookupKey)
    || ACTIVITY_TYPE_VALUE_TO_CANONICAL.get(normalizedLookupKey)
    || activityType;
};

const toNormalizedActivityTypeLookupKey = (activityType: string): string => {
  const normalizedType = normalizeActivityType(activityType as ActivityTypes);

  return typeof normalizedType === 'string' ? normalizedType.trim().toLowerCase() : '';
};

const resolveActivityTypeInput = (
  activityTypeInput: ActivityTypes | string | number | null | undefined
): ActivityTypes => {
  if (typeof activityTypeInput === 'number' && Number.isFinite(activityTypeInput)) {
    const byNumericIndex = (ActivityTypes as unknown as Record<number, string>)[activityTypeInput];

    if (typeof byNumericIndex === 'string' && byNumericIndex.trim().length > 0) {
      return normalizeActivityType(byNumericIndex as ActivityTypes);
    }
  }

  if (typeof activityTypeInput === 'string' && activityTypeInput.trim().length > 0) {
    return normalizeActivityType(activityTypeInput as ActivityTypes);
  }

  if (typeof activityTypeInput === 'string') {
    return activityTypeInput as ActivityTypes;
  }

  return ActivityTypes.Other;
};

const LEGACY_HIDDEN_SPEED_SUMMARY_TYPES = new Set<ActivityTypes>([
    ActivityTypes.Climbing, ActivityTypes.RockClimbing, ActivityTypes['Indoor Climbing'],
    ActivityTypes.Bouldering, ActivityTypes.FloorClimbing,
  ]);

/** Applies the library's display hint only to automatic summaries, never stored data. */
export function shouldHideDefaultSpeedSummary(activityTypes: readonly unknown[]): boolean {
  const hiddenHint = (ActivityTypesHelper as typeof ActivityTypesHelper & {
    hiddenDisplayDataTypesToUseForActivityType?: (type: ActivityTypes) => string[];
  }).hiddenDisplayDataTypesToUseForActivityType;

  return activityTypes.length > 0 && activityTypes.every(value => {
    const type = resolveActivityTypeInput(value as ActivityTypes);
    const hidden = hiddenHint?.call(ActivityTypesHelper, type);

    return hidden ? hidden.includes(DataSpeed.type) || hidden.includes(DataPace.type) : LEGACY_HIDDEN_SPEED_SUMMARY_TYPES.has(type);
  });
}

export const resolvePreferredSpeedDerivedAverageTypesForActivity = (
  activityTypeInput: ActivityTypes | string | number | null | undefined
): string[] => {
  const activityType = resolveActivityTypeInput(activityTypeInput);
  const metrics = ActivityTypesHelper.averageSpeedDerivedDataTypesToUseForActivityType(activityType) || [];
  const hasPaceMetric = metrics.includes(DataPaceAvg.type);
  const hasSwimPaceMetric = metrics.includes(DataSwimPaceAvg.type);

  // Intentional app-side exception vs sports-lib default derived families:
  // when both pace/swim-pace and speed are available (e.g. Trail Running),
  // summary defaults keep pace-family metrics and suppress speed-family defaults.
  if (hasPaceMetric || hasSwimPaceMetric) {
    return metrics.filter((type) => {
      return type !== DataSpeedAvg.type && type !== DataGradeAdjustedSpeedAvg.type;
    });
  }

  return metrics;
};

export const resolvePreferredSpeedDerivedAverageTypeForActivity = (
  activityTypeInput: ActivityTypes | string | number | null | undefined
): string | null => {
  const speedDerivedTypes = resolvePreferredSpeedDerivedAverageTypesForActivity(activityTypeInput);

  if (!speedDerivedTypes.length) {
    return null;
  }

  const preferredOrder = [DataPaceAvg.type, DataSwimPaceAvg.type, DataSpeedAvg.type];

  for (const preferredType of preferredOrder) {
    if (speedDerivedTypes.includes(preferredType)) {
      return preferredType;
    }
  }

  return speedDerivedTypes[0];
};

export const getDefaultSummaryStatTypes = (
  activityTypes: ActivityTypes[],
  summariesSettings?: SummaryStatsSettingsLike | null
): string[] => {
  const normalizedActivityTypes = activityTypes
    .map((activityType) => normalizeActivityType(activityType));

  const normalizedActivityTypeLookupKeys = new Set(
    normalizedActivityTypes
      .map((activityType) => toNormalizedActivityTypeLookupKey(activityType))
      .filter((activityType) => !!activityType)
  );

  const configuredAscentExclusionKeys = new Set(
    (summariesSettings?.removeAscentForEventTypes || [])
      .map((activityType) => toNormalizedActivityTypeLookupKey(activityType))
      .filter((activityType) => !!activityType)
  );

  const configuredDescentExclusionKeys = new Set(
    (summariesSettings?.removeDescentForEventTypes || [])
      .map((activityType) => toNormalizedActivityTypeLookupKey(activityType))
      .filter((activityType) => !!activityType)
  );

  const shouldExcludeAscentFromSettings = Array
    .from(configuredAscentExclusionKeys)
    .some((activityType) => normalizedActivityTypeLookupKeys.has(activityType));

  const shouldExcludeDescentFromSettings = Array
    .from(configuredDescentExclusionKeys)
    .some((activityType) => normalizedActivityTypeLookupKeys.has(activityType));

  const hideDefaultSpeed = shouldHideDefaultSpeedSummary(normalizedActivityTypes);

  const speedDerivedAverageTypes = normalizedActivityTypes.reduce((speedMetricsAccu: string[], activityType: ActivityTypes) => {
    const metrics = shouldHideDefaultSpeedSummary([activityType]) ? [] : resolvePreferredSpeedDerivedAverageTypesForActivity(activityType);

    return [...new Set([...speedMetricsAccu, ...(metrics || [])]).values()];
  }, [] as string[]);

  const hasSpeedActivity = speedDerivedAverageTypes.includes(DataSpeedAvg.type)
    || speedDerivedAverageTypes.includes(DataGradeAdjustedSpeedAvg.type);

  const hasPaceActivity = speedDerivedAverageTypes.includes(DataPaceAvg.type)
    || speedDerivedAverageTypes.includes(DataGradeAdjustedPaceAvg.type);

  const gradeAdjustedSpeedSet = new Set(EVENT_SUMMARY_GRADE_ADJUSTED_SPEED_TYPES);
  const gradeAdjustedPaceSet = new Set(EVENT_SUMMARY_GRADE_ADJUSTED_PACE_TYPES);
  const terrainSummaryStatTypes = new Set(EVENT_SUMMARY_TERRAIN_STAT_TYPES);
  const shouldExcludeTerrainSummary = AppEventUtilities.shouldExcludeTerrainSummary(normalizedActivityTypes);

  return EVENT_SUMMARY_DEFAULT_STAT_TYPES.reduce((statsAccu: string[], statType: string) => {
    if (hideDefaultSpeed && statType === DataEffortPace.type) return statsAccu;

    if (statType === DataAscent.type) {
      if (
        AppEventUtilities.shouldExcludeAscent(normalizedActivityTypes)
        || shouldExcludeAscentFromSettings
      ) {
        return statsAccu;
      }
    }

    if (statType === DataDescent.type) {
      if (
        AppEventUtilities.shouldExcludeDescent(normalizedActivityTypes)
        || shouldExcludeDescentFromSettings
      ) {
        return statsAccu;
      }
    }

    if (terrainSummaryStatTypes.has(statType) && shouldExcludeTerrainSummary) {
      return statsAccu;
    }

    if (gradeAdjustedSpeedSet.has(statType) && !hasSpeedActivity) {
      return statsAccu;
    }

    if (gradeAdjustedPaceSet.has(statType) && !hasPaceActivity) {
      return statsAccu;
    }

    if (statType === DataSpeedAvg.type) {
      if (hideDefaultSpeed) return statsAccu;

      const activityAwareGradeAdjustedTypes: string[] = [
        ...(hasSpeedActivity ? EVENT_SUMMARY_GRADE_ADJUSTED_SPEED_TYPES : []),
        ...(hasPaceActivity ? EVENT_SUMMARY_GRADE_ADJUSTED_PACE_TYPES : []),
      ].filter((type) => !shouldExcludeTerrainSummary || !terrainSummaryStatTypes.has(type));

      return [...new Set([...statsAccu, ...speedDerivedAverageTypes, ...activityAwareGradeAdjustedTypes]).values()];
    }

    return [...new Set([...statsAccu, statType]).values()];
  }, [] as string[]);
};
