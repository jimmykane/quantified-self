import { DOCUMENT } from '@angular/common';
import { mobilePocProject } from 'app/firebase/local-emulator-profile';
import { environment } from '../../../environments/environment';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import type { AppUserInterface } from '../../models/app-user.interface';
import { getUserChartDataTypesToUse } from '../../helpers/app-chart-data-types.helper';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  viewChild,
  afterNextRender,
  Injector,
  DestroyRef,
  inject,
  OnInit,
  signal
} from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { debounceTime } from 'rxjs/operators';
import { catchError, combineLatest, defer, distinctUntilChanged, EMPTY, firstValueFrom, map, of, startWith, Subject, Subscription, switchMap, tap, timeout } from 'rxjs';

import { ActivityInterface } from '@sports-alliance/sports-lib';
import { AppEventInterface, BenchmarkResult, getBenchmarkPairKey } from '@shared/app-event.interface';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAuthService } from '../../authentication/app.auth.service';
import { User } from '@sports-alliance/sports-lib';
import {
  XAxisTypes
} from '@sports-alliance/sports-lib';
import {
  DataAltitude,
  DataDistance,
  DataGPSAltitude,
  DataGrade,
  DataGradeSmooth,
  DataStrydAltitude,
  DataGradeAdjustedSpeed,
  DataIBI,
  DataLatitudeDegrees,
  DataLongitudeDegrees,
  DataSpeed,
} from '@sports-alliance/sports-lib';
import { AppThemeService } from '../../services/app.theme.service';
import { AppThemes } from '@sports-alliance/sports-lib';
import { AppUserService } from '../../services/app.user.service';
import { AppActivitySelectionService } from '../../services/activity-selection-service/app-activity-selection.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { LoggerService } from '../../services/logger.service';
import { AppEventService } from '../../services/app.event.service';
import { shouldRenderIntensityZonesChart } from '../../helpers/intensity-zones-chart-data-helper';
import { PerformanceCurveDataService } from '../../services/performance-curve-data.service';
import { eventSourceVersion, reconcileEventDetailsLiveUpdate } from '../../utils/event-live-reconcile';
import { hasEventChartableData } from '../../helpers/event-echarts-data.helper';
import { resolveEventChartXAxisType } from '../../helpers/event-echarts-xaxis.helper';
import { hasVisibleEventLaps } from '../../helpers/event-lap-type.helper';
import { isMergeOrBenchmarkEvent } from '../../helpers/event-visibility.helper';
import { hasVisibleEventJumps } from '../../helpers/event-jump-type.helper';
import { hasVisibleSwimLengths } from '../../helpers/event-swim-length.helper';
import { getSwimIntervalActivity } from '../../helpers/event-swim-interval.helper';
import { getBenchmarkRRIntervalSource, hasBenchmarkRRStats } from '../../helpers/benchmark-rr.helper';
import { getAppNonUnitBasedChartDataTypes } from '../../helpers/app-chart-data-types.helper';
import { AppBenchmarkFlowService, type BenchmarkFlowConfig } from '../../services/app.benchmark-flow.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { AppHapticsService } from '../../services/app.haptics.service';
import type { EventRead } from '@shared/event-read';
import { RouteProgressService } from '../../services/route-progress.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { isAndroidWebView } from '../../helpers/android-webview.helper';
import { EventResolverData } from '../../resolvers/event.resolver';
import {
  EVENT_DIVE_PROFILE_CHART_DATA_TYPES,
  EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES,
  hasEventDiveProfileData,
} from '../../helpers/event-dive-profile.helper';
import { TrainingImpactService, type TrainingImpactSnapshotState } from '../../services/training-impact.service';
import { buildTrainingSessionImpactView } from '../../helpers/training-impact.helper';
import type { SwimChartFocus } from '../../helpers/event-swim-chart-focus.helper';
import { isBenchmarkEvent, isBenchmarkEventForTrainingMetrics } from '@shared/event-classification';

@Component({
  selector: 'app-event-card',
  templateUrl: './event.card.component.html',
  styleUrls: ['./event.card.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false
})
export class EventCardComponent implements OnInit {
  readonly showBasemap = environment.firebase.projectId !== mobilePocProject || !!environment.mapboxAccessToken;
  // Inject services
  private destroyRef = inject(DestroyRef);
  private route = inject(ActivatedRoute);
  public router = inject(Router);
  private authService = inject(AppAuthService);
  private userService = inject(AppUserService);
  private activitySelectionService = inject(AppActivitySelectionService);
  private userSettingsQuery = inject(AppUserSettingsQueryService);
  private snackBar = inject(MatSnackBar);
  private themeService = inject(AppThemeService);
  private logger = inject(LoggerService);
  private eventService = inject(AppEventService);
  private performanceCurveDataService = inject(PerformanceCurveDataService);
  private benchmarkFlow = inject(AppBenchmarkFlowService);
  private trainingImpactService = inject(TrainingImpactService);

  // Signal-based state
  public event = signal<AppEventInterface | null>(null);
  public isBenchmark = computed(() => isBenchmarkEvent(this.event()));
  public currentUser = signal<User | null>(null);
  public selectedActivitiesInstant = signal<ActivityInterface[]>([]);
  public selectedActivitiesDebounced = signal<ActivityInterface[]>([]);
  public isDownloading = signal<boolean>(false);
  public targetUserID = signal<string>('');
  public isPublicShare = signal<boolean>(false);
  public shareKind = signal<'event' | 'comparison'>('event');
  public loadError = signal<EventResolverData['loadError'] | null>(null);
  readonly progressiveDetails = this.route.snapshot.data?.['progressiveDetails'] === true;
  readonly privateSummary = signal<AppEventInterface | null>(null);
  readonly privateLoadState = signal<'record' | 'source' | 'ready' | 'unavailable' | 'record-error' | 'source-error'>('record');
  private readonly navigationPreview = signal<EventRead | null>(null);
  private readonly storedEvent = signal<AppEventInterface | null>(null);
  readonly summaryPreview = computed(() => this.privateSummary() ?? this.navigationPreview());
  readonly summaryEvent = computed(() => this.event() ?? this.storedEvent());
  readonly summaryActivities = computed(() => this.event()
    ? this.selectedActivitiesInstant()
    : this.storedEvent()?.getActivities() ?? []);

  private readonly routeProgress = inject(RouteProgressService);
  private readonly workspaceNavigation = isAndroidWebView(inject(DOCUMENT).defaultView)
    ? inject(ShellNavigationEffectsService) : null;
  private readonly trackSummaryRead = effect(onCleanup => {
    if (this.progressiveDetails && this.privateLoadState() === 'record' && !this.privateSummary()) {
      onCleanup(this.routeProgress.beginRead());
    }
  });
  private readonly haptics = inject(AppHapticsService);
  private readonly retryPrivateRecord$ = new Subject<void>();
  private readonly retryPrivateSource$ = new Subject<void>();
  private publicViewerUser = signal<User | null>(null);
  private liveSyncSubscription: Subscription | null = null;
  private liveSyncRouteKey: string | null = null;
  private liveReloadInProgress = false;
  // undefined means no queued update; null invalidates an in-flight read after source/access loss.
  private pendingLiveEvent: AppEventInterface | null | undefined;
  private benchmarkAutoOpenAttemptedForEventID: string | null = null;

  // Computed signals for template - replaces method calls
  public hasLapsFlag = computed(() =>
    (isMergeOrBenchmarkEvent(this.event()) && this.selectedActivitiesInstant().length > 0)
      || hasVisibleEventLaps(this.selectedActivitiesInstant())
      || this.selectedActivitiesInstant().some(activity => !!getSwimIntervalActivity(activity))
  );

  public hasJumpsFlag = computed(() =>
    hasVisibleEventJumps(this.selectedActivitiesInstant())
  );

  public hasSwimLengthsFlag = computed(() =>
    hasVisibleSwimLengths(this.selectedActivitiesInstant())
  );

  public hasIntensityZonesFlag = computed(() =>
    shouldRenderIntensityZonesChart(this.selectedActivitiesInstant())
  );

  public hasDiveProfileFlag = computed(() =>
    hasEventDiveProfileData(this.selectedActivitiesInstant())
  );

  public hasRRDataFlag = computed(() => this.selectedActivitiesInstant().some(activity =>
    hasBenchmarkRRStats(activity) || getBenchmarkRRIntervalSource(activity) !== null
  ));

  public performanceCurveAvailability = computed(() =>
    this.performanceCurveDataService.getAvailability(this.selectedActivitiesInstant(), {
      isMerge: this.event()?.isMerge === true,
    })
  );

  public hasPowerCurveFlag = computed(() =>
    this.performanceCurveAvailability().hasPowerCurve
  );

  public hasDurabilityFlag = computed(() =>
    this.performanceCurveAvailability().hasDurability
  );

  public durabilityOutputUnavailableFlag = computed(() =>
    this.performanceCurveAvailability().durabilityOutputUnavailable
  );

  public hasCadencePowerFlag = computed(() =>
    this.performanceCurveAvailability().hasCadencePower
  );

  public hasPerformanceChartsFlag = computed(() =>
    !this.isBenchmark() && (
      this.hasIntensityZonesFlag()
      || this.hasPowerCurveFlag()
      || this.hasDurabilityFlag()
      || this.hasCadencePowerFlag()
    )
  );

  public hasDevicesFlag = computed(() =>
    this.event()?.getActivities().some(a =>
      a.creator?.devices?.some(d => d.name || d.manufacturer)
    ) ?? false
  );

  public hasPositionsFlag = computed(() =>
    this.event()?.getActivities().some(a => a.hasPositionData()) ?? false
  );

  public hasChartDataFlag = computed(() => {
    const event = this.event();
    const user = this.displayUser();
    const selectedActivities = this.selectedActivitiesDebounced();

    if (!event || !user || selectedActivities.length === 0) {
      return false;
    }

    const chartSettings = this.userSettingsQuery.chartSettings();

    const xAxisType = resolveEventChartXAxisType(
      event,
      chartSettings?.xAxisType ?? XAxisTypes.Duration,
      selectedActivities
    );

    return hasEventChartableData(selectedActivities, xAxisType);
  });

  private readonly eventChartElement = viewChild<unknown, ElementRef<HTMLElement>>('eventChart', { read: ElementRef });
  private readonly focusInjector = inject(Injector);
  private readonly swimChartFocusRequest = signal<{ event: AppEventInterface; focus: SwimChartFocus } | null>(null);
  public readonly canFocusSwimCharts = computed(() => this.hasChartDataFlag()
    && this.selectedActivitiesInstant().length === this.selectedActivitiesDebounced().length
    && this.selectedActivitiesInstant().every(activity => this.selectedActivitiesDebounced().includes(activity))
    && resolveEventChartXAxisType(this.event(), this.userSettingsQuery.chartSettings()?.xAxisType ?? XAxisTypes.Duration,
      this.selectedActivitiesDebounced()) !== XAxisTypes.Distance);
  public readonly swimChartFocus = computed(() => {
    const request = this.swimChartFocusRequest();

    return request && request.event === this.event() && this.canFocusSwimCharts()
      && this.selectedActivitiesInstant().includes(request.focus.activity)
      && this.selectedActivitiesDebounced().includes(request.focus.activity) ? request.focus : null;
  });

  private readonly analytics = inject(AppAnalyticsService);
  private lastMeasuredView = '';
  private readonly measureOwnedResult = effect(() => {
    const viewer = this.currentUser() as AppUserInterface | null;
    const event = this.event();
    const owner = this.targetUserID();
    const id = event?.getID?.();

    if (!viewer?.acceptedTrackingPolicy || !owner || viewer.uid !== owner || this.isPublicShare()
      || this.route.snapshot.paramMap.get('userID') !== owner
      || !event || !id || this.route.snapshot.paramMap.get('eventID') !== id) {
      this.lastMeasuredView = '';

      return;
    }

    const count = event.getActivities().length;

    const savedResults = event.toolSource === 'tools/compare' && count >= 2
      && this.route.snapshot.queryParamMap?.get('benchmark') !== '1'
      ? [...Object.values(event.benchmarkResults ?? {}), event.benchmarkResult] : [];

    const comparison = savedResults.some(result => result && !result.requiresRegeneration);

    const recording = !event.isMerge && !event.mergeType && !event.toolSource && count > 0
      && (event.originalFile?.path || event.originalFiles?.some(file => !!file?.path));

    if (!comparison && !recording) return;
    const key = owner + '/' + id;

    if (this.lastMeasuredView !== key && this.analytics.logOwnedResultView(owner,
      comparison ? 'comparison_result_opened' : 'recorded_workout_opened',
    )) this.lastMeasuredView = key;
  });

  private readonly clearInvalidSwimFocus = effect(() => {
    if (this.swimChartFocusRequest() && !this.swimChartFocus()) this.swimChartFocusRequest.set(null);
  });

  public onSwimIntervalFocus(focus: SwimChartFocus): void {
    if (!this.canFocusSwimCharts() || !this.selectedActivitiesInstant().includes(focus.activity)) return;
    this.swimChartFocusRequest.set({ event: this.event(), focus });
    afterNextRender(() => {
      if (this.swimChartFocus() !== focus) return;
      const element = this.eventChartElement()?.nativeElement;
      element?.scrollIntoView?.({ block: 'start' });
      element?.focus({ preventScroll: true });
    }, { injector: this.focusInjector });
  }

  public onSwimIntervalFocusCleared(focus: SwimChartFocus): void {
    if (this.swimChartFocusRequest()?.focus === focus) this.swimChartFocusRequest.set(null);
  }

  // Computed ownership check
  public isOwner = computed(() => {
    const targetUID = this.targetUserID();
    const user = this.currentUser();

    return !!(targetUID && user && targetUID === user.uid);
  });

  private readonly trainingImpactEvent = computed(() => this.storedEvent() ?? this.event());

  private trainingImpactSource = computed(() => {
    const uid = this.currentUser()?.uid;
    const event = this.trainingImpactEvent();

    return this.isOwner() && uid && event && !isBenchmarkEventForTrainingMetrics(event)
      ? this.trainingImpactService.watch(uid, [event])
      : of({ status: 'private', formPoints: null } as TrainingImpactSnapshotState);
  });

  public trainingImpactState = toSignal(
    toObservable(this.trainingImpactSource).pipe(switchMap(source => source)),
    { initialValue: { status: 'updating', formPoints: null } as TrainingImpactSnapshotState },
  );

  public trainingImpact = computed(() => {
    const event = this.trainingImpactEvent();

    if (!event || !this.isOwner() || isBenchmarkEventForTrainingMetrics(event)) return null;
    const state = this.trainingImpactState();

    // Auth can identify the owner before the profile-backed impact stream hydrates.
    return buildTrainingSessionImpactView(event, state.status === 'private'
      ? { status: 'updating', formPoints: null }
      : state);
  });

  public displayUser = computed(() => this.currentUser() ?? this.publicViewerUser());

  // Convert theme observables to signals
  // User settings (derived from query service)
  public userUnitSettings = this.userSettingsQuery.unitSettings;

  public darkTheme = computed(() => this.themeService.appTheme() === AppThemes.Dark);

  // Required for app-event-intensity-zones until it is also refactored
  public useChartAnimations = computed(() =>
    this.userSettingsQuery.chartSettings()?.useAnimations ?? false
  );

  public basicStatsTypes = [
    'Duration',
    'Distance',
    'SpeedMean',
    'HeartRateMean',
    'PowerMean',
    'Ascent',
    'Calories'
  ];

  public readonly diveProfileChartDataTypes = EVENT_DIVE_PROFILE_CHART_DATA_TYPES;

  ngOnInit() {
    this.logger.log('[EventCard] ngOnInit: initializing event details subscriptions');

    // Activity selection - debounced
    // Instant selection update
    this.activitySelectionService.selectedActivities.changed
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((change) => {
        this.selectedActivitiesInstant.set([...change.source.selected]);
      });

    // Debounced selection update for heavy components (Chart, Map)
    this.activitySelectionService.selectedActivities.changed
      .pipe(
        debounceTime(50),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((change) => {
        this.selectedActivitiesDebounced.set([...change.source.selected]);
      });

    if (this.progressiveDetails) {
      this.connectPrivateDetails();

      return;
    }

    // Route data subscription
    this.route.data
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((data: any) => {
        const resolvedData = data.event as EventResolverData | AppEventInterface | null;
        this.targetUserID.set(this.route.snapshot.paramMap.get('userID') ?? '');
        this.logger.log('[EventCard] route.data emission received', {
          hasWrappedResolverData: this.isResolverPayload(resolvedData),
          hasResolvedData: !!resolvedData,
        });

        if (this.isResolverPayload(resolvedData)) {
          this.isPublicShare.set(resolvedData.publicShare === true);
          this.shareKind.set(resolvedData.shareKind === 'comparison' ? 'comparison' : 'event');
          this.loadError.set(resolvedData.loadError ?? null);
          this.event.set(resolvedData.event as AppEventInterface | null);
          this.currentUser.set(resolvedData.user);
          this.syncPublicViewerUser();
          this.logger.log('[EventCard] route.data applied wrapped resolver payload', {
            eventID: resolvedData.event?.getID?.(),
            activityCount: resolvedData.event?.getActivities?.()?.length ?? 0,
            userID: resolvedData.user?.uid ?? null,
          });
        } else {
          this.isPublicShare.set(false);
          this.shareKind.set('event');
          this.loadError.set(null);
          this.publicViewerUser.set(null);
          this.event.set(resolvedData as AppEventInterface | null);
          this.logger.log('[EventCard] route.data applied direct event payload', {
            eventID: resolvedData?.getID?.(),
            activityCount: resolvedData?.getActivities?.()?.length ?? 0,
          });
        }

        const activities = this.event()?.getActivities() ?? [];
        this.logger.log('[EventCard] syncing selected activities from route payload', {
          eventID: this.event()?.getID?.() ?? null,
          activityCount: activities.length,
        });
        this.syncSelectedActivities(activities);
        this.logger.log('[EventCard] target user set from route snapshot', {
          targetUserID: this.targetUserID(),
        });
        this.startEventDetailsLiveSync();
        this.maybeOpenBenchmarkFromQuery();
      });

    // User auth subscription
    this.authService.user$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((user: User | null) => {
        this.currentUser.set(user);
        this.syncPublicViewerUser();
        this.maybeOpenBenchmarkFromQuery();
      });
  }

  retryPrivateDetails(): void {
    const state = this.privateLoadState();

    if (state !== 'record-error' && state !== 'source-error') return;
    this.haptics.selection();
    (state === 'record-error' ? this.retryPrivateRecord$ : this.retryPrivateSource$).next();
  }

  private connectPrivateDetails(): void {
    const location$ = this.route.paramMap.pipe(
      map(params => ({ ownerID: params.get('userID'), eventID: params.get('eventID') })),
      distinctUntilChanged((first, second) => first.ownerID === second.ownerID && first.eventID === second.eventID),
    );

    const viewer$ = combineLatest([this.authService.authState$, this.authService.user$]).pipe(
      map(([account, profile]) => account?.uid === profile?.uid ? profile : null),
      tap(user => this.currentUser.set(user)),
      distinctUntilChanged((first, second) => first?.uid === second?.uid),
    );

    combineLatest([location$, viewer$]).pipe(
      switchMap(([{ ownerID, eventID }, viewer]) => {
        this.targetUserID.set(ownerID ?? '');
        this.privateSummary.set(null);
        this.navigationPreview.set(null);
        this.storedEvent.set(null);
        this.event.set(null);
        this.syncSelectedActivities([]);
        this.benchmarkAutoOpenAttemptedForEventID = null;

        if (!ownerID || !eventID || !viewer) {
          this.privateLoadState.set('unavailable');

          return EMPTY;
        }

        const info = this.router.currentNavigation?.()?.extras.info as {
          activityPreview?: EventRead;
          ownerID?: string;
        } | undefined;

        if (viewer.uid === ownerID && info?.ownerID === ownerID && info.activityPreview?.getID?.() === eventID) {
          this.navigationPreview.set(info.activityPreview);
        }

        return this.retryPrivateRecord$.pipe(
          startWith(undefined),
          switchMap(() => this.watchPrivateDetails(ownerID, eventID, viewer.uid)),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  private watchPrivateDetails(ownerID: string, eventID: string, viewerID: string) {
    this.privateLoadState.set('record');
    let latest: AppEventInterface | null = null;
    let selectedIDs: string[] | undefined;
    const owner = new User(ownerID);
    const restoring = viewerID === ownerID && this.workspaceNavigation?.isRestoringWorkspaceDetail('activities', ownerID, eventID);

    return this.eventService.getEventDetailsLive(owner, eventID, {
      viewerID,
      ...(restoring ? { waitForServer: true } : {}),
      onEvent: summary => {
        this.privateSummary.set(summary);
        this.navigationPreview.set(null);

        if (viewerID === ownerID) this.workspaceNavigation?.reportWorkspaceDetail('activities', ownerID, eventID, !!summary);

        if (!summary) {
          this.storedEvent.set(null);
          this.event.set(null);
          this.syncSelectedActivities([]);
          this.privateLoadState.set('unavailable');
        }
      },
    }).pipe(
      timeout({ first: 15000 }),
      tap(event => {
        latest = event;
        this.storedEvent.set(event);
        const current = this.event();

        if (!event || !current) return;
        const ids = this.selectedActivitiesInstant().map(activity => activity.getID());
        const reconciled = reconcileEventDetailsLiveUpdate(current, event, ids);

        if (reconciled.needsFullReload) {
          selectedIDs = ids;

          return;
        }

        this.event.set(reconciled.reconciledEvent);
        this.applySelectedActivityIDs(reconciled.selectedActivityIDs, true);
        this.maybeOpenBenchmarkFromQuery();
      }),
      distinctUntilChanged((previous, current) =>
        previous === current || (!!previous && !!current && eventSourceVersion(previous) === eventSourceVersion(current)),
      ),
      switchMap(event => {
        this.event.set(null);
        this.syncSelectedActivities([]);

        if (!event) {
          this.privateLoadState.set('unavailable');

          return EMPTY;
        }

        return this.retryPrivateSource$.pipe(
          map(() => true),
          startWith(false),
          switchMap(retry => {
            this.privateLoadState.set('source');

            return defer(() => this.eventService.attachStreamsToEventWithActivities(
              owner, latest ?? event, this.getLiveStreamTypes(), true, false, 'attach_source_data',
              retry ? { metadataCacheTtlMs: 0, bypassCachedBytes: true } : undefined,
            )).pipe(
              tap(hydratedEvent => {
                const hydrated = hydratedEvent as AppEventInterface;
                const current = latest ?? hydrated;
                const ids = selectedIDs ?? current.getActivities().map(activity => activity.getID());
                const reconciled = reconcileEventDetailsLiveUpdate(hydrated, current, ids);
                this.event.set(reconciled.reconciledEvent);
                this.applySelectedActivityIDs(reconciled.selectedActivityIDs, true);
                this.privateLoadState.set('ready');
                this.maybeOpenBenchmarkFromQuery();
              }),
              catchError(error => {
                this.logger.error('Could not load original activity data', error);
                this.privateLoadState.set('source-error');

                return EMPTY;
              }),
            );
          }),
        );
      }),
      catchError(error => {
        const startupFallback = viewerID === ownerID && this.workspaceNavigation?.reportWorkspaceDetail('activities', ownerID, eventID, false);

        if (!startupFallback) this.logger.error('Could not load activity details', error);
        this.event.set(null);
        this.syncSelectedActivities([]);
        this.navigationPreview.set(null);

        if (error?.code === 'permission-denied') {
          this.privateSummary.set(null);
          this.storedEvent.set(null);
          this.privateLoadState.set('unavailable');
        } else if (this.privateLoadState() !== 'unavailable') {
          this.privateLoadState.set('record-error');
        }

        return EMPTY;
      }),
    );
  }

  private isResolverPayload(value: EventResolverData | AppEventInterface | null): value is EventResolverData {
    return !!value && Object.prototype.hasOwnProperty.call(value, 'event');
  }

  private syncPublicViewerUser(): void {
    if (!this.isPublicShare() || this.currentUser()) {
      this.publicViewerUser.set(null);

      return;
    }

    const publicUser = new User(this.targetUserID() || 'public-viewer');
    AppUserUtilities.fillMissingAppSettings(publicUser);
    this.publicViewerUser.set(publicUser);
  }

  private isPublicActivityLink(): boolean {
    return this.isPublicShare() && this.shareKind() === 'event';
  }

  private stopEventDetailsLiveSync(): void {
    this.liveSyncSubscription?.unsubscribe();
    this.liveSyncSubscription = null;
    this.liveSyncRouteKey = null;
    this.pendingLiveEvent = undefined;
  }

  private startEventDetailsLiveSync(): void {
    const eventID = this.route.snapshot.paramMap.get('eventID');
    const targetUserID = this.route.snapshot.paramMap.get('userID');
    this.logger.log('[EventCard] startEventDetailsLiveSync called', { eventID, targetUserID });
    const requirePublic = this.isPublicActivityLink();

    if (!eventID || !targetUserID || (requirePublic && !this.event())) {
      this.stopEventDetailsLiveSync();

      return;
    }

    const liveSyncRouteKey = `${requirePublic ? 'public:' : ''}${targetUserID}:${eventID}`;

    if (
      this.liveSyncRouteKey === liveSyncRouteKey
      && this.liveSyncSubscription
      && !this.liveSyncSubscription.closed
    ) {
      this.logger.log('[EventCard] live sync already active for route key', { liveSyncRouteKey });

      return;
    }

    this.logger.log('[EventCard] starting live sync subscription', { liveSyncRouteKey });
    this.liveSyncSubscription?.unsubscribe();
    this.liveSyncRouteKey = liveSyncRouteKey;
    this.pendingLiveEvent = undefined;
    const owner = new User(targetUserID);

    const live = requirePublic
      ? this.eventService.getEventDetailsLive(owner, eventID, { requirePublic: true })
      : this.eventService.getEventDetailsLive(owner, eventID);

    this.liveSyncSubscription = live
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (liveEvent) => {
          this.logger.log('[EventCard] live sync emission received', {
            eventID: liveEvent?.getID?.() ?? null,
            activityCount: liveEvent?.getActivities?.()?.length ?? 0,
          });
          this.applyLiveEventUpdate(liveEvent);
        },
        error: (error) => {
          this.logger.error('Live event details sync failed', error);

          if (this.isPublicShare()) {
            this.clearPublicShareEvent('unavailable');

            return;
          }

          this.snackBar.open('Could not live-sync event details', undefined, { duration: 3000 });
          this.router.navigate(['/dashboard']);
        },
      });
  }

  private applyLiveEventUpdate(liveEvent: AppEventInterface | null): void {
    if (this.liveReloadInProgress && liveEvent) {
      // Reconcile the latest snapshot after loading, without discarding it or launching parallel downloads.
      this.pendingLiveEvent = liveEvent;

      return;
    }

    if (!liveEvent) {
      if (this.liveReloadInProgress) this.pendingLiveEvent = null;
      this.logger.log('[EventCard] applyLiveEventUpdate skipped because liveEvent is null');

      if (this.isPublicShare()) {
        this.clearPublicShareEvent('not_found');
      }

      return;
    }

    const selectedIDs = this.selectedActivitiesInstant().map((activity) => activity.getID());
    const reconcileResult = reconcileEventDetailsLiveUpdate(this.event(), liveEvent, selectedIDs);
    this.logger.log('[EventCard] reconcile result for live update', {
      incomingEventID: liveEvent.getID(),
      incomingActivityCount: liveEvent.getActivities().length,
      selectedIDs,
      nextSelectedIDs: reconcileResult.selectedActivityIDs,
      needsFullReload: reconcileResult.needsFullReload,
    });

    if (reconcileResult.needsFullReload) {
      this.logger.log('[EventCard] full reload required after live reconcile');
      this.reloadEventDetailsWithStreams();

      return;
    }

    this.event.set(reconcileResult.reconciledEvent);
    this.applySelectedActivityIDs(reconcileResult.selectedActivityIDs, true);
    this.maybeOpenBenchmarkFromQuery();
  }

  private async reloadEventDetailsWithStreams(): Promise<void> {
    if (this.liveReloadInProgress) {
      this.logger.log('[EventCard] reloadEventDetailsWithStreams skipped (already in progress)');

      return;
    }

    const eventID = this.route.snapshot.paramMap.get('eventID');
    const targetUserID = this.route.snapshot.paramMap.get('userID');

    if (!eventID || !targetUserID) {
      this.logger.log('[EventCard] reloadEventDetailsWithStreams skipped due to missing route params', { eventID, targetUserID });

      return;
    }

    const liveSyncRouteKey = this.liveSyncRouteKey;
    const streamTypes = this.getLiveStreamTypes();
    this.logger.log('[EventCard] reloadEventDetailsWithStreams started', {
      eventID,
      targetUserID,
      selectedIDs: this.selectedActivitiesInstant().map((activity) => activity.getID()),
      streamTypes,
    });
    this.liveReloadInProgress = true;

    try {
      const refreshedEvent = await firstValueFrom(
        this.eventService.getEventActivitiesAndSomeStreams(
          new User(targetUserID),
          eventID,
          streamTypes,
          this.isPublicActivityLink() ? { requirePublic: true } : undefined,
        ),
      );

      if (this.destroyRef.destroyed || this.liveSyncRouteKey !== liveSyncRouteKey || this.pendingLiveEvent === null) return;

      if (!refreshedEvent) {
        this.logger.log('[EventCard] reloadEventDetailsWithStreams completed with null refreshedEvent');

        if (this.isPublicShare()) {
          this.clearPublicShareEvent('not_found');
        }

        return;
      }

      // A user can change or clear their leg selection while source files are loading.
      const previousSelectedIDs = this.selectedActivitiesInstant().map((activity) => activity.getID());
      this.event.set(refreshedEvent as AppEventInterface);
      const refreshedActivityIDs = (refreshedEvent.getActivities() || []).map((activity) => activity.getID());
      const refreshedIDSet = new Set(refreshedActivityIDs);
      const preservedIDs = previousSelectedIDs.filter((activityID) => refreshedIDSet.has(activityID));

      const nextSelectedIDs = preservedIDs.length || previousSelectedIDs.length === 0
        ? preservedIDs
        : refreshedActivityIDs;

      this.logger.log('[EventCard] reloadEventDetailsWithStreams refreshed event applied', {
        refreshedEventID: refreshedEvent.getID(),
        refreshedActivityIDs,
        nextSelectedIDs,
      });

      this.applySelectedActivityIDs(nextSelectedIDs, true);
      this.maybeOpenBenchmarkFromQuery();
    } catch (error) {
      if (this.destroyRef.destroyed || this.liveSyncRouteKey !== liveSyncRouteKey) return;
      this.pendingLiveEvent = undefined;
      this.logger.error('Could not refresh event details after live reconcile mismatch', error);

      if (this.isPublicShare()) {
        this.clearPublicShareEvent('unavailable');

        return;
      }

      this.snackBar.open('Could not refresh event details', undefined, { duration: 3000 });
      this.router.navigate(['/dashboard']);
    } finally {
      this.liveReloadInProgress = false;
      const pending = this.pendingLiveEvent;
      this.pendingLiveEvent = undefined;

      if (pending && !this.destroyRef.destroyed) this.applyLiveEventUpdate(pending);
    }
  }

  private applySelectedActivityIDs(selectedActivityIDs: string[], forceRebind: boolean = false): void {
    const selectedSet = new Set(selectedActivityIDs);
    const activities = this.event()?.getActivities() ?? [];
    const selectedActivities = activities.filter((activity) => selectedSet.has(activity.getID()));

    if (!forceRebind && this.hasSameSelectedActivities(selectedActivities)) {
      return;
    }

    this.syncSelectedActivities(selectedActivities);
  }

  private clearPublicShareEvent(loadError: EventResolverData['loadError']): void {
    if (this.isPublicActivityLink()) this.stopEventDetailsLiveSync();

    if (this.liveReloadInProgress) this.pendingLiveEvent = null;
    this.loadError.set(loadError);
    this.event.set(null);
    this.benchmarkAutoOpenAttemptedForEventID = null;
    this.syncSelectedActivities([]);
  }

  private syncSelectedActivities(selectedActivities: ActivityInterface[]): void {
    this.logger.log('[EventCard] syncSelectedActivities called', {
      incomingSelectionCount: selectedActivities.length,
      incomingSelectionIDs: selectedActivities.map((activity) => activity.getID()),
    });
    const nextSelection = [...selectedActivities];
    this.activitySelectionService.selectedActivities.clear(false);

    if (nextSelection.length > 0) {
      this.activitySelectionService.selectedActivities.select(...nextSelection);
    }

    this.selectedActivitiesInstant.set(nextSelection);
    this.selectedActivitiesDebounced.set(nextSelection);
  }

  private hasSameSelectedActivities(nextActivities: ActivityInterface[]): boolean {
    const currentActivities = this.selectedActivitiesInstant();

    if (currentActivities.length !== nextActivities.length) {
      return false;
    }

    for (let index = 0; index < currentActivities.length; index++) {
      const current = currentActivities[index];
      const next = nextActivities[index];
      const currentID = current?.getID?.();
      const nextID = next?.getID?.();

      if (currentID && nextID) {
        if (currentID !== nextID) {
          return false;
        }

        continue;
      }

      if (current !== next) {
        return false;
      }
    }

    return true;
  }

  private getLiveStreamTypes(): string[] {
    const streamTypes = [
      DataLatitudeDegrees.type,
      DataLongitudeDegrees.type,
      DataSpeed.type,
      DataGradeAdjustedSpeed.type,
      DataDistance.type,
      ...EVENT_DIVE_PROFILE_SOURCE_STREAM_TYPES,
    ];

    if (this.isPublicShare()) {
      streamTypes.push(DataIBI.type);
    }

    const user = this.currentUser();

    if (user) {
      const userChartDataTypes = getUserChartDataTypesToUse(user);

      const nonUnitBasedDataTypes = getAppNonUnitBasedChartDataTypes(
        user.settings.chartSettings.showAllData,
        userChartDataTypes,
      );

      nonUnitBasedDataTypes.forEach((type) => {
        if (!streamTypes.includes(type)) {
          streamTypes.push(type);
        }
      });

      if (this.progressiveDetails && [DataAltitude.type, DataGPSAltitude.type, DataStrydAltitude.type]
        .some(type => nonUnitBasedDataTypes.includes(type))) {
        for (const type of [DataGradeSmooth.type, DataGrade.type]) {
          if (!streamTypes.includes(type)) streamTypes.push(type);
        }
      }
    }

    this.logger.log('[EventCard] computed live stream types', { streamTypes });

    return streamTypes;
  }

  private maybeOpenBenchmarkFromQuery(): void {
    const shouldOpenBenchmark = this.route.snapshot.queryParamMap?.get('benchmark') === '1'
      || (this.isPublicShare() && this.shareKind() === 'comparison');

    if (!shouldOpenBenchmark) {
      return;
    }

    const event = this.event();
    const user = this.currentUser();
    const eventID = event?.getID?.();

    if (!event || !eventID) {
      return;
    }

    if (this.benchmarkAutoOpenAttemptedForEventID === eventID) {
      return;
    }

    const activities = event.getActivities?.() || [];

    if (activities.length < 2) {
      return;
    }

    if (this.isPublicShare()) {
      this.benchmarkAutoOpenAttemptedForEventID = eventID;
      void this.openExistingPublicBenchmarkReport(event);

      return;
    }

    if (!user) {
      return;
    }

    const selectedActivities = this.selectedActivitiesInstant();
    const initialSelection = selectedActivities.length === 2 ? selectedActivities : undefined;

    const benchmarkConfig: BenchmarkFlowConfig = {
      event,
      user,
      hydrateStreamsForGeneration: true,
      isCurrent: () => !this.destroyRef.destroyed && this.event()?.getID() === eventID && this.currentUser()?.uid === user.uid,
    };

    if (this.isOwner()) {
      benchmarkConfig.analysisOwnerUid = this.targetUserID();

      if (event.toolSource === 'tools/compare') benchmarkConfig.comparisonOwnerUid = this.targetUserID();
    }

    if (initialSelection) {
      benchmarkConfig.initialSelection = initialSelection;
    }

    this.benchmarkAutoOpenAttemptedForEventID = eventID;
    // Consume the one-shot query in the event's existing history entry before opening the report.
    void this.router.navigate([], { relativeTo: this.route, queryParams: { benchmark: null },
      queryParamsHandling: 'merge', preserveFragment: true, replaceUrl: true })
      .then(opened => {
        if (opened && benchmarkConfig.isCurrent?.() !== false) return this.benchmarkFlow.openBenchmarkEntry(benchmarkConfig);
      })
      .catch(error => this.logger.error('Could not open benchmark from event details.', error));
  }

  private async openExistingPublicBenchmarkReport(event: AppEventInterface): Promise<void> {
    const result = this.resolveSavedBenchmarkResult(event);

    if (!result) {
      return;
    }

    const activities = event.getActivities?.() || [];

    const initialSelection = activities.filter(activity => {
      const activityID = activity.getID();

      return activityID === result.referenceId || activityID === result.testId;
    });

    await this.benchmarkFlow.openBenchmarkReport({
      event,
      user: this.isOwner() ? this.currentUser() ?? undefined : undefined,
      result,
      initialSelection: initialSelection.length === 2 ? initialSelection : undefined,
      allowRerun: false,
    });
  }

  private resolveSavedBenchmarkResult(event: AppEventInterface): BenchmarkResult | null {
    const selectedActivities = this.selectedActivitiesInstant();

    if (selectedActivities.length === 2) {
      const referenceID = selectedActivities[0].getID();
      const testID = selectedActivities[1].getID();

      if (referenceID && testID) {
        const savedResult = event.benchmarkResults?.[getBenchmarkPairKey(referenceID, testID)];

        if (savedResult) {
          return savedResult;
        }
      }
    }

    const benchmarkResults = Object.values(event.benchmarkResults || {});

    return benchmarkResults[0] || event.benchmarkResult || null;
  }

}
