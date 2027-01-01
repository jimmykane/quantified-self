import type { WorkoutPowerSettingsV1 } from '@shared/workout-power-settings';
import type { ActivityDateRangeNavigation } from '../helpers/activity-date-range.helper';
import type { DashboardChartLibrarySeen } from '../helpers/dashboard-chart-library-revision.helper';
import type { DashboardChartType } from '../helpers/dashboard-special-chart-types';
import {
  User,
  ChartThemes,
  UserChartSettingsInterface,
  UserMyTracksSettingsInterface,
  UserSettingsInterface,
  ActivityTypes,
  UserAppSettingsInterface,
  UserDashboardSettingsInterface,
  UserMapSettingsInterface,
  DateRanges,
  TileChartSettingsInterface,
  TileMapSettingsInterface,
  UserServiceMetaInterface,
} from '@sports-alliance/sports-lib';
import { Timestamp } from 'app/firebase/firestore';
import { StripeRole } from './stripe-role.model';
import { AppThemePreference } from './app-theme-preference.type';
import { AppDateValue } from './app-date-value.type';
import { ActivitySyncRouteId } from '@shared/activity-sync-routes';
import { RouteDeliverySyncRouteId } from '@shared/route-delivery-sync-routes';
import { ServiceConnectionMetaFields } from '@shared/service-connection';
import type { TrainingSettings } from '@shared/derived-metrics';
import { HEALTH_METRIC_IDS, type HealthMetricId } from '@shared/health';
import type { TrainingDestinationId, TrainingSportId } from '@shared/training-disciplines';

import type { AppFormatLocalePreference } from '../shared/adapters/app-locale';
import type { SuuntoSwimmingGuideSettings } from '@shared/suunto-swimming-guide-settings';

export type AppMapStyleName = 'default' | 'satellite' | 'outdoors';

export type AppMyTracksTripSortDirection = 'asc' | 'desc';

export interface AppMapSettingsInterface extends UserMapSettingsInterface {
    mapStyle?: AppMapStyleName;
    assistantMapStyle?: AppMapStyleName;
    is3D?: boolean;
}

export interface AppMyTracksSettings extends UserMyTracksSettingsInterface {
    is3D?: boolean;
    activityTypes?: ActivityTypes[];
    mapStyle?: 'default' | 'satellite' | 'outdoors';
    showJumpHeatmap?: boolean;
    tripSortDirection?: AppMyTracksTripSortDirection;
    startDate?: number | null;
    endDate?: number | null;
}

export type AppDashboardSleepTrendRange = '14d' | '30d' | '90d' | '1y';

export const APP_HEALTH_WORKSPACE_RANGES = ['today', '14d', '30d', '90d', '1y'] as const;

export type AppHealthWorkspaceRange = typeof APP_HEALTH_WORKSPACE_RANGES[number];

export const APP_HEALTH_WORKSPACE_SAMPLE_RANGE: AppHealthWorkspaceRange = '90d';
export const APP_HEALTH_WORKSPACE_SAMPLE_MAX_DAYS = 90;

export type AppHealthWorkspaceMetric = 'sleep' | HealthMetricId;

export const APP_HEALTH_WORKSPACE_METRICS: readonly AppHealthWorkspaceMetric[] = [
    'sleep',
    ...Object.values(HEALTH_METRIC_IDS),
];

export interface AppHealthWorkspaceSettingsInterface {
    metric?: AppHealthWorkspaceMetric;
    range?: AppHealthWorkspaceRange;
    /** Display-only source choices, independent of explorer filters and metric calculations. */
    highlightSources?: AppHealthHighlightSources;
    /** Explicit source/reading pins for overview metrics; missing data never selects a replacement. */
    metricSources?: AppHealthMetricSources;
}

export type AppHealthMetricSources = Partial<Record<AppHealthWorkspaceMetric, string>>;

export const APP_HEALTH_HIGHLIGHT_IDS = ['sleep', 'heart_rate', 'heart_rate_variability'] as const;

export type AppHealthHighlightId = typeof APP_HEALTH_HIGHLIGHT_IDS[number];

export type AppHealthHighlightSources = Partial<Record<AppHealthHighlightId, string>>;

export interface AppDashboardHealthMetricSettings {
    metric: AppHealthWorkspaceMetric;
    range: AppHealthWorkspaceRange;
    sourceKey?: string;
}

export interface AppDashboardSleepTrendSettingsInterface {
    range?: AppDashboardSleepTrendRange;
}

export type AppDashboardAutoTileId =
    | 'activityCalendar'
    | 'sleepTrend'
    | 'curatedRecoveryNow'
    | 'curatedForm'
    | 'curatedFreshnessForecast'
    | 'curatedIntensityDistribution'
    | 'curatedEfficiencyTrend'
    | 'curatedCriticalPower'
    | 'curatedWPrime'
    | 'curatedMaximumPower'
    | 'curatedDurability'
    | 'powerCurve'
    | 'runningPowerCurve'
    | 'routePreview'
    | 'kpiAcwr'
    | 'kpiRampRate'
    | 'kpiMonotonyStrain'
    | 'kpiLoadStatus'
    | 'kpiFormNow'
    | 'kpiFitnessCtl'
    | 'kpiFatigueAtl'
    | 'kpiFitnessTrend'
    | 'kpiFatigueTrend'
    | 'kpiRecoveryDebt'
    | 'kpiFormPlus7d'
    | 'kpiTrainingBalance'
    | 'kpiEasyPercent'
    | 'kpiHardPercent'
    | 'kpiEfficiencyDelta4w';

export type AppDashboardAutoTileStateValue = 'added' | 'dismissed';

export interface AppDashboardAutoTileState {
    state: AppDashboardAutoTileStateValue;
    addedAt?: number;
    dismissedAt?: number;
    lastQualifiedAt?: number;
    source?: string;
}

export type AppDashboardAutoTiles = Partial<Record<AppDashboardAutoTileId, AppDashboardAutoTileState>>
    & Record<string, AppDashboardAutoTileState | undefined>;

export type AppDashboardActionPromptId =
    | 'enableNotifications'
    | 'unitSetup'
    | 'firstActivityUpload'
    | 'connectActivityService'
    | 'enableActivityAutoSync'
    | 'backfillGarminSleep'
    | 'reconnectSuuntoService'
    | 'suuntoRouteCatchUp'
    | 'garminRoutePermission'
    | 'enableRouteDeliveryAutoSync';

export type AppDashboardActionPromptStateValue = 'dismissed';

export interface AppDashboardActionPromptState {
    state: AppDashboardActionPromptStateValue;
    dismissedAt?: number;
    source?: string;
}

export type AppDashboardActionPrompts = Partial<Record<AppDashboardActionPromptId, AppDashboardActionPromptState>>
    & Record<string, AppDashboardActionPromptState | undefined>;

export type AppDashboardTileEventFilterRange =
    'thisWeek'
    | 'thisMonth'
    | 'lastMonth'
    | '7d'
    | '14d'
    | '30d'
    | '90d'
    | '1y'
    | '2y'
    | '3y'
    | '4y'
    | 'all';

export interface AppDashboardEventTableFiltersInterface {
    searchTerm: string | null;
    dateRange: DateRanges;
    startDate: number | null;
    endDate: number | null;
    rangeNavigation?: ActivityDateRangeNavigation | null;
    activityTypes: ActivityTypes[];
    includeMergedEvents: boolean;
}

export interface AppDashboardTileEventFiltersInterface {
    range?: AppDashboardTileEventFilterRange;
    activityTypes?: ActivityTypes[];
}

export type AppDashboardDerivedChartRange = '8w' | '12w' | '6m' | '1y' | 'all';

export type AppDashboardFormTimelineWindow = 'w' | 'm' | 'y';

export type AppDashboardPowerCurveCompareMode = 'latest' | 'best30d' | 'best90d';

export interface AppDashboardChartTileDisplaySettingsInterface {
    calendarView?: 'month' | '30d';
    derivedChartRange?: AppDashboardDerivedChartRange;
    formTimelineWindow?: AppDashboardFormTimelineWindow;
    powerCurveCompareMode?: AppDashboardPowerCurveCompareMode;
    /** Exact capacity activity type or durability comparison context; never combines sports. */
    performanceContext?: string;
}

export interface AppDashboardChartTileSettingsInterface extends Omit<TileChartSettingsInterface, 'chartType'> {
    chartType: DashboardChartType;
    eventFilters?: AppDashboardTileEventFiltersInterface;
    healthMetric?: AppDashboardHealthMetricSettings;
    healthSection?: 'health' | 'trainingState';
    displaySettings?: AppDashboardChartTileDisplaySettingsInterface;
}

export type AppDashboardMapTileSource = 'events' | 'routes';

export interface AppDashboardMapTileSettingsInterface extends TileMapSettingsInterface {
    mapSource?: AppDashboardMapTileSource;
    mapStyle?: AppMapStyleName;
    showRouteEndpointMarkers?: boolean;
    eventFilters?: AppDashboardTileEventFiltersInterface;
}

export interface AppDashboardSettingsInterface extends UserDashboardSettingsInterface {
    hiddenSections?: import('../helpers/dashboard-tile-section.helper').DashboardTileLaneKey[];
    includeMergedEvents?: boolean;
    showTodaySummary?: boolean;
    today?: AppDashboardTodaySettings;
    dismissedCuratedRecoveryNowTile?: boolean;
    calendarDayContextLayoutVersion?: number;
    sleepTrend?: AppDashboardSleepTrendSettingsInterface;
    hrvTrend?: AppDashboardSleepTrendSettingsInterface;
    autoTiles?: AppDashboardAutoTiles;
    eventTableFilters?: AppDashboardEventTableFiltersInterface;
}

export type DashboardTodayMetricId = 'load' | 'sleep' | 'hrv' | 'overnight-hr' | 'weight' | 'tss' | 'ascent' | 'duration' | 'distance' | 'activities' | 'steps';

export type DashboardTodayBackground = 'ridgeline' | 'ridges' | 'contours';

export interface AppDashboardTodaySettings {
    version: 1;
    greetingBackground?: DashboardTodayBackground;
    trainingState: boolean;
    readiness: boolean;
    recovery: boolean;
    suggestion: boolean;
    /** Recorded activity rows; opt-in for both new and existing profiles. */
    recordedActivities?: boolean;
    metrics: DashboardTodayMetricId[];
}

export type AppEventLapSportFamily = 'running' | 'cycling' | 'swimming' | 'other';

export interface AppEventDetailsSettingsInterface {
    lapTableColumnsBySportFamily?: Partial<Record<AppEventLapSportFamily, string[]>>;
}

export interface AppChartSettingsInterface extends Omit<UserChartSettingsInterface, 'theme' | 'extraMaxForPower' | 'extraMaxForPace'> {
    showPerformanceCharts?: boolean;
    eventLineContinuity?: import('../helpers/event-chart-line-continuity.helper').EventLineContinuitySettings;
    theme?: ChartThemes;
    fillOpacityVersion?: number;
    syncChartHoverToMap?: boolean;
    eventChartOverlayDataTypeByPrimary?: Record<string, string>;
    colorAltitudeByGrade?: boolean;
    colorIntensityZoneLines?: boolean;
    useDistinctComparisonLinePatterns?: boolean;
    showSwimLengths: boolean;
}

export interface AppAppSettingsInterface extends UserAppSettingsInterface {
    lastSeenChangelogDate?: AppDateValue;
    dashboardChartLibrarySeen?: DashboardChartLibrarySeen;
    themePreference?: AppThemePreference;
    unitSetupCompleted?: boolean;
    dashboardActionPrompts?: AppDashboardActionPrompts;
    notificationInvitation?: import('../helpers/notification-invitation.helper').NotificationInvitation;
    trainingWorkspace?: TrainingWorkspacePreferences;
    dailyWorkoutSuggestion?: import('@shared/daily-workout-suggestion').DailyWorkoutSuggestionPreferences;
    dailyWorkoutDelivery?: import('../helpers/daily-workout-delivery.helper').DailyWorkoutDeliveryPreferences;
    healthWorkspace?: AppHealthWorkspaceSettingsInterface;
    timelineNotes?: { showOnCharts?: boolean };
    formatLocale?: AppFormatLocalePreference;
}

export interface TrainingWorkspacePreferences {
    preferredDestination?: TrainingDestinationId;
    /** Last explicitly selected Training Plans browse scope; unrelated to plan activation. */
    plansView?: 'plans' | 'standalone';
    /** Null selects automatic shortcuts; an array pins a canonical one-to-four sport set. */
    sportShortcuts?: TrainingSportId[] | null;
}

export interface ActivitySyncRouteSettingsInterface {
    enabled?: boolean;
}

export interface RouteDeliverySyncRouteSettingsInterface {
    enabled?: boolean;
}

export interface ServiceSyncSettingsInterface {
    activitySyncRoutes?: Partial<Record<ActivitySyncRouteId, ActivitySyncRouteSettingsInterface>>;
    routeDeliverySyncRoutes?: Partial<Record<RouteDeliverySyncRouteId, RouteDeliverySyncRouteSettingsInterface>>;
}

export interface AppDeviceDisplaySettingsInterface {
    deviceColorByName?: Record<string, string>;
}

export interface AppUserServiceMetaInterface extends UserServiceMetaInterface, ServiceConnectionMetaFields {
    /** Server-owned Garmin/Wahoo activity history request expiry; a UI hint, not provider authority. */
    historyImportLeaseExpiresAt?: number;
    didLastRouteImport?: AppDateValue;
    queuedRoutesFromLastRouteImportCount?: number;
    skippedRoutesFromLastRouteImportCount?: number;
    failedRoutesFromLastRouteImportCount?: number;
    failedRouteImportProviderCount?: number;
    totalRoutesFromLastRouteImportCount?: number;
    routeImportStatesByProviderSourceKey?: Array<{
        sourceKey: string;
        providerUserId: string;
        didLastRouteImport?: AppDateValue;
        queuedCount?: number;
        skippedCount?: number;
        failureCount?: number;
        totalCount?: number;
        updatedAt?: AppDateValue;
    }>;
    routeImportStatesByProviderUserId?: Record<string, {
        didLastRouteImport?: AppDateValue;
        queuedCount?: number;
        skippedCount?: number;
        failureCount?: number;
        totalCount?: number;
        updatedAt?: AppDateValue;
    } | undefined>;
}

export interface AppUserSettingsInterface extends UserSettingsInterface {
    workoutPower?: WorkoutPowerSettingsV1;
    suuntoSwimmingGuide?: SuuntoSwimmingGuideSettings;
    myTracksSettings?: AppMyTracksSettings;
    mapSettings?: AppMapSettingsInterface;
    dashboardSettings?: AppDashboardSettingsInterface;
    eventDetailsSettings?: AppEventDetailsSettingsInterface;
    appSettings?: AppAppSettingsInterface;
    serviceSyncSettings?: ServiceSyncSettingsInterface;
    deviceDisplaySettings?: AppDeviceDisplaySettingsInterface;
    trainingSettings?: TrainingSettings;
}

export interface AppUserInterface extends User {
    demoAccount?: import('@shared/admin-demo').DemoAccount;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    emailVerified?: boolean;
    acceptedTos?: boolean;
    acceptedMarketingPolicy?: boolean;
    hasSubscribedOnce?: boolean;
    onboardingCompleted?: boolean;
    claimsUpdatedAt?: Timestamp | null;
    settings?: AppUserSettingsInterface;
    stripeRole?: StripeRole | null;
    complimentaryProUntil?: number;
    basicRetirementCompleted?: boolean;
    gracePeriodUntil?: { seconds: number, nanoseconds: number } | { toDate: () => Date; toMillis?: () => number } | Date | number | null;
    admin?: boolean;
    impersonatedBy?: string;
}
