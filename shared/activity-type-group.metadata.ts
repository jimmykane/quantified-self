import { WALKING_ACTIVITY_TYPE_GROUP } from './activity-type-compatibility';
import {
  ActivityTypeGroups,
  type ActivityTypeGroup,
  ActivityTypes,
  ActivityTypesHelper,
} from '@sports-alliance/sports-lib';

export interface ActivityTypeGroupMetadata {
  id: ActivityTypeGroup;
  label: string;
  aliases: string[];
  ambiguous: boolean;
}

export interface ActivityTypeGroupCatalogEntry extends ActivityTypeGroupMetadata {
  activityTypes: ActivityTypes[];
}

const CanonicalActivityTypeValues = new Set<string>(Object.values(ActivityTypes));

function isCanonicalActivityType(value: string): value is ActivityTypes {
  return CanonicalActivityTypeValues.has(value);
}

const ActivityTypeGroupMetadataMap: Record<ActivityTypeGroup, ActivityTypeGroupMetadata> = {
  ...{
    [WALKING_ACTIVITY_TYPE_GROUP]: {
      id: WALKING_ACTIVITY_TYPE_GROUP as ActivityTypeGroup,
      label: 'Walking',
      aliases: ['walking', 'walking group', 'walking family', 'walking activities'],
      ambiguous: true,
    },
  },
  [ActivityTypeGroups.RunningGroup]: {
    id: ActivityTypeGroups.RunningGroup,
    label: 'Running',
    aliases: ['running', 'running group', 'running family', 'running activities', 'all running activities'],
    ambiguous: true,
  },
  [ActivityTypeGroups.TrailRunningGroup]: {
    id: ActivityTypeGroups.TrailRunningGroup,
    label: 'Trail Running',
    aliases: ['trail running', 'trail running group', 'trail running family', 'trail running activities'],
    ambiguous: true,
  },
  [ActivityTypeGroups.CyclingGroup]: {
    id: ActivityTypeGroups.CyclingGroup,
    label: 'Cycling',
    aliases: ['cycling', 'cycling group', 'cycling family', 'cycling activities'],
    ambiguous: true,
  },
  [ActivityTypeGroups.MountainBikingGroup]: {
    id: ActivityTypeGroups.MountainBikingGroup,
    label: 'Mountain Biking',
    aliases: ['mountain biking', 'mountain biking group', 'mountain biking family', 'mountain biking activities', 'mtb', 'mtb group', 'mtb family'],
    ambiguous: true,
  },
  [ActivityTypeGroups.SwimmingGroup]: {
    id: ActivityTypeGroups.SwimmingGroup,
    label: 'Swimming',
    aliases: ['swimming', 'swimming group', 'swimming family', 'swimming activities'],
    ambiguous: true,
  },
  [ActivityTypeGroups.PerformanceGroup]: {
    id: ActivityTypeGroups.PerformanceGroup,
    label: 'Performance',
    aliases: ['performance', 'performance group', 'performance sports'],
    ambiguous: false,
  },
  [ActivityTypeGroups.IndoorSportsGroup]: {
    id: ActivityTypeGroups.IndoorSportsGroup,
    label: 'Indoor Sports',
    aliases: [
      'indoor sports',
      'indoor sports group',
      'indoor sports family',
      'indoorsports',
      'indoor type',
      'indoor types',
      'indoor activity',
      'indoor activities',
      'indoor activity type',
      'indoor activity types',
    ],
    ambiguous: false,
  },
  [ActivityTypeGroups.OutdoorAdventuresGroup]: {
    id: ActivityTypeGroups.OutdoorAdventuresGroup,
    label: 'Outdoor Adventures',
    aliases: ['outdoor adventures', 'outdoor adventures group', 'outdoor adventures family', 'outdooradventures'],
    ambiguous: false,
  },
  [ActivityTypeGroups.WinterSportsGroup]: {
    id: ActivityTypeGroups.WinterSportsGroup,
    label: 'Winter Sports',
    aliases: ['winter sports', 'winter sports group', 'winter sports family', 'wintersports'],
    ambiguous: false,
  },
  [ActivityTypeGroups.SkatingGroup]: {
    id: ActivityTypeGroups.SkatingGroup,
    label: 'Skating',
    aliases: ['skating', 'skating group', 'skating family', 'skating activities', 'inline skating'],
    ambiguous: true,
  },
  [ActivityTypeGroups.AerialSportsGroup]: {
    id: ActivityTypeGroups.AerialSportsGroup,
    label: 'Aerial Sports',
    aliases: ['aerial sports', 'aerial sport', 'aerial sports group', 'aerial sports family', 'flying sports'],
    ambiguous: false,
  },
  [ActivityTypeGroups.MotorizedGroup]: {
    id: ActivityTypeGroups.MotorizedGroup,
    label: 'Motorized',
    aliases: ['motorized', 'motorized group', 'motorized family', 'motorized activities', 'motor sports'],
    ambiguous: false,
  },
  [ActivityTypeGroups.AdaptiveMobilityGroup]: {
    id: ActivityTypeGroups.AdaptiveMobilityGroup,
    label: 'Adaptive Mobility',
    aliases: ['adaptive mobility', 'adaptive mobility group', 'adaptive mobility family', 'adaptive mobility activities'],
    ambiguous: false,
  },
  [ActivityTypeGroups.WaterSportsGroup]: {
    id: ActivityTypeGroups.WaterSportsGroup,
    label: 'Water Sports',
    aliases: ['water sports', 'water sports group', 'water sports family', 'watersports'],
    ambiguous: false,
  },
  [ActivityTypeGroups.DivingGroup]: {
    id: ActivityTypeGroups.DivingGroup,
    label: 'Diving',
    aliases: ['diving', 'diving group', 'diving family', 'diving activities'],
    ambiguous: true,
  },
  [ActivityTypeGroups.TeamRacketGroup]: {
    id: ActivityTypeGroups.TeamRacketGroup,
    label: 'Team Racket',
    aliases: ['team racket', 'team racket group', 'team racket family', 'teamracket'],
    ambiguous: false,
  },
  [ActivityTypeGroups.UnspecifiedGroup]: {
    id: ActivityTypeGroups.UnspecifiedGroup,
    label: 'Unspecified',
    aliases: [],
    ambiguous: false,
  },
};

function normalizeActivityTypeGroupLookupKey(value: string): string {
  return value.toLowerCase().replace(/[\s_-]/g, '');
}

export function getActivityTypeGroupMetadata(activityTypeGroup: ActivityTypeGroup): ActivityTypeGroupMetadata {
  return ActivityTypeGroupMetadataMap[activityTypeGroup];
}

export function getActivityTypeGroupMetadataList(): ActivityTypeGroupMetadata[] {
  return [...new Set(Object.values(ActivityTypeGroups))]
    .map(group => ActivityTypeGroupMetadataMap[group]);
}

export function getActivityTypeGroupLabel(activityTypeGroup: ActivityTypeGroup): string {
  return getActivityTypeGroupMetadata(activityTypeGroup)?.label || String(activityTypeGroup);
}

export function isAmbiguousActivityTypeGroup(activityTypeGroup: ActivityTypeGroup): boolean {
  return Boolean(getActivityTypeGroupMetadata(activityTypeGroup)?.ambiguous);
}

export function resolveActivityTypeGroup(value: unknown): ActivityTypeGroup | null {
  if (value === null || value === undefined) {
    return null;
  }

  const raw = String(value).trim();

  if (!raw) {
    return null;
  }

  const normalizedRaw = normalizeActivityTypeGroupLookupKey(raw);

  const directIdMatch = (Object.values(ActivityTypeGroups) as ActivityTypeGroup[])
    .find(activityTypeGroup => normalizeActivityTypeGroupLookupKey(activityTypeGroup) === normalizedRaw);

  if (directIdMatch) {
    return directIdMatch;
  }

  for (const [enumKey, enumValue] of Object.entries(ActivityTypeGroups) as Array<[string, ActivityTypeGroup]>) {
    const metadata = getActivityTypeGroupMetadata(enumValue);

    const searchValues = [
      enumKey,
      metadata?.label || enumValue,
      ...(metadata?.aliases || []),
    ];

    if (searchValues.some(candidate => normalizeActivityTypeGroupLookupKey(candidate) === normalizedRaw)) {
      return enumValue;
    }
  }

  return null;
}

export function getActivityTypesForGroup(activityTypeGroup: ActivityTypeGroup): ActivityTypes[] {
  const canonicalActivityTypes = ActivityTypesHelper.getActivityTypesAsUniqueArray()
    .filter(isCanonicalActivityType);

  return [...new Set(canonicalActivityTypes)]
    .filter(activityType => ActivityTypesHelper.getActivityGroupForActivityType(activityType) === activityTypeGroup)
    .sort((left, right) => left.localeCompare(right));
}

export function getActivityTypeGroupCatalog(): ActivityTypeGroupCatalogEntry[] {
  return getActivityTypeGroupMetadataList().map(metadata => ({
    ...metadata,
    activityTypes: getActivityTypesForGroup(metadata.id),
  }));
}

export function isIndoorActivityType(activityType: ActivityTypes): boolean {
  return ActivityTypesHelper.isIndoorActivityType(activityType);
}
