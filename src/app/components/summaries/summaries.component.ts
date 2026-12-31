import { dashboardTileMetricKinds } from '../../helpers/dashboard-derived-dependencies.helper';
import { normalizeDashboardTodaySettings, dashboardTodayDependencies, dashboardTodaySignalVisible } from '../../helpers/dashboard-today-settings.helper';
import { DashboardTodayEditorService } from '../../services/dashboard-today-editor.service';
import type { DashboardTodayReadinessTone, DashboardTodayReadinessViewModel, DashboardTodayTrainingStateViewModel } from './today/dashboard-today-view';
import {
  isDashboardPowerCapacityChartType,
  isDashboardSleepBackedChartType,
  isDashboardHrvTrendChartType,
  isDashboardPerformanceChartType,
  DASHBOARD_DURABILITY_CHART_TYPE,
  isDashboardAcwrKpiChartType,
  isDashboardActivityCalendarChartType,
  isDashboardAerobicCapacityKpiChartType,
  isDashboardAerobicDurabilityKpiChartType,
  isDashboardEasyPercentKpiChartType,
  isDashboardEfficiencyDelta4wKpiChartType,
  isDashboardEfficiencyTrendChartType,
  isDashboardFatigueAtlKpiChartType,
  isDashboardFitnessCtlKpiChartType,
  isDashboardFreshnessForecastChartType,
  isDashboardFormChartType,
  isDashboardFormNowKpiChartType,
  isDashboardFormPlus7dKpiChartType,
  isDashboardHardPercentKpiChartType,
  isDashboardIntensityDistributionChartType,
  isDashboardKpiChartType,
  isDashboardMonotonyStrainKpiChartType,
  isDashboardPowerCurveChartType,
  isDashboardRampRateKpiChartType,
  isDashboardRecoveryNowChartType,
  isDashboardEventBackedSpecialChartType,
  isDashboardSpecialChartType,
} from '../../helpers/dashboard-special-chart-types';
import {
  normalizeDashboardPerformanceContext,
  cloneDashboardChartTileDisplaySettingsForChartType,
  normalizeDashboardChartTileDisplaySettingsForChartType,
  normalizeDashboardFormTimelineWindow,
} from '../../helpers/dashboard-chart-display-settings.helper';
import type { DerivedTrainingPowerSystemsMetricPayload } from '@shared/derived-metrics';
import type { EventRead } from '@shared/event-read';
import { AppHapticsService } from '../../services/app.haptics.service';
import { CoalescedFrameTask } from '../../helpers/coalesced-frame-task';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { dashboardHealthMetric, dashboardHealthSettings, isPrivateDashboardHealthTile } from '../../helpers/dashboard-health-tile.helper';
import type { AppDashboardHealthMetricSettings } from '../../models/app-user.interface';
import { buildReadinessHrvDisplay } from '../../helpers/readiness-hrv-display.helper';
import { formatCanonicalSleepMetricSportsLibValue } from '@shared/sports-lib-health-data';
import { SLEEP_SPORTS_LIB_METRIC_FIELDS } from '@shared/sleep';
import { personalRangeChangeState, resolveHealthChangeSourceLabel } from '../../helpers/health-change-summary.helper';
import { buildDashboardGlanceSignals } from '../../helpers/dashboard-glance.helper';
import {
  resolveDashboardFormNowContextFromPoints,
  resolveDashboardRampRateContextFromPoints,
} from '../../helpers/dashboard-derived-metrics.helper';
import {
  isDerivedMetricPendingStatus,
  type DashboardDerivedMetricStatus,
  resolveDerivedMetricsRefreshPhase,
} from '../../helpers/derived-metric-status.helper';
import { localCalendarDate } from '../../helpers/health-workspace.helper';
import { DashboardHrvService } from '../../services/dashboard-hrv.service';
import { dashboardHrvWindows, type DashboardHrvContext } from '../../helpers/dashboard-hrv-context.helper';
import { DashboardConfigurationService, cloneDashboardSettings } from '../../services/dashboard-configuration.service';
import { migrateDashboardCalendarDayContextLayout } from '../../helpers/dashboard-calendar-layout.helper';
import { DashboardChartLibraryComponent } from './dashboard-chart-library/dashboard-chart-library.component';
import { DashboardChartLibraryState } from './dashboard-chart-library/dashboard-chart-library-state.service';
import { isDashboardActivityCalendarTile } from '../../helpers/dashboard-auto-tile.helper';
import type { DashboardPreviewInput } from '../../helpers/dashboard-chart-preview.helper';
import { TimelineNotesWorkspaceComponent } from '../timeline-notes/timeline-notes-workspace.component';
import type { TimelineNoteChartContext } from '../../helpers/timeline-notes-chart.helper';
import { DOCUMENT } from '@angular/common';
import { getDateTimeFormatter } from '../../helpers/date-time-format.helper';
import { getNumberFormatter } from '../../helpers/number-format.helper';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  DoCheck,
  HostListener,
  Inject,
  inject,
  Input,
  LOCALE_ID,
  OnChanges,
  OnDestroy,
  OnInit,
  output,
  SimpleChanges,
  signal,
  viewChild,
} from '@angular/core';
import { defer, filter, firstValueFrom, map, Observable, ReplaySubject, share, Subscription, take } from 'rxjs';

import {
  User,
  AppThemes,
  TileChartSettingsInterface,
  TileSettingsInterface,
  TileTypes,
  TimeIntervals,
  ActivityTypes,
} from '@sports-alliance/sports-lib';
import { CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { AppThemeService } from '../../services/app.theme.service';

import { LoggerService } from '../../services/logger.service';

import { LoadingAbstractDirective } from '../loading/loading-abstract.directive';
import equal from 'fast-deep-equal';
import type { EventStatAggregationPreferences } from '@shared/event-stat-aggregation.types';
import {
  buildDashboardTileViewModels,
  type DashboardChartTileViewModel,
  type DashboardMapTileViewModel,
  type DashboardTileViewModel,
  isDashboardChartTileViewModel,
} from '../../helpers/dashboard-tile-view-model.helper';
import {
  buildDashboardSleepTrendContext,
  type DashboardSleepTrendWindow,
} from '../../helpers/dashboard-sleep-chart.helper';
import {
  buildDashboardReadinessSleepQueryWindow,
  buildDashboardReadinessSignalsContext,
  resolveDashboardReadinessSleepRefreshAtMs,
} from '../../helpers/dashboard-training-insights.helper';
import { buildDashboardTodaySleepStatus } from '../../helpers/dashboard-relative-date.helper';
import { buildCurrentTrainingStateContext } from '../../helpers/current-training-state.helper';
import {
  buildDashboardTodayRampCue,
  buildDashboardTodayBaselineCue,
  buildDashboardTodayHrvCue,
  resolveDashboardTodayReadinessTone,
  buildDashboardTodayLoadBars,
  buildDashboardTodayHrvRangeIndicator,
  buildDashboardTodayOvernightHeartRateBars,
  resolveDashboardTodayTrainingStateScale,
} from '../../helpers/dashboard-today-visuals.helper';
import { AppColors } from '../../services/color/app.colors';
import { AppUserService } from '../../services/app.user.service';
import { CalendarDayDetailsNavigationService } from '../../services/calendar-day-details-navigation.service';
import {
  DashboardDerivedMetricsService,
} from '../../services/dashboard-derived-metrics.service';
import { AppSleepService } from '../../services/app.sleep.service';
import type { DashboardFormPoint } from '../../helpers/dashboard-form.helper';
import {
  buildDashboardRecoveryPresentation,
  RECOVERY_NOW_REFRESH_INTERVAL_MS,
  resolveRemainingRecoverySeconds,
  type DashboardRecoveryNowContext,
} from '../../helpers/dashboard-recovery-now.helper';
import type {
  DashboardAcwrContext,
  DashboardEasyPercentContext,
  DashboardEfficiencyDelta4wContext,
  DashboardEfficiencyTrendContext,
  DashboardFreshnessForecastContext,
  DashboardFormNowContext,
  DashboardFormPlus7dContext,
  DashboardHardPercentContext,
  DashboardIntensityDistributionContext,
  DashboardMonotonyStrainContext,
  DashboardRampRateContext,
  DashboardTrainingCapacityContext,
} from '../../helpers/dashboard-derived-metrics.helper';



import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import {
  CalendarMonthPickerBottomSheetComponent,
  type CalendarMonthPickerBottomSheetData,
} from '../calendar/calendar-month-picker-bottom-sheet/calendar-month-picker-bottom-sheet.component';
import type { SleepSession } from '@shared/sleep';
import { readinessHrvObservations, resolveReadinessHrvRecentTrend, resolveReadinessHrvStability } from '@shared/readiness';
import { formatHrvStability } from '../../helpers/hrv-stability.helper';
import {
  DERIVED_METRIC_KINDS,
  type DerivedMetricKind,
  type DerivedPowerCurveMetricPayload,
  type DerivedTrainingDurabilityMetricPayload,
} from '@shared/derived-metrics';
import type { FirestoreRouteJSON } from '@shared/app-route.interface';
import type {
  AppDashboardChartTileDisplaySettingsInterface,
  AppDashboardChartTileSettingsInterface,
  AppDashboardDerivedChartRange,
  AppDashboardFormTimelineWindow,
  AppDashboardMapTileSettingsInterface,
  AppDashboardPowerCurveCompareMode,
  AppDashboardSettingsInterface,
  AppDashboardSleepTrendRange,
  AppDashboardTileEventFilterRange,
  AppDashboardTileEventFiltersInterface,
  AppUserInterface,
} from '../../models/app-user.interface';
import {
  dashboardSleepTrendRangeDays,
  type DashboardSleepTrendNavigationDirection,
  DASHBOARD_SLEEP_TREND_DEFAULT_RANGE,
  normalizeDashboardSleepTrendRange,
} from '../../helpers/dashboard-sleep-range.helper';
import {
  cloneDashboardTileEventFilters,
  isDashboardTileEventDurationRange,
  navigateDashboardTileEventWindow,
  normalizeDashboardTileEventFilters,
  resolveDashboardTileEventWindow,
  type DashboardTileEventNavigationDirection,
} from '../../helpers/dashboard-tile-event-filters.helper';

import { normalizeDashboardDerivedChartRange } from '../../helpers/dashboard-derived-chart-range.helper';
import { DashboardRefresh } from '../dashboard/dashboard-refresh';
import { freshDashboardRead, readDashboardEventSummaries, watchDashboardRead } from '../dashboard/dashboard-refresh-read';
import {
  formatDashboardGreeting,
  resolveNextDashboardGreetingBoundaryMs,
} from '../../helpers/dashboard-greeting.helper';
import { normalizeDashboardPowerCurveCompareMode } from '../../helpers/dashboard-power-curve.helper';
import {
  getDashboardPowerCurveActivityTypes,
  resolveDashboardPowerCurveTileDisplayScope,
} from '../../helpers/dashboard-power-curve-scope.helper';
import {
  getSparseEqualWidthDashboardGridLayout,
  type SparseEqualWidthDashboardGridLayout,
  getTrailingDashboardGridPlaceholderCount,
} from '../../helpers/dashboard-grid-layout.helper';
import {
  DASHBOARD_TILE_SECTION_ORDER,
  type DashboardTileSectionId,
  getDashboardTileSectionDefinition,
  normalizeDashboardHiddenSections,
  orderDashboardTilesByIntentSections,
  resolveDashboardTileLaneKey,
  resolveDashboardTileSection,
} from '../../helpers/dashboard-tile-section.helper';
import { AppEventService } from '../../services/app.event.service';
import { AppRouteService } from '../../services/app.route.service';
import { WhereFilterOp } from 'firebase/firestore';

interface DashboardDerivedMetricsBanner {
  type: 'pending' | 'warning';
  title: string;
  description: string;
  showRetry: boolean;
}

function createEmptyDashboardTodayReadinessViewModel(loading = false): DashboardTodayReadinessViewModel {
  return {
    changeSignals: ['Sleep', 'HRV'].map(label => ({ id: label.toLowerCase(), label,
      sourceLabel: loading ? 'Source loading' : 'No eligible source', state: loading ? 'loading' : 'insufficient',
      statusText: loading ? 'Loading evidence' : 'Not enough comparable evidence',
      detailText: loading ? 'Waiting for the existing source reads to finish.' : 'No eligible current sleep evidence.' })),
    loading,
    awaitingSleep: !loading,
    warningText: '',
    label: loading ? 'Loading readiness…' : 'Awaiting data',
    score: null,
    scoreText: loading ? '' : '--',
    confidenceText: 'No confidence level',
    evidenceText: '0/4 signals',
    availableSignalCount: 0,
    loadText: '-- / --',
    formText: '--',
    rampText: '--',
    rampCue: null,
    scoreTone: 'neutral',
    sleepText: '--',
    sleepDurationText: null,
    sleepScore: null,
    sleepContextText: loading ? 'Loading sleep…' : 'No eligible night',
    hrvText: '--',
    hrvStatusText: 'No current HRV',
    hrvRangeStatusText: 'No current HRV',
    hrvCue: null,
    hrvCueTone: 'neutral',
    hrvRangeText: '60-day personal range',
    hrvLatestText: '',
    hrvStabilityText: null,
    hrvTone: 'neutral',
    hrvRangeIndicator: null,
    overnightHeartRateText: '--',
    overnightHeartRateReadingText: null,
    overnightHeartRateReadingKind: null,
    overnightHeartRateCue: null,
    overnightHeartRateDeviationPercent: null,
    overnightHeartRateTone: 'neutral',
    overnightHeartRateContextText: '',
    recoveryText: '--',
    recoveryRemainingPercent: null,
    recoveryFinishTimeMs: null,
    recoveryFinishText: '',
    loadBars: [],
    overnightHeartRateBars: [],
  };
}

function createEmptyDashboardTodayTrainingStateViewModel(): DashboardTodayTrainingStateViewModel {
  return {
    label: 'Awaiting data',
    caption: 'TSS-derived state is preparing',
    scalePosition: null,
    scaleTone: 'neutral',
  };
}

interface DashboardTileSectionViewModel {
  id: DashboardTileSectionId;
  label: string;
  icon: string;
  columns: number;
  hasActivityCalendar: boolean;
  hasHealthCharts: boolean;
  tiles: DashboardTileViewModel[];
  cells: DashboardTileSectionCellViewModel[];
  trailingPlaceholders: number[];
}

interface DashboardTileSectionCellViewModel {
  tile: DashboardTileViewModel;
  columns: number;
}

interface DashboardTileEventSubscriptionState {
  order: number;
}

@Component({
  selector: 'app-summaries',
  templateUrl: './summaries.component.html',
  styleUrls: ['./summaries.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
  providers: [DashboardChartLibraryState],
})

export class SummariesComponent extends LoadingAbstractDirective implements OnInit, OnDestroy, OnChanges, DoCheck {
  private static readonly desktopMinWidthMediaQuery = '(min-width: 960px)';
  private static readonly finePointerMediaQuery = '(pointer: fine)';
  private static readonly hoverMediaQuery = '(hover: hover)';
  @Input() user: User;
  @Input() eventUser: User;
  @Input() showActions: boolean;
  @Input() focusReadiness = false;
  @Input() dashboardRefreshAvailable = false;
  @Input() dashboardRefreshing = false;
  readonly refreshDashboard = output<void>();
  private readonly dashboardRefresh = inject(DashboardRefresh, { optional: true });

  public rowHeight;
  public numberOfCols: number;


  public tiles: DashboardTileViewModel[] = [];
  public kpiLaneTiles: DashboardChartTileViewModel[] = [];
  public mainGridTiles: DashboardTileViewModel[] = [];
  public mainGridSections: DashboardTileSectionViewModel[] = [];
  public calendarGridSection: DashboardTileSectionViewModel | null = null;
  public readonly hiddenCalendarSection: Pick<DashboardTileSectionViewModel, 'id' | 'label' | 'icon' | 'tiles'> = {
    ...getDashboardTileSectionDefinition('calendar'), tiles: [],
  };
  public otherGridSections: DashboardTileSectionViewModel[] = [];
  public hiddenSectionLanes: readonly string[] = [];

  get showCalendar(): boolean {
    return (this.user?.settings?.dashboardSettings?.tiles || []).some(isDashboardActivityCalendarTile)
      && !this.hiddenSectionLanes.includes('section:calendar');
  }

  public tileTypes = TileTypes;
  public readonly isDashboardActivityCalendarChartType = isDashboardActivityCalendarChartType;
  public desktopTileDragEnabled = false;
  private readonly configuration = inject(DashboardConfigurationService);
  private readonly healthSnack = inject(MatSnackBar);
  private readonly healthRoute = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dayDetailsNavigation = inject(CalendarDayDetailsNavigationService);
  private calendarReturnSubscription?: Subscription;
  private healthTileRevealed = false;
  private revealRequestedHealthTile(): void {
    const metric=this.healthRoute.snapshot.queryParamMap.get('healthMetric');

    if(this.healthTileRevealed || !metric || !this.isOwnerDashboard) return;
    const tile=this.tiles.find(item=>dashboardHealthMetric(item)===metric);

    if(!tile) return;
    this.healthTileRevealed=true;
    requestAnimationFrame(()=>{
      const target=this.documentRef.querySelector<HTMLElement>(`[data-dashboard-tile-order="${tile.order}"]`);
      target?.focus({preventScroll:true});target?.scrollIntoView({block:'center'});
      void this.router.navigate([], {relativeTo:this.healthRoute,queryParams:{healthMetric:null},queryParamsHandling:'merge',replaceUrl:true});
    });
  }
  private readonly healthHaptics = inject(AppHapticsService);
  readonly calendarSavingOrders = new Set<number>();
  private readonly calendarSaveRequests = new Map<number, object>();
  public calendarNavigationState: { view: 'month' | '30d'; anchor: string; date: string } | null = null;
  readonly healthSavingOrders = new Set<number>();
  readonly performanceSavingOrders = new Set<number>();
  private readonly performanceSaveRequests = new Map<number, object>();
  readonly library = inject(DashboardChartLibraryState);
  readonly dashboardPicker = viewChild(DashboardChartLibraryComponent);
  private readonly notesWorkspace = viewChild(TimelineNotesWorkspaceComponent);
  /** One live, owner-fenced source shared by tiles and calendar sheets. */
  readonly timelineNotes = computed<TimelineNoteChartContext | null>(() => this.notesWorkspace()?.context() ?? null);
  readonly timelineNotesStatus = computed<'loading' | 'ready' | 'error'>(() => {
    const workspace = this.notesWorkspace();

    if (!workspace || workspace.service.uid() !== this.user?.uid || workspace.loading()) return 'loading';

    return workspace.error() ? 'error' : 'ready';
  });
  public previewInput: DashboardPreviewInput = { tiles: [] };
  private librarySubscription?: Subscription;
  private libraryRefresh = Promise.resolve();
  private libraryFocusOrder: number | null = null;
  public showTodaySummary = true;
  public todayReadinessFocused = false;
  public todaySettings = normalizeDashboardTodaySettings(undefined);
  private readonly todayEditor = inject(DashboardTodayEditorService);
  private readonly destroyRef = inject(DestroyRef);
  async customizeToday(): Promise<void> {
    if (this.isOwnerDashboard
      && await this.todayEditor.open(this.user as AppUserInterface, this.destroyRef)
      && !this.destroyRef.destroyed) {
      await this.unsubscribeAndCreateCharts();
    }
  }
  public sleepTrendRange: AppDashboardSleepTrendRange = DASHBOARD_SLEEP_TREND_DEFAULT_RANGE;
  public hrvTrendRange: AppDashboardSleepTrendRange = DASHBOARD_SLEEP_TREND_DEFAULT_RANGE;
  public hrvTrendCanNavigateNewer = false;
  private hrvTrendAnchorEndMs: number | null = null;
  private hrvOwnerUID: string | null = null;
  public sleepTrendWindowLabel = 'Last 14 days';
  public sleepTrendCanNavigateOlder = true;
  public sleepTrendCanNavigateNewer = false;
  public todayDateSubtitle = '';
  public todayRestDate = '';
  public dailyWorkoutSuggestionSleepRevision = 0;
  public dailyWorkoutSuggestionSleepKey: string | null = null;
  public dailyWorkoutSuggestionTrainingKey: string | null = null;
  public todayGreeting = '';
  readonly todayDetailsExpanded = signal(true);
  private readonly focusedTodayDetailsExpanded = signal(true);

  protected get currentTodayDetailsExpanded() {
    return this.todayReadinessFocused ? this.focusedTodayDetailsExpanded : this.todayDetailsExpanded;
  }

  protected get savedTodaySummaryVisible(): boolean {
    return (this.user as AppUserInterface | undefined)?.settings?.dashboardSettings?.showTodaySummary !== false;
  }

  private todayDetailsOwnerUID: string | null = null;
  public isOwnerDashboard = false;
  public calendarSelectedDateKey: string | null = null;

  private appThemeSubscription: Subscription | null = null;
  private todayHeaderRefreshTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
  private derivedMetricsSubscription: Subscription | null = null;
  private derivedMetricsUserUID: string | null = null;
  private readonly hrvService = inject(DashboardHrvService);
  private hrvSubscription: Subscription | null = null;
  private hrvListenerKey: string | null = null;
  private hrvDisplayKey: string | null = null;
  private hrvTrend: DashboardHrvContext | null = null;
  private sleepSubscription: Subscription | null = null;
  private sleepListenerKey: string | null = null;
  private readinessSleepSubscription: Subscription | null = null;
  private readinessSleepListenerKey: string | null = null;
  private readinessSleepRefreshTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
  private sleepTrendAnchorEndMs: number | null = null;
  private tileEventSubscriptions = new Map<number, Subscription>();
  private tileEventSubscriptionStates = new Map<number, DashboardTileEventSubscriptionState>();
  private tileEventListenerKeys = new Map<number, string>();
  private tileEventQueries = new Map<string, Observable<EventRead[]>>();
  private tileEventUserUID: string | null = null;
  private tileEventAnchorEndMsByOrder = new Map<number, number | null>();
  private tileEventsByOrder: Record<number, EventRead[]> = {};
  public tileEventLoadingByOrder: Record<number, boolean> = {};
  private routePreviewSubscription: Subscription | null = null;
  private routePreviewListenerKey: string | null = null;
  private routePreviewRoutes: FirestoreRouteJSON[] = [];
  public routePreviewLoading = false;
  public darkTheme = false;
  private logger: LoggerService;
  private dashboardTileSettingsSnapshot: TileSettingsInterface[] = [];
  private readonly tileRebuild = new CoalescedFrameTask(() => {
    void this.rebuildTilesFromCurrentState();
    this.changeDetector.markForCheck();
  });
  private sleepSessions: SleepSession[] = [];
  private readinessSleepSessions: SleepSession[] = [];
  private nativeReadinessSleepSessions: readonly SleepSession[] | null = null;
  private readinessSleepStatus: 'loading' | 'ready' | 'error' = 'loading';
  private sleepTrendWindow: DashboardSleepTrendWindow | null = null;
  private derivedFormPoints: DashboardFormPoint[] | null = null;
  private derivedRecoveryNowContext: DashboardRecoveryNowContext | null = null;
  private derivedAcwrContext: DashboardAcwrContext | null = null;
  private derivedRampRateContext: DashboardRampRateContext | null = null;
  private derivedMonotonyStrainContext: DashboardMonotonyStrainContext | null = null;
  private derivedFormNowContext: DashboardFormNowContext | null = null;
  private derivedFormPlus7dContext: DashboardFormPlus7dContext | null = null;
  private derivedEasyPercentContext: DashboardEasyPercentContext | null = null;
  private derivedHardPercentContext: DashboardHardPercentContext | null = null;
  private derivedEfficiencyDelta4wContext: DashboardEfficiencyDelta4wContext | null = null;
  private derivedFreshnessForecastContext: DashboardFreshnessForecastContext | null = null;
  private derivedIntensityDistributionContext: DashboardIntensityDistributionContext | null = null;
  private derivedEfficiencyTrendContext: DashboardEfficiencyTrendContext | null = null;
  private derivedPowerCurvePayload: DerivedPowerCurveMetricPayload | null = null;
  private derivedTrainingCapacityContext: DashboardTrainingCapacityContext | null = null;
  private derivedTrainingPowerSystemsPayload: DerivedTrainingPowerSystemsMetricPayload | null = null;
  private derivedTrainingPowerSystemsStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedTrainingDurabilityPayload: DerivedTrainingDurabilityMetricPayload | null = null;
  private derivedFormStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedRecoveryNowStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedAcwrStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedRampRateStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedMonotonyStrainStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedFormNowStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedFormPlus7dStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedEasyPercentStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedHardPercentStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedEfficiencyDelta4wStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedFreshnessForecastStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedIntensityDistributionStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedEfficiencyTrendStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedPowerCurveStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedTrainingCapacityStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedTrainingDurabilityStatus: DashboardDerivedMetricStatus = 'missing';
  private derivedMetricsHydrated = false;
  private recoveryRefreshIntervalHandle: ReturnType<typeof setInterval> | null = null;
  public derivedMetricsBanner: DashboardDerivedMetricsBanner | null = null;
  public readonly todaySleepBaseColor = AppColors.Purple;
  public dashboardTodayReadiness = createEmptyDashboardTodayReadinessViewModel(true);
  public dashboardTodayTrainingState = createEmptyDashboardTodayTrainingStateViewModel();
  public dashboardGlanceSignals = buildDashboardGlanceSignals(
    createEmptyDashboardTodayReadinessViewModel(true), createEmptyDashboardTodayTrainingStateViewModel(), 'loading');
  public readonly dashboardTodayTrainingStateScaleSegments = [0, 1, 2, 3, 4, 5];

  private readonly onDocumentVisibilityChange = (): void => {
    if (this.documentRef.visibilityState !== 'visible') {
      this.clearTodayHeaderRefreshTimer();

      return;
    }

    this.refreshTodayHeaderAndSchedule();
  };

  constructor(
    private themeService: AppThemeService,
    private userService: AppUserService,
    private dashboardDerivedMetricsService: DashboardDerivedMetricsService,
    private sleepService: AppSleepService,
    private eventService: AppEventService,
    private routeService: AppRouteService,
    private dialog: MatDialog,
    private bottomSheet: MatBottomSheet,
    changeDetector: ChangeDetectorRef,
    logger: LoggerService,
    @Inject(LOCALE_ID) private locale: string,
    @Inject(DOCUMENT) private readonly documentRef: Document,
  ) {
    super(changeDetector);
    this.logger = logger;
    this.rowHeight = this.getRowHeight();
    this.numberOfCols = this.getNumberOfColumns();
    this.refreshTodayHeader(new Date());
  }

  @HostListener('window:resize', ['$event'])
  @HostListener('window:orientationchange', ['$event'])
  resizeOROrientationChange() {
    const columns = this.getNumberOfColumns();
    const rowHeight = this.getRowHeight();

    if (columns !== this.numberOfCols || rowHeight !== this.rowHeight) {
      this.numberOfCols = columns;
      this.rowHeight = rowHeight;
      this.refreshMainGridSectionLayout();
    }

    this.updateDesktopTileDragCapability();
  }

  ngOnInit() {
    this.calendarReturnSubscription = this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
    ).subscribe(() => this.restoreTodayCalendarDay());
    this.restoreTodayCalendarDay();
    this.librarySubscription = this.library.changed$.subscribe(order => {
      this.libraryFocusOrder = order;
      this.libraryRefresh = this.unsubscribeAndCreateCharts().then(() => this.changeDetector.markForCheck());
    });
    this.updateDesktopTileDragCapability();
    this.documentRef.addEventListener('visibilitychange', this.onDocumentVisibilityChange);
    this.refreshTodayHeaderAndSchedule();
  }

  async ngOnChanges(simpleChanges: SimpleChanges) {
    if (['user', 'eventUser'].some(key => simpleChanges[key] && simpleChanges[key].previousValue?.uid !== simpleChanges[key].currentValue?.uid)) {
      this.library.resetContext();
      this.calendarSelectedDateKey = null;
      this.calendarNavigationState = null;
      this.calendarSavingOrders.clear();
      this.performanceSavingOrders.clear();
      this.performanceSaveRequests.clear();
      this.calendarSaveRequests.clear();
    }

    if (simpleChanges.user || simpleChanges.eventUser) {
      this.refreshTodayHeader(new Date());
      this.migrateCalendarLayoutForOwner();
      this.restoreTodayCalendarDay();
    }

    this.syncTodaySummaryVisibility();
    this.updateDesktopTileDragCapability();

    if (
      simpleChanges.user
      || simpleChanges.eventUser
    ) {
      const previousUser = (simpleChanges.user?.previousValue ?? this.user) as User | null;
      const previousEventUser = (simpleChanges.eventUser?.previousValue ?? this.eventUser) as User | null;
      const previousDependencySnapshot = this.getDashboardInputDependencySnapshot(previousUser, previousEventUser);
      const currentDependencySnapshot = this.getDashboardInputDependencySnapshot(this.user, this.eventUser);
      const nextTileSettingsSnapshot = this.getDashboardTileSettingsSnapshot();

      const isFirstInputChange = simpleChanges.user?.firstChange === true
        || simpleChanges.eventUser?.firstChange === true
        || simpleChanges.user?.isFirstChange?.() === true
        || simpleChanges.eventUser?.isFirstChange?.() === true;

      if (
        !isFirstInputChange
        && !simpleChanges.focusReadiness
        && equal(previousDependencySnapshot, currentDependencySnapshot)
        && equal(this.dashboardTileSettingsSnapshot, nextTileSettingsSnapshot)
      ) {
        // Daily opt-in/source changes can need Training snapshots without rebuilding dashboard tiles.
        this.syncDerivedMetricsSubscription();

        return;
      }

      return this.unsubscribeAndCreateCharts();
    }

    if (simpleChanges.focusReadiness) {
      this.syncDerivedMetricsSubscription();
      this.syncReadinessSleepSubscription();
      this.refreshDashboardTodaySignals();
      this.refreshDerivedMetricsBannerState();
    }
  }

  private migrateCalendarLayoutForOwner(): void {
    const uid = this.resolveOwnDashboardUID();

    if (!uid) return;
    const settings = this.user.settings.dashboardSettings;
    const migration = migrateDashboardCalendarDayContextLayout(settings);

    if (!migration) return;
    const baseline = cloneDashboardSettings(settings);
    const migrated = { ...settings, ...migration };
    this.user.settings.dashboardSettings = migrated;
    void this.configuration.save(uid, baseline, migration).catch(error => {
      // An edit made while the migration was saving is newer than this draft.
      const current = this.user.settings.dashboardSettings as AppDashboardSettingsInterface;

      if (this.resolveOwnDashboardUID() !== uid
        || current.calendarDayContextLayoutVersion !== migration.calendarDayContextLayoutVersion
        || !equal(current.tiles, migration.tiles)) return;

      const restored: AppDashboardSettingsInterface = { ...current, tiles: baseline.tiles,
        calendarDayContextLayoutVersion: baseline.calendarDayContextLayoutVersion };

      this.user.settings.dashboardSettings = restored;
      void this.unsubscribeAndCreateCharts();
      this.healthSnack.open(error instanceof Error ? error.message : 'Could not update calendar layout.', 'Dismiss', { duration: 6000 });
    });
  }

  ngDoCheck(): void {
    this.syncTodaySummaryVisibility();
    const nextTileSettingsSnapshot = this.getDashboardTileSettingsSnapshot();

    if (equal(this.dashboardTileSettingsSnapshot, nextTileSettingsSnapshot)) {
      return;
    }

    this.dashboardTileSettingsSnapshot = nextTileSettingsSnapshot;
    void this.unsubscribeAndCreateCharts();
  }

  ngOnDestroy(): void {
    this.performanceSaveRequests.clear();
    this.performanceSavingOrders.clear();
    this.calendarReturnSubscription?.unsubscribe();
    this.tileRebuild.dispose();
    this.librarySubscription?.unsubscribe();
    this.documentRef.removeEventListener('visibilitychange', this.onDocumentVisibilityChange);
    this.clearTodayHeaderRefreshTimer();
    this.unsubscribeFromAll();
  }

  public trackByTile(index: number, item: DashboardTileViewModel) {
    if (!item) {
      return null;
    }

    if (isDashboardChartTileViewModel(item)) {
      return `${item.chartType}${item.dataCategoryType}${item.dataValueType}${item.name}${item.order}${item.timeInterval}`;
    }

    const mapItem = item as DashboardMapTileViewModel;
    const mapSource = mapItem.mapSource === 'routes' ? 'routes' : 'events';

    return `${mapItem.clusterMarkers}${mapItem.showRouteEndpointMarkers}${mapItem.mapTheme}${mapItem.mapStyle}${mapSource}${mapItem.name}${mapItem.order}${mapItem.showHeatMap}${mapItem.routePreviews?.length || 0}`;
  }

  public trackBySection(_index: number, item: DashboardTileSectionViewModel): DashboardTileSectionId {
    return item.id;
  }

  private formatTodayDateSubtitle(date: Date): string {
    try {
      return getDateTimeFormatter(this.locale || undefined, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(date);
    } catch {
      return getDateTimeFormatter(undefined, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(date);
    }
  }

  private refreshTodayHeader(date: Date): void {
    const ownerUID = this.resolveDashboardOwnerUID();

    if (ownerUID !== this.todayDetailsOwnerUID) {
      this.todayDetailsOwnerUID = ownerUID;
      this.todayDetailsExpanded.set(true);
      this.focusedTodayDetailsExpanded.set(true);
    }

    this.isOwnerDashboard = ownerUID !== null;
    this.todayDateSubtitle = this.formatTodayDateSubtitle(date);
    this.todayRestDate = localCalendarDate(date.getTime());
    this.todayGreeting = formatDashboardGreeting(
      date,
      (this.user as AppUserInterface | null | undefined)?.displayName,
    );
  }

  private refreshTodayHeaderAndSchedule(date = new Date()): void {
    this.refreshTodayHeader(date);

    if (this.documentRef.visibilityState === 'visible') {
      this.scheduleTodayHeaderRefresh(date);
    } else {
      this.clearTodayHeaderRefreshTimer();
    }

    this.changeDetector.markForCheck();
  }

  private scheduleTodayHeaderRefresh(date: Date): void {
    this.clearTodayHeaderRefreshTimer();
    const refreshAtMs = resolveNextDashboardGreetingBoundaryMs(date);
    this.todayHeaderRefreshTimeoutHandle = globalThis.setTimeout(() => {
      this.todayHeaderRefreshTimeoutHandle = null;
      this.refreshTodayHeaderAndSchedule();
    }, Math.max(1, refreshAtMs - date.getTime()));
  }

  private clearTodayHeaderRefreshTimer(): void {
    if (this.todayHeaderRefreshTimeoutHandle === null) {
      return;
    }

    globalThis.clearTimeout(this.todayHeaderRefreshTimeoutHandle);
    this.todayHeaderRefreshTimeoutHandle = null;
  }

  public async onTilesDrop(event: CdkDragDrop<DashboardTileViewModel[]>, sectionId: DashboardTileSectionId): Promise<void> {
    this.ensureTileLanesInitializedFromTiles();
    const section = this.mainGridSections.find(candidate => candidate.id === sectionId);

    if (
      !section
      || !this.desktopTileDragEnabled
      || !this.showActions
      || section.tiles.length < 2
      || !this.isValidDragReorder(section.tiles, event.previousIndex, event.currentIndex)
    ) {
      return;
    }

    moveItemInArray(section.tiles, event.previousIndex, event.currentIndex);
    this.syncTilesFromLanesForDrop();
    await this.persistLaneOrder();
  }

  public async onKpiTilesDrop(event: CdkDragDrop<DashboardChartTileViewModel[]>): Promise<void> {
    this.ensureTileLanesInitializedFromTiles();

    if (
      !this.desktopTileDragEnabled
      || !this.showActions
      || this.kpiLaneTiles.length < 2
      || !this.isValidDragReorder(this.kpiLaneTiles, event.previousIndex, event.currentIndex)
    ) {
      return;
    }

    moveItemInArray(this.kpiLaneTiles, event.previousIndex, event.currentIndex);
    this.syncTilesFromLanesForDrop();
    await this.persistLaneOrder();
  }

  private restoreTodayCalendarDay(): void {
    const restoration = this.dayDetailsNavigation.restorationFor(this.router.url);

    if (restoration?.surface !== 'today-sheet' || !this.user?.uid || !this.showActions || !this.isOwnerDashboard) return;

    if (!this.dayDetailsNavigation.consumeRestoration(restoration)) return;
    this.openDashboardCalendar(restoration.dateKey, restoration.calendarReturn);
  }

  public openDashboardCalendar(initialDateKey?: string, initialPeriodContext?: CalendarMonthPickerBottomSheetData['initialPeriodContext']): void {
    if (!this.user?.uid) {
      return;
    }

    this.bottomSheet.open<CalendarMonthPickerBottomSheetComponent, CalendarMonthPickerBottomSheetData>(
      CalendarMonthPickerBottomSheetComponent,
      {
        data: { user: this.user, timelineNotes: this.timelineNotes, privateHealthEnabled: this.showActions && this.isOwnerDashboard, initialDateKey,
          ...(initialPeriodContext ? { initialPeriodContext } : {}) },
        panelClass: ['qs-bottom-sheet-container', 'qs-calendar-month-picker-sheet'],
      },
    );
  }

  public async openTileEditor(order: number): Promise<void> {
    if (!this.showActions || !this.resolveOwnDashboardUID()) return;
    await this.library.edit(this.user as AppUserInterface, order);

  }

  public async onChartPickerClosed(): Promise<void> {
    await this.libraryRefresh;
    const order = this.libraryFocusOrder;
    this.libraryFocusOrder = null;

    if (order === null) return;
    requestAnimationFrame(() => {
      const target = this.documentRef.querySelector<HTMLElement>(`[data-dashboard-tile-order="${order}"]`);
      target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'nearest' });
    });
  }

  private async unsubscribeAndCreateCharts() {
    this.syncTodaySummaryVisibility();
    this.unsubscribeThemeSubscription();
    this.appThemeSubscription = this.themeService.getAppTheme().subscribe((theme) => {
      const nextDarkTheme = theme === AppThemes.Dark;

      if (this.darkTheme === nextDarkTheme) {
        return;
      }

      this.darkTheme = nextDarkTheme;
      // OnPush component: explicit mark ensures chart inputs update immediately
      // when theme toggles so ECharts axis/label colors switch correctly.
      this.changeDetector.markForCheck();
    });
    this.syncDerivedMetricsSubscription();
    this.syncSleepSubscription();
    this.syncHrvSubscription();
    this.syncReadinessSleepSubscription();
    this.syncTileEventSubscriptions();
    this.syncRoutePreviewSubscription();
    await this.rebuildTilesFromCurrentState();
  }

  private async rebuildTilesFromCurrentState(): Promise<void> {
    this.tileRebuild.cancel();
    const buildStart = performance.now();
    this.refreshDashboardTodaySignals();
    this.refreshDerivedMetricsBannerState();
    this.previewInput = {
      tiles: (this.user?.settings?.dashboardSettings?.tiles ?? []).filter(tile => this.isOwnerDashboard || !isPrivateDashboardHealthTile(tile)),
      events: [],
      tileEventsByOrder: this.tileEventsByOrder,
      tileEventAnchorsByOrder: Object.fromEntries(this.tileEventAnchorEndMsByOrder),
      routePreviews: this.routePreviewRoutes,
      hrvTrend: this.hrvTrend,
      hrvPreferredSource: (this.user as AppUserInterface)?.settings?.appSettings?.healthWorkspace?.highlightSources?.heart_rate_variability ?? null,
      sleepSessions: this.sleepSessions,
      sleepTrendWindow: this.sleepTrendWindow,
      preferences: this.getAggregationPreferences(),
      unitSettings: this.user?.settings?.unitSettings,
      logger: this.logger,
      startOfWeek: this.user?.settings?.unitSettings?.startOfTheWeek ?? null,
      previewMetricStatuses: {
        form: this.derivedFormStatus,
        recovery_now: this.derivedRecoveryNowStatus,
        acwr: this.derivedAcwrStatus,
        ramp_rate: this.derivedRampRateStatus,
        monotony_strain: this.derivedMonotonyStrainStatus,
        form_now: this.derivedFormNowStatus,
        form_plus_7d: this.derivedFormPlus7dStatus,
        easy_percent: this.derivedEasyPercentStatus,
        hard_percent: this.derivedHardPercentStatus,
        efficiency_delta_4w: this.derivedEfficiencyDelta4wStatus,
        freshness_forecast: this.derivedFreshnessForecastStatus,
        intensity_distribution: this.derivedIntensityDistributionStatus,
        efficiency_trend: this.derivedEfficiencyTrendStatus,
        power_curve: this.derivedPowerCurveStatus,
        training_capacity: this.derivedTrainingCapacityStatus,
        training_durability: this.derivedTrainingDurabilityStatus,
        training_power_systems: this.derivedTrainingPowerSystemsStatus,
      },
      derivedMetrics: {
        formPoints: this.derivedFormPoints,
        recoveryNow: this.derivedRecoveryNowContext,
        acwr: this.derivedAcwrContext,
        rampRate: this.derivedRampRateContext,
        monotonyStrain: this.derivedMonotonyStrainContext,
        formNow: this.derivedFormNowContext,
        formPlus7d: this.derivedFormPlus7dContext,
        easyPercent: this.derivedEasyPercentContext,
        hardPercent: this.derivedHardPercentContext,
        efficiencyDelta4w: this.derivedEfficiencyDelta4wContext,
        freshnessForecast: this.derivedFreshnessForecastContext,
        intensityDistribution: this.derivedIntensityDistributionContext,
        efficiencyTrend: this.derivedEfficiencyTrendContext,
        powerCurve: this.derivedPowerCurvePayload,
        trainingCapacity: this.derivedTrainingCapacityContext,
        trainingDurability: this.derivedTrainingDurabilityPayload,
        trainingPowerSystems: this.derivedTrainingPowerSystemsPayload,
      },
    };
    this.library.invalidateUndo(this.user?.settings?.dashboardSettings);
    const newTiles = buildDashboardTileViewModels(this.previewInput);

    if (this.isOwnerDashboard) for (const tile of newTiles) {
      const settings = dashboardHealthSettings(tile, this.user.settings.dashboardSettings);

      if (settings) (tile as AppDashboardChartTileSettingsInterface).healthMetric = settings;
    }

    this.dashboardTileSettingsSnapshot = this.getDashboardTileSettingsSnapshot();
    this.logger.log('[perf] summaries_build_tiles', {
      durationMs: Number((performance.now() - buildStart).toFixed(2)),
      inputEvents: Object.values(this.tileEventsByOrder).reduce((total, events) => total + (events?.length || 0), 0),
      generatedTiles: newTiles.length,
    });

    if (!this.tiles.length && newTiles.length) {
      this.tiles = newTiles;
      this.refreshTileLanes();
      this.updateDesktopTileDragCapability();
      this.loaded();
      this.revealRequestedHealthTile();
      this.logger.log('[perf] summaries_commit_tiles', {
        durationMs: Number((performance.now() - buildStart).toFixed(2)),
        finalTiles: this.tiles.length,
      });

      return;
    }

    newTiles.forEach(newChart => {
      const sameOrderChart = this.tiles.find(chart => chart.order === newChart.order);

      if (!sameOrderChart) {
        this.tiles.push(newChart);

        return;
      }

      if (!equal(sameOrderChart, newChart)) {
        this.tiles[this.tiles.findIndex(chart => chart === sameOrderChart)] = newChart;
      }
    });
    this.tiles = this.tiles.filter(chart => newTiles.find(newChart => newChart.order === chart.order));
    this.refreshTileLanes();
    this.updateDesktopTileDragCapability();
    this.loaded();
    this.revealRequestedHealthTile();
    this.logger.log('[perf] summaries_commit_tiles', {
      durationMs: Number((performance.now() - buildStart).toFixed(2)),
      finalTiles: this.tiles.length,
    });
  }

  private syncDerivedMetricsSubscription(): void {
    const uid = `${this.user?.uid || ''}`.trim();

    if (!uid) {
      this.derivedMetricsUserUID = null;
      this.resetDerivedMetricsState();

      if (this.derivedMetricsSubscription) {
        this.derivedMetricsSubscription.unsubscribe();
        this.derivedMetricsSubscription = null;
      }

      return;
    }

    const metricKinds = this.resolveDashboardDerivedMetricKinds();
    // Daily-only snapshots are observed here; the uncovered-day generator owns their preparation.
    const ensureMetricKinds = this.resolveDashboardDerivedMetricKinds(false);
    const subscriptionKey = `${uid}:${[...metricKinds].sort().join(',')}:${[...ensureMetricKinds].sort().join(',')}`;

    if (this.derivedMetricsUserUID === subscriptionKey && (this.derivedMetricsSubscription || !metricKinds.length)) {
      return;
    }

    if (this.derivedMetricsSubscription) {
      this.derivedMetricsSubscription.unsubscribe();
      this.derivedMetricsSubscription = null;
    }

    this.derivedMetricsUserUID = subscriptionKey;
    this.resetDerivedMetricsState();

    if (!metricKinds.length) {
      this.derivedMetricsHydrated = true;
      this.refreshDashboardTodaySignals();

      return;
    }

    const user = this.user;
    const live$ = defer(() => this.dashboardDerivedMetricsService.watch(user, { metricKinds }));

    const snapshots$ = this.dashboardRefresh && this.isOwnerDashboard
      ? watchDashboardRead(this.dashboardRefresh, uid, this.showTodaySummary ? 'Today' : 'Tiles', live$,
        attempt => freshDashboardRead(attempt, ['derived', uid, ...[...metricKinds].sort()],
          () => this.dashboardDerivedMetricsService.watch(user, { metricKinds, waitForServer: true })),
        error => { this.logger.warn('[SummariesComponent] Failed to read derived snapshots', error);

          return undefined; },
        () => this.showTodaySummary || this.refreshableTiles().some(tile => dashboardTileMetricKinds(tile).length > 0))
      : live$;

    this.derivedMetricsSubscription = snapshots$.subscribe((state) => {
      if (ensureMetricKinds.length && this.dashboardRefresh?.state().status !== 'pending') {
        this.dashboardDerivedMetricsService.ensureForDashboard(this.user, state, { metricKinds: ensureMetricKinds });
      }

      const freshness = (this.user as AppUserInterface)?.settings?.appSettings?.dailyWorkoutSuggestion?.controls?.freshnessContext !== false;

      const trainingReady = state.trainingSummaryStatus === 'ready'
        && (!freshness || [state.formStatus, state.formNowStatus, state.rampRateStatus].every(status => status === 'ready'));

      const trainingKey = trainingReady ? JSON.stringify([uid, state.trainingSnapshotKey ?? '']) : null;

      if (trainingKey !== this.dailyWorkoutSuggestionTrainingKey) {
        this.dailyWorkoutSuggestionTrainingKey = trainingKey;
        this.changeDetector.markForCheck();
      }

      const wasHydrated = this.derivedMetricsHydrated;

      if (!wasHydrated) {
        this.derivedMetricsHydrated = true;
      }

      const hasFormPointsChanged = !equal(this.derivedFormPoints, state.formPoints);
      const hasRecoveryContextChanged = !equal(this.derivedRecoveryNowContext, state.recoveryNow);
      const hasAcwrChanged = !equal(this.derivedAcwrContext, state.acwr);
      const hasRampRateChanged = !equal(this.derivedRampRateContext, state.rampRate);
      const hasMonotonyStrainChanged = !equal(this.derivedMonotonyStrainContext, state.monotonyStrain);
      const hasFormNowChanged = !equal(this.derivedFormNowContext, state.formNow);
      const hasFormPlus7dChanged = !equal(this.derivedFormPlus7dContext, state.formPlus7d);
      const hasEasyPercentChanged = !equal(this.derivedEasyPercentContext, state.easyPercent);
      const hasHardPercentChanged = !equal(this.derivedHardPercentContext, state.hardPercent);
      const hasEfficiencyDelta4wChanged = !equal(this.derivedEfficiencyDelta4wContext, state.efficiencyDelta4w);
      const hasFreshnessForecastChanged = !equal(this.derivedFreshnessForecastContext, state.freshnessForecast);
      const hasIntensityDistributionChanged = !equal(this.derivedIntensityDistributionContext, state.intensityDistribution);
      const hasEfficiencyTrendChanged = !equal(this.derivedEfficiencyTrendContext, state.efficiencyTrend);
      const hasPowerCurveChanged = !equal(this.derivedPowerCurvePayload, state.powerCurve);
      const hasTrainingCapacityChanged = !equal(this.derivedTrainingCapacityContext, state.trainingCapacity);
      const hasTrainingPowerSystemsChanged = !equal(this.derivedTrainingPowerSystemsPayload, state.trainingPowerSystems);
      const hasTrainingPowerSystemsStatusChanged = this.derivedTrainingPowerSystemsStatus !== state.trainingPowerSystemsStatus;
      const hasTrainingDurabilityChanged = !equal(this.derivedTrainingDurabilityPayload, state.trainingDurability);
      const hasFormStatusChanged = this.derivedFormStatus !== state.formStatus;
      const hasRecoveryStatusChanged = this.derivedRecoveryNowStatus !== state.recoveryNowStatus;
      const hasAcwrStatusChanged = this.derivedAcwrStatus !== state.acwrStatus;
      const hasRampRateStatusChanged = this.derivedRampRateStatus !== state.rampRateStatus;
      const hasMonotonyStrainStatusChanged = this.derivedMonotonyStrainStatus !== state.monotonyStrainStatus;
      const hasFormNowStatusChanged = this.derivedFormNowStatus !== state.formNowStatus;
      const hasFormPlus7dStatusChanged = this.derivedFormPlus7dStatus !== state.formPlus7dStatus;
      const hasEasyPercentStatusChanged = this.derivedEasyPercentStatus !== state.easyPercentStatus;
      const hasHardPercentStatusChanged = this.derivedHardPercentStatus !== state.hardPercentStatus;
      const hasEfficiencyDelta4wStatusChanged = this.derivedEfficiencyDelta4wStatus !== state.efficiencyDelta4wStatus;
      const hasFreshnessForecastStatusChanged = this.derivedFreshnessForecastStatus !== state.freshnessForecastStatus;
      const hasIntensityDistributionStatusChanged = this.derivedIntensityDistributionStatus !== state.intensityDistributionStatus;
      const hasEfficiencyTrendStatusChanged = this.derivedEfficiencyTrendStatus !== state.efficiencyTrendStatus;
      const hasPowerCurveStatusChanged = this.derivedPowerCurveStatus !== state.powerCurveStatus;
      const hasTrainingCapacityStatusChanged = this.derivedTrainingCapacityStatus !== state.trainingCapacityStatus;
      const hasTrainingDurabilityStatusChanged = this.derivedTrainingDurabilityStatus !== state.trainingDurabilityStatus;

      const hasBannerStateChanged = hasFormStatusChanged
        || hasRecoveryStatusChanged
        || hasAcwrStatusChanged
        || hasRampRateStatusChanged
        || hasMonotonyStrainStatusChanged
        || hasFormNowStatusChanged
        || hasFormPlus7dStatusChanged
        || hasEasyPercentStatusChanged
        || hasHardPercentStatusChanged
        || hasEfficiencyDelta4wStatusChanged
        || hasFreshnessForecastStatusChanged
        || hasIntensityDistributionStatusChanged
        || hasEfficiencyTrendStatusChanged
        || hasPowerCurveStatusChanged
        || hasTrainingCapacityStatusChanged
        || hasTrainingDurabilityStatusChanged
        || hasTrainingPowerSystemsStatusChanged;

      const hasTileDataChanged = hasFormPointsChanged
        || hasRecoveryContextChanged
        || hasAcwrChanged
        || hasRampRateChanged
        || hasMonotonyStrainChanged
        || hasFormNowChanged
        || hasFormPlus7dChanged
        || hasEasyPercentChanged
        || hasHardPercentChanged
        || hasEfficiencyDelta4wChanged
        || hasFreshnessForecastChanged
        || hasIntensityDistributionChanged
        || hasEfficiencyTrendChanged
        || hasPowerCurveChanged
        || hasTrainingCapacityChanged
        || hasTrainingDurabilityChanged
        || hasTrainingPowerSystemsChanged;

      if (!hasTileDataChanged && !hasBannerStateChanged && wasHydrated) {
        return;
      }

      if (!hasTileDataChanged && !hasBannerStateChanged && !wasHydrated) {
        this.refreshDashboardTodaySignals();
        this.refreshDerivedMetricsBannerState();
        this.changeDetector.markForCheck();

        return;
      }

      this.derivedFormPoints = state.formPoints;
      this.derivedRecoveryNowContext = state.recoveryNow;
      this.derivedAcwrContext = state.acwr;
      this.derivedRampRateContext = state.rampRate;
      this.derivedMonotonyStrainContext = state.monotonyStrain;
      this.derivedFormNowContext = state.formNow;
      this.derivedFormPlus7dContext = state.formPlus7d;
      this.derivedEasyPercentContext = state.easyPercent;
      this.derivedHardPercentContext = state.hardPercent;
      this.derivedEfficiencyDelta4wContext = state.efficiencyDelta4w;
      this.derivedFreshnessForecastContext = state.freshnessForecast;
      this.derivedIntensityDistributionContext = state.intensityDistribution;
      this.derivedEfficiencyTrendContext = state.efficiencyTrend;
      this.derivedPowerCurvePayload = state.powerCurve;
      this.derivedTrainingCapacityContext = state.trainingCapacity;
      this.derivedTrainingDurabilityPayload = state.trainingDurability;
      this.derivedTrainingPowerSystemsPayload = state.trainingPowerSystems;
      this.derivedTrainingPowerSystemsStatus = state.trainingPowerSystemsStatus;
      this.derivedFormStatus = state.formStatus;
      this.derivedRecoveryNowStatus = state.recoveryNowStatus;
      this.derivedAcwrStatus = state.acwrStatus;
      this.derivedRampRateStatus = state.rampRateStatus;
      this.derivedMonotonyStrainStatus = state.monotonyStrainStatus;
      this.derivedFormNowStatus = state.formNowStatus;
      this.derivedFormPlus7dStatus = state.formPlus7dStatus;
      this.derivedEasyPercentStatus = state.easyPercentStatus;
      this.derivedHardPercentStatus = state.hardPercentStatus;
      this.derivedEfficiencyDelta4wStatus = state.efficiencyDelta4wStatus;
      this.derivedFreshnessForecastStatus = state.freshnessForecastStatus;
      this.derivedIntensityDistributionStatus = state.intensityDistributionStatus;
      this.derivedEfficiencyTrendStatus = state.efficiencyTrendStatus;
      this.derivedPowerCurveStatus = state.powerCurveStatus;
      this.derivedTrainingCapacityStatus = state.trainingCapacityStatus;
      this.derivedTrainingDurabilityStatus = state.trainingDurabilityStatus;
      this.updateRecoveryRefreshTimer();

      if (hasTileDataChanged) {
        // The shared rebuild also refreshes Today and the banner once with the latest evidence.
        this.tileRebuild.request();

        return;
      }

      this.refreshDashboardTodaySignals();
      this.refreshDerivedMetricsBannerState();
      this.changeDetector.markForCheck();
    });
  }

  private resolveDashboardDerivedMetricKinds(includeDailySuggestion = true): DerivedMetricKind[] {
    const metricKinds = (this.user?.settings?.dashboardSettings?.tiles || [])
      .filter(tile => tile.type === TileTypes.Chart)
      .flatMap(dashboardTileMetricKinds);

    const needed = dashboardTodayDependencies(this.todaySettings);

    if (this.showTodaySummary && needed.load) metricKinds.push(DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.FormNow, DERIVED_METRIC_KINDS.RampRate);

    if (this.showTodaySummary && needed.recovery) metricKinds.push(DERIVED_METRIC_KINDS.RecoveryNow);
    const daily = (this.user as AppUserInterface)?.settings?.appSettings?.dailyWorkoutSuggestion;

    if (includeDailySuggestion && !this.todayReadinessFocused && this.showTodaySummary && this.isOwnerDashboard && daily?.enabled
      && this.userService.isProSignal()) {
      metricKinds.push(DERIVED_METRIC_KINDS.TrainingSummary);

      if (daily.controls?.freshnessContext !== false) {
        metricKinds.push(DERIVED_METRIC_KINDS.Form, DERIVED_METRIC_KINDS.FormNow, DERIVED_METRIC_KINDS.RampRate);
      }
    }

    return [...new Set(metricKinds)];
  }

  private unsubscribeThemeSubscription(): void {
    if (this.appThemeSubscription) {
      this.appThemeSubscription.unsubscribe();
      this.appThemeSubscription = null;
    }
  }

  private syncSleepSubscription(): void {
    const uid = `${this.user?.uid || ''}`.trim();
    const hasSleepChart = (this.user?.settings?.dashboardSettings?.tiles || []).some(tile => tile.type === TileTypes.Chart && isDashboardSleepBackedChartType(tile['chartType']));

    if (!uid || !hasSleepChart) {
      this.unsubscribeHrv();
      this.sleepSessions = [];
      this.sleepListenerKey = null;
      this.sleepTrendRange = DASHBOARD_SLEEP_TREND_DEFAULT_RANGE;
      this.sleepTrendAnchorEndMs = null;
      this.updateSleepTrendWindowState(this.buildSleepTrendWindow());

      if (this.sleepSubscription) {
        this.sleepSubscription.unsubscribe();
        this.sleepSubscription = null;
      }

      return;
    }

    const previousRange = this.sleepTrendRange;
    this.sleepTrendRange = this.getSleepTrendRange();

    if (previousRange !== this.sleepTrendRange) {
      this.sleepTrendAnchorEndMs = null;
    }

    const window = this.buildSleepTrendWindow();
    this.updateSleepTrendWindowState(window);
    const listenerKey = this.buildSleepListenerKey(uid, window);

    if (this.sleepListenerKey === listenerKey && this.sleepSubscription) {
      return;
    }

    const hadPreviousSleepListener = this.sleepListenerKey !== null;

    if (this.sleepSubscription) {
      this.sleepSubscription.unsubscribe();
      this.sleepSubscription = null;
    }

    let shouldRebuildForWindowChange = hadPreviousSleepListener;
    this.sleepListenerKey = listenerKey;
    this.sleepSubscription = this.watchDashboardSleep(uid, window.startMs, window.endMs, 'Tiles', error => {
      this.logger.warn('[SummariesComponent] Failed to read sleep for a Dashboard tile', error);
    })
      .subscribe((sessions) => {
        const sessionsChanged = !equal(this.sleepSessions, sessions);

        if (!sessionsChanged && !shouldRebuildForWindowChange) {
          return;
        }

        if (sessionsChanged) {
          this.sleepSessions = sessions;
        }

        shouldRebuildForWindowChange = false;
        this.tileRebuild.request();
      });
  }

  private syncHrvSubscription(): void {
    const hasHrvChart = (this.user?.settings?.dashboardSettings?.tiles || []).some(tile => tile.type === TileTypes.Chart && isDashboardHrvTrendChartType(tile['chartType']));

    if (this.isOwnerDashboard || !hasHrvChart) { this.unsubscribeHrv();

      return; }

    const uid = `${this.user?.uid || ''}`.trim();
    const range = normalizeDashboardSleepTrendRange((this.user as AppUserInterface)?.settings?.dashboardSettings?.hrvTrend?.range);

    if (this.hrvOwnerUID !== uid || range !== this.hrvTrendRange) this.hrvTrendAnchorEndMs = null;
    this.hrvOwnerUID = uid;
    this.hrvTrendRange = range;
    this.hrvTrendCanNavigateNewer = this.hrvTrendAnchorEndMs !== null;

    if (!uid) { this.unsubscribeHrv();

      return; }

    const endMs = this.hrvTrendAnchorEndMs ?? Date.now();
    const units = this.user?.settings?.unitSettings;
    const visible = dashboardHrvWindows(this.hrvTrendRange, endMs).visible;
    const key = JSON.stringify([uid, visible.startDate, visible.endDate, units]);

    if (key === this.hrvListenerKey) return;
    const displayKey = JSON.stringify([uid, units]);
    const previous = this.hrvDisplayKey === displayKey && this.hrvTrend?.charts.length ? this.hrvTrend : null;
    this.unsubscribeHrv();
    this.hrvListenerKey = key;
    this.hrvDisplayKey = displayKey;
    this.hrvTrend = previous
      ? { ...previous, requestedWindow: visible, loading: true, error: false }
      : { window: visible, charts: [], loading: true, error: false };
    this.hrvSubscription = this.hrvService.watch(uid, this.hrvTrendRange, endMs, units).subscribe({
      next: context => { this.hrvTrend = context; this.tileRebuild.request(); },
      error: () => {
        this.hrvListenerKey = null;
        const retained = this.hrvTrend?.charts.length ? this.hrvTrend : previous;
        this.hrvTrend = retained
          ? { ...retained, requestedWindow: visible, loading: false, error: true }
          : { window: visible, charts: [], loading: false, error: true };
        this.tileRebuild.request();
      },
    });
  }

  private unsubscribeHrv(): void {
    this.hrvSubscription?.unsubscribe();
    this.hrvSubscription = null;
    this.hrvListenerKey = null;
    this.hrvDisplayKey = null;
    this.hrvTrend = null;
  }

  private syncReadinessSleepSubscription(): void {
    const uid = `${this.user?.uid || ''}`.trim();

    if (!uid || !this.showTodaySummary || !dashboardTodayDependencies(this.todaySettings).sleep) {
      this.unsubscribeReadinessSleepSubscription();

      return;
    }

    const listenerKey = `${uid}:current-readiness`;

    if (this.readinessSleepListenerKey === listenerKey && this.readinessSleepSubscription) {
      return;
    }

    this.unsubscribeReadinessSleepSubscription();
    const window = buildDashboardReadinessSleepQueryWindow();
    this.readinessSleepListenerKey = listenerKey;

    const onError = () => {
      // Do not carry a previously loaded night forward as if it were still current.
      this.readinessSleepSessions = [];
      this.nativeReadinessSleepSessions = null;
      this.dailyWorkoutSuggestionSleepKey = 'unavailable';
      this.dailyWorkoutSuggestionSleepRevision++;
      this.readinessSleepStatus = 'error';
      this.updateReadinessSleepRefreshTimer();
      this.tileRebuild.request();
    };

    const onNativeSessions = (sessions: readonly SleepSession[]) => {
      if (this.readinessSleepListenerKey !== listenerKey || this.readinessSleepStatus !== 'loading'
        || equal(this.nativeReadinessSleepSessions, sessions)) return;
      this.nativeReadinessSleepSessions = sessions;
      this.tileRebuild.request();
    };

    this.readinessSleepSubscription = this.watchDashboardSleep(uid, window.startMs, window.endMs, 'Today', onError, onNativeSessions).subscribe({
      next: (sessions) => {
        const wasReady = this.readinessSleepStatus === 'ready';
        this.readinessSleepStatus = 'ready';

        if (wasReady && equal(this.readinessSleepSessions, sessions)) {
          return;
        }

        this.readinessSleepSessions = sessions;
        // Stable across listener reattachment; no metric hydration or raw provider/sample data in the key.
        this.dailyWorkoutSuggestionSleepKey = JSON.stringify(sessions.map(session =>
          [session.id ?? null, session.source?.provider ?? null, session.startTimeMs, session.endTimeMs, session.updatedAtMs, session.isNap]).sort());
        this.dailyWorkoutSuggestionSleepRevision++;
        this.updateReadinessSleepRefreshTimer();
        this.tileRebuild.request();
      },
      error: onError,
    });
  }

  private watchDashboardSleep(uid: string, startMs: number, endMs: number, area: 'Today' | 'Tiles', onError: (error: Error) => void,
    onNativeSessions?: (sessions: readonly SleepSession[]) => void) {
    const options = area === 'Today' ? { heartRateScope: 'readiness' as const } : undefined;

    const live$ = defer(() => options ? this.sleepService.watchForDashboard(uid, startMs, endMs, { ...options, onNativeSessions })
      : this.sleepService.watchForDashboard(uid, startMs, endMs));

    if (!this.dashboardRefresh || !this.isOwnerDashboard) return live$;

    return watchDashboardRead(this.dashboardRefresh, uid, area, live$,
      attempt => freshDashboardRead(attempt, ['sleep', uid, startMs, endMs, options?.heartRateScope], () =>
        this.sleepService.watchForDashboard(uid, startMs, endMs, { ...options, serverRead: true, confirmFreshness: true })),
      error => {
        onError(error instanceof Error ? error : new Error('Sleep read failed.'));

        return undefined;
      }, () => area === 'Today' || this.refreshableTiles()
        .some(tile => tile.type === TileTypes.Chart && isDashboardSleepBackedChartType((tile as TileChartSettingsInterface).chartType)));
  }

  private unsubscribeReadinessSleepSubscription(): void {
    if (this.readinessSleepSubscription) {
      this.readinessSleepSubscription.unsubscribe();
      this.readinessSleepSubscription = null;
    }

    this.readinessSleepListenerKey = null;
    this.readinessSleepSessions = [];
    this.nativeReadinessSleepSessions = null;
    this.readinessSleepStatus = 'loading';
    this.dailyWorkoutSuggestionSleepKey = null;
    this.clearReadinessSleepRefreshTimer();
  }

  private updateReadinessSleepRefreshTimer(): void {
    this.clearReadinessSleepRefreshTimer();
    const nowMs = Date.now();

    const evidenceRefreshAtMs = resolveDashboardReadinessSleepRefreshAtMs(
      buildDashboardSleepTrendContext(this.readinessSleepSessions),
      nowMs,
    );

    const refreshAtMs = Math.min(
      evidenceRefreshAtMs ?? Infinity,
      buildDashboardTodaySleepStatus(null, { nowMs }).refreshAtMs,
    );

    const delayMs = refreshAtMs - nowMs;

    if (delayMs <= 0) {
      return;
    }

    this.readinessSleepRefreshTimeoutHandle = setTimeout(() => {
      this.readinessSleepRefreshTimeoutHandle = null;
      this.updateReadinessSleepRefreshTimer();
      this.tileRebuild.request();
    }, delayMs);
  }

  private clearReadinessSleepRefreshTimer(): void {
    if (this.readinessSleepRefreshTimeoutHandle === null) {
      return;
    }

    clearTimeout(this.readinessSleepRefreshTimeoutHandle);
    this.readinessSleepRefreshTimeoutHandle = null;
  }

  private resolveOwnDashboardUID(): string | null {
    if (this.showActions !== true) {
      return null;
    }

    return this.resolveDashboardOwnerUID();
  }

  private resolveDashboardOwnerUID(): string | null {
    const uid = `${this.user?.uid || ''}`.trim();

    if (!uid) {
      return null;
    }

    const eventUserUID = `${this.eventUser?.uid || ''}`.trim();

    if (eventUserUID && eventUserUID !== uid) {
      return null;
    }

    return uid;
  }

  private persistDashboardSettings(dashboardSettings: Partial<AppDashboardSettingsInterface>, expected: AppDashboardSettingsInterface): Promise<void> {
    if (!this.user) {
      return Promise.resolve();
    }

    if (!this.resolveOwnDashboardUID()) return Promise.resolve();

    return this.configuration.save(this.user.uid, expected, dashboardSettings);
  }

  public onCalendarStateChange(state: NonNullable<SummariesComponent['calendarNavigationState']>): void {
    this.calendarNavigationState = state;
    // Hydration and return restoration emit from a signal effect, outside a user action.
    this.changeDetector.markForCheck();
  }

  public async onCalendarViewChange(order: number, view: 'month' | '30d'): Promise<void> {
    const uid = this.resolveOwnDashboardUID();

    if (!uid || this.calendarSavingOrders.has(order)) return;
    const baseline = cloneDashboardSettings(this.user.settings.dashboardSettings);
    const tiles = cloneDashboardSettings(baseline).tiles;
    const tile = tiles.find(item => item.order === order) as AppDashboardChartTileSettingsInterface;

    if (!tile || !isDashboardActivityCalendarTile(tile)) return;
    const next = view === '30d' ? '30d' : 'month';
    const previousMode = tile.displaySettings?.calendarView || 'month';

    if (previousMode === next) return;
    tile.displaySettings = { ...tile.displaySettings, calendarView: next };
    const request = {};
    this.calendarSavingOrders.add(order);
    this.calendarSaveRequests.set(order, request);
    this.tiles = this.tiles.map(item => item.order === order ? { ...item, displaySettings: tile.displaySettings } : item);
    this.refreshTileLanes();

    try {
      await this.configuration.save(uid, baseline, { tiles });

      if (this.resolveOwnDashboardUID() !== uid || this.calendarSaveRequests.get(order) !== request) return;
      this.user.settings.dashboardSettings = { ...this.user.settings.dashboardSettings, tiles };
      this.healthHaptics.success();
    } catch (error) {
      if (this.resolveOwnDashboardUID() !== uid || this.calendarSaveRequests.get(order) !== request) return;
      this.tiles = this.tiles.map(item => item.order === order && isDashboardChartTileViewModel(item)
        ? { ...item, displaySettings: { ...item.displaySettings, calendarView: previousMode } } : item);
      this.refreshTileLanes();
      this.healthHaptics.error();
      this.healthSnack.open(error instanceof Error ? error.message : 'Could not save calendar view.', 'Dismiss', { duration: 6000 });
    } finally {
      if (this.calendarSaveRequests.get(order) === request) {
        this.calendarSaveRequests.delete(order);
        this.calendarSavingOrders.delete(order);
        this.changeDetector.markForCheck();
      }
    }
  }

  public async onHealthMetricChange(order: number, change: { settings: AppDashboardHealthMetricSettings; initial: boolean }): Promise<void> {
    const uid = this.resolveOwnDashboardUID();

    if (change.initial || !uid || this.healthSavingOrders.has(order)) return;
    const baseline = cloneDashboardSettings(this.user.settings.dashboardSettings);
    const tiles = cloneDashboardSettings(baseline).tiles;
    const tile = tiles.find(item => item.order === order) as AppDashboardChartTileSettingsInterface;

    if (!tile || dashboardHealthMetric(tile) !== change.settings.metric) return;
    tile.healthMetric = { ...change.settings };
    this.healthSavingOrders.add(order);
    const previousViews = this.tiles;
    // Reflect controlled selects immediately, then restore them if persistence fails.
    this.tiles = this.tiles.map(view => view.order === order ? { ...view, healthMetric: tile.healthMetric } : view);
    this.refreshTileLanes();

    try {
      await this.configuration.save(uid, baseline, { tiles });

      if (this.resolveOwnDashboardUID() !== uid) return;
      this.user.settings.dashboardSettings = { ...this.user.settings.dashboardSettings, tiles };
      await this.rebuildTilesFromCurrentState();
      this.healthHaptics.success();
    } catch (error) {
      if (this.resolveOwnDashboardUID() !== uid) return;
      this.tiles = this.tiles.map(view => view.order === order ? previousViews.find(previous => previous.order === order) || view : view);
      this.refreshTileLanes();
      this.healthHaptics.error();
      this.healthSnack.open(error instanceof Error ? error.message : 'Could not save chart settings.', 'Dismiss', { duration: 6000 });
    } finally {
      this.healthSavingOrders.delete(order);
      this.changeDetector.markForCheck();
    }
  }

  public async undoDashboardChange(): Promise<void> {
    if (!this.resolveOwnDashboardUID()) return;
    await this.library.undo(this.user as AppUserInterface);

    if (this.library.error()) this.healthSnack.open(this.library.error(), 'Dismiss', { duration: 6000 });
  }

  public async moveHealthTile(order:number, destination:'health'|'trainingState'): Promise<void> {
    if (!this.resolveOwnDashboardUID()) return;
    await this.library.moveHealthTile(this.user as AppUserInterface, order, destination);

    if (this.library.error()) this.healthSnack.open(this.library.error(), 'Dismiss', {duration:6000});
    else if (this.library.undoAvailable()) {
      this.healthSnack.open(`Chart moved to ${destination === 'health' ? 'Health' : 'Training State'}.`, 'Undo', {duration:7000}).onAction().subscribe(() => this.undoDashboardChange());
      await this.onChartPickerClosed();
    }
  }

  public async onSleepTrendRangeChange(range: AppDashboardSleepTrendRange): Promise<void> {
    const nextRange = normalizeDashboardSleepTrendRange(range);

    if (nextRange === this.getSleepTrendRange()) {
      return;
    }

    if (!this.user) {
      return;
    }

    const userWithSettings = this.user as AppUserInterface;
    userWithSettings.settings = userWithSettings.settings || {};
    const dashboardSettings = (userWithSettings.settings.dashboardSettings || {}) as AppDashboardSettingsInterface;
    userWithSettings.settings.dashboardSettings = dashboardSettings;
    const expectedSettings = cloneDashboardSettings(dashboardSettings);
    const previousSleepTrend = { ...(dashboardSettings.sleepTrend || {}) };

    dashboardSettings.sleepTrend = {
      ...previousSleepTrend,
      range: nextRange,
    };
    this.sleepTrendRange = nextRange;
    this.sleepTrendAnchorEndMs = null;
    this.syncSleepSubscription();
    this.changeDetector.markForCheck();

    try {
      await this.persistDashboardSettings({
        sleepTrend: dashboardSettings.sleepTrend,
      }, expectedSettings);
    } catch (error) {
      dashboardSettings.sleepTrend = previousSleepTrend;
      this.sleepTrendRange = normalizeDashboardSleepTrendRange(previousSleepTrend.range);
      this.sleepTrendAnchorEndMs = null;
      this.syncSleepSubscription();
      this.changeDetector.markForCheck();
      this.logger.error('[SummariesComponent] Failed to persist sleep trend range update', error);
    }
  }

  public onSleepTrendNavigate(direction: DashboardSleepTrendNavigationDirection): void {
    const days = dashboardSleepTrendRangeDays(this.sleepTrendRange);
    const nowMs = Date.now();
    const windowMs = days * 24 * 60 * 60 * 1000;
    const currentWindow = this.buildSleepTrendWindow(nowMs);

    if (direction === 'older') {
      this.sleepTrendAnchorEndMs = Math.max(windowMs, currentWindow.endMs - windowMs);
    } else {
      const nextEndMs = currentWindow.endMs + windowMs;
      this.sleepTrendAnchorEndMs = nextEndMs >= nowMs ? null : nextEndMs;
    }

    this.syncSleepSubscription();
    this.changeDetector.markForCheck();
  }

  public async onHrvTrendRangeChange(range: AppDashboardSleepTrendRange): Promise<void> {
    const nextRange = normalizeDashboardSleepTrendRange(range);

    if (nextRange === this.getHrvTrendRange()) {
      return;
    }

    if (!this.user) {
      return;
    }

    const userWithSettings = this.user as AppUserInterface;
    userWithSettings.settings = userWithSettings.settings || {};
    const dashboardSettings = (userWithSettings.settings.dashboardSettings || {}) as AppDashboardSettingsInterface;
    userWithSettings.settings.dashboardSettings = dashboardSettings;
    const expectedSettings = cloneDashboardSettings(dashboardSettings);
    const previousHrvTrend = { ...(dashboardSettings.hrvTrend || {}) };

    dashboardSettings.hrvTrend = {
      ...previousHrvTrend,
      range: nextRange,
    };
    this.hrvTrendRange = nextRange;
    this.hrvTrendAnchorEndMs = null;
    this.syncHrvSubscription();
    this.changeDetector.markForCheck();

    try {
      await this.persistDashboardSettings({
        hrvTrend: dashboardSettings.hrvTrend,
      }, expectedSettings);
    } catch (error) {
      dashboardSettings.hrvTrend = previousHrvTrend;
      this.hrvTrendRange = normalizeDashboardSleepTrendRange(previousHrvTrend.range);
      this.hrvTrendAnchorEndMs = null;
      this.syncHrvSubscription();
      this.changeDetector.markForCheck();
      this.logger.error('[SummariesComponent] Failed to persist HRV trend range update', error);
    }
  }

  public onHrvTrendNavigate(direction: DashboardSleepTrendNavigationDirection): void {
    const days = dashboardSleepTrendRangeDays(this.hrvTrendRange);
    const nowMs = Date.now();
    const windowMs = days * 24 * 60 * 60 * 1000;
    const currentWindow = { endMs: this.hrvTrendAnchorEndMs ?? nowMs };

    if (direction === 'older') {
      this.hrvTrendAnchorEndMs = Math.max(windowMs, currentWindow.endMs - windowMs);
    } else {
      const nextEndMs = currentWindow.endMs + windowMs;
      this.hrvTrendAnchorEndMs = localCalendarDate(nextEndMs) >= localCalendarDate(nowMs) ? null : nextEndMs;
    }

    this.syncHrvSubscription();
    this.changeDetector.markForCheck();
  }

  public getTileEventFilters(tile: DashboardTileViewModel): AppDashboardTileEventFiltersInterface {
    return normalizeDashboardTileEventFilters((tile as DashboardTileViewModel & {
      eventFilters?: AppDashboardTileEventFiltersInterface;
    }).eventFilters);
  }

  public isTileLoading(tile: DashboardTileViewModel): boolean {
    if (this.isRoutePreviewMapTile(tile)) {
      return this.routePreviewLoading;
    }

    if (isDashboardChartTileViewModel(tile) && isDashboardPowerCurveChartType(tile.chartType)) {
      return this.derivedPowerCurveStatus !== 'ready';
    }

    if (this.isEventDataTile(tile)) {
      return this.tileEventLoadingByOrder[tile.order] === true;
    }

    if (this.isKpiLaneTile(tile)) {
      return !this.derivedMetricsHydrated;
    }

    return false;
  }

  public canNavigateTileEventsNewer(tile: DashboardTileViewModel): boolean {
    return this.tileEventAnchorEndMsByOrder.has(tile.order)
      && this.tileEventAnchorEndMsByOrder.get(tile.order) !== null;
  }

  public async onTileEventFilterRangeChange(
    order: number,
    range: AppDashboardTileEventFilterRange,
  ): Promise<void> {
    const tile = this.getOrderedDashboardSettingsTiles().find(candidate => candidate.order === order);

    const isPowerCurveTile = tile?.type === TileTypes.Chart
      && isDashboardPowerCurveChartType((tile as TileChartSettingsInterface).chartType);

    if (isPowerCurveTile) {
      const scope = resolveDashboardPowerCurveTileDisplayScope(tile) || 'cycling';
      await this.updateTileEventFilters(order, {
        range,
        activityTypes: getDashboardPowerCurveActivityTypes(scope),
      });

      return;
    }

    if (range === 'all') {
      const confirmed = await this.confirmAllTileEventRangeSelection();

      if (!confirmed) {
        return;
      }
    }

    await this.updateTileEventFilters(order, { range });
  }

  public async onTileEventFilterActivityTypesChange(order: number, activityTypes: ActivityTypes[]): Promise<void> {
    await this.updateTileEventFilters(order, { activityTypes: activityTypes || [] });
  }

  public onTileEventFilterNavigate(order: number, direction: DashboardTileEventNavigationDirection): void {
    const tile = this.getOrderedDashboardSettingsTiles().find(candidate => candidate.order === order);

    if (!tile || !this.isEventDataSettingsTile(tile)) {
      return;
    }

    const filters = this.getSettingsTileEventFilters(tile);

    const nextAnchor = navigateDashboardTileEventWindow(
      filters,
      direction,
      this.tileEventAnchorEndMsByOrder.get(order) ?? null,
    );

    this.tileEventAnchorEndMsByOrder.set(order, nextAnchor);
    this.syncTileEventSubscriptions();
    this.changeDetector.markForCheck();
  }

  public async onTileDerivedChartRangeChange(
    order: number,
    range: AppDashboardDerivedChartRange,
  ): Promise<void> {
    await this.updateTileDisplaySettings(order, {
      derivedChartRange: normalizeDashboardDerivedChartRange(range) as AppDashboardDerivedChartRange,
    });
  }

  public async onTileFormTimelineWindowChange(
    order: number,
    timelineWindow: AppDashboardFormTimelineWindow,
  ): Promise<void> {
    await this.updateTileDisplaySettings(order, {
      formTimelineWindow: normalizeDashboardFormTimelineWindow(timelineWindow),
    });
  }

  public async onTilePerformanceContextChange(order: number, value: string): Promise<void> {
    const uid = this.resolveOwnDashboardUID();
    const context = normalizeDashboardPerformanceContext(value);

    if (!uid || !context || this.performanceSavingOrders.has(order)) return;
    const baseline = cloneDashboardSettings(this.user.settings.dashboardSettings);
    const tiles = cloneDashboardSettings(baseline).tiles;
    const tile = tiles.find(item => item.order === order) as AppDashboardChartTileSettingsInterface;

    if (!tile || !isDashboardPerformanceChartType(tile.chartType) || tile.displaySettings?.performanceContext === context) return;
    tile.displaySettings = { ...tile.displaySettings, performanceContext: context };
    const request = {};
    this.performanceSavingOrders.add(order);
    this.performanceSaveRequests.set(order, request);
    this.changeDetector.markForCheck();
    let saved = false;

    try {
      await this.configuration.save(uid, baseline, { tiles });
      saved = true;

      if (this.resolveOwnDashboardUID() !== uid || this.performanceSaveRequests.get(order) !== request) return;
      this.user.settings.dashboardSettings = { ...this.user.settings.dashboardSettings, tiles };
      await this.rebuildTilesFromCurrentState();

      if (this.resolveOwnDashboardUID() !== uid || this.performanceSaveRequests.get(order) !== request) return;
      this.healthHaptics.success();
    } catch (error) {
      if (this.resolveOwnDashboardUID() !== uid || this.performanceSaveRequests.get(order) !== request) return;

      if (saved) this.logger.error('[SummariesComponent] Could not refresh the saved performance chart context.', error);
      this.healthHaptics.error();
      this.healthSnack.open(saved ? 'Chart context saved, but the chart could not refresh. Reload the dashboard to see it.'
        : error instanceof Error ? error.message : 'Could not save chart context.', 'Dismiss', { duration: 6000 });
    } finally {
      if (this.performanceSaveRequests.get(order) === request) {
        this.performanceSaveRequests.delete(order);
        this.performanceSavingOrders.delete(order);
        this.changeDetector.markForCheck();
      }
    }
  }

  public async onTilePowerCurveCompareModeChange(
    order: number,
    compareMode: AppDashboardPowerCurveCompareMode,
  ): Promise<void> {
    await this.updateTileDisplaySettings(order, {
      powerCurveCompareMode: normalizeDashboardPowerCurveCompareMode(compareMode),
    });
  }

  private syncTileEventSubscriptions(): void {
    const eventUser = (this.eventUser || this.user) as User | null;
    const uid = `${eventUser?.uid || ''}`.trim();

    if (!uid) {
      this.unsubscribeTileEventSubscriptions();

      return;
    }

    if (this.tileEventUserUID !== uid) {
      this.unsubscribeTileEventSubscriptions();
      this.tileEventUserUID = uid;
    }

    const nowMs = Date.now();

    const requestedQueries = this.getOrderedDashboardSettingsTiles()
      .filter(tile => this.isEventDataSettingsTile(tile))
      .map(tile => {
        const filters = this.getSettingsTileEventFilters(tile);

        const window = resolveDashboardTileEventWindow(
          filters,
          this.user?.settings?.unitSettings?.startOfTheWeek,
          this.tileEventAnchorEndMsByOrder.get(tile.order) ?? null,
          nowMs,
        );

        return { order: tile.order, window, listenerKey: this.buildTileEventListenerKey(uid, tile.order, filters, window) };
      });

    const requestedKeysByOrder = new Map(requestedQueries.map(({ order, listenerKey }) => [order, listenerKey]));

    // Release departing consumers before adding any replacements. A query without a live
    // consumer must get a fresh clock window, regardless of the replacement tile's order.
    for (const [order, subscription] of this.tileEventSubscriptions) {
      if (!subscription.closed && this.tileEventListenerKeys.get(order) === requestedKeysByOrder.get(order)) {
        continue;
      }

      subscription.unsubscribe();
      this.tileEventSubscriptions.delete(order);
      this.tileEventSubscriptionStates.delete(order);
      this.tileEventListenerKeys.delete(order);

      if (!requestedKeysByOrder.has(order)) {
        this.tileEventAnchorEndMsByOrder.delete(order);
        delete this.tileEventsByOrder[order];
        delete this.tileEventLoadingByOrder[order];
      }
    }

    const liveQueryKeys = new Set(this.tileEventListenerKeys.values());

    for (const key of this.tileEventQueries.keys()) {
      if (!liveQueryKeys.has(key)) this.tileEventQueries.delete(key);
    }

    requestedQueries.forEach(({ order, window, listenerKey }) => {
      if (this.tileEventSubscriptions.has(order)) return;

      this.tileEventListenerKeys.set(order, listenerKey);
      this.tileEventLoadingByOrder[order] = true;
      delete this.tileEventsByOrder[order];
      const subscriptionState: DashboardTileEventSubscriptionState = { order };
      this.tileEventSubscriptionStates.set(order, subscriptionState);

      let events$ = this.tileEventQueries.get(listenerKey);

      if (!events$) {
        const where = this.buildTileEventWhereClauses(window);
        // Matching tiles share hydration as well as the listener. Keep the first latest-window
        // anchor while it has consumers, so tiles added later can reuse the same live query.
        const live$ = defer(() => this.eventService.getEventSummariesBy(eventUser, where, 'startDate', false, 0));

        const source$ = this.dashboardRefresh && this.isOwnerDashboard
          ? watchDashboardRead(this.dashboardRefresh, uid, 'Tiles', live$,
            attempt => readDashboardEventSummaries(attempt, this.eventService, eventUser, where), error => {
              this.logger.error('[SummariesComponent] Failed to load dashboard tile events', error);

              return this.tileEventsByOrder[subscriptionState.order] ?? [];
            }, () => this.refreshableTiles().some(tile => this.tileEventListenerKeys.get(tile.order) === listenerKey)) : live$;

        events$ = source$.pipe(
          map(events => (events || []).filter(event => !event.isMerge)),
          share({
            connector: () => new ReplaySubject<EventRead[]>(1),
            // Replay terminal failures to all matching tiles in this synchronization.
            // The next synchronization evicts the entry once all consumers are closed.
            resetOnError: false,
            resetOnComplete: false,
            resetOnRefCountZero: true,
          }),
        );
        this.tileEventQueries.set(listenerKey, events$);
      }

      this.tileEventSubscriptions.set(order, events$.subscribe({
        next: (events) => {
          const currentOrder = subscriptionState.order;
          this.tileEventsByOrder[currentOrder] = events;
          this.tileEventLoadingByOrder[currentOrder] = false;
          this.tileRebuild.request();
        },
        error: (error) => {
          const currentOrder = subscriptionState.order;
          this.tileEventsByOrder[currentOrder] = [];
          this.tileEventLoadingByOrder[currentOrder] = false;
          this.logger.error('[SummariesComponent] Failed to load dashboard tile events', error);
          this.tileRebuild.request();
        },
      }));
    });
  }

  private syncRoutePreviewSubscription(): void {
    const eventUser = (this.eventUser || this.user) as User | null;
    const uid = `${eventUser?.uid || ''}`.trim();
    const hasRouteMapTile = this.getOrderedDashboardSettingsTiles().some(tile => this.isRoutePreviewMapSettingsTile(tile));

    if (!uid || !hasRouteMapTile) {
      this.unsubscribeRoutePreviewSubscription();

      return;
    }

    const listenerKey = `${uid}:recent-route-previews`;

    if (this.routePreviewListenerKey === listenerKey && this.routePreviewSubscription) {
      return;
    }

    this.unsubscribeRoutePreviewSubscription();
    this.routePreviewListenerKey = listenerKey;
    this.routePreviewLoading = true;
    const live$ = defer(() => this.routeService.watchRecentRoutePreviews(eventUser, 50));

    const source$ = this.dashboardRefresh && this.isOwnerDashboard
      ? watchDashboardRead(this.dashboardRefresh, uid, 'Tiles', live$,
        attempt => freshDashboardRead(attempt, ['route-previews', uid, 50], () =>
          this.routeService.watchRecentRoutePreviews(eventUser, 50, { waitForServer: true })),
        error => { this.logger.warn('[SummariesComponent] Failed to read route previews', error);

          return undefined; },
        () => this.refreshableTiles().some(tile => this.isRoutePreviewMapSettingsTile(tile)))
      : live$;

    this.routePreviewSubscription = source$.subscribe({
      next: (routes) => {
        this.routePreviewRoutes = routes || [];
        this.routePreviewLoading = false;
        this.tileRebuild.request();
      },
      error: (error) => {
        this.routePreviewRoutes = [];
        this.routePreviewLoading = false;
        this.logger.error('[SummariesComponent] Failed to load dashboard route previews', error);
        this.tileRebuild.request();
      },
    });
  }

  private unsubscribeRoutePreviewSubscription(): void {
    if (this.routePreviewSubscription) {
      this.routePreviewSubscription.unsubscribe();
      this.routePreviewSubscription = null;
    }

    this.routePreviewListenerKey = null;
    this.routePreviewRoutes = [];
    this.routePreviewLoading = false;
  }

  private buildTileEventWhereClauses(window: { startMs: number | null; endMs: number | null }): Array<{ fieldPath: string; opStr: WhereFilterOp; value: number }> {
    if (window.startMs === null || window.endMs === null) {
      return [];
    }

    return [{
      fieldPath: 'startDate',
      opStr: '>=',
      value: window.startMs,
    }, {
      fieldPath: 'startDate',
      opStr: '<=',
      value: window.endMs,
    }];
  }

  private buildTileEventListenerKey(
    uid: string,
    order: number,
    filters: AppDashboardTileEventFiltersInterface,
    window: { startMs: number | null; endMs: number | null },
  ): string {
    const range = normalizeDashboardTileEventFilters(filters).range;
    const anchorEndMs = this.tileEventAnchorEndMsByOrder.get(order) ?? null;

    const windowKey = isDashboardTileEventDurationRange(range) && anchorEndMs === null
      ? 'latest'
      : `${window.startMs}:${window.endMs}`;

    return JSON.stringify({
      uid,
      range,
      windowKey,
    });
  }

  private remapTileEventStateForOrderChange(orderRemap: Map<number, number>): void {
    if (!orderRemap.size) {
      return;
    }

    const nextSubscriptions = new Map<number, Subscription>();
    const nextSubscriptionStates = new Map<number, DashboardTileEventSubscriptionState>();
    const nextListenerKeys = new Map<number, string>();
    this.tileEventSubscriptions.forEach((subscription, previousOrder) => {
      const nextOrder = orderRemap.get(previousOrder);

      if (nextOrder === undefined) {
        subscription.unsubscribe();

        return;
      }

      nextSubscriptions.set(nextOrder, subscription);
      // Query keys describe the live source, independent of tile order. Recomputing a
      // calendar window here would label an old listener with a new date window.
      const listenerKey = this.tileEventListenerKeys.get(previousOrder);

      if (listenerKey !== undefined) nextListenerKeys.set(nextOrder, listenerKey);
      const subscriptionState = this.tileEventSubscriptionStates.get(previousOrder);

      if (subscriptionState) {
        subscriptionState.order = nextOrder;
        nextSubscriptionStates.set(nextOrder, subscriptionState);
      }
    });

    const nextAnchorEndMsByOrder = new Map<number, number | null>();
    this.tileEventAnchorEndMsByOrder.forEach((anchorEndMs, previousOrder) => {
      const nextOrder = orderRemap.get(previousOrder);

      if (nextOrder !== undefined) {
        nextAnchorEndMsByOrder.set(nextOrder, anchorEndMs);
      }
    });

    const nextEventsByOrder: Record<number, EventRead[]> = {};
    Object.entries(this.tileEventsByOrder).forEach(([previousOrderKey, events]) => {
      const nextOrder = orderRemap.get(Number(previousOrderKey));

      if (nextOrder !== undefined) {
        nextEventsByOrder[nextOrder] = events;
      }
    });

    const nextLoadingByOrder: Record<number, boolean> = {};
    Object.entries(this.tileEventLoadingByOrder).forEach(([previousOrderKey, loading]) => {
      const nextOrder = orderRemap.get(Number(previousOrderKey));

      if (nextOrder !== undefined) {
        nextLoadingByOrder[nextOrder] = loading;
      }
    });

    this.tileEventSubscriptions = nextSubscriptions;
    this.tileEventSubscriptionStates = nextSubscriptionStates;
    this.tileEventListenerKeys = nextListenerKeys;
    this.tileEventAnchorEndMsByOrder = nextAnchorEndMsByOrder;
    this.tileEventsByOrder = nextEventsByOrder;
    this.tileEventLoadingByOrder = nextLoadingByOrder;
  }

  private async updateTileEventFilters(
    order: number,
    patch: Partial<AppDashboardTileEventFiltersInterface>,
  ): Promise<void> {
    if (!this.user?.settings?.dashboardSettings?.tiles) {
      return;
    }

    const dashboardSettings = (this.user as AppUserInterface).settings.dashboardSettings as AppDashboardSettingsInterface;
    const expectedSettings = cloneDashboardSettings(dashboardSettings);
    const previousTiles = this.cloneDashboardTiles(dashboardSettings.tiles);
    const tile = dashboardSettings.tiles.find(candidate => candidate.order === order);

    const isPowerCurveTile = tile?.type === TileTypes.Chart
      && isDashboardPowerCurveChartType((tile as TileChartSettingsInterface).chartType);

    if (!tile || (!this.isEventDataSettingsTile(tile) && !isPowerCurveTile)) {
      return;
    }

    const tileWithFilters = tile as (AppDashboardChartTileSettingsInterface | AppDashboardMapTileSettingsInterface);
    const previousFilters = this.getSettingsTileEventFilters(tileWithFilters);
    tileWithFilters.eventFilters = normalizeDashboardTileEventFilters({
      ...previousFilters,
      ...patch,
    });
    this.tileEventAnchorEndMsByOrder.delete(order);
    this.syncTileEventSubscriptions();
    await this.rebuildTilesFromCurrentState();
    this.changeDetector.markForCheck();

    try {
      await this.persistDashboardSettings({
        tiles: dashboardSettings.tiles,
      }, expectedSettings);
    } catch (error) {
      dashboardSettings.tiles = previousTiles;
      this.tileEventAnchorEndMsByOrder.delete(order);
      this.syncTileEventSubscriptions();
      await this.rebuildTilesFromCurrentState();
      this.changeDetector.markForCheck();
      this.logger.error('[SummariesComponent] Failed to persist dashboard tile event filters', error);
    }
  }

  private async updateTileDisplaySettings(
    order: number,
    patch: Partial<AppDashboardChartTileDisplaySettingsInterface>,
  ): Promise<void> {
    if (!this.user?.settings?.dashboardSettings?.tiles) {
      return;
    }

    const dashboardSettings = (this.user as AppUserInterface).settings.dashboardSettings as AppDashboardSettingsInterface;
    const expectedSettings = cloneDashboardSettings(dashboardSettings);
    const previousTiles = this.cloneDashboardTiles(dashboardSettings.tiles);
    const tile = dashboardSettings.tiles.find(candidate => candidate.order === order);

    if (!tile || !this.isDisplaySettingsChartTile(tile)) {
      return;
    }

    const previousDisplaySettings = this.getSettingsTileDisplaySettings(tile);

    const nextDisplaySettings = this.getSettingsTileDisplaySettings(tile, {
      ...previousDisplaySettings,
      ...patch,
    });

    if (equal(previousDisplaySettings, nextDisplaySettings)) {
      return;
    }

    tile.displaySettings = nextDisplaySettings;
    await this.rebuildTilesFromCurrentState();
    this.changeDetector.markForCheck();

    try {
      await this.persistDashboardSettings({
        tiles: dashboardSettings.tiles,
      }, expectedSettings);
    } catch (error) {
      dashboardSettings.tiles = previousTiles;
      await this.rebuildTilesFromCurrentState();
      this.changeDetector.markForCheck();
      this.logger.error('[SummariesComponent] Failed to persist dashboard tile display settings', error);
    }
  }

  private getSettingsTileEventFilters(tile: TileSettingsInterface): AppDashboardTileEventFiltersInterface {
    return normalizeDashboardTileEventFilters((tile as (AppDashboardChartTileSettingsInterface | AppDashboardMapTileSettingsInterface)).eventFilters);
  }

  private getSettingsTileDisplaySettings(
    tile: AppDashboardChartTileSettingsInterface,
    value: unknown = tile.displaySettings,
  ): AppDashboardChartTileDisplaySettingsInterface {
    return normalizeDashboardChartTileDisplaySettingsForChartType(tile.chartType, value, true) || {};
  }

  private isEventDataTile(tile: DashboardTileViewModel): boolean {
    if (tile.type === TileTypes.Map) {
      return !this.isRoutePreviewMapTile(tile);
    }

    return tile.type === TileTypes.Chart && (
      !isDashboardSpecialChartType((tile as DashboardChartTileViewModel).chartType)
      || isDashboardEventBackedSpecialChartType((tile as DashboardChartTileViewModel).chartType)
    );
  }

  private isEventDataSettingsTile(tile: TileSettingsInterface): boolean {
    if (tile.type === TileTypes.Map) {
      return !this.isRoutePreviewMapSettingsTile(tile);
    }

    return tile.type === TileTypes.Chart && (
      !isDashboardSpecialChartType((tile as TileChartSettingsInterface).chartType)
      || isDashboardEventBackedSpecialChartType((tile as TileChartSettingsInterface).chartType)
    );
  }

  private isRoutePreviewMapTile(tile: DashboardTileViewModel): boolean {
    return tile.type === TileTypes.Map
      && (tile as DashboardMapTileViewModel).mapSource === 'routes';
  }

  private isRoutePreviewMapSettingsTile(tile: TileSettingsInterface): boolean {
    return tile.type === TileTypes.Map
      && (tile as AppDashboardMapTileSettingsInterface).mapSource === 'routes';
  }

  private isDisplaySettingsChartTile(tile: TileSettingsInterface): tile is AppDashboardChartTileSettingsInterface {
    if (tile.type !== TileTypes.Chart) {
      return false;
    }

    const chartType = (tile as TileChartSettingsInterface).chartType;

    return isDashboardFormChartType(chartType)
      || isDashboardIntensityDistributionChartType(chartType)
      || isDashboardEfficiencyTrendChartType(chartType)
      || isDashboardPowerCurveChartType(chartType)
      || isDashboardPerformanceChartType(chartType);
  }

  private cloneDashboardTiles(tiles: TileSettingsInterface[]): TileSettingsInterface[] {
    return (tiles || []).map((tile) => this.cloneDashboardTile(tile));
  }

  private async confirmAllTileEventRangeSelection(): Promise<boolean> {
    const dialogRef = this.dialog.open(ConfirmationDialogComponent, {
      data: {
        title: 'Load all tile events?',
        message: 'Selecting All may degrade app performance and increase loading times. Continue?',
        confirmLabel: 'OK',
        cancelLabel: 'Cancel',
        confirmColor: 'warn',
      },
    });

    const confirmed = await firstValueFrom(dialogRef.afterClosed().pipe(take(1)));

    return confirmed === true;
  }

  private buildSleepListenerKey(uid: string, window: { range: AppDashboardSleepTrendRange; startMs: number; endMs: number }): string {
    const anchorKey = this.sleepTrendAnchorEndMs === null ? 'latest' : `${window.startMs}:${window.endMs}`;

    return `${uid}:${window.range}:${anchorKey}`;
  }

  private getHrvTrendRange(): AppDashboardSleepTrendRange {
    return normalizeDashboardSleepTrendRange((this.user as AppUserInterface)?.settings?.dashboardSettings?.hrvTrend?.range);
  }

  private getSleepTrendRange(): AppDashboardSleepTrendRange {
    return normalizeDashboardSleepTrendRange((this.user as AppUserInterface)?.settings?.dashboardSettings?.sleepTrend?.range);
  }

  private buildSleepTrendWindow(nowMs = Date.now()): {
    range: AppDashboardSleepTrendRange;
    startMs: number;
    endMs: number;
  } {
    const range = this.sleepTrendRange || this.getSleepTrendRange();
    const days = dashboardSleepTrendRangeDays(range);
    const windowMs = days * 24 * 60 * 60 * 1000;

    const anchorEndMs = Number.isFinite(this.sleepTrendAnchorEndMs) && this.sleepTrendAnchorEndMs !== null
      ? Math.min(this.sleepTrendAnchorEndMs, nowMs)
      : nowMs;

    return {
      range,
      startMs: Math.max(0, anchorEndMs - windowMs),
      endMs: anchorEndMs,
    };
  }

  private updateSleepTrendWindowState(window: { range: AppDashboardSleepTrendRange; startMs: number; endMs: number }): void {
    this.sleepTrendWindow = window;
    this.sleepTrendRange = window.range;
    this.sleepTrendCanNavigateOlder = true;
    this.sleepTrendCanNavigateNewer = this.sleepTrendAnchorEndMs !== null;
    this.sleepTrendWindowLabel = this.formatSleepTrendWindowLabel(window);
  }

  private formatSleepTrendWindowLabel(window: { range: AppDashboardSleepTrendRange; startMs: number; endMs: number }): string {
    const days = dashboardSleepTrendRangeDays(window.range);

    if (this.sleepTrendAnchorEndMs === null) {
      if (window.range === '1y') {
        return 'Last 1 year';
      }

      return `Last ${days} days`;
    }

    return `${this.formatSleepTrendWindowDate(window.startMs)} - ${this.formatSleepTrendWindowDate(window.endMs)}`;
  }

  private formatSleepTrendWindowDate(timestampMs: number): string {
    return getDateTimeFormatter(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(timestampMs));
  }

  private resetDerivedMetricsState(): void {
    this.dailyWorkoutSuggestionTrainingKey = null;
    this.derivedMetricsHydrated = false;
    this.clearRecoveryRefreshTimer();
    this.derivedFormPoints = null;
    this.derivedRecoveryNowContext = null;
    this.derivedAcwrContext = null;
    this.derivedRampRateContext = null;
    this.derivedMonotonyStrainContext = null;
    this.derivedFormNowContext = null;
    this.derivedFormPlus7dContext = null;
    this.derivedEasyPercentContext = null;
    this.derivedHardPercentContext = null;
    this.derivedEfficiencyDelta4wContext = null;
    this.derivedFreshnessForecastContext = null;
    this.derivedIntensityDistributionContext = null;
    this.derivedEfficiencyTrendContext = null;
    this.derivedPowerCurvePayload = null;
    this.derivedTrainingCapacityContext = null;
    this.derivedTrainingDurabilityPayload = null;
    this.derivedTrainingPowerSystemsPayload = null;
    this.derivedTrainingPowerSystemsStatus = 'missing';
    this.derivedFormStatus = 'missing';
    this.derivedRecoveryNowStatus = 'missing';
    this.derivedAcwrStatus = 'missing';
    this.derivedRampRateStatus = 'missing';
    this.derivedMonotonyStrainStatus = 'missing';
    this.derivedFormNowStatus = 'missing';
    this.derivedFormPlus7dStatus = 'missing';
    this.derivedEasyPercentStatus = 'missing';
    this.derivedHardPercentStatus = 'missing';
    this.derivedEfficiencyDelta4wStatus = 'missing';
    this.derivedFreshnessForecastStatus = 'missing';
    this.derivedIntensityDistributionStatus = 'missing';
    this.derivedEfficiencyTrendStatus = 'missing';
    this.derivedPowerCurveStatus = 'missing';
    this.derivedTrainingCapacityStatus = 'missing';
    this.derivedTrainingDurabilityStatus = 'missing';
    this.dashboardTodayReadiness = createEmptyDashboardTodayReadinessViewModel(true);
    this.dashboardTodayTrainingState = createEmptyDashboardTodayTrainingStateViewModel();
    this.dashboardGlanceSignals = buildDashboardGlanceSignals(this.dashboardTodayReadiness, this.dashboardTodayTrainingState, 'loading')
      .filter(signal => dashboardTodaySignalVisible(signal.id, this.todaySettings));
    this.refreshDerivedMetricsBannerState();
  }

  private buildDashboardTodayReadiness(): DashboardTodayReadinessViewModel {
    const uid = `${this.user?.uid || ''}`.trim();
    // The derived stream emits after every requested snapshot has answered. Wait
    // for Sleep too; an uninitialized empty list is not confirmed missing data.
    const needed = dashboardTodayDependencies(this.todaySettings);

    if (uid && ((needed.load && (!this.derivedMetricsHydrated || !this.derivedMetricsUserUID?.startsWith(`${uid}:`)))
      || (needed.sleep && (this.readinessSleepListenerKey !== `${uid}:current-readiness` || this.readinessSleepStatus === 'loading')))) {
      const pending = createEmptyDashboardTodayReadinessViewModel(true);

      if (!this.nativeReadinessSleepSessions) return pending;
      const nowMs = Date.now();
      const context = buildDashboardReadinessSignalsContext({ sleepTrend: buildDashboardSleepTrendContext(this.nativeReadinessSleepSessions), nowMs });

      if (!context?.latestSleepAtMs) return { ...pending, sleepContextText: 'No eligible night' };

      const duration = context.sleepDurationSeconds != null ? formatCanonicalSleepMetricSportsLibValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.Duration,
        context.sleepDurationSeconds, this.user?.settings?.unitSettings, { compactDuration: true }) : null;

      return { ...pending, sleepText: context.sleepScore === null ? '--' : `${this.formatDashboardTodayMetric(context.sleepScore)}/100`,
        sleepScore: context.sleepScore, sleepDurationText: duration ? [duration.value, duration.unit].filter(Boolean).join(' ') : null,
        sleepContextText: buildDashboardTodaySleepStatus(context.latestSleepAtMs, { nowMs, locale: this.locale }).contextText };
    }

    const warningText = needed.sleep && this.readinessSleepStatus === 'error'
      ? 'Sleep could not be loaded. Showing available current signals.'
      : '';

    const nowMs = Date.now();

    const formNowFromSeries = this.derivedFormStatus === 'ready'
      ? resolveDashboardFormNowContextFromPoints(this.derivedFormPoints, nowMs)
      : null;

    const rampRateFromSeries = this.derivedFormStatus === 'ready'
      ? resolveDashboardRampRateContextFromPoints(this.derivedFormPoints, nowMs)
      : null;

    const formNow = formNowFromSeries
      || (this.derivedFormNowStatus === 'ready' ? this.derivedFormNowContext : null);

    const rampRate = rampRateFromSeries
      || (this.derivedRampRateStatus === 'ready' ? this.derivedRampRateContext : null);

    const sleepTrend = buildDashboardSleepTrendContext(this.readinessSleepSessions);

    const hrvStabilityText = !warningText && this.todaySettings.metrics.includes('hrv')
      ? formatHrvStability(resolveReadinessHrvStability(sleepTrend.points, localCalendarDate(nowMs), nowMs), this.locale)
      : null;

    const context = buildDashboardReadinessSignalsContext({
      formNow,
      rampRate,
      sleepTrend,
      nowMs,
    });

    const sleepStatus = buildDashboardTodaySleepStatus(context?.latestSleepAtMs, { nowMs, locale: this.locale });
    const awaitingSleep = !warningText && sleepStatus.awaitingSleep;

    const recovery = buildDashboardRecoveryPresentation(
      this.derivedRecoveryNowStatus === 'ready' ? this.derivedRecoveryNowContext : null, {
      locale: this.locale,
      nowMs,
      unitSettings: this.user?.settings?.unitSettings,
    });

    const recoveryText = recovery?.remainingText ?? '--';
    const recoveryRemainingPercent = recovery?.remainingPercent ?? null;
    const recoveryFinishTimeMs = recovery?.finishTimeMs ?? null;
    const recoveryFinishText = recovery?.finishText ?? '';

    const loadBars = buildDashboardTodayLoadBars(
      this.derivedFormStatus === 'ready' ? this.derivedFormPoints : null,
      this.dashboardTodayTrainingState.label,
      nowMs,
    );

    if (!context) {
      return {
        ...createEmptyDashboardTodayReadinessViewModel(),
        ...(warningText ? { changeSignals: ['Sleep', 'HRV'].map(label => ({ id: label.toLowerCase(), label,
          sourceLabel: 'Source unavailable', state: 'unavailable' as const, statusText: 'Evidence unavailable', detailText: warningText })) } : {}),
        awaitingSleep,
        label: warningText ? 'Readiness unavailable' : 'Awaiting today’s sleep',
        scoreText: '',
        warningText,
        sleepContextText: warningText ? 'Sleep unavailable' : sleepStatus.contextText,
        recoveryText,
        recoveryRemainingPercent,
        recoveryFinishTimeMs,
        recoveryFinishText,
        loadBars,
        hrvStabilityText,
      };
    }

    const hrv = buildReadinessHrvDisplay(
      context.hrvPersonalRange,
      this.user?.settings?.unitSettings,
      resolveReadinessHrvRecentTrend(sleepTrend.points, nowMs),
      { latestSleepAtMs: context.latestSleepAtMs, locale: this.locale, nowMs },
    );

    const hrvRangeIndicator = buildDashboardTodayHrvRangeIndicator(context.hrvPersonalRange);
    const formText = this.formatDashboardTodayMetric(context.form, true);
    const rampText = this.formatDashboardTodayMetric(context.rampRate, true);
    const score = awaitingSleep || warningText ? null : context.score;
    const overnightHeartRateTone = this.resolveDashboardTodayRatioTone(context.overnightHeartRateRatio, true);

    const sleepDurationDisplay = context.sleepDurationSeconds != null
      ? formatCanonicalSleepMetricSportsLibValue(SLEEP_SPORTS_LIB_METRIC_FIELDS.Duration,
        context.sleepDurationSeconds, this.user?.settings?.unitSettings, { compactDuration: true }) : null;

    const heartRateValue = context.averageHeartRateBpm ?? context.minimumHeartRateBpm;
    const heartRateKind = context.averageHeartRateBpm != null ? 'avg' : 'min';

    const heartRateDisplay = heartRateValue != null
      ? formatCanonicalSleepMetricSportsLibValue(
        heartRateKind === 'avg' ? SLEEP_SPORTS_LIB_METRIC_FIELDS.AverageHeartRate : SLEEP_SPORTS_LIB_METRIC_FIELDS.MinimumHeartRate,
        heartRateValue, this.user?.settings?.unitSettings,
      ) : null;

    const matchingNights = sleepTrend.points.filter(point => !point.isPlaceholder && !point.isNap
      && (point.endTimeMs ?? point.startTimeMs) === context.latestSleepAtMs);

    const sourceLabel = resolveHealthChangeSourceLabel(matchingNights, context.latestSleepAtMs !== null);
    const hrvRange = context.hrvPersonalRange;

    const matchingHrvNights = hrvRange ? sleepTrend.points.filter(point => !point.isPlaceholder && !point.isNap && point.provider !== null
      && readinessHrvObservations(point).some(observation => observation.timestampMs === hrvRange.latestAtMs
        && observation.value === hrvRange.latestMs)) : [];

    const hrvSourceLabel = resolveHealthChangeSourceLabel(matchingHrvNights, !!hrvRange);

    const recordedText = context.latestSleepAtMs === null ? 'No eligible current night.'
      : `Night ended ${getDateTimeFormatter(this.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(context.latestSleepAtMs)}.`;

    return {
      changeSignals: [
        { id: 'hrv', label: 'HRV · 7-day average', sourceLabel: `${hrvSourceLabel} · Sleep HRV`,
          state: warningText ? 'unavailable' : personalRangeChangeState(context.hrvPersonalRange),
          statusText: warningText ? 'Evidence unavailable' : hrv.statusText,
          detailText: warningText || [hrv.valueText !== '—' ? `7-day average ${hrv.valueText}` : '',
            hrv.rangeText, hrv.latestText || recordedText].filter(Boolean).join(' · ') },
        { id: 'sleep', label: 'Sleep', sourceLabel,
          state: warningText ? 'unavailable' : context.latestSleepAtMs === null ? 'insufficient' : 'recorded',
          statusText: warningText ? 'Evidence unavailable' : context.latestSleepAtMs === null ? 'No eligible current night' : 'Recorded context',
          detailText: warningText || recordedText },
      ],
      loading: false,
      awaitingSleep,
      warningText,
      label: warningText ? 'Readiness unavailable' : awaitingSleep ? 'Awaiting today’s sleep' : context.label,
      score,
      scoreTone: resolveDashboardTodayReadinessTone(context.label, score),
      scoreText: awaitingSleep || warningText ? '' : `${this.formatDashboardTodayMetric(context.score)}/100`,
      confidenceText: `${context.confidence.charAt(0).toUpperCase()}${context.confidence.slice(1)} confidence`,
      evidenceText: `${context.availableSignalCount}/${context.totalSignalCount} signals`,
      availableSignalCount: context.availableSignalCount,
      loadText: `${formText} / ${rampText}`,
      formText,
      rampText,
      rampCue: buildDashboardTodayRampCue(context.rampRate),
      sleepText: context.sleepScore === null ? '--' : `${this.formatDashboardTodayMetric(context.sleepScore)}/100`,
      sleepDurationText: sleepDurationDisplay ? [sleepDurationDisplay.value, sleepDurationDisplay.unit].filter(Boolean).join(' ') : null,
      sleepScore: context.sleepScore,
      sleepContextText: warningText && context.latestSleepAtMs === null
        ? 'Sleep unavailable'
        : sleepStatus.contextText,
      hrvText: hrv.valueText,
      hrvStatusText: hrv.statusText,
      hrvRangeStatusText: hrv.rangeStatusText,
      hrvCue: buildDashboardTodayHrvCue(hrv.trend),
      hrvCueTone: context.hrvPersonalRange?.tone ?? 'neutral',
      hrvRangeText: hrv.rangeText,
      hrvLatestText: hrv.latestText,
      hrvStabilityText,
      hrvTone: hrv.tone,
      hrvRangeIndicator,
      overnightHeartRateText: this.formatDashboardTodayRatio(context.overnightHeartRateRatio),
      overnightHeartRateReadingText: heartRateDisplay ? [heartRateDisplay.value, heartRateDisplay.unit].filter(Boolean).join(' ') : null,
      overnightHeartRateReadingKind: heartRateDisplay ? heartRateKind : null,
      overnightHeartRateCue: buildDashboardTodayBaselineCue(context.overnightHeartRateRatio),
      overnightHeartRateDeviationPercent: context.overnightHeartRateRatio === null
        ? null
        : (context.overnightHeartRateRatio - 1) * 100,
      overnightHeartRateTone,
      overnightHeartRateContextText: heartRateDisplay || context.overnightHeartRateRatio !== null
        ? [context.overnightHeartRateCalculatedByQs ? 'Calculated by QS from Garmin samples' : '', sleepStatus.contextText].filter(Boolean).join(' · ') : '',
      recoveryText,
      recoveryRemainingPercent,
      recoveryFinishTimeMs,
      recoveryFinishText,
      loadBars,
      overnightHeartRateBars: buildDashboardTodayOvernightHeartRateBars(
        sleepTrend,
        overnightHeartRateTone,
        nowMs,
      ),
    };
  }

  private buildDashboardTodayTrainingState(): DashboardTodayTrainingStateViewModel {
    const context = buildCurrentTrainingStateContext({
      formPoints: this.derivedFormStatus === 'ready' ? this.derivedFormPoints : null,
      fallbackFormNow: this.derivedFormNowStatus === 'ready' ? this.derivedFormNowContext : null,
      fallbackRampRate: this.derivedRampRateStatus === 'ready' ? this.derivedRampRateContext : null,
    });

    const state = context.state;

    const loadDates = [context.formNow?.latestDayMs, context.rampRate?.latestDayMs]
      .filter((value): value is number => value != null && Number.isFinite(value));

    const label = state.label || 'Awaiting data';
    const scale = resolveDashboardTodayTrainingStateScale(label);

    return {
      label,
      caption: state.caption || 'TSS-derived state is preparing',
      scalePosition: scale.position,
      scaleTone: scale.tone,
      contextText: loadDates.length ? `Derived load through ${getDateTimeFormatter(this.locale, {
        dateStyle: 'medium', timeZone: 'UTC',
      }).format(Math.min(...loadDates))}.` : '',
    };
  }

  private refreshDashboardTodaySignals(): void {
    this.dashboardTodayTrainingState = this.buildDashboardTodayTrainingState();
    this.dashboardTodayReadiness = {
      ...this.buildDashboardTodayReadiness(),
      recoveryStatusText: !this.derivedMetricsHydrated || isDerivedMetricPendingStatus(this.derivedRecoveryNowStatus)
        ? 'Loading…' : this.derivedRecoveryNowStatus === 'failed' ? 'Recovery unavailable' : 'No current recovery estimate',
    };
    const uid = `${this.user?.uid || ''}`.trim();
    const loadHydrated = this.derivedMetricsHydrated && !!uid && this.derivedMetricsUserUID?.startsWith(`${uid}:`);
    const loadStatuses = [this.derivedFormStatus, this.derivedFormNowStatus, this.derivedRampRateStatus];

    const loadAvailability = !loadHydrated ? 'loading' : this.dashboardTodayTrainingState.scalePosition !== null ? 'available'
      : loadStatuses.includes('failed') ? 'unavailable' : loadStatuses.some(isDerivedMetricPendingStatus) ? 'loading' : 'insufficient';

    this.dashboardGlanceSignals = buildDashboardGlanceSignals(this.dashboardTodayReadiness, this.dashboardTodayTrainingState, loadAvailability)
      .filter(signal => dashboardTodaySignalVisible(signal.id, this.todaySettings));
  }

  private formatDashboardTodayMetric(value: number | null | undefined, signed = false): string {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      return '--';
    }

    const prefix = signed && value > 0 ? '+' : '';

    return `${prefix}${getNumberFormatter(this.locale, { maximumFractionDigits: 1 }).format(value)}`;
  }

  private formatDashboardTodayRatio(ratio: number | null | undefined): string {
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
      return '--';
    }

    return `${this.formatDashboardTodayMetric((ratio - 1) * 100, true)}%`;
  }

  private resolveDashboardTodayRatioTone(
    ratio: number | null | undefined,
    lowerIsBetter: boolean,
  ): DashboardTodayReadinessTone {
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio) || Math.abs(ratio - 1) < 0.005) {
      return 'neutral';
    }

    return (lowerIsBetter ? ratio < 1 : ratio > 1) ? 'positive' : 'negative';
  }

  private updateRecoveryRefreshTimer(): void {
    const remainingSeconds = resolveRemainingRecoverySeconds(this.derivedRecoveryNowContext);

    if (remainingSeconds === null || remainingSeconds <= 0) {
      this.clearRecoveryRefreshTimer();

      return;
    }

    if (this.recoveryRefreshIntervalHandle !== null) {
      return;
    }

    this.recoveryRefreshIntervalHandle = setInterval(() => {
      this.refreshDashboardTodaySignals();
      this.updateRecoveryRefreshTimer();
      this.refreshDerivedMetricsBannerState();
      this.changeDetector.markForCheck();
    }, RECOVERY_NOW_REFRESH_INTERVAL_MS);
  }

  private clearRecoveryRefreshTimer(): void {
    if (this.recoveryRefreshIntervalHandle === null) {
      return;
    }

    clearInterval(this.recoveryRefreshIntervalHandle);
    this.recoveryRefreshIntervalHandle = null;
  }

  private getDashboardTileSettingsSnapshot(): TileSettingsInterface[] {
    return (this.user?.settings?.dashboardSettings?.tiles ?? []).map((tile: TileSettingsInterface) => {
      const snapshot = this.cloneDashboardTile(tile);

      if (tile.type !== TileTypes.Chart) {
        return snapshot;
      }

      return {
        ...snapshot,
        dataTimeInterval: (tile as TileChartSettingsInterface).dataTimeInterval || TimeIntervals.Auto
      } as TileChartSettingsInterface;
    });
  }

  private syncTodaySummaryVisibility(): void {
    const appUser = this.user as AppUserInterface | null | undefined;
    const hiddenSections = this.isOwnerDashboard ? normalizeDashboardHiddenSections(appUser?.settings?.dashboardSettings?.hiddenSections) : [];

    if (!equal(hiddenSections, this.hiddenSectionLanes)) this.hiddenSectionLanes = hiddenSections;
    const focusReadiness = this.focusReadiness && this.isOwnerDashboard && this.showActions === true;

    if (focusReadiness && !this.todayReadinessFocused) this.focusedTodayDetailsExpanded.set(true);
    this.todayReadinessFocused = focusReadiness;
    const today = normalizeDashboardTodaySettings(appUser?.settings?.dashboardSettings?.today);

    if (focusReadiness) {
      today.readiness = true;
      today.suggestion = false;
    }

    if (!equal(today, this.todaySettings)) this.todaySettings = today;
    const showTodaySummary = focusReadiness || this.savedTodaySummaryVisible;

    if (this.showTodaySummary === showTodaySummary) {
      return;
    }

    this.showTodaySummary = showTodaySummary;
    this.refreshDerivedMetricsBannerState();
  }

  private cloneDashboardTile(tile: TileSettingsInterface): TileSettingsInterface {
    const clonedTile = {
      ...tile,
      size: tile.size ? { ...tile.size } : tile.size,
    } as TileSettingsInterface & {
      eventFilters?: AppDashboardTileEventFiltersInterface;
      displaySettings?: AppDashboardChartTileDisplaySettingsInterface;
    };

    const eventFilters = cloneDashboardTileEventFilters(
      (tile as AppDashboardChartTileSettingsInterface | AppDashboardMapTileSettingsInterface).eventFilters,
    );

    if (eventFilters) {
      clonedTile.eventFilters = eventFilters;
    } else {
      delete clonedTile.eventFilters;
    }

    if (tile.type === TileTypes.Chart) {
      const chartTile = tile as AppDashboardChartTileSettingsInterface;

      const displaySettings = cloneDashboardChartTileDisplaySettingsForChartType(
        chartTile.chartType,
        chartTile.displaySettings,
      );

      if (displaySettings) {
        clonedTile.displaySettings = displaySettings;
      } else {
        delete clonedTile.displaySettings;
      }
    }

    return clonedTile as TileSettingsInterface;
  }

  private refreshableTiles(): TileSettingsInterface[] {
    const settings = (this.user as AppUserInterface)?.settings?.dashboardSettings;
    const hidden = normalizeDashboardHiddenSections(settings?.hiddenSections);

    return (settings?.tiles || []).filter(tile => !hidden.includes(resolveDashboardTileLaneKey(tile)));
  }

  private getOrderedDashboardSettingsTiles(): TileSettingsInterface[] {
    return [...(this.user?.settings?.dashboardSettings?.tiles ?? [])]
      .sort((left, right) => left.order - right.order);
  }

  private updateDesktopTileDragCapability(): void {
    this.ensureTileLanesInitializedFromTiles();

    const hasDraggableLane = this.mainGridSections.some(section => section.tiles.length > 1)
      || this.kpiLaneTiles.length > 1;

    this.desktopTileDragEnabled = this.showActions === true
      && hasDraggableLane
      && this.matchesMediaQuery(SummariesComponent.desktopMinWidthMediaQuery)
      && this.matchesMediaQuery(SummariesComponent.finePointerMediaQuery)
      && this.matchesMediaQuery(SummariesComponent.hoverMediaQuery);
  }

  private matchesMediaQuery(query: string): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }

    return window.matchMedia(query).matches;
  }

  private cloneTileSettings(tiles: TileSettingsInterface[]): TileSettingsInterface[] {
    return tiles.map((tile: TileSettingsInterface) => this.cloneDashboardTile(tile));
  }

  private cloneDashboardViewModels(tiles: DashboardTileViewModel[]): DashboardTileViewModel[] {
    return tiles.map((tile: DashboardTileViewModel) => {
      const clonedTile = {
        ...tile,
        size: tile.size ? { ...tile.size } : tile.size,
      } as DashboardTileViewModel & { displaySettings?: AppDashboardChartTileDisplaySettingsInterface };
      if (isDashboardChartTileViewModel(tile)) {
        const chartTile = tile as AppDashboardChartTileSettingsInterface;
        const displaySettings = cloneDashboardChartTileDisplaySettingsForChartType(
          chartTile.chartType,
          chartTile.displaySettings,
        );
        if (displaySettings) {
          clonedTile.displaySettings = displaySettings;
        } else {
          delete clonedTile.displaySettings;
        }
      }
      return clonedTile;
    }) as DashboardTileViewModel[];
  }

  private withSequentialOrder<T extends { order: number }>(tiles: T[]): T[] {
    return tiles.map((tile, index) => ({ ...tile, order: index })) as T[];
  }

  private isKpiLaneTile(tile: DashboardTileViewModel): tile is DashboardChartTileViewModel {
    if (!isDashboardChartTileViewModel(tile)) {
      return false;
    }

    return isDashboardKpiChartType(tile.chartType);
  }

  private hasActivityCalendarTile(tiles: DashboardTileViewModel[]): boolean {
    return tiles.some((tile) => (
      isDashboardChartTileViewModel(tile)
      && isDashboardActivityCalendarChartType(tile.chartType)
    ));
  }

  private isKpiSettingsTile(tile: TileSettingsInterface): tile is TileChartSettingsInterface {
    if (tile.type !== TileTypes.Chart) {
      return false;
    }

    return isDashboardKpiChartType((tile as TileChartSettingsInterface).chartType);
  }

  private refreshTileLanes(): void {
    const orderedTiles = [...this.tiles].sort((left, right) => left.order - right.order);
    this.kpiLaneTiles = orderedTiles.filter((tile): tile is DashboardChartTileViewModel => this.isKpiLaneTile(tile));
    this.mainGridTiles = orderedTiles.filter(tile => !this.isKpiLaneTile(tile));
    this.refreshMainGridSections();
  }

  private ensureTileLanesInitializedFromTiles(): void {
    const sectionTileCount = this.mainGridSections.reduce((total, section) => total + section.tiles.length, 0);

    if (
      (this.kpiLaneTiles.length + this.mainGridTiles.length) !== this.tiles.length
      || sectionTileCount !== this.mainGridTiles.length
    ) {
      this.refreshTileLanes();
    }
  }

  private syncTilesFromLanesForDrop(): void {
    this.mainGridTiles = this.getFlattenedMainGridSectionTiles();
    this.tiles = [...this.kpiLaneTiles, ...this.mainGridTiles];
    this.refreshMainGridSections();
  }

  private isValidDragReorder<T>(items: T[], previousIndex: number, currentIndex: number): boolean {
    return Number.isInteger(previousIndex)
      && Number.isInteger(currentIndex)
      && previousIndex !== currentIndex
      && previousIndex >= 0
      && currentIndex >= 0
      && previousIndex < items.length
      && currentIndex < items.length;
  }

  private refreshMainGridSections(): void {
    const tilesBySection = new Map<DashboardTileSectionId, DashboardTileViewModel[]>();
    this.mainGridTiles.forEach((tile) => {
      const sectionId = resolveDashboardTileSection(tile);
      tilesBySection.set(sectionId, [...(tilesBySection.get(sectionId) || []), tile]);
    });

    this.mainGridSections = DASHBOARD_TILE_SECTION_ORDER
      .map((sectionId) => {
        const definition = getDashboardTileSectionDefinition(sectionId);
        const sectionTiles = tilesBySection.get(sectionId) || [];
        const sectionColumns = this.buildMainGridSectionColumnCount(sectionTiles, sectionId);
        const sectionCells = this.buildMainGridSectionCells(sectionTiles, sectionColumns, sectionId);

        return {
          ...definition,
          columns: sectionColumns,
          hasActivityCalendar: this.hasActivityCalendarTile(sectionTiles),
          hasHealthCharts: sectionTiles.some(tile => !!dashboardHealthMetric(tile)),
          tiles: sectionTiles,
          cells: sectionCells,
          trailingPlaceholders: this.buildMainGridTrailingPlaceholders(sectionCells, sectionColumns),
        };
      })
      .filter(section => section.tiles.length > 0);
    this.splitCalendarSection();
  }

  private refreshMainGridSectionLayout(): void {
    this.mainGridSections = this.mainGridSections.map((section) => {
      const sectionColumns = this.buildMainGridSectionColumnCount(section.tiles, section.id);
      const sectionCells = this.buildMainGridSectionCells(section.tiles, sectionColumns, section.id);

      return {
        ...section,
        columns: sectionColumns,
        hasActivityCalendar: this.hasActivityCalendarTile(section.tiles),
        hasHealthCharts: section.tiles.some(tile => !!dashboardHealthMetric(tile)),
        cells: sectionCells,
        trailingPlaceholders: this.buildMainGridTrailingPlaceholders(sectionCells, sectionColumns),
      };
    });
    this.splitCalendarSection();
  }

  private splitCalendarSection(): void {
    this.calendarGridSection = this.mainGridSections.find(section => section.id === 'calendar') || null;
    this.otherGridSections = this.mainGridSections.filter(section => section.id !== 'calendar');
  }

  private buildMainGridSectionCells(
    tiles: DashboardTileViewModel[],
    sectionColumns: number,
    sectionId: DashboardTileSectionId,
  ): DashboardTileSectionCellViewModel[] {
    const balancedRoutesMapLayout = this.getBalancedRoutesMapSectionLayout(tiles, sectionColumns, sectionId);

    const cells = tiles.map(tile => ({
      tile,
      columns: balancedRoutesMapLayout?.itemColumns
        || Math.min(this.getTilePersistedColumns(tile), sectionColumns),
    }));

    return this.stretchSingleTileRows(cells, sectionColumns);
  }

  private buildMainGridTrailingPlaceholders(
    cells: DashboardTileSectionCellViewModel[],
    sectionColumns: number,
  ): number[] {
    if (cells.length < 2) {
      return [];
    }

    const placeholderCount = getTrailingDashboardGridPlaceholderCount(
      cells.map(cell => ({
        size: {
          columns: cell.columns,
          rows: cell.tile.size?.rows,
        },
      })),
      sectionColumns,
    );

    return Array.from({ length: placeholderCount }, (_, index) => index);
  }

  private buildMainGridSectionColumnCount(
    tiles: DashboardTileViewModel[],
    sectionId: DashboardTileSectionId,
  ): number {
    const maxColumns = this.normalizeGridColumnCount(this.numberOfCols);

    if (!tiles.length || maxColumns <= 1) {
      return 1;
    }

    const balancedRoutesMapLayout = this.getBalancedRoutesMapSectionLayout(tiles, maxColumns, sectionId);

    if (balancedRoutesMapLayout) {
      return balancedRoutesMapLayout.columns;
    }

    const tileColumns = tiles.map(tile => Math.min(this.getTilePersistedColumns(tile), maxColumns));

    if (tileColumns.every(columns => columns === 1)) {
      return this.getBalancedOneColumnSectionColumnCount(tiles.length, maxColumns);
    }

    if (tiles.every(tile => this.getTilePersistedRows(tile) === 1)) {
      return this.getBalancedMixedSectionColumnCount(tileColumns, maxColumns);
    }

    const totalColumns = tileColumns.reduce((total, columns) => total + columns, 0);

    return Math.min(maxColumns, Math.max(1, totalColumns));
  }

  private getBalancedMixedSectionColumnCount(tileColumns: number[], maxColumns: number): number {
    const minColumns = Math.max(...tileColumns);

    const candidateColumns = Array.from(
      { length: (maxColumns - minColumns) + 1 },
      (_, index) => minColumns + index,
    );

    return candidateColumns.reduce((bestColumns, columns) => {
      const bestScore = this.getMixedSectionLayoutScore(tileColumns, bestColumns, maxColumns);
      const candidateScore = this.getMixedSectionLayoutScore(tileColumns, columns, maxColumns);

      if (candidateScore < bestScore) {
        return columns;
      }

      if (candidateScore === bestScore && columns > bestColumns) {
        return columns;
      }

      return bestColumns;
    }, minColumns);
  }

  private getMixedSectionLayoutScore(
    tileColumns: number[],
    columns: number,
    maxColumns: number,
  ): number {
    const rows = this.packSingleRowTileColumns(tileColumns, columns);

    const emptyColumns = rows.reduce((total, row) => {
      if (row.itemIndexes.length === 1) {
        return total;
      }

      return total + (columns - row.usedColumns);
    }, 0);

    const columnPenalty = maxColumns - columns;

    return (emptyColumns * 4) + rows.length + columnPenalty;
  }

  private stretchSingleTileRows(
    cells: DashboardTileSectionCellViewModel[],
    sectionColumns: number,
  ): DashboardTileSectionCellViewModel[] {
    if (
      cells.length < 2
      || sectionColumns <= 1
      || cells.some(cell => this.getTilePersistedRows(cell.tile) > 1)
    ) {
      return cells;
    }

    const rows = this.packSingleRowTileColumns(cells.map(cell => cell.columns), sectionColumns);

    const stretchedIndexes = new Set(
      rows
        .filter(row => row.itemIndexes.length === 1)
        .map(row => row.itemIndexes[0]),
    );

    if (!stretchedIndexes.size) {
      return cells;
    }

    return cells.map((cell, index) => stretchedIndexes.has(index)
      ? { ...cell, columns: sectionColumns }
      : cell);
  }

  private packSingleRowTileColumns(
    tileColumns: number[],
    columns: number,
  ): Array<{ itemIndexes: number[]; usedColumns: number }> {
    const rows: Array<{ itemIndexes: number[]; usedColumns: number }> = [];
    let currentRow = { itemIndexes: [] as number[], usedColumns: 0 };

    tileColumns.forEach((persistedColumns, index) => {
      const itemColumns = Math.min(Math.max(1, persistedColumns), columns);

      if (currentRow.itemIndexes.length && currentRow.usedColumns + itemColumns > columns) {
        rows.push(currentRow);
        currentRow = { itemIndexes: [], usedColumns: 0 };
      }

      currentRow.itemIndexes.push(index);
      currentRow.usedColumns += itemColumns;

      if (currentRow.usedColumns === columns) {
        rows.push(currentRow);
        currentRow = { itemIndexes: [], usedColumns: 0 };
      }
    });

    if (currentRow.itemIndexes.length) {
      rows.push(currentRow);
    }

    return rows;
  }

  private getBalancedRoutesMapSectionLayout(
    tiles: DashboardTileViewModel[],
    maxColumns: number,
    sectionId: DashboardTileSectionId,
  ): SparseEqualWidthDashboardGridLayout | null {
    if (sectionId !== 'routesMaps') {
      return null;
    }

    return getSparseEqualWidthDashboardGridLayout(tiles.length, maxColumns);
  }

  private getBalancedOneColumnSectionColumnCount(tileCount: number, maxColumns: number): number {
    if (tileCount <= maxColumns) {
      return Math.max(1, tileCount);
    }

    const candidateColumns = Array.from(new Set([maxColumns, maxColumns - 1]))
      .filter(columns => columns > 1);

    return candidateColumns.reduce((bestColumns, columns) => {
      const bestScore = this.getOneColumnSectionLayoutScore(tileCount, bestColumns, maxColumns);
      const candidateScore = this.getOneColumnSectionLayoutScore(tileCount, columns, maxColumns);

      if (candidateScore < bestScore) {
        return columns;
      }

      if (candidateScore === bestScore && columns > bestColumns) {
        return columns;
      }

      return bestColumns;
    }, maxColumns);
  }

  private getOneColumnSectionLayoutScore(tileCount: number, columns: number, maxColumns: number): number {
    const rowCount = Math.ceil(tileCount / columns);
    const emptyCells = (rowCount * columns) - tileCount;
    const columnPenalty = maxColumns - columns;

    return (emptyCells * 4) + rowCount + columnPenalty;
  }

  private getTilePersistedColumns(tile: DashboardTileViewModel): number {
    const columns = Number(tile.size?.columns);

    if (!Number.isFinite(columns) || columns < 1) {
      return 1;
    }

    return Math.floor(columns);
  }

  private getTilePersistedRows(tile: DashboardTileViewModel): number {
    const rows = Number(tile.size?.rows);

    if (!Number.isFinite(rows) || rows < 1) {
      return 1;
    }

    return Math.floor(rows);
  }

  private normalizeGridColumnCount(columns: number | string | null | undefined): number {
    const parsedColumns = Number(columns);

    if (!Number.isFinite(parsedColumns) || parsedColumns < 1) {
      return 1;
    }

    return Math.floor(parsedColumns);
  }

  private getFlattenedMainGridSectionTiles(): DashboardTileViewModel[] {
    return orderDashboardTilesByIntentSections(this.mainGridSections.flatMap(section => section.tiles))
      .filter(tile => !this.isKpiLaneTile(tile));
  }

  private getOrderedMainSettingsTilesBySection(tiles: TileSettingsInterface[]): TileSettingsInterface[] {
    return orderDashboardTilesByIntentSections(tiles).filter(tile => !this.isKpiSettingsTile(tile));
  }

  private async persistLaneOrder(): Promise<void> {
    if (!this.desktopTileDragEnabled) {
      return;
    }

    const dashboardSettings = this.user?.settings?.dashboardSettings;

    if (!dashboardSettings?.tiles?.length || !this.showActions || this.tiles.length < 2) {
      return;
    }

    const orderedSettingsTiles = this.getOrderedDashboardSettingsTiles();

    if (!orderedSettingsTiles.length) {
      return;
    }

    const currentViewOrder = [...this.kpiLaneTiles, ...this.getFlattenedMainGridSectionTiles()].map(tile => tile.order);

    const currentSettingsOrder = [
      ...orderedSettingsTiles.filter(tile => this.isKpiSettingsTile(tile)).map(tile => tile.order),
      ...this.getOrderedMainSettingsTilesBySection(orderedSettingsTiles).map(tile => tile.order),
    ];

    if (this.getOrderSignature(currentViewOrder) === this.getOrderSignature(currentSettingsOrder)) {
      return;
    }

    const settingsByOrder = new Map<number, TileSettingsInterface>(
      orderedSettingsTiles.map(tile => [tile.order, tile])
    );

    const nextKpiSettingsTiles = this.kpiLaneTiles
      .map(tile => settingsByOrder.get(tile.order))
      .filter((tile): tile is TileSettingsInterface => !!tile);

    const nextMainGridSettingsTiles = this.getFlattenedMainGridSectionTiles()
      .map(tile => settingsByOrder.get(tile.order))
      .filter((tile): tile is TileSettingsInterface => !!tile);

    const nextSettingsTiles = [...nextKpiSettingsTiles, ...nextMainGridSettingsTiles];

    if (nextSettingsTiles.length !== orderedSettingsTiles.length) {
      this.logger.warn('[SummariesComponent] Skipping dashboard tile drag persist because order mapping was incomplete.');

      return;
    }

    const expectedSettings = cloneDashboardSettings(dashboardSettings);
    const previousSettingsTiles = this.cloneTileSettings(dashboardSettings.tiles);
    const previousRenderedTiles = this.cloneDashboardViewModels(this.tiles);

    const previousRenderedTilesByPersistedOrder = [...previousRenderedTiles]
      .sort((left, right) => left.order - right.order);

    const nextOrderByPreviousOrder = new Map<number, number>();
    nextSettingsTiles.forEach((tile, nextOrder) => nextOrderByPreviousOrder.set(tile.order, nextOrder));
    const previousOrderByNextOrder = new Map<number, number>();
    nextOrderByPreviousOrder.forEach((nextOrder, previousOrder) => previousOrderByNextOrder.set(nextOrder, previousOrder));

    dashboardSettings.tiles = this.withSequentialOrder(nextSettingsTiles);
    this.tiles = this.withSequentialOrder(this.cloneDashboardViewModels([...this.kpiLaneTiles, ...this.getFlattenedMainGridSectionTiles()]));
    this.refreshTileLanes();
    this.dashboardTileSettingsSnapshot = this.getDashboardTileSettingsSnapshot();
    this.remapTileEventStateForOrderChange(nextOrderByPreviousOrder);
    this.loaded();
    this.changeDetector.markForCheck();

    try {
      await this.persistDashboardSettings({
        tiles: dashboardSettings.tiles,
      }, expectedSettings);
      this.updateDesktopTileDragCapability();
    } catch (error) {
      dashboardSettings.tiles = this.cloneTileSettings(previousSettingsTiles);
      this.tiles = this.withSequentialOrder(this.cloneDashboardViewModels(previousRenderedTilesByPersistedOrder));
      this.refreshTileLanes();
      this.dashboardTileSettingsSnapshot = this.getDashboardTileSettingsSnapshot();
      this.remapTileEventStateForOrderChange(previousOrderByNextOrder);
      this.loaded();
      this.changeDetector.markForCheck();
      this.updateDesktopTileDragCapability();
      this.logger.error('[SummariesComponent] Failed to persist dashboard tile drag order update', error);
    }
  }

  private getOrderSignature(orders: number[]): string {
    return orders.join(',');
  }

  private unsubscribeFromAll() {
    this.unsubscribeHrv();
    this.unsubscribeThemeSubscription();
    this.clearRecoveryRefreshTimer();

    if (this.derivedMetricsSubscription) {
      this.derivedMetricsSubscription.unsubscribe();
      this.derivedMetricsSubscription = null;
      this.derivedMetricsUserUID = null;
    }

    if (this.sleepSubscription) {
      this.sleepSubscription.unsubscribe();
      this.sleepSubscription = null;
      this.sleepListenerKey = null;
    }

    this.unsubscribeReadinessSleepSubscription();
    this.unsubscribeTileEventSubscriptions();
    this.unsubscribeRoutePreviewSubscription();
  }

  private unsubscribeTileEventSubscriptions(): void {
    this.tileEventSubscriptions.forEach(subscription => subscription.unsubscribe());
    this.tileEventSubscriptions.clear();
    this.tileEventSubscriptionStates.clear();
    this.tileEventListenerKeys.clear();
    this.tileEventQueries.clear();
    this.tileEventUserUID = null;
    this.tileEventAnchorEndMsByOrder.clear();
    this.tileEventsByOrder = {};
    this.tileEventLoadingByOrder = {};
  }

  public retryDerivedMetricsRebuild(): void {
    if (!this.user) {
      return;
    }

    this.dashboardDerivedMetricsService.ensureForDashboard(this.user, {
      formPoints: this.derivedFormPoints,
      recoveryNow: this.derivedRecoveryNowContext,
      acwr: this.derivedAcwrContext,
      rampRate: this.derivedRampRateContext,
      monotonyStrain: this.derivedMonotonyStrainContext,
      formNow: this.derivedFormNowContext,
      formPlus7d: this.derivedFormPlus7dContext,
      easyPercent: this.derivedEasyPercentContext,
      hardPercent: this.derivedHardPercentContext,
      efficiencyDelta4w: this.derivedEfficiencyDelta4wContext,
      freshnessForecast: this.derivedFreshnessForecastContext,
      intensityDistribution: this.derivedIntensityDistributionContext,
      efficiencyTrend: this.derivedEfficiencyTrendContext,
      trainingSummary: null,
      trainingBuildComparison: null,
      trainingCapacity: this.derivedTrainingCapacityContext,
      trainingPowerSystems: this.derivedTrainingPowerSystemsPayload,
      trainingExplanation: null,
      trainingDurability: this.derivedTrainingDurabilityPayload,
      trainingReadiness: null,
      bodyWeightTrend: null,
      trainingSwimPerformance: null,
      powerCurve: this.derivedPowerCurvePayload,
      formStatus: this.derivedFormStatus,
      recoveryNowStatus: this.derivedRecoveryNowStatus,
      acwrStatus: this.derivedAcwrStatus,
      rampRateStatus: this.derivedRampRateStatus,
      monotonyStrainStatus: this.derivedMonotonyStrainStatus,
      formNowStatus: this.derivedFormNowStatus,
      formPlus7dStatus: this.derivedFormPlus7dStatus,
      easyPercentStatus: this.derivedEasyPercentStatus,
      hardPercentStatus: this.derivedHardPercentStatus,
      efficiencyDelta4wStatus: this.derivedEfficiencyDelta4wStatus,
      freshnessForecastStatus: this.derivedFreshnessForecastStatus,
      intensityDistributionStatus: this.derivedIntensityDistributionStatus,
      efficiencyTrendStatus: this.derivedEfficiencyTrendStatus,
      trainingSummaryStatus: 'missing',
      trainingBuildComparisonStatus: 'missing',
      trainingCapacityStatus: this.derivedTrainingCapacityStatus,
      trainingPowerSystemsStatus: this.derivedTrainingPowerSystemsStatus,
      trainingExplanationStatus: 'missing',
      trainingDurabilityStatus: this.derivedTrainingDurabilityStatus,
      trainingReadinessStatus: 'missing',
      bodyWeightTrendStatus: 'missing',
      trainingSwimPerformanceStatus: 'missing',
      powerCurveStatus: this.derivedPowerCurveStatus,
    }, { force: true, metricKinds: this.resolveDashboardDerivedMetricKinds() });
  }

  private refreshDerivedMetricsBannerState(): void {
    const dashboardTiles = this.user?.settings?.dashboardSettings?.tiles ?? [];

    const relevantStatuses = dashboardTiles
      .map((tile) => {
        if (tile.type !== TileTypes.Chart) {
          return null;
        }

        return this.resolveDerivedStatusForChartType((tile as TileChartSettingsInterface).chartType);
      })
      .filter((status): status is DashboardDerivedMetricStatus => !!status);

    const needed = dashboardTodayDependencies(this.todaySettings);

    if (this.showTodaySummary) {
      const nowMs = Date.now();

      if (needed.load) relevantStatuses.push(this.derivedFormStatus);
      const remainingRecoverySeconds = resolveRemainingRecoverySeconds(this.derivedRecoveryNowContext, nowMs);

      if (needed.recovery && remainingRecoverySeconds !== null && remainingRecoverySeconds > 0) {
        relevantStatuses.push(this.derivedRecoveryNowStatus);
      }

      if (needed.load && !resolveDashboardFormNowContextFromPoints(this.derivedFormPoints, nowMs)) {
        relevantStatuses.push(this.derivedFormNowStatus);
      }

      if (needed.load && !resolveDashboardRampRateContextFromPoints(this.derivedFormPoints, nowMs)) {
        relevantStatuses.push(this.derivedRampRateStatus);
      }
    }

    const refreshPhase = resolveDerivedMetricsRefreshPhase(relevantStatuses);

    if (refreshPhase === 'failed') {
      this.derivedMetricsBanner = {
        type: 'warning',
        title: 'Couldn’t update your dashboard',
        description: 'Try again in a moment. Some values may be out of date.',
        showRetry: true,
      };

      return;
    }

    if (refreshPhase === 'refreshing' || refreshPhase === 'building') {
      // Once Today has settled, unfinished tiles report their own loading state.
      // Keeping their work in this page-level status hides the greeting and makes
      // a mostly rendered dashboard look blocked by its slowest chart.
      if (this.showTodaySummary && !this.dashboardTodayReadiness.loading) {
        this.derivedMetricsBanner = null;

        return;
      }

      this.derivedMetricsBanner = {
        type: 'pending',
        title: refreshPhase === 'refreshing' ? 'Updating your dashboard…' : 'Preparing your dashboard…',
        description: refreshPhase === 'refreshing'
          ? 'You can keep browsing while your latest data is added.'
          : 'Your charts and stats will appear as they’re ready.',
        showRetry: false,
      };

      return;
    }

    this.derivedMetricsBanner = null;
  }

  private getAggregationPreferences(): EventStatAggregationPreferences {
    return {
      removeAscentForEventTypes: this.user?.settings?.summariesSettings?.removeAscentForEventTypes,
      removeDescentForEventTypes: (this.user?.settings?.summariesSettings as { removeDescentForEventTypes?: unknown } | undefined)?.removeDescentForEventTypes as any,
    };
  }

  private getDashboardInputDependencySnapshot(user: User | null | undefined, eventUser: User | null | undefined): Record<string, unknown> {
    const appUser = user as AppUserInterface | null | undefined;

    const summariesSettings = appUser?.settings?.summariesSettings as {
      removeAscentForEventTypes?: unknown;
      removeDescentForEventTypes?: unknown;
    } | undefined;

    return {
      userUID: `${user?.uid || ''}`.trim(),
      eventUserUID: `${eventUser?.uid || user?.uid || ''}`.trim(),
      startOfTheWeek: appUser?.settings?.unitSettings?.startOfTheWeek ?? null,
      hrvTrendRange: normalizeDashboardSleepTrendRange(appUser?.settings?.dashboardSettings?.hrvTrend?.range),
      sleepTrendRange: normalizeDashboardSleepTrendRange(appUser?.settings?.dashboardSettings?.sleepTrend?.range),
      showTodaySummary: appUser?.settings?.dashboardSettings?.showTodaySummary !== false,
      today: normalizeDashboardTodaySettings(appUser?.settings?.dashboardSettings?.today),
      removeAscentForEventTypes: summariesSettings?.removeAscentForEventTypes ?? null,
      removeDescentForEventTypes: summariesSettings?.removeDescentForEventTypes ?? null,
    };
  }

  // @todo refactor
  private getRowHeight() {
    const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;

    return Math.abs(angle) % 180 === 90 ? '40vw' : '40vh';
  }

  private getNumberOfColumns() {
    if (window.innerWidth < 860) {
      return 1;
    }

    if (window.innerWidth < 1500) {
      return 2;
    }

    return 4;
  }


  getChartTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardChartTileViewModel {
    return tile as DashboardChartTileViewModel;
  }

  getMapTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardMapTileViewModel {
    return tile as DashboardMapTileViewModel;
  }

  getRecoveryNowStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardRecoveryNowChartType(tile.chartType)) {
      return null;
    }

    return this.derivedRecoveryNowStatus;
  }

  getFormStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFormChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFormStatus;
  }

  getAcwrStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardAcwrKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedAcwrStatus;
  }

  getRampRateStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardRampRateKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedRampRateStatus;
  }

  getMonotonyStrainStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardMonotonyStrainKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedMonotonyStrainStatus;
  }

  getFormNowStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFormNowKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFormNowStatus;
  }

  getFitnessCtlStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFitnessCtlKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFormStatus;
  }

  getFatigueAtlStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFatigueAtlKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFormStatus;
  }

  getFormPlus7dStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFormPlus7dKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFormPlus7dStatus;
  }

  getEasyPercentStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardEasyPercentKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedEasyPercentStatus;
  }

  getHardPercentStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardHardPercentKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedHardPercentStatus;
  }

  getEfficiencyDelta4wStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardEfficiencyDelta4wKpiChartType(tile.chartType)) {
      return null;
    }

    return this.derivedEfficiencyDelta4wStatus;
  }

  getFreshnessForecastStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardFreshnessForecastChartType(tile.chartType)) {
      return null;
    }

    return this.derivedFreshnessForecastStatus;
  }

  getIntensityDistributionStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardIntensityDistributionChartType(tile.chartType)) {
      return null;
    }

    return this.derivedIntensityDistributionStatus;
  }

  getEfficiencyTrendStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    if (!isDashboardChartTileViewModel(tile)) {
      return null;
    }

    if (!isDashboardEfficiencyTrendChartType(tile.chartType)) {
      return null;
    }

    return this.derivedEfficiencyTrendStatus;
  }

  getAerobicCapacityStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    return isDashboardChartTileViewModel(tile) && isDashboardAerobicCapacityKpiChartType(tile.chartType)
      ? this.derivedTrainingCapacityStatus
      : null;
  }

  getAerobicDurabilityStatusForTile(tile: DashboardTileViewModel | TileSettingsInterface): DashboardDerivedMetricStatus | null {
    return isDashboardChartTileViewModel(tile) && isDashboardAerobicDurabilityKpiChartType(tile.chartType)
      ? this.derivedTrainingDurabilityStatus
      : null;
  }

  getPerformanceStatusForTile(tile: DashboardTileViewModel): DashboardDerivedMetricStatus | null {
    return this.resolveDerivedStatusForChartType(tile['chartType']);
  }

  private resolveDerivedStatusForChartType(chartType: unknown): DashboardDerivedMetricStatus | null {
    if (isDashboardPowerCapacityChartType(chartType)) return this.derivedTrainingPowerSystemsStatus;

    if (chartType === DASHBOARD_DURABILITY_CHART_TYPE) return this.derivedTrainingDurabilityStatus;

    if (isDashboardFormChartType(chartType)) {
      return this.derivedFormStatus;
    }

    if (isDashboardRecoveryNowChartType(chartType)) {
      return this.derivedRecoveryNowStatus;
    }

    if (isDashboardAcwrKpiChartType(chartType)) {
      return this.derivedAcwrStatus;
    }

    if (isDashboardRampRateKpiChartType(chartType)) {
      return this.derivedRampRateStatus;
    }

    if (isDashboardMonotonyStrainKpiChartType(chartType)) {
      return this.derivedMonotonyStrainStatus;
    }

    if (isDashboardFormNowKpiChartType(chartType)) {
      return this.derivedFormNowStatus;
    }

    if (isDashboardFitnessCtlKpiChartType(chartType) || isDashboardFatigueAtlKpiChartType(chartType)) {
      return this.derivedFormStatus;
    }

    if (isDashboardFormPlus7dKpiChartType(chartType)) {
      return this.derivedFormPlus7dStatus;
    }

    if (isDashboardEasyPercentKpiChartType(chartType)) {
      return this.derivedEasyPercentStatus;
    }

    if (isDashboardHardPercentKpiChartType(chartType)) {
      return this.derivedHardPercentStatus;
    }

    if (isDashboardEfficiencyDelta4wKpiChartType(chartType)) {
      return this.derivedEfficiencyDelta4wStatus;
    }

    if (isDashboardFreshnessForecastChartType(chartType)) {
      return this.derivedFreshnessForecastStatus;
    }

    if (isDashboardIntensityDistributionChartType(chartType)) {
      return this.derivedIntensityDistributionStatus;
    }

    if (isDashboardEfficiencyTrendChartType(chartType)) {
      return this.derivedEfficiencyTrendStatus;
    }

    if (isDashboardPowerCurveChartType(chartType)) {
      return this.derivedPowerCurveStatus;
    }

    if (isDashboardAerobicCapacityKpiChartType(chartType)) {
      return this.derivedTrainingCapacityStatus;
    }

    if (isDashboardAerobicDurabilityKpiChartType(chartType)) {
      return this.derivedTrainingDurabilityStatus;
    }

    return null;
  }

}
