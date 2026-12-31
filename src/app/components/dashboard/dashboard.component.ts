import { AnalyzeSetupService } from '../../services/analyze-setup.service';
import { getProviderDisplayName } from '@shared/provider-presentation';
import type { EventRead } from '@shared/event-read';
import { Component, DestroyRef, ElementRef, HostListener, NgZone, OnDestroy, OnInit, afterNextRender, inject, signal, computed } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AppEventService } from '../../services/app.event.service';
import { combineLatest, defer, from, merge, of, Subject } from 'rxjs';

import { ServiceNames } from '@sports-alliance/sports-lib';
import { ActivatedRoute, Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAuthService } from '../../authentication/app.auth.service';
import { watchPrivatePageSession } from '../../authentication/private-page-session';
import {
  AppAppSettingsInterface,
  AppDashboardEventTableFiltersInterface,
  AppDashboardSettingsInterface,
  AppUserInterface,
} from '../../models/app-user.interface';
import { DateRanges } from '@sports-alliance/sports-lib';
import { Search } from '../event-search/event-search.component';
import { AppUserService } from '../../services/app.user.service';
import { DaysOfTheWeek } from '@sports-alliance/sports-lib';
import { catchError, distinctUntilChanged, map, switchMap, take, tap } from 'rxjs/operators';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { LoggerService } from '../../services/logger.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';

import { WhereFilterOp } from 'firebase/firestore';

import {
  eventMatchesDashboardActivityTypes,
  normalizeDashboardEventTableFilters,
  resolveDashboardEventTableRange,
} from '../../helpers/dashboard-tile-event-filters.helper';
import {
  buildDashboardActionPromptViewModels,
  buildActivityAutoSyncEnabledSnackbarMessage,
  DASHBOARD_ACTION_PROMPT_ACTIVITY_AUTO_SYNC_SOURCE,
  DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID,
  DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_SOURCE,
  DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID,
  DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_SOURCE,
  DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID,
  DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID,
  DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_SOURCE,
  DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID,
  DashboardActionPromptControlChange,
  DashboardActionPromptEvent,
  DashboardActionPromptMenuEvent,
  DashboardActionPromptViewModel,
  isDashboardActionPromptDismissed,
  hasGarminSleepHealthConnectionHistory,
  markDashboardActionPromptDismissed,
  resolveDashboardActivityAutoSyncRouteIds,
} from '../../helpers/dashboard-action-prompt.helper';
import { ActivitySyncRouteId } from '@shared/activity-sync-routes';
import { ActivityServiceConnectionState } from '../../services/app.user.service';
import { AppWindowService } from '../../services/app.window.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import {
  buildSuuntoServiceConnectionViewModel,
  SuuntoServiceConnectionViewModel,
} from '../../helpers/suunto-service-connection.helper';
import { AppSleepService } from '../../services/app.sleep.service';
import { SLEEP_PROVIDERS, SleepSyncState } from '@shared/sleep';

import { getEventTags } from '@shared/event-tags';
import { GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS } from '@shared/sleep-backfill';
import type { ConnectionHistoryStatusProjection } from '@shared/connection-history';
import { DashboardRefresh } from './dashboard-refresh';
import { readDashboardEventSummaries, watchDashboardRead } from './dashboard-refresh-read';
import { bindDashboardPullToRefresh } from './dashboard-pull-to-refresh';


@Component({
  selector: 'app-dashboard',
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss'],
  providers: [{ provide: DashboardRefresh, useFactory: () => {
    const auth = inject(AppAuthService);

    return new DashboardRefresh(undefined, uid => auth.currentUser?.uid === uid);
  } }],
  host: { '[attr.data-dashboard-refresh-enabled]': 'canRefreshDashboard ? "" : null' },
  standalone: false
})

export class DashboardComponent implements OnInit, OnDestroy {
  public user: AppUserInterface;
  public targetUser: AppUserInterface;
  public events: EventRead[];
  public searchTerm: string;
  public searchStartDate: Date | null;
  public searchEndDate: Date | null;
  public startOfTheWeek: DaysOfTheWeek;
  public eventTableDateContext = '';
  public isLoading = true;
  public activityLoadError = false;
  public showUpload = false;
  public isInitialized = false;
  public hasMergedEvents = false;

  public dashboardActionPrompts: DashboardActionPromptViewModel[] = [];
  public isDismissingFirstActivityUploadPrompt = false;
  public firstActivityUploadPromptError: string | null = null;
  public isDismissingConnectActivityServicePrompt = false;
  public connectActivityServicePromptError: string | null = null;
  public isEnablingActivityAutoSyncPrompt = false;
  public activityAutoSyncPromptError: string | null = null;
  public isDismissingActivityAutoSyncPrompt = false;
  public isReconnectingSuuntoServicePrompt = false;
  public isDismissingReconnectSuuntoServicePrompt = false;
  public reconnectSuuntoServicePromptError: string | null = null;
  public isBackfillingGarminSleepPrompt = false;
  public isDismissingGarminSleepPrompt = false;
  public garminSleepBackfillPromptError: string | null = null;
  public showNoActivityDashboardState = false;
  public showNoActivityConnectServiceAction = false;
  public noActivityDashboardDescription = 'Upload an activity file to get started.';
  public readonly noActivityConnectServiceOptions = [
    { serviceName: ServiceNames.GarminAPI, label: 'Garmin' },
    { serviceName: ServiceNames.SuuntoApp, label: 'Suunto' },
    { serviceName: ServiceNames.COROSAPI, label: 'COROS' },
    { serviceName: ServiceNames.WahooAPI, label: 'Wahoo' },
  ];

  private manualSearchTrigger$ = new Subject<{ user: AppUserInterface | null; refreshToken: number }>();
  private manualSearchRefreshToken = 0;
  private tableFilterSaveVersion = 0;
  private pendingTableFilterSave: { version: number; userID: string; targetID: string } | null = null;
  private eventTableFiltersCacheSignature: string | null = null;
  private eventTableFiltersCache: AppDashboardEventTableFiltersInterface | null = null;
  public hasActivityServiceConnection: boolean | null = null;
  private activityServiceConnectionState: ActivityServiceConnectionState | null = null;
  private uploadedActivityCount: number | null = null;
  private hasAnyActivity: boolean | null = null;
  private userIDWithKnownActivity: string | null = null;
  private suuntoConnectionView: SuuntoServiceConnectionViewModel = buildSuuntoServiceConnectionViewModel({
    hasToken: false,
    serviceMeta: null,
  });
  private garminSleepSyncState: SleepSyncState | null = null;
  private garminConnectionHistory: ConnectionHistoryStatusProjection | null = null;
  private garminConnectionHistoryLoaded = false;
  private garminSleepSyncStateLoaded = false;
  private garminSleepBackfillPermissionsLoaded = false;
  private hasGarminSleepBackfillPermissions = false;
  private analyticsService = inject(AppAnalyticsService);
  private logger = inject(LoggerService);
  private destroyRef = inject(DestroyRef);
  private windowService = inject(AppWindowService);
  private hapticsService = inject(AppHapticsService);
  private sleepService = inject(AppSleepService);
  readonly dashboardRefresh = inject(DashboardRefresh);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly zone = inject(NgZone);
  private readonly authUid = signal<string | null>(null);
  readonly refreshMessage = computed(() => {
    const { status, areas } = this.dashboardRefresh.state();

    switch (status) {
      case 'idle': return '';
      case 'pending': return 'Refreshing Dashboard…';
      case 'fresh': return 'Dashboard refreshed.';
      case 'cached': return `Could not confirm fresh data for ${areas.join(', ')}. Cached data may be out of date.`;
      case 'offline': return 'You’re offline. Reconnect to refresh the Dashboard.';
      case 'timeout': return `Refresh timed out${areas.length ? ` for ${areas.join(', ')}` : ''}.`;
      case 'partial': return `Could not refresh ${areas.join(', ')}.`;
    }
  });
  readonly showRefreshRetry = computed(() => ['offline', 'cached', 'partial', 'timeout'].includes(this.dashboardRefresh.state().status));

  get canRefreshDashboard(): boolean {
    return !!this.user?.uid && !this.user.impersonatedBy && this.authUid() === this.user.uid && this.isOwnerDashboard(this.user);
  }


  constructor(public authService: AppAuthService,
    private router: Router,
    private eventService: AppEventService,
    private userService: AppUserService,
    protected route: ActivatedRoute,
    private snackBar: MatSnackBar) {
    watchPrivatePageSession();
    this.authService.authState$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(session => {
      this.authUid.set(session?.uid ?? null);
      this.syncRefreshOwner();
    });
    this.refreshEventTableDates();
    afterNextRender(() => {
      const clock = globalThis.setInterval(() => this.refreshEventTableDates(), 60_000);
      this.destroyRef.onDestroy(() => globalThis.clearInterval(clock));
      const dashboard = this.host.nativeElement;
      const scroller = dashboard.closest<HTMLElement>('mat-sidenav-content');

      if (!scroller) return;

      const unbind = this.zone.runOutsideAngular(() => bindDashboardPullToRefresh(scroller, dashboard,
        () => this.canRefreshDashboard && this.dashboardRefresh.state().status !== 'pending'
          && !scroller.parentElement?.querySelector('.mat-drawer-backdrop.mat-drawer-shown')
          && !dashboard.ownerDocument.querySelector('.cdk-overlay-backdrop, .cdk-overlay-pane [role="dialog"]'),
        () => this.zone.run(() => this.refreshDashboard()),
      ));

      this.destroyRef.onDestroy(unbind);
    });
  }

  private syncRefreshOwner(): void {
    this.dashboardRefresh.setOwner(this.canRefreshDashboard ? this.user.uid : null);
  }

  refreshDashboard(): void {
    if (!this.canRefreshDashboard || this.authService.currentUser?.uid !== this.user.uid) return;
    const uid = this.user.uid;
    const run = this.dashboardRefresh.start(this.host.nativeElement.ownerDocument.defaultView?.navigator.onLine !== false);

    if (!run) return;
    this.hapticsService.selection();
    void run.then(() => {
      if (this.destroyRef.destroyed || !this.canRefreshDashboard || this.authService.currentUser?.uid !== uid) return;
      const status = this.dashboardRefresh.state().status;

      if (status === 'fresh') this.hapticsService.success();
      else if (this.showRefreshRetry()) this.hapticsService.error();
    });
  }

  @HostListener('window:focus')
  refreshEventTableDates(): void {
    if (this.destroyRef.destroyed) return;
    this.eventTableDateContext = `${new Date().setHours(0, 0, 0, 0)}:${Intl.DateTimeFormat().resolvedOptions().timeZone}`;

    if (!this.user || !this.isInitialized || this.isLoading) return;
    const range = resolveDashboardEventTableRange(this.eventTableFilters, new Date(), this.user.settings.unitSettings?.startOfTheWeek);

    if (!range || (+range.start === +this.searchStartDate && +range.end - 1 === +this.searchEndDate)) return;
    this.manualSearchRefreshToken += 1;
    this.manualSearchTrigger$.next({ user: this.user, refreshToken: this.manualSearchRefreshToken });
  }

  retryActivities(): void {
    if (!this.user || this.isLoading || !this.activityLoadError) return;
    this.hapticsService.selection();
    this.manualSearchTrigger$.next({ user: this.user, refreshToken: ++this.manualSearchRefreshToken });
  }

  async ngOnInit() {
    const initStart = performance.now();

    // @todo make this an obsrvbl
    const userID = this.route.snapshot.paramMap.get('userID');

    if (userID && !this.targetUser) {
      const targetUserFetchStart = performance.now();

      try {
        this.targetUser = await this.userService.getUserByID(userID).pipe(take(1)).toPromise();
        this.syncDashboardActionPromptState();
        this.logPerf('target_user_fetch', targetUserFetchStart, { userID });
      } catch {
        void this.router.navigate(['dashboard'])
          .then(() => {
            this.snackBar.open('Page not found');
          })
          .catch((error) => {
            this.logger.error('[DashboardComponent] Failed to redirect after missing target user', error);
          });

        return;
      }
    }

    this.watchNoActivityDashboardState();
    this.watchFirstActivityUploadPromptState();
    this.watchActivityServiceConnectionPromptState();
    this.watchSuuntoReconnectPromptState();
    this.watchGarminSleepBackfillPromptState();
    merge(
      this.authService.user$.pipe(
        map((user: AppUserInterface | null) => ({ user, refreshToken: 0 }))
      ),
      this.manualSearchTrigger$
    ).pipe(
      map(({ user, refreshToken }) => ({
        user,
        refreshToken,
        eventsListenerKey: this.getEventsListenerKey(user),
      })),
      distinctUntilChanged((previous, current) => (
        previous.eventsListenerKey === current.eventsListenerKey
        && previous.refreshToken === current.refreshToken
      )),
      map(({ user }) => user),
      switchMap((user: AppUserInterface | null) => {
      this.isLoading = true;

      if (!user) {
        return of({ user: null, events: null, failed: false });
      }

      if (this.user?.uid !== user.uid) {
        this.events = [];
        this.hasMergedEvents = false;
      }

      this.user = user;
      this.syncRefreshOwner();
      this.isInitialized = true;
      this.activityLoadError = false;

      // Setup the ranges to search depending on pref
      const eventTableFilters = this.getEventTableFilters(user);
      this.applyEventTableFilterDates(eventTableFilters, user);

      this.startOfTheWeek = user.settings.unitSettings.startOfTheWeek;

      const limit = 0; // @todo double check this how it relates
      const where: { fieldPath: string; opStr: WhereFilterOp; value: string | number }[] = [];
      const includeMergedEvents = eventTableFilters.includeMergedEvents !== false;

      if (this.searchTerm) {
        where.push({
          fieldPath: 'name',
          opStr: <WhereFilterOp>'==',
          value: this.searchTerm
        });
      }

      if (eventTableFilters.dateRange !== DateRanges.all) {
        if (!this.searchStartDate || !this.searchEndDate) {
          return of({ events: [], user, failed: false });
        }

        // this.searchStartDate.setHours(0, 0, 0, 0); // @todo this should be moved to the search component
        where.push({
          fieldPath: 'startDate',
          opStr: <WhereFilterOp>'>=',
          value: this.searchStartDate.getTime() // Should remove mins from date
        });
        // this.searchEndDate.setHours(24, 0, 0, 0);
        where.push({
          fieldPath: 'startDate',
          opStr: <WhereFilterOp>'<=', // Should remove mins from date
          value: this.searchEndDate.getTime()
        });
      }

      // Use the live listener but ensure we don't emit redundant data if it matches what we already have
      const args = [this.targetUser || user, where, 'startDate', false, limit] as const;
      const live$ = defer(() => this.eventService.getEventSummariesBy(...args)).pipe(map(events => ({ events, failed: false })));

      return watchDashboardRead<{ events: EventRead[]; failed: boolean }>(
        this.isOwnerDashboard(user) ? this.dashboardRefresh : null, user.uid, 'Activities', live$,
        async attempt => {
          const result = await readDashboardEventSummaries(attempt, this.eventService, args[0], where);

          return result.status === 'fresh' ? { status: 'fresh', value: { events: result.value, failed: false } } : result;
        }, error => {
          this.logger.warn('[DashboardComponent] Could not load activities', error);

          return { events: [], failed: true };
        }).pipe(
          // Snapshot once: later edits also mutate the objects retained by the previous emission.
          map(({ events, failed }) => ({ events, failed, key: `${failed}:${this.buildEventsIdentityKey(events)}` })),
          distinctUntilChanged((previous, current) => previous.key === current.key),
          tap(({ events }) => this.trackEventsListenerEmission(events)),
          map(({ events: eventsArray, failed }) => {
            const filterStart = performance.now();
            let filteredEvents = eventsArray;

            if (!includeMergedEvents) {
              filteredEvents = filteredEvents.filter(event => !event.isMerge);
            }

            const eventTableActivityTypes = eventTableFilters.activityTypes || [];

            if (!eventTableActivityTypes.length) {
              this.logPerf('events_filtering', filterStart, {
                includeMergedEvents,
                activityTypeFilters: 0,
                resultCount: filteredEvents.length,
              });

              return { events: filteredEvents, user, failed };
            }

            const result = filteredEvents.filter(event => eventMatchesDashboardActivityTypes(event, eventTableActivityTypes));
            this.logPerf('events_filtering', filterStart, {
              includeMergedEvents,
              activityTypeFilters: eventTableActivityTypes.length,
              resultCount: result.length,
            });

            return { events: result, user, failed };
          }),

          catchError(error => {
            this.logger.warn('[DashboardComponent] Could not load activities', error);

            return of({ events: [], user, failed: true });
          }),
        );
    }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((eventsAndUser) => {

      this.events = eventsAndUser.events || [];
      this.activityLoadError = eventsAndUser.failed;

      if (eventsAndUser.failed) this.hasMergedEvents = false;
      this.user = eventsAndUser.user;
      this.syncRefreshOwner();
      this.isLoading = false;
      this.isInitialized = true;

      if (this.user && this.isOwnerDashboard(this.user) && this.events.length > 0) {
        this.markUserHasActivity(this.user);
        this.hasAnyActivity = true;
      }

      this.syncDashboardActionPromptState();
      this.logger.info('[perf] dashboard_state_update', { events: this.events.length });

    });
    this.logPerf('dashboard_init', initStart);
  }

  async search(search: Search) {
    if (!this.user?.settings?.dashboardSettings) {
      return;
    }

    if (this.isSavingEventTableFilters) {
      // Re-acknowledge the accepted filters if another event arrived before
      // Angular propagated the disabled state to the controlled toolbar.
      this.eventTableFiltersCache = null;

      return;
    }

    const userID = this.user.uid;
    const targetID = this.targetUser?.uid || userID;
    const saveVersion = ++this.tableFilterSaveVersion;
    this.pendingTableFilterSave = { version: saveVersion, userID, targetID };

    const previousSearchState = {
      searchTerm: this.searchTerm,
      searchStartDate: this.searchStartDate,
      searchEndDate: this.searchEndDate,
    };

    const previousDashboardSettings = {
      eventTableFilters: { ...this.getEventTableFilters(this.user) },
    };

    this.isLoading = true;
    this.searchTerm = search.searchTerm;
    this.searchStartDate = search.startDate;
    this.searchEndDate = search.endDate;

    try {
      this.user.settings.dashboardSettings.eventTableFilters = {
        ...(this.user.settings.dashboardSettings.eventTableFilters || {}),
        searchTerm: search.searchTerm || null,
        includeMergedEvents: search.includeMergedEvents !== false,
        dateRange: search.dateRange,
        rangeNavigation: search.rangeNavigation ?? null,
        startDate: search.startDate ? search.startDate.getTime() : null,
        endDate: search.endDate ? search.endDate.getTime() : null,
        activityTypes: search.activityTypes || [],
      };
      this.manualSearchRefreshToken += 1;
      this.manualSearchTrigger$.next({
        user: this.user,
        refreshToken: this.manualSearchRefreshToken,
      });
      this.analyticsService.logEvent('dashboard_search', { method: DateRanges[search.dateRange] });
      await this.persistDashboardSettings({
        eventTableFilters: this.user.settings.dashboardSettings.eventTableFilters,
      });
    } catch (error) {
      if (this.destroyRef.destroyed || saveVersion !== this.tableFilterSaveVersion || this.user?.uid !== userID
        || (this.targetUser?.uid || this.user.uid) !== targetID) return;
      this.searchTerm = previousSearchState.searchTerm;
      this.searchStartDate = previousSearchState.searchStartDate;
      this.searchEndDate = previousSearchState.searchEndDate;
      this.user.settings.dashboardSettings.eventTableFilters = previousDashboardSettings.eventTableFilters;
      this.isLoading = false;

      // The optimistic request already changed the live listener. Restore its
      // query as well as the visible controls when a preference save fails.
      if (this.isInitialized) {
        this.manualSearchRefreshToken += 1;
        this.manualSearchTrigger$.next({ user: this.user, refreshToken: this.manualSearchRefreshToken });
      }

      this.snackBar.open('Could not update event table filters');
      this.logger.error('[DashboardComponent] Failed to persist dashboard search filters', error);
    } finally {
      if (this.pendingTableFilterSave?.version === saveVersion) this.pendingTableFilterSave = null;
    }
  }

  onDashboardActionPromptPrimary(event: DashboardActionPromptEvent): void {

    if (event.promptId === DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID && event.action.id === 'upgradeToPro') {
      void this.openSubscriptions();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID
      && event.action.id === 'enableActivityAutoSync'
    ) {
      void this.enableActivityAutoSyncPrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID
      && event.action.id === 'backfillGarminSleep'
    ) {
      void this.backfillGarminSleepPrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID
      && event.action.id === 'reconnectSuuntoService'
    ) {
      void this.reconnectSuuntoServicePrompt();

      return;
    }
  }

  onDashboardActionPromptSecondary(event: DashboardActionPromptEvent): void {
    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID
      && event.action.id === 'dismissFirstActivityUpload'
    ) {
      void this.dismissFirstActivityUploadPrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID
      && event.action.id === 'dismissConnectActivityService'
    ) {
      void this.dismissConnectActivityServicePrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID
      && event.action.id === 'dismissEnableActivityAutoSync'
    ) {
      void this.dismissActivityAutoSyncPrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID
      && event.action.id === 'dismissBackfillGarminSleep'
    ) {
      void this.dismissGarminSleepBackfillPrompt();

      return;
    }

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID
      && event.action.id === 'dismissReconnectSuuntoService'
    ) {
      void this.dismissReconnectSuuntoServicePrompt();
    }
  }

  onDashboardActionPromptMenuAction(event: DashboardActionPromptMenuEvent): void {

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID
      && event.action.id === 'connectServiceProvider'
    ) {
      void this.openServiceProvider(event.action.value);
    }
  }

  onDashboardActionPromptControlChange(event: DashboardActionPromptControlChange): void {

    if (
      event.promptId === DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID
      && event.value === 'activityUploaded'
    ) {
      this.markDashboardHasActivity();
    }
  }

  onNoActivityUploadComplete(): void {
    this.markDashboardHasActivity();
  }

  async onNoActivityConnectService(serviceName: ServiceNames): Promise<void> {
    await this.openServiceProvider(serviceName);
  }

  async dismissFirstActivityUploadPrompt(): Promise<void> {
    if (!this.user) {
      return;
    }

    this.isDismissingFirstActivityUploadPrompt = true;
    this.firstActivityUploadPromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.user.settings = this.user.settings || {} as any;

      const nextAppSettings = {
        ...(this.user.settings.appSettings || {}),
      } as AppAppSettingsInterface;

      const dismissedState = markDashboardActionPromptDismissed(
        nextAppSettings,
        DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID,
        DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_SOURCE,
        Date.now(),
      );

      await this.userService.updateUserProperties(this.user, {
        settings: {
          appSettings: {
            dashboardActionPrompts: {
              [DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID]: dismissedState,
            },
          },
        },
      });
      this.user.settings.appSettings = nextAppSettings;
      this.analyticsService.logEvent('dashboard_action_prompt_dismiss', {
        prompt_id: DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID,
      });
    } catch (error) {
      this.firstActivityUploadPromptError = 'Could not save this choice.';
      this.logger.error('[DashboardComponent] Failed to dismiss first activity prompt', error);
    } finally {
      this.isDismissingFirstActivityUploadPrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async dismissConnectActivityServicePrompt(): Promise<void> {
    if (!this.user) {
      return;
    }

    this.isDismissingConnectActivityServicePrompt = true;
    this.connectActivityServicePromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.user.settings = this.user.settings || {} as any;

      const nextAppSettings = {
        ...(this.user.settings.appSettings || {}),
      } as AppAppSettingsInterface;

      const dismissedState = markDashboardActionPromptDismissed(
        nextAppSettings,
        DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID,
        DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_SOURCE,
        Date.now(),
      );

      await this.userService.updateUserProperties(this.user, {
        settings: {
          appSettings: {
            dashboardActionPrompts: {
              [DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID]: dismissedState,
            },
          },
        },
      });
      this.user.settings.appSettings = nextAppSettings;
      this.analyticsService.logEvent('dashboard_action_prompt_dismiss', {
        prompt_id: DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID,
      });
    } catch (error) {
      this.connectActivityServicePromptError = 'Could not save this choice.';
      this.logger.error('[DashboardComponent] Failed to dismiss service connection prompt', error);
    } finally {
      this.isDismissingConnectActivityServicePrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async enableActivityAutoSyncPrompt(): Promise<void> {
    if (!this.user || this.isEnablingActivityAutoSyncPrompt) {
      return;
    }

    const routeIds = this.getEligibleActivityAutoSyncRouteIds();

    if (!routeIds.length) {
      this.syncDashboardActionPromptState();

      return;
    }

    this.isEnablingActivityAutoSyncPrompt = true;
    this.activityAutoSyncPromptError = null;
    this.syncDashboardActionPromptState();

    try {
      const routeUpdates = routeIds.reduce<Partial<Record<ActivitySyncRouteId, boolean>>>((updates, routeID) => {
        updates[routeID] = true;

        return updates;
      }, {});

      await this.userService.updateActivitySyncRouteSettings(this.user, routeUpdates);
      routeIds.forEach(routeID => this.analyticsService.logActivitySyncRouteToggle(routeID, true));
      this.snackBar.open(buildActivityAutoSyncEnabledSnackbarMessage(routeIds), undefined, { duration: 3000 });
    } catch (error) {
      this.activityAutoSyncPromptError = 'Could not turn on automatic activity sync.';
      this.logger.error('[DashboardComponent] Failed to enable activity auto-sync prompt routes', error);
    } finally {
      this.isEnablingActivityAutoSyncPrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async dismissActivityAutoSyncPrompt(): Promise<void> {
    if (!this.user) {
      return;
    }

    this.isDismissingActivityAutoSyncPrompt = true;
    this.activityAutoSyncPromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.user.settings = this.user.settings || {} as any;

      const nextAppSettings = {
        ...(this.user.settings.appSettings || {}),
      } as AppAppSettingsInterface;

      const dismissedState = markDashboardActionPromptDismissed(
        nextAppSettings,
        DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID,
        DASHBOARD_ACTION_PROMPT_ACTIVITY_AUTO_SYNC_SOURCE,
        Date.now(),
      );

      await this.userService.updateUserProperties(this.user, {
        settings: {
          appSettings: {
            dashboardActionPrompts: {
              [DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID]: dismissedState,
            },
          },
        },
      });
      this.user.settings.appSettings = nextAppSettings;
      this.analyticsService.logEvent('dashboard_action_prompt_dismiss', {
        prompt_id: DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID,
      });
    } catch (error) {
      this.activityAutoSyncPromptError = 'Could not save this choice.';
      this.logger.error('[DashboardComponent] Failed to dismiss activity auto-sync prompt', error);
    } finally {
      this.isDismissingActivityAutoSyncPrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async backfillGarminSleepPrompt(): Promise<void> {
    if (!this.user || this.isBackfillingGarminSleepPrompt) {
      return;
    }

    this.isBackfillingGarminSleepPrompt = true;
    this.garminSleepBackfillPromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.analyticsService.logEvent('backfilled_sleep_history', {
        method: ServiceNames.GarminAPI,
        source: 'dashboard_prompt',
      });
    } catch (error) {
      this.logger.error(error);
    }

    try {
      const result = await this.userService.backfillGarminHealthForCurrentUser();
      const lastBackfillQueuedAtMs = Date.now();
      this.garminSleepSyncState = {
        ...(this.garminSleepSyncState || {
          provider: SLEEP_PROVIDERS.GarminAPI,
          status: 'ready',
          updatedAtMs: lastBackfillQueuedAtMs,
        }),
        lastBackfillQueuedAtMs,
        lastBackfillStartMs: new Date(result.startDate).getTime(),
        lastBackfillEndMs: new Date(result.endDate).getTime(),
        lastBackfillQueueItems: result.queued,
        nextBackfillAllowedAtMs: result.nextAllowedAtMs,
        lastError: null,
        updatedAtMs: lastBackfillQueuedAtMs,
      };
      this.garminSleepSyncStateLoaded = true;

      const historyLabel = typeof result.healthQueued === 'number' && result.healthQueued > 0
        ? 'Sleep & Health history'
        : 'sleep history';

      this.snackBar.open(`Garmin ${historyLabel} import started for ${result.queued} date ranges.`, undefined, { duration: 3000 });
    } catch (error) {
      this.garminSleepBackfillPromptError = 'Could not request Garmin history.';
      this.logger.error('[DashboardComponent] Failed to request Garmin sleep backfill from dashboard prompt', error);
    } finally {
      this.isBackfillingGarminSleepPrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async dismissGarminSleepBackfillPrompt(): Promise<void> {
    if (!this.user) {
      return;
    }

    this.isDismissingGarminSleepPrompt = true;
    this.garminSleepBackfillPromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.user.settings = this.user.settings || {} as any;

      const nextAppSettings = {
        ...(this.user.settings.appSettings || {}),
      } as AppAppSettingsInterface;

      const dismissedState = markDashboardActionPromptDismissed(
        nextAppSettings,
        DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID,
        DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_SOURCE,
        Date.now(),
      );

      await this.userService.updateUserProperties(this.user, {
        settings: {
          appSettings: {
            dashboardActionPrompts: {
              [DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID]: dismissedState,
            },
          },
        },
      });
      this.user.settings.appSettings = nextAppSettings;
      this.analyticsService.logEvent('dashboard_action_prompt_dismiss', {
        prompt_id: DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID,
      });
    } catch (error) {
      this.garminSleepBackfillPromptError = 'Could not save this choice.';
      this.logger.error('[DashboardComponent] Failed to dismiss Garmin sleep backfill prompt', error);
    } finally {
      this.isDismissingGarminSleepPrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async reconnectSuuntoServicePrompt(): Promise<void> {
    if (!this.user || this.isReconnectingSuuntoServicePrompt) {
      return;
    }

    this.isReconnectingSuuntoServicePrompt = true;
    this.reconnectSuuntoServicePromptError = null;
    this.syncDashboardActionPromptState();

    try {
      await this.router.navigate(['/services'], { queryParams: { serviceName: ServiceNames.SuuntoApp, reconnect: '1' } });
      this.analyticsService.logEvent('dashboard_action_prompt_reconnect_service', {
        prompt_id: DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID,
        service_name: ServiceNames.SuuntoApp,
      });
      this.isReconnectingSuuntoServicePrompt = false;
    } catch (error: any) {
      this.reconnectSuuntoServicePromptError = 'Could not start Suunto reconnect.';
      this.logger.error('[DashboardComponent] Failed to start Suunto reconnect prompt flow', error);
      this.isReconnectingSuuntoServicePrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  async dismissReconnectSuuntoServicePrompt(): Promise<void> {
    if (!this.user) {
      return;
    }

    this.isDismissingReconnectSuuntoServicePrompt = true;
    this.reconnectSuuntoServicePromptError = null;
    this.syncDashboardActionPromptState();

    try {
      this.user.settings = this.user.settings || {} as any;

      const nextAppSettings = {
        ...(this.user.settings.appSettings || {}),
      } as AppAppSettingsInterface;

      const dismissedState = markDashboardActionPromptDismissed(
        nextAppSettings,
        DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID,
        this.getReconnectSuuntoServicePromptSource(),
        Date.now(),
      );

      await this.userService.updateUserProperties(this.user, {
        settings: {
          appSettings: {
            dashboardActionPrompts: {
              [DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID]: dismissedState,
            },
          },
        },
      });
      this.user.settings.appSettings = nextAppSettings;
      this.analyticsService.logEvent('dashboard_action_prompt_dismiss', {
        prompt_id: DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID,
      });
    } catch (error) {
      this.reconnectSuuntoServicePromptError = 'Could not save this choice.';
      this.logger.error('[DashboardComponent] Failed to dismiss Suunto reconnect prompt', error);
    } finally {
      this.isDismissingReconnectSuuntoServicePrompt = false;
      this.syncDashboardActionPromptState();
    }
  }

  ngOnDestroy(): void {
    this.dashboardRefresh.setOwner(null);
    this.manualSearchTrigger$.complete();
  }

  private logPerf(step: string, start: number, meta?: Record<string, unknown>) {
    this.logger.info(`[perf] dashboard_${step}`, {
      durationMs: Number((performance.now() - start).toFixed(2)),
      ...(meta || {}),
    });
  }

  private trackEventsListenerEmission(eventsArray: EventRead[]): void {
    const emitStart = performance.now();
    this.hasMergedEvents = eventsArray.some(event => event.isMerge);
    this.logPerf('events_listener_emit', emitStart, { incomingEvents: eventsArray?.length || 0 });
  }

  private syncDashboardActionPromptState(): void {
    this.updateNoActivityDashboardState();
    const suppressNoActivityPrompts = this.showNoActivityDashboardState;
    this.dashboardActionPrompts = buildDashboardActionPromptViewModels({
      showFirstActivityUploadPrompt: !suppressNoActivityPrompts && this.shouldShowFirstActivityUploadPrompt(),
      firstActivityUploadBusy: this.isDismissingFirstActivityUploadPrompt,
      firstActivityUploadError: this.firstActivityUploadPromptError,
      showConnectActivityServicePrompt: !suppressNoActivityPrompts && this.shouldShowConnectActivityServicePrompt(),
      connectActivityServiceBusy: this.isDismissingConnectActivityServicePrompt,
      connectActivityServiceError: this.connectActivityServicePromptError,
      showEnableActivityAutoSyncPrompt: this.shouldShowActivityAutoSyncPrompt(),
      enableActivityAutoSyncBusy: this.isEnablingActivityAutoSyncPrompt || this.isDismissingActivityAutoSyncPrompt,
      enableActivityAutoSyncError: this.activityAutoSyncPromptError,
      enableActivityAutoSyncRouteIds: this.getEligibleActivityAutoSyncRouteIds(),
      showBackfillGarminSleepPrompt: this.shouldShowGarminSleepBackfillPrompt(),
      backfillGarminSleepBusy: this.isBackfillingGarminSleepPrompt || this.isDismissingGarminSleepPrompt,
      backfillGarminSleepError: this.garminSleepBackfillPromptError,
      showReconnectSuuntoServicePrompt: this.shouldShowReconnectSuuntoServicePrompt(),
      reconnectSuuntoServiceBusy: this.isReconnectingSuuntoServicePrompt || this.isDismissingReconnectSuuntoServicePrompt,
      reconnectSuuntoServiceError: this.reconnectSuuntoServicePromptError,
    });
  }

  private readonly analyzeSetup = inject(AnalyzeSetupService);
  private checkedSetupUid?: string;
  resumingSetup = false;

  get setupReminder() {
    if (!this.showNoActivityDashboardState || !this.user || !this.isOwnerDashboard(this.user)) return null;
    const setup = this.analyzeSetup.forOwner(this.user.uid);

    if (!setup || !this.activityServiceConnectionState) return null;

    const pro = AppUserUtilities.hasProAccess(this.user, this.user.admin === true);
    const provider = setup.provider;
    const name = provider && getProviderDisplayName(provider);
    const connected = pro && provider && this.activityServiceConnectionState[provider];

    if (this.hasActivityServiceConnection && !connected) return null;

    if (connected) {
      return {
        title: `${name} connected`,
        description: setup.history === false
          ? 'Your next workout will appear here after you sync it.'
          : 'Check import progress or explore a sample workout while you wait.',
        action: setup.history === false ? 'View connection' : 'View progress',
      };
    }

    return {
      title: 'Finish setting up your training',
      description: pro ? 'Connect your fitness service to bring in your workouts.' :
        'Review your Pro options for automatic imports, or upload an activity for free.',
      action: pro ? (name ? `Connect ${name}` : 'Choose a service') : 'Review plans',
    };
  }

  async resumeSetup(): Promise<void> {
    if (!this.setupReminder || this.resumingSetup) return;
    const uid = this.user.uid;
    const setup = this.analyzeSetup.forOwner(uid);

    if (!setup || this.authService.currentUser?.uid !== uid) return;

    this.hapticsService.selection();
    this.resumingSetup = true;
    const pro = AppUserUtilities.hasProAccess(this.user, this.user.admin === true);

    try {
      await this.analyzeSetup.update(uid, { stage: pro ? 'connections' : 'offer' });

      if (this.destroyRef.destroyed || this.user?.uid !== uid || this.authService.currentUser?.uid !== uid
        || !this.analyzeSetup.forOwner(uid)) return;
      const queryParams = pro && setup.provider ? { setup: 'analyze', serviceName: setup.provider } : { setup: 'analyze' };

      if (await this.router.navigate([pro ? '/services' : '/subscriptions'], { queryParams })) {
        this.analyticsService.logAnalyzeSetup(uid, 'onboarding_analyze_resumed');
      }
    } finally {
      this.resumingSetup = false;
    }
  }

  dismissSetup(): void {
    if (!this.setupReminder || this.resumingSetup) return;
    this.hapticsService.selection();
    void this.analyzeSetup.dismiss(this.user.uid);
  }

  private watchNoActivityDashboardState(): void {
    this.authService.user$.pipe(
      switchMap((user: AppUserInterface | null) => {
        const hasKnownActivity = !!user && this.userIDWithKnownActivity === user.uid;
        this.hasAnyActivity = hasKnownActivity ? true : null;
        this.syncDashboardActionPromptState();

        if (!user || !this.isOwnerDashboard(user)) {
          return of(null);
        }

        if (hasKnownActivity) {
          return of(true);
        }

        return from(this.eventService.hasAnyActivity(user)).pipe(
          catchError(error => {
            this.logger.warn('[DashboardComponent] Failed to check dashboard activity existence', {
              userID: user.uid,
            }, error);

            return of(null);
          }),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe((hasAnyActivity) => {
      if (this.hasAnyActivity === true && hasAnyActivity !== true) {
        this.syncDashboardActionPromptState();

        return;
      }

      if (hasAnyActivity === true) {
        this.markUserHasActivity(this.user);
      }

      this.hasAnyActivity = hasAnyActivity;
      this.syncDashboardActionPromptState();

      if (hasAnyActivity === false && this.user && this.isOwnerDashboard(this.user) && this.checkedSetupUid !== this.user.uid) {
        this.checkedSetupUid = this.user.uid;
        void this.analyzeSetup.recover(this.user.uid);
      }
    });
  }

  private watchFirstActivityUploadPromptState(): void {
    this.authService.user$.pipe(
      switchMap((user: AppUserInterface | null) => {
        this.uploadedActivityCount = null;
        this.syncDashboardActionPromptState();

        if (!this.shouldEvaluateFirstActivityUploadPrompt(user)) {
          return of(null);
        }

        return from(this.eventService.getEventCount(user)).pipe(
          catchError(error => {
            this.logger.warn('[DashboardComponent] Failed to read activity count for dashboard prompt', {
              userID: user.uid,
            }, error);

            return of(null);
          }),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe((activityCount) => {
      this.uploadedActivityCount = activityCount;
      this.syncDashboardActionPromptState();
    });
  }

  private watchActivityServiceConnectionPromptState(): void {
    this.authService.user$.pipe(
      switchMap((user: AppUserInterface | null) => {
        this.hasActivityServiceConnection = null;
        this.activityServiceConnectionState = null;
        this.syncDashboardActionPromptState();

        // Empty-state connection actions also need this state, regardless of plan or prompt dismissals.
        if (!user || !this.isOwnerDashboard(user)) {
          return of(null);
        }

        return this.userService.watchActivityServiceConnectionState(user);
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe((connectionState) => {
      this.activityServiceConnectionState = connectionState;
      this.hasActivityServiceConnection = connectionState
        ? Object.values(connectionState).some(isConnected => isConnected === true)
        : null;
      this.syncDashboardActionPromptState();
    });
  }

  private watchSuuntoReconnectPromptState(): void {
    this.authService.user$.pipe(
      switchMap((user: AppUserInterface | null) => {
        this.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({
          hasToken: false,
          serviceMeta: null,
        });
        this.syncDashboardActionPromptState();

        if (!this.shouldEvaluateReconnectSuuntoServicePrompt(user)) {
          return of(this.suuntoConnectionView);
        }

        return this.userService.watchSuuntoServiceConnectionView(user).pipe(
          catchError(error => {
            this.logger.warn('[DashboardComponent] Failed to read Suunto connection view for reconnect prompt', {
              userID: user.uid,
            }, error);

            return of(buildSuuntoServiceConnectionViewModel({
              hasToken: false,
              serviceMeta: null,
            }));
          }),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe((connectionView) => {
      this.suuntoConnectionView = connectionView;
      this.syncDashboardActionPromptState();
    });
  }

  private watchGarminSleepBackfillPromptState(): void {
    this.authService.user$.pipe(
      switchMap((user: AppUserInterface | null) => {
        this.garminSleepSyncState = null;
        this.garminConnectionHistory = null;
        this.garminConnectionHistoryLoaded = false;
        this.garminSleepSyncStateLoaded = false;
        this.garminSleepBackfillPermissionsLoaded = false;
        this.hasGarminSleepBackfillPermissions = false;
        this.syncDashboardActionPromptState();

        if (!this.shouldEvaluateGarminSleepBackfillPrompt(user)) {
          return of({
            stateLoaded: false,
            state: null as SleepSyncState | null,
            permissionsLoaded: false,
            hasPermissions: false,
            historyLoaded: false,
            history: null as ConnectionHistoryStatusProjection | null,
          });
        }

        return combineLatest([
          this.sleepService.watchSyncState(user.uid, SLEEP_PROVIDERS.GarminAPI).pipe(
            catchError(error => {
              this.logger.warn('[DashboardComponent] Failed to read Garmin sleep sync state for dashboard prompt', {
                userID: user.uid,
              }, error);

              return of(null as SleepSyncState | null);
            }),
          ),
          this.userService.getServiceToken(user, ServiceNames.GarminAPI).pipe(
            map(tokens => this.hasRequiredGarminSleepBackfillPermissions(tokens)),
            catchError(error => {
              this.logger.warn('[DashboardComponent] Failed to read Garmin permissions for sleep backfill prompt', {
                userID: user.uid,
              }, error);

              return of(false);
            }),
          ),
          this.userService.getUserMetaForService(user, ServiceNames.GarminAPI).pipe(
            map(meta => ({ loaded: true, history: meta?.connectionHistoryImport || null })),
            catchError(error => {
              this.logger.warn('[DashboardComponent] Failed to read Garmin connection history for dashboard prompt', {
                userID: user.uid,
              }, error);

              return of({ loaded: false, history: null as ConnectionHistoryStatusProjection | null });
            }),
          ),
        ]).pipe(
          map(([state, hasPermissions, connectionHistory]) => ({
            stateLoaded: true,
            state,
            permissionsLoaded: true,
            hasPermissions,
            historyLoaded: connectionHistory.loaded,
            history: connectionHistory.history,
          })),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(({ stateLoaded, state, permissionsLoaded, hasPermissions, historyLoaded, history }) => {
      this.garminSleepSyncStateLoaded = stateLoaded;
      this.garminSleepSyncState = state;
      this.garminSleepBackfillPermissionsLoaded = permissionsLoaded;
      this.hasGarminSleepBackfillPermissions = hasPermissions;
      this.garminConnectionHistoryLoaded = historyLoaded;
      this.garminConnectionHistory = history;
      this.syncDashboardActionPromptState();
    });
  }

  private shouldEvaluateFirstActivityUploadPrompt(user: AppUserInterface | null | undefined): user is AppUserInterface {
    if (!user || !this.isOwnerDashboard(user)) {
      return false;
    }

    if (AppUserUtilities.hasProAccess(user, false)) {
      return false;
    }

    return !isDashboardActionPromptDismissed(
      user.settings?.appSettings,
      DASHBOARD_ACTION_PROMPT_FIRST_ACTIVITY_UPLOAD_ID,
    );
  }

  private shouldShowFirstActivityUploadPrompt(): boolean {
    if (!this.user || this.uploadedActivityCount !== 0) {
      return false;
    }

    return this.shouldEvaluateFirstActivityUploadPrompt(this.user);
  }

  private shouldEvaluateActivityServiceConnectionPrompt(user: AppUserInterface | null | undefined): user is AppUserInterface {
    if (!user || !this.isOwnerDashboard(user)) {
      return false;
    }

    if (!AppUserUtilities.hasProAccess(user, user.admin === true)) {
      return false;
    }

    return !isDashboardActionPromptDismissed(
      user.settings?.appSettings,
      DASHBOARD_ACTION_PROMPT_CONNECT_ACTIVITY_SERVICE_ID,
    );
  }

  private shouldShowConnectActivityServicePrompt(): boolean {
    if (!this.user || this.hasActivityServiceConnection !== false) {
      return false;
    }

    return this.shouldEvaluateActivityServiceConnectionPrompt(this.user);
  }

  private shouldEvaluateActivityAutoSyncPrompt(user: AppUserInterface | null | undefined): user is AppUserInterface {
    if (!user || !this.isOwnerDashboard(user)) {
      return false;
    }

    if (!AppUserUtilities.hasProAccess(user, user.admin === true)) {
      return false;
    }

    return !isDashboardActionPromptDismissed(
      user.settings?.appSettings,
      DASHBOARD_ACTION_PROMPT_ENABLE_ACTIVITY_AUTO_SYNC_ID,
    );
  }

  private shouldShowActivityAutoSyncPrompt(): boolean {
    if (!this.user || !this.activityServiceConnectionState) {
      return false;
    }

    return this.shouldEvaluateActivityAutoSyncPrompt(this.user)
      && this.getEligibleActivityAutoSyncRouteIds().length > 0;
  }

  private shouldEvaluateGarminSleepBackfillPrompt(user: AppUserInterface | null | undefined): user is AppUserInterface {
    if (!user || !this.isOwnerDashboard(user)) {
      return false;
    }

    if (!AppUserUtilities.hasProAccess(user, user.admin === true)) {
      return false;
    }

    return !isDashboardActionPromptDismissed(
      user.settings?.appSettings,
      DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_ID,
      DASHBOARD_ACTION_PROMPT_BACKFILL_GARMIN_SLEEP_SOURCE,
    );
  }

  private shouldShowGarminSleepBackfillPrompt(): boolean {
    if (!this.user || !this.activityServiceConnectionState?.[ServiceNames.GarminAPI]) {
      return false;
    }

    if (
      !this.shouldEvaluateGarminSleepBackfillPrompt(this.user)
      || !this.garminSleepSyncStateLoaded
      || !this.garminSleepBackfillPermissionsLoaded
      || !this.hasGarminSleepBackfillPermissions
      || !this.garminConnectionHistoryLoaded
      || hasGarminSleepHealthConnectionHistory(this.garminConnectionHistory)
    ) {
      return false;
    }

    const lastBackfillQueuedAtMs = Number(this.garminSleepSyncState?.lastBackfillQueuedAtMs);

    if (Number.isFinite(lastBackfillQueuedAtMs) && lastBackfillQueuedAtMs > 0) {
      return false;
    }

    const nextBackfillAllowedAtMs = Number(this.garminSleepSyncState?.nextBackfillAllowedAtMs);

    return !Number.isFinite(nextBackfillAllowedAtMs) || nextBackfillAllowedAtMs <= Date.now();
  }

  private hasRequiredGarminSleepBackfillPermissions(tokens: unknown): boolean {
    if (!Array.isArray(tokens)) {
      return false;
    }

    return tokens.some((token) => {
      const permissions = (token as { permissions?: unknown })?.permissions;

      if (!Array.isArray(permissions)) {
        return false;
      }

      const permissionSet = new Set(permissions.map(permission => `${permission}`));

      return GARMIN_SLEEP_BACKFILL_REQUIRED_PERMISSIONS.every(permission => permissionSet.has(permission));
    });
  }

  private shouldEvaluateReconnectSuuntoServicePrompt(user: AppUserInterface | null | undefined): user is AppUserInterface {
    if (!user || !this.isOwnerDashboard(user)) {
      return false;
    }

    if (!AppUserUtilities.hasProAccess(user, user.admin === true)) {
      return false;
    }

    return !isDashboardActionPromptDismissed(
      user.settings?.appSettings,
      DASHBOARD_ACTION_PROMPT_RECONNECT_SUUNTO_SERVICE_ID,
      this.getReconnectSuuntoServicePromptSource(),
    );
  }

  private shouldShowReconnectSuuntoServicePrompt(): boolean {
    if (!this.user) {
      return false;
    }

    return this.shouldEvaluateReconnectSuuntoServicePrompt(this.user)
      && this.suuntoConnectionView.reconnectRequired;
  }

  private getReconnectSuuntoServicePromptSource(): string {
    return this.suuntoConnectionView.reconnectPromptSource;
  }

  private updateNoActivityDashboardState(): void {
    this.showNoActivityDashboardState = this.isInitialized
      && this.hasAnyActivity === false
      && !!this.user
      && this.isOwnerDashboard(this.user);
    this.showNoActivityConnectServiceAction = this.showNoActivityDashboardState
      && this.hasActivityServiceConnection === false;
    this.noActivityDashboardDescription = this.hasActivityServiceConnection === true
      ? 'You have a connected service. You can also upload an activity file.'
      : this.hasActivityServiceConnection === false
        ? 'Connect a service or upload an activity.'
        : 'Upload an activity file to get started.';
  }

  private markDashboardHasActivity(): void {
    this.markUserHasActivity(this.user);
    this.hasAnyActivity = true;
    this.uploadedActivityCount = 1;
    this.showNoActivityDashboardState = false;
    this.syncDashboardActionPromptState();
  }

  private markUserHasActivity(user: AppUserInterface | null | undefined): void {
    if (user?.uid) {
      this.userIDWithKnownActivity = user.uid;
    }
  }

  private getEligibleActivityAutoSyncRouteIds(): ActivitySyncRouteId[] {
    return resolveDashboardActivityAutoSyncRouteIds({
      userID: this.user?.uid,
      connectionState: this.activityServiceConnectionState,
      reconnectRequiredServices: {
        [ServiceNames.SuuntoApp]: this.suuntoConnectionView.reconnectRequired,
      },
      routeSettings: this.user?.settings?.serviceSyncSettings?.activitySyncRoutes,
    });
  }

  private isOwnerDashboard(user: AppUserInterface): boolean {
    return !this.targetUser || this.targetUser.uid === user.uid;
  }

  private async openServiceProvider(serviceName: ServiceNames | string | undefined): Promise<void> {
    if (!serviceName) {
      return;
    }

    await this.router.navigate(['/services'], {
      queryParams: { serviceName },
    });
  }

  private async openSubscriptions(): Promise<void> {
    await this.router.navigate(['/subscriptions']);
  }

  private buildEventsIdentityKey(events: EventRead[] = []): string {
    return JSON.stringify(events.map(event => [
      this.getEventStableID(event),
      event?.getReadRevision?.(),
      event?.name,
      this.getEventStableStartDate(event),
      getEventTags(event),
    ]));
  }

  private getEventStableID(event: EventRead | undefined): string | null {
    if (!event) {
      return null;
    }

    const eventAny = event as any;

    if (typeof eventAny.getID === 'function') {
      return eventAny.getID();
    }

    return eventAny.id || null;
  }

  private getEventStableStartDate(event: EventRead | undefined): number | null {
    if (!event) {
      return null;
    }

    const startDate = (event as any).startDate;

    if (startDate instanceof Date) {
      return startDate.getTime();
    }

    if (startDate && typeof startDate.getTime === 'function') {
      return startDate.getTime();
    }

    if (typeof startDate === 'number') {
      return startDate;
    }

    return null;
  }

  private getEventsListenerKey(user: AppUserInterface | null): string {
    if (!user) {
      return 'anonymous';
    }

    const eventTableFilters = this.getEventTableFilters(user);

    const activityTypes = Array.isArray(eventTableFilters?.activityTypes)
      ? [...eventTableFilters.activityTypes].sort((left, right) => `${left}`.localeCompare(`${right}`))
      : [];

    return JSON.stringify({
      queryUserID: this.targetUser?.uid || user.uid,
      dateRange: eventTableFilters?.dateRange ?? null,
      rangeNavigation: eventTableFilters?.rangeNavigation ?? null,
      startDate: eventTableFilters?.startDate ?? null,
      endDate: eventTableFilters?.endDate ?? null,
      includeMergedEvents: eventTableFilters?.includeMergedEvents !== false,
      activityTypes,
      startOfTheWeek: user.settings?.unitSettings?.startOfTheWeek ?? null,
      searchTerm: eventTableFilters?.searchTerm || null,
    });
  }

  public get eventTableFilters(): AppDashboardEventTableFiltersInterface {
    return this.getEventTableFilters(this.user);
  }

  public get isSavingEventTableFilters(): boolean {
    return !!this.pendingTableFilterSave && this.pendingTableFilterSave.userID === this.user?.uid
      && this.pendingTableFilterSave.targetID === (this.targetUser?.uid || this.user?.uid);
  }

  get eventTableEmptyMessage(): string {
    const filters = this.eventTableFilters;

    return filters.activityTypes?.length ? 'No activities match your filters'
      : filters.dateRange === DateRanges.all ? 'No activities to show' : 'No activities in this date range';
  }

  get eventTableEmptyHint(): string {
    const filters = this.eventTableFilters;

    return filters.activityTypes?.length ? 'Change your dates or clear a filter.'
      : filters.dateRange === DateRanges.all ? '' : 'Try a wider date range.';
  }

  private persistDashboardSettings(dashboardSettings: Partial<AppDashboardSettingsInterface>): Promise<void> {
    return this.userService.updateUserProperties(this.user, {
      settings: { dashboardSettings },
    });
  }

  private getEventTableFilters(user: AppUserInterface | null | undefined): AppDashboardEventTableFiltersInterface {
    const dashboardSettings = user?.settings?.dashboardSettings;

    const normalizedFilters = normalizeDashboardEventTableFilters(dashboardSettings?.eventTableFilters, {
      dateRange: dashboardSettings?.dateRange,
      startDate: dashboardSettings?.startDate,
      endDate: dashboardSettings?.endDate,
      activityTypes: dashboardSettings?.activityTypes,
      includeMergedEvents: dashboardSettings?.includeMergedEvents,
    });

    const cacheSignature = this.getEventTableFiltersSignature(normalizedFilters);

    if (this.eventTableFiltersCache && this.eventTableFiltersCacheSignature === cacheSignature) {
      return this.eventTableFiltersCache;
    }

    this.eventTableFiltersCacheSignature = cacheSignature;
    this.eventTableFiltersCache = normalizedFilters;

    return normalizedFilters;
  }

  private getEventTableFiltersSignature(filters: AppDashboardEventTableFiltersInterface): string {
    return JSON.stringify({
      searchTerm: filters.searchTerm || null,
      dateRange: filters.dateRange,
      rangeNavigation: filters.rangeNavigation ?? null,
      startDate: filters.startDate,
      endDate: filters.endDate,
      includeMergedEvents: filters.includeMergedEvents !== false,
      activityTypes: filters.activityTypes || [],
    });
  }

  private applyEventTableFilterDates(filters: AppDashboardEventTableFiltersInterface, user: AppUserInterface): void {
    this.searchTerm = filters.searchTerm || '';
    const startOfTheWeek = user.settings.unitSettings?.startOfTheWeek ?? DaysOfTheWeek.Monday;
    const range = resolveDashboardEventTableRange(filters, new Date(), startOfTheWeek);
    this.searchStartDate = range?.start ?? null;
    this.searchEndDate = range ? new Date(+range.end - 1) : null;
  }
}
