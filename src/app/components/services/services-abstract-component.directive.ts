import { DOCUMENT } from '@angular/common';
import type { ProviderDataFlowActivityDestination } from '../shared/provider-data-flow-matrix/provider-data-flow-matrix.helper';
import type { DirectoryStatus } from './connections-directory/connections-directory.component';
import { AnalyzeSetupService, analyzeHistoryRange } from '../../services/analyze-setup.service';
import {
  ChangeDetectorRef,
  Directive,
  inject,
  Input,
  Output,
  EventEmitter,
  HostListener,
  OnChanges,
  OnDestroy, OnInit,
} from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { LoggerService } from '../../services/logger.service';
import { reportConnectionMetadata } from '../../services/connection-metadata';
import { HttpClient } from '@angular/common/http';
import { EMPTY, firstValueFrom, Subscription } from 'rxjs';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { catchError, distinctUntilChanged, tap } from 'rxjs/operators';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { AppFileService } from '../../services/app.file.service';
import { AppWindowService } from '../../services/app.window.service';
import { AppUserService } from '../../services/app.user.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppEventService } from '../../services/app.event.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserInterface, AppUserServiceMetaInterface } from '../../models/app-user.interface';
import { ACTIVITY_SYNC_ROUTES, ActivitySyncRoute } from '@shared/activity-sync-routes';
import { ROUTE_DELIVERY_SYNC_ROUTES, RouteDeliverySyncRoute } from '@shared/route-delivery-sync-routes';
import { getProviderDisplayName } from '@shared/provider-presentation';
import { ConfirmationDialogComponent, ConfirmationDialogData } from '../confirmation-dialog/confirmation-dialog.component';
import equal from 'fast-deep-equal';
import {
  SERVICE_OAUTH_COMPLETION_OUTCOMES,
  isDisconnectPendingServiceConnection,
  isReconnectRequiredServiceConnection,
  serviceConnectionAccountsFromMeta,
  SUUNTO_OAUTH_RESTART_REQUIRED_REASON,
  ServiceConnectionAccountProjection,
  ServiceOAuthCompletionResult,
} from '@shared/service-connection';
import { CONNECTION_HISTORY_DEFAULT_RANGE, type ConnectionHistoryRangePreset } from '@shared/connection-history';
import type { ProMembershipOffer } from '../../helpers/membership-selection.helper';

type ServiceSyncRouteImpact = ActivitySyncRoute | RouteDeliverySyncRoute;

@Directive()
export abstract class ServicesAbstractComponentDirective implements OnDestroy, OnChanges, OnInit {
  public abstract serviceName: ServiceNames;

  @Input() user!: AppUserInterface;

  @Input() hasProAccess!: boolean;
  @Input() isAdmin: boolean = false;
  @Input() inPanel = false;
  @Input() showAdvancedTools = true;
  @Input() guided = false;
  private readonly setup = inject(AnalyzeSetupService);
  private get guidedSetup() {
    const current = this.guided && this.user ? this.setup.forOwner(this.user.uid) : null;

    return current?.provider === this.serviceName ? current : null;
  }
  @Input() showConnectionSummary = true;
  @Input() proOffer: ProMembershipOffer | null = null;
  @Input() activeProviderTool = 'history';
  activeActivitySyncDestination: ProviderDataFlowActivityDestination = 'suunto';
  @Input() showOnlyActiveProviderTool = false;
  @Output() reviewAccount = new EventEmitter<ServiceNames>();
  @Output() reviewReconnect = new EventEmitter<ServiceNames>();
  @Output() directoryStatusChange = new EventEmitter<DirectoryStatus>();
  @Output() connectionStateChanged = new EventEmitter<boolean>();
  public isLoading = false;
  public connectionReadError = false;
  /** Browser-safe account summaries sourced from service metadata. */
  public serviceTokens: ServiceConnectionAccountProjection[] | undefined;
  public serviceMeta: AppUserServiceMetaInterface | undefined;
  public selectedTabIndex = 0;
  public serviceNames = ServiceNames;
  public isConnecting = false;
  setHistoryChoice(history: boolean, range: ConnectionHistoryRangePreset): void {
    this.importRecentHistory = history;
    this.importHistoryRange = range;

    if (this.guidedSetup) void this.setup.update(this.user.uid, { history, range });
  }

  public importRecentHistory = true;
  public importHistoryRange: ConnectionHistoryRangePreset = CONNECTION_HISTORY_DEFAULT_RANGE;
  public reconnectRequested = false;
  public isDisconnecting = false;
  public forceConnected = false;
  public isConnected = false;

  private readonly documentRef = inject(DOCUMENT);
  private oauthRedirectState: 'pending' | 'hidden' | null = null;
  private connectionViewRevision = 0;
  private connectionViewUserId: string | undefined;
  protected connectionViewDestroyed = false;
  private disconnectConfirmation: MatDialogRef<ConfirmationDialogComponent, boolean> | undefined;

  protected serviceDataSubscription!: Subscription;
  private reconnectRouteSubscription?: Subscription;

  protected router = inject(Router);
  protected changeDetectorRef = inject(ChangeDetectorRef);
  protected analyticsService = inject(AppAnalyticsService);
  protected hapticsService = inject(AppHapticsService);
  protected logger = inject(LoggerService);
  protected dialog = inject(MatDialog, { optional: true });

  constructor(protected http: HttpClient,
    protected fileService: AppFileService,
    protected eventService: AppEventService,
    protected authService: AppAuthService,
    protected userService: AppUserService,
    protected route: ActivatedRoute,
    protected windowService: AppWindowService,
    protected snackBar: MatSnackBar) {
  }

  async ngOnChanges() {
    if (this.connectionViewDestroyed) return;
    this.connectionReadError = false;

    if (this.connectionViewUserId !== this.user?.uid) {
      this.connectionViewUserId = this.user?.uid;
      this.connectionViewRevision++;
      const setup = this.guidedSetup;
      this.importRecentHistory = this.serviceName !== ServiceNames.GoogleHealthAPI && (setup?.history ?? true);
      this.importHistoryRange = this.serviceName === ServiceNames.GoogleHealthAPI ? '30_days'
        : setup ? setup.range ?? analyzeHistoryRange(this.serviceName) : CONNECTION_HISTORY_DEFAULT_RANGE;
      this.disconnectConfirmation?.close(false);
      this.disconnectConfirmation = undefined;
      this.serviceTokens = undefined;
      this.serviceMeta = undefined;
      this.forceConnected = false;
      this.isConnected = false;
      this.isConnecting = false;
      this.oauthRedirectState = null;
      this.isDisconnecting = false;
      this.onServiceDataChanged();
      this.emitConnectionState();
    }

    this.isLoading = false;

    // Only user can change
    if (this.serviceDataSubscription) {
      this.serviceDataSubscription.unsubscribe()
    }

    // Noop if no user
    if (!this.user) {
      return;
    }

    this.isLoading = true;
    const isCurrentView = this.captureConnectionView();
    let stage: 'initial' | 'live' = 'initial';

    const showReadError = () => {
      this.isLoading = false;
      this.connectionReadError = true;

      if (this.guided) this.connectionStateChanged.emit(false);
      this.emitDirectoryStatus();
    };

    this.serviceDataSubscription = this.userService
      .getUserMetaForService(this.user, this.serviceName, { waitForServer: true }).pipe(
      // The service has already diagnosed read failures. Only processing errors reach the subscriber.
      catchError(() => {
        if (isCurrentView()) showReadError();

        return EMPTY;
      }),
      distinctUntilChanged((previous, current) => equal(previous, current)),
      tap((metadata) => {
        if (!isCurrentView()) return;
        this.serviceTokens = serviceConnectionAccountsFromMeta(metadata,
          this.serviceName === ServiceNames.WahooAPI || this.serviceName === ServiceNames.GoogleHealthAPI);
        this.serviceMeta = metadata;
        this.onServiceDataChanged();
        this.emitConnectionState();
        stage = 'live';
      }),
    ).subscribe({ next: async () => {
      if (!isCurrentView()) return;

      // Only the main connection view owns OAuth completion. A tools dialog is
      // a second instance of this provider and must only observe its metadata.
      if (!this.showConnectionSummary) {
        this.isLoading = false;

        return;
      }

      const serviceName = this.route.snapshot.queryParamMap.get('serviceName');
      const shouldConnect = this.route.snapshot.queryParamMap.get('connect');
      const hasOAuthCallback = ['code', 'state', 'error'].some(key => this.route.snapshot.queryParamMap.get(key) != null);

      if (!serviceName || serviceName !== this.serviceName) {
        this.isLoading = false;

        return;
      }

      // Some providers drop static redirect-uri query parameters after an
      // external identity-provider sign-in. A returned OAuth code and state
      // identify the callback. Denied/incomplete returns still need the existing
      // validation and clean-URL failure path without a token exchange.
      if (!shouldConnect && !hasOAuthCallback) {
        this.isLoading = false;

        return;
      }

      if (this.isConnecting) {
        return;
      }

      const callbackParams = this.route.snapshot.queryParamMap;

      const isCurrentCallback = () => ['serviceName', 'connect', 'code', 'state', 'error']
        .every(key => this.route.snapshot.queryParamMap.get(key) === callbackParams.get(key));

      this.isConnecting = true;

      try {
        // An explicit refusal ends this attempt before token exchange. The finally block still clears the callback.
        if (callbackParams.get('error') === 'access_denied') {
          const message = this.guidedSetup
            ? 'Access was declined. Pro is still active. Try again or choose another service.'
            : `Authorization for ${this.getPartnerDisplayName()} was cancelled. You can try again.`;

          this.snackBar.open(message, undefined, { duration: 10000 });
          this.hapticsService.error();

          return;
        }

        const completion = await this.requestAndSetToken(callbackParams);

        if (!isCurrentView()) return;

        if (
          completion?.connected !== true
          || completion.outcome !== SERVICE_OAUTH_COMPLETION_OUTCOMES.Connected
        ) {
          if (completion?.outcome === SERVICE_OAUTH_COMPLETION_OUTCOMES.DisconnectRecoveryCompleted) {
            this.forceConnected = false;
            this.connectionStateChanged.emit(false);
            this.snackBar.open(
              `The previous ${this.getPartnerDisplayName()} connection was removed. A Pro subscription is required to connect again.`,
              undefined,
              { duration: 10000 },
            );
            this.hapticsService.success();

            return;
          }

          if (completion?.outcome === SERVICE_OAUTH_COMPLETION_OUTCOMES.DisconnectRecoveryPending) {
            this.forceConnected = false;
            this.connectionStateChanged.emit(false);
            this.snackBar.open(
              `The previous ${this.getPartnerDisplayName()} connection could not be fully removed yet. Please try again later.`,
              undefined,
              { duration: 10000 },
            );
            this.hapticsService.error();

            return;
          }

          throw new Error(`${this.getPartnerDisplayName()} did not confirm that the connection was saved.`);
        }

        this.analyticsService.logEvent('connected_to_service', { serviceName: this.serviceName });
        this.forceConnected = true;

        // Suunto derives its connected flag separately, before the next metadata snapshot.
        if (this.guided) this.onServiceDataChanged();
        this.emitConnectionState();
        this.snackBar.open(completion.historyImport
          ? 'Connected! Sit back while we bring in your selected history. You can keep using the app or close this page.'
          : `Successfully connected to ${this.getPartnerDisplayName()}`, undefined, {
          duration: 10000,
        });
        this.hapticsService.success();
      } catch (e: any) {
        if (!isCurrentView()) return;
        const status = e?.status;
        const code = `${e?.code || ''}`;

        if (this.serviceName === ServiceNames.SuuntoApp
          && (code === 'functions/failed-precondition' || code === 'failed-precondition')
          && e?.details?.reason === SUUNTO_OAUTH_RESTART_REQUIRED_REASON) {
          this.logger.captureException(e, { level: 'warning' });
        } else {
          this.logger.error(e);
        }

        const errorText = [e?.error, e?.message, e?.details]
          .filter(value => typeof value === 'string')
          .join(' ');

        let message: string;

        if (status === 502 || code === 'functions/unavailable' || code === 'unavailable') {
          const partnerName = this.getPartnerDisplayName();
          message = `${partnerName} is temporarily unavailable. Please try again later.`;
        } else if (
          (status === 403 || code === 'functions/permission-denied' || code === 'permission-denied')
          && /\bpro\b/i.test(errorText)
        ) {
          message = 'This feature requires a Pro subscription.';
        } else {
          message = `Could not connect due to ${e.message || 'Unknown error'}`;
        }

        this.snackBar.open(message, undefined, {
          duration: 10000,
        });
        this.hapticsService.error();
      } finally {
        if (isCurrentView()) {
          this.isLoading = false;

          try {
            // Live metadata must not consume this callback again before its URL is cleared.
            // A completed callback must not replace navigation the user made in the meantime.
            if (isCurrentCallback()) {
              const guided = this.guidedSetup;

              if (guided?.stage === 'authorizing') {
                if (!this.forceConnected) this.analyticsService.logAnalyzeSetup(guided.uid, 'onboarding_connect_failed');

                const cleared = await this.router.navigate(['services'], {
                  queryParams: { serviceName, setup: 'analyze' }, queryParamsHandling: '', replaceUrl: true,
                });

                if (cleared && isCurrentView()) this.setup.update(guided.uid, { stage: 'connections' });
              } else {
                await this.router.navigate(['services'], {
                  queryParams: { serviceName }, queryParamsHandling: '',
                  replaceUrl: this.serviceName === ServiceNames.GoogleHealthAPI || undefined,
                });
              }
            }
          } finally {
            if (isCurrentView()) {
              this.isConnecting = false;
              // Metadata may already have arrived while the OAuth action was locked.
              this.onServiceDataChanged();

              if (this.inPanel) this.emitDirectoryStatus();
            }
          }
        }
      }
    }, error: () => {
      if (!isCurrentView()) return;
      reportConnectionMetadata(this.logger, this.serviceName, { stage, source: 'processing', outcome: 'failed' });
      showReadError();
    } });
  }

  public retryConnectionRead(): void {
    if (this.connectionViewDestroyed || !this.user || this.isLoading || this.isConnecting
      || this.isDisconnecting || !this.connectionReadError) return;
    this.hapticsService.selection();
    void this.ngOnChanges();
  }

  async ngOnInit() {
    this.reconnectRouteSubscription = this.route.queryParamMap.subscribe(params => {
      this.reconnectRequested = params.get('serviceName') === this.serviceName && params.get('reconnect') === '1';
      this.changeDetectorRef.markForCheck();
    });
  }

  protected onServiceDataChanged(): void {
  }

  public reviewHistoryReconnect(): void {
    if (this.inPanel && !this.showConnectionSummary) {
      this.reviewReconnect.emit(this.serviceName);

      return;
    }

    this.reconnectRequested = true;

    if (!this.showConnectionSummary) {
      void this.router.navigate(['/services'], {queryParams: {serviceName: this.serviceName, reconnect: '1'}});
    }
  }

  protected get canConnectWithoutProAccess(): boolean {
    return false;
  }

  protected get canDisconnectWithoutProAccess(): boolean {
    return true;
  }

  get canConnectServiceWithCurrentAccess(): boolean {
    return this.hasProAccess || this.canConnectWithoutProAccess;
  }

  selectActivitySyncDestination(destination: ProviderDataFlowActivityDestination): void {
    if (this.activeActivitySyncDestination === destination) return;

    this.activeActivitySyncDestination = destination;

    if (this.inPanel) this.hapticsService.selection();
  }

  selectProviderTool(tool: string): void {
    this.activeProviderTool = tool;
  }

  @HostListener('window:pageshow', ['$event'])
  onConnectionPageShow(event: PageTransitionEvent): void {
    if (event.persisted) this.resumeAfterOAuthRedirect();
  }

  @HostListener('document:visibilitychange')
  onConnectionVisibilityChange(): void {
    if (!this.oauthRedirectState) return;

    if (this.documentRef.visibilityState === 'hidden') {
      this.oauthRedirectState = 'hidden';
    } else if (this.documentRef.visibilityState === 'visible' && this.oauthRedirectState === 'hidden') {
      this.resumeAfterOAuthRedirect();
    }
  }

  private resumeAfterOAuthRedirect(): void {
    if (!this.oauthRedirectState || this.connectionViewDestroyed) return;

    // A cached page or foregrounded browser tab can return without an OAuth callback.
    this.oauthRedirectState = null;
    this.isConnecting = false;
    const guided = this.guidedSetup;

    if (guided?.stage === 'authorizing') void this.setup.update(guided.uid, { stage: 'connections' });

    this.onServiceDataChanged();
    this.emitDirectoryStatus();
  }

  async connectWithService(_event) {
    if (this.connectionViewDestroyed || this.isConnecting || this.isDisconnecting || this.isLoading) {
      return;
    }

    if (!this.canConnectServiceWithCurrentAccess) {
      this.triggerUpsell('connection_card', 'connection');

      return;
    }

    this.hapticsService.selection();
    this.isConnecting = true;
    const isCurrentView = this.captureConnectionView();

    try {
      this.analyticsService.logEvent('service_connect_start', { service_name: this.serviceName });

      const tokenAndURI = await this.userService.getCurrentUserServiceTokenAndRedirectURI(
        this.serviceName,
        this.importRecentHistory,
        this.importHistoryRange,
        isCurrentView,
      );

      if (!isCurrentView()) return;

      if (this.guidedSetup) {
        await this.setup.update(this.user.uid, {
          stage: 'authorizing', history: this.importRecentHistory, range: this.importHistoryRange,
        });

        if (!isCurrentView()) return;
      }

      const redirectUri = this.buildRedirectURIFromServiceToken(tokenAndURI);
      this.oauthRedirectState = 'pending';
      this.windowService.windowRef.location.href = redirectUri;
    } catch (e: any) {
      if (!isCurrentView()) return;

      if (this.guidedSetup) {
        this.setup.update(this.user.uid, { stage: 'connections' });
        this.analyticsService.logAnalyzeSetup(this.user.uid, 'onboarding_connect_failed');
      }

      this.oauthRedirectState = null;
      this.isConnecting = false;
      this.logger.error(e);
      const status = e?.status;
      const reason = e?.details?.reason;
      let message: string;

      if (reason === 'service_disconnect_in_progress') {
        message = `${this.getPartnerDisplayName()} is still finishing a disconnect. Please try connecting again shortly.`;
      } else if (status === 502) {
        const partnerName = this.getPartnerDisplayName();
        message = `${partnerName} is temporarily unavailable. Please try again later.`;
      } else {
        message = `Could not connect to ${this.getPartnerDisplayName()} due to ${e.message || 'Unknown error'}`;
      }

      this.snackBar.open(message, undefined, {
        duration: 5000,
      });
      this.hapticsService.error();
    }
  }

  async deauthorizeService(_event): Promise<boolean> {
    if (this.connectionViewDestroyed || this.isConnecting || this.isDisconnecting || this.isLoading) return false;

    if (!this.hasProAccess && !this.canDisconnectWithoutProAccess) {
      this.triggerUpsell();

      return false;
    }

    this.hapticsService.selection();
    const isCurrentView = this.captureConnectionView();
    // Lock before opening the dialog so duplicate clicks and reconnect cannot overlap confirmation.
    this.isDisconnecting = true;

    try {
      const shouldContinue = await this.confirmDisconnectWithRouteImpact();

      if (!isCurrentView() || !shouldContinue) return false;
      await this.userService.deauthorizeService(this.serviceName, isCurrentView);

      if (!isCurrentView()) return false;
      this.forceConnected = false;
      this.emitConnectionState();
      this.snackBar.open(`Disconnected successfully`, undefined, {
        duration: 2000,
      });
      this.hapticsService.success();
      this.analyticsService.logEvent('disconnected_from_service', { serviceName: this.serviceName });

      return true;
    } catch (e: any) {
      if (!isCurrentView()) return false;
      this.logger.error(e);
      const status = e?.status;
      let message: string;

      if (status === 502) {
        const partnerName = this.getPartnerDisplayName();
        message = `${partnerName} is temporarily unavailable. Please try again later.`;
      } else {
        message = `Could not disconnect due to ${e.message || 'Unknown error'}`;
      }

      this.snackBar.open(message, undefined, {
        duration: 2000,
      });
      this.hapticsService.error();

      return false;
    } finally {
      if (isCurrentView()) this.isDisconnecting = false;
    }
  }

  /** Discard late UI effects, not server work already authorized for the originating account. */
  private captureConnectionView(): () => boolean {
    const revision = this.connectionViewRevision;
    const userId = this.user?.uid;

    return () => !this.connectionViewDestroyed
      && revision === this.connectionViewRevision
      && userId === this.user?.uid;
  }

  get hasActiveSyncRoutesUsingService(): boolean {
    return this.activeSyncRoutesUsingService.length > 0;
  }

  get activeSyncRouteUsageLabel(): string {
    const activeRouteCount = this.activeSyncRoutesUsingService.length;

    return activeRouteCount === 1
      ? 'Used by automatic sync'
      : `Used by ${activeRouteCount} automatic sync connections`;
  }

  triggerUpsell(source = 'locked_tool', feature = this.activeProviderTool) {
    this.analyticsService.logEvent('upsell_triggered', {
      service_name: this.serviceName,
      source,
      feature,
    });
    void this.router.navigate(['/subscriptions']);
  }

  protected getPartnerDisplayName(): string {
    return this.getServiceDisplayName(this.serviceName);
  }

  protected getOAuthCallbackParameters(params: ParamMap): { state: string; code: string } {
    const partnerName = this.getPartnerDisplayName();

    if (params.get('error')) {
      throw new Error(`${partnerName} authorization was not completed.`);
    }

    const state = params.get('state');
    const code = params.get('code');

    if (!state || !code) {
      throw new Error(`${partnerName} authorization callback is missing state or code.`);
    }

    return { state, code };
  }

  private getServiceDisplayName(serviceName: ServiceNames): string {
    return getProviderDisplayName(serviceName, 'destination');
  }

  private get activeSyncRoutesUsingService(): ServiceSyncRouteImpact[] {
    return [
      ...this.activeActivitySyncRoutesUsingService,
      ...this.activeRouteDeliverySyncRoutesUsingService,
    ];
  }

  private get activeActivitySyncRoutesUsingService(): ActivitySyncRoute[] {
    const routeSettings = this.user?.settings?.serviceSyncSettings?.activitySyncRoutes;

    if (!routeSettings) {
      return [];
    }

    return Object.values(ACTIVITY_SYNC_ROUTES).filter((route) => {
      const routeUsesCurrentService = (
        route.sourceServiceName === this.serviceName ||
        route.destinationServiceName === this.serviceName
      );

      return routeUsesCurrentService && routeSettings[route.id]?.enabled === true;
    });
  }

  private get activeRouteDeliverySyncRoutesUsingService(): RouteDeliverySyncRoute[] {
    const routeSettings = this.user?.settings?.serviceSyncSettings?.routeDeliverySyncRoutes;

    if (!routeSettings) {
      return [];
    }

    return Object.values(ROUTE_DELIVERY_SYNC_ROUTES).filter((route) => {
      const routeUsesCurrentService = (
        route.sourceServiceName === this.serviceName ||
        route.destinationServiceName === this.serviceName
      );

      return routeUsesCurrentService && routeSettings[route.id]?.enabled === true;
    });
  }

  private formatRouteLabel(route: ServiceSyncRouteImpact): string {
    return `${this.getServiceDisplayName(route.sourceServiceName)} to ${this.getServiceDisplayName(route.destinationServiceName)}`;
  }

  private buildDisconnectImpactMessageHtml(routes: ServiceSyncRouteImpact[]): string {
    const isSingleRoute = routes.length === 1;

    const heading = isSingleRoute
      ? 'Disconnecting now will turn off this automatic sync:'
      : `Disconnecting now will turn off ${routes.length} automatic sync connections:`;

    const routeListHtml = routes.map((route) => `<li><strong>${this.formatRouteLabel(route)}</strong></li>`).join('');

    return `${heading}<ul>${routeListHtml}</ul>Automatic sync will stop until you reconnect and re-enable the route${isSingleRoute ? '' : 's'}.`;
  }

  private async confirmDisconnectWithRouteImpact(): Promise<boolean> {
    const impactedRoutes = this.activeSyncRoutesUsingService;

    if (impactedRoutes.length === 0 || !this.dialog) {
      return true;
    }

    const dialogRef = this.dialog.open(ConfirmationDialogComponent, {
      data: {
        title: `Disconnect ${this.getPartnerDisplayName()}?`,
        htmlMessage: this.buildDisconnectImpactMessageHtml(impactedRoutes),
        confirmLabel: 'Disconnect and disable sync',
        cancelLabel: 'Keep connected',
        confirmColor: 'warn',
      } as ConfirmationDialogData,
    });

    this.disconnectConfirmation = dialogRef;

    try {
      return await firstValueFrom(dialogRef.afterClosed()) === true;
    } finally {
      if (this.disconnectConfirmation === dialogRef) this.disconnectConfirmation = undefined;
    }
  }

  ngOnDestroy(): void {
    this.connectionViewDestroyed = true;
    this.connectionViewRevision++;
    this.disconnectConfirmation?.close(false);
    this.disconnectConfirmation = undefined;
    this.reconnectRouteSubscription?.unsubscribe();

    if (this.serviceDataSubscription) {
      this.serviceDataSubscription.unsubscribe();
    }
  }

  abstract isConnectedToService(): boolean;

  abstract buildRedirectURIFromServiceToken(redirectUri: { redirect_uri: string } | { redirect_uri: string, state: string, oauthToken: string }): string

  abstract requestAndSetToken(params: ParamMap): Promise<ServiceOAuthCompletionResult>

  onHistoryImportInitiated(stats?: any) {
    this.serviceMeta = {
      ...this.serviceMeta,
      didLastHistoryImport: new Date().getTime(),
      processedActivitiesFromLastHistoryImportCount: stats?.stats?.successCount || 0
    };
    this.changeDetectorRef.detectChanges();
  }

  // Reuse the connection owner's metadata. Guided setup and tool dialogs
  // keep their original connection event contract.
  protected get directoryCheckState(): 'checking' | 'unavailable' | 'reconnect' | null {
    return null;
  }

  protected emitDirectoryStatus(): void {
    if (!this.directoryStatusChange.observed) return;
    const checkState = this.connectionReadError ? 'unavailable' : this.directoryCheckState;

    if (checkState) {
      this.directoryStatusChange.emit({state: checkState});
    } else if (isDisconnectPendingServiceConnection(this.serviceMeta)) {
      this.directoryStatusChange.emit({state: this.serviceMeta?.disconnectManualReviewRequired ? 'review' : 'pending'});
    } else if (isReconnectRequiredServiceConnection(this.serviceMeta)) {
      this.directoryStatusChange.emit({state: 'reconnect'});
    } else if (this.isConnectedToService()) {
      const accounts = this.serviceTokens ?? [];
      this.directoryStatusChange.emit({
        state: 'connected',
        account: accounts.length > 1 ? `${accounts.length} accounts` : accounts[0]?.providerUserId,
      });
    } else {
      this.directoryStatusChange.emit({state: this.serviceTokens ? 'disconnected' : 'checking'});
    }
  }

  private emitConnectionState(): void {
    this.emitDirectoryStatus();
    // A retained account may still need the provider's Reconnect action.
    const needsReconnect = this.guided && isReconnectRequiredServiceConnection(this.serviceMeta);
    this.connectionStateChanged.emit(!needsReconnect && this.isConnectedToService());
  }
}
