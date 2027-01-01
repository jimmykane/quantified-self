import { WALKING_ACTIVITY_TYPE_GROUP } from '@shared/activity-type-compatibility';
import { ActivityTypeGroups, ActivityTypes, ActivityTypesHelper, type ActivityTypeGroup } from '@sports-alliance/sports-lib';

export const AppActivityTypeGroupColors: Record<ActivityTypeGroup, string> = {
    ...{ [WALKING_ACTIVITY_TYPE_GROUP]: '#55D781' },
  [ActivityTypeGroups.RunningGroup]: '#FDD300',
  [ActivityTypeGroups.TrailRunningGroup]: '#c7ef0c',
  [ActivityTypeGroups.CyclingGroup]: '#FF7C3B',
  [ActivityTypeGroups.MountainBikingGroup]: '#B6C83A',
  [ActivityTypeGroups.SwimmingGroup]: '#40C4FF',
  [ActivityTypeGroups.PerformanceGroup]: '#AFE443',
  [ActivityTypeGroups.IndoorSportsGroup]: '#FF467E',
  [ActivityTypeGroups.OutdoorAdventuresGroup]: '#55D781',
  [ActivityTypeGroups.WinterSportsGroup]: '#6289FE',
  [ActivityTypeGroups.SkatingGroup]: '#7C83FD',
  [ActivityTypeGroups.AerialSportsGroup]: '#BA68C8',
  [ActivityTypeGroups.MotorizedGroup]: '#546E7A',
  [ActivityTypeGroups.AdaptiveMobilityGroup]: '#26A69A',
  [ActivityTypeGroups.WaterSportsGroup]: '#59C7FE',
  [ActivityTypeGroups.DivingGroup]: '#72E3DE',
  [ActivityTypeGroups.TeamRacketGroup]: '#9A7DEA',
  [ActivityTypeGroups.UnspecifiedGroup]: '#A3ADB0',
};

export function resolveActivityTypeVisualGroup(activityType: ActivityTypes): ActivityTypeGroup {
  return activityType === ActivityTypes.Trekking
    ? ActivityTypeGroups.OutdoorAdventuresGroup
    : ActivityTypesHelper.getActivityGroupForActivityType(activityType);
}

export function resolveActivityTypeColor(activityType: ActivityTypes): string {
  return AppActivityTypeGroupColors[resolveActivityTypeVisualGroup(activityType)];
}
