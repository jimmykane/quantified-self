import type { GarminPermissionReview, ServicesGarminComponent } from './garmin/services.garmin.component';
import type { ServicesCorosComponent } from './coros/services.coros.component';
import { AnalyzeSetupService } from '../../services/analyze-setup.service';
import { afterNextRender, type AfterRenderRef, Component, computed, ElementRef, inject, Injector, OnDestroy, OnInit, TemplateRef, ViewChild, signal, viewChild } from '@angular/core';
import { UntypedFormGroup } from '@angular/forms';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Location } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { AppFileService } from '../../services/app.file.service';
import { Subscription, combineLatest, from, of, catchError, filter, take } from 'rxjs';
import { AppEventService } from '../../services/app.event.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { ActivatedRoute, NavigationCancel, NavigationEnd, NavigationError, NavigationSkipped, ParamMap, Params, Router } from '@angular/router';
import { AppWindowService } from '../../services/app.window.service';
import { Auth2ServiceTokenInterface } from '@sports-alliance/sports-lib';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { isAndroidBeta } from '../../../environments/android-beta-profile';
import { ACTIVITY_SYNC_ROUTES } from '@shared/activity-sync-routes';
import { isActivitySyncRouteUIDAllowlisted } from '@shared/activity-sync-rollout';
import { ROUTE_DELIVERY_SYNC_ROUTES } from '@shared/route-delivery-sync-routes';
import { isRouteDeliverySyncRouteUIDAllowlisted } from '@shared/route-delivery-sync-rollout';
import { getProviderDisplayName } from '@shared/provider-presentation';
import { AppUserInterface } from '../../models/app-user.interface';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { AppPaymentService } from '../../services/app.payment.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { HistoryImportProgressService } from '../../services/history-import-progress.service';
import { ProMembershipOffer, resolveProMembershipOffer } from '../../helpers/membership-selection.helper';
import {
  PROVIDER_SECTION_BY_SERVICE,
  buildProviderDataFlowSummary,
  createEmptyProviderDataFlowSummary,
  firstTransferOptions,
  type ProviderDataFlowActivityDestination,
  type ProviderDataFlowMatrixRoute,
  type ProviderDataFlowToolId,
  type ProviderServiceSectionId,
} from '../shared/provider-data-flow-matrix/provider-data-flow-matrix.helper';
import { ConnectionsDirectoryState } from './connections-directory/connections-directory-state';
import type { DirectoryStatus, ServiceSectionId, ServiceSectionOption } from './connections-directory/connections-directory.component';

type ServiceToolId = 'account' | 'history' | 'uploads' | 'historical-send' | 'send-activities' | ProviderDataFlowToolId;

type ServiceDataFlowActivityDestination = ProviderDataFlowActivityDestination;

interface ServiceToolLaunch {
  tool: ServiceToolId;
  title: string;
  activitySyncDestination?: ServiceDataFlowActivityDestination;
}

interface ServiceOverviewCard extends ServiceToolLaunch {
  title: string;
  description: string;
  icon: string;
  actionLabel: string;
}

interface ServiceAutomaticSyncRoute {
  id: string;
  label: string;
}

interface ServiceAutomaticSyncSummary {
  activities: readonly ServiceAutomaticSyncRoute[];
  routes: readonly ServiceAutomaticSyncRoute[];
}

function createEmptyAutomaticSyncSummaryBySection(): Record<ProviderServiceSectionId, ServiceAutomaticSyncSummary> {
  return {
    garmin: { activities: [], routes: [] },
    suunto: { activities: [], routes: [] },
    coros: { activities: [], routes: [] },
    wahoo: { activities: [], routes: [] },
    googleHealth: { activities: [], routes: [] },
  };
}

function buildAutomaticSyncRouteLabel(
  sourceServiceName: ServiceNames,
  destinationServiceName: ServiceNames,
): string {
  return `${getProviderDisplayName(sourceServiceName, 'source')} → ${getProviderDisplayName(destinationServiceName, 'destination')}`;
}

function buildAutomaticSyncSummaryBySection(
  user: AppUserInterface | null | undefined,
): Record<ProviderServiceSectionId, ServiceAutomaticSyncSummary> {
  const summaries = createEmptyAutomaticSyncSummaryBySection();
  const serviceSyncSettings = user?.settings?.serviceSyncSettings;
  const activitySettings = serviceSyncSettings?.activitySyncRoutes || {};
  const routeSettings = serviceSyncSettings?.routeDeliverySyncRoutes || {};

  for (const route of Object.values(ACTIVITY_SYNC_ROUTES)) {
    if (activitySettings[route.id]?.enabled !== true
      || !isActivitySyncRouteUIDAllowlisted(route.id, `${user?.uid || ''}`)) {
      continue;
    }

    const summaryRoute: ServiceAutomaticSyncRoute = {
      id: route.id,
      label: buildAutomaticSyncRouteLabel(route.sourceServiceName, route.destinationServiceName),
    };

    summaries[PROVIDER_SECTION_BY_SERVICE[route.sourceServiceName]].activities = [
      ...summaries[PROVIDER_SECTION_BY_SERVICE[route.sourceServiceName]].activities,
      summaryRoute,
    ];
    summaries[PROVIDER_SECTION_BY_SERVICE[route.destinationServiceName]].activities = [
      ...summaries[PROVIDER_SECTION_BY_SERVICE[route.destinationServiceName]].activities,
      summaryRoute,
    ];
  }

  for (const route of Object.values(ROUTE_DELIVERY_SYNC_ROUTES)) {
    if (routeSettings[route.id]?.enabled !== true
      || !isRouteDeliverySyncRouteUIDAllowlisted(route.id, `${user?.uid || ''}`)) {
      continue;
    }

    const summaryRoute: ServiceAutomaticSyncRoute = {
      id: route.id,
      label: buildAutomaticSyncRouteLabel(route.sourceServiceName, route.destinationServiceName),
    };

    summaries[PROVIDER_SECTION_BY_SERVICE[route.sourceServiceName]].routes = [
      ...summaries[PROVIDER_SECTION_BY_SERVICE[route.sourceServiceName]].routes,
      summaryRoute,
    ];
    summaries[PROVIDER_SECTION_BY_SERVICE[route.destinationServiceName]].routes = [
      ...summaries[PROVIDER_SECTION_BY_SERVICE[route.destinationServiceName]].routes,
      summaryRoute,
    ];
  }

  return summaries;
}

@Component({
  selector: 'app-services',
  providers: [ConnectionsDirectoryState],
  templateUrl: './services.component.html',
  styleUrls: ['./services.component.scss'],
  standalone: false
})
export class ServicesComponent implements OnInit, OnDestroy {
  @ViewChild('serviceToolsDialog') private serviceToolsDialog?: TemplateRef<unknown>;

  public suuntoAppLinkFormGroup!: UntypedFormGroup;
  public isLoading = false;
  public user!: AppUserInterface;

  public suuntoAppTokens: Auth2ServiceTokenInterface[] = [];
  public activeSection: ServiceSectionId = 'garmin';
  public readonly serviceLabelBySection: Record<ServiceSectionId, string> = {
    garmin: getProviderDisplayName(ServiceNames.GarminAPI, 'source'),
    suunto: getProviderDisplayName(ServiceNames.SuuntoApp, 'source'),
    coros: getProviderDisplayName(ServiceNames.COROSAPI, 'source'),
    wahoo: getProviderDisplayName(ServiceNames.WahooAPI, 'source'),
    googleHealth: getProviderDisplayName(ServiceNames.GoogleHealthAPI, 'source'),
    mcp: 'MCP',
  };
  public readonly serviceNameByProviderSection: Record<ProviderServiceSectionId, ServiceNames> = {
    garmin: ServiceNames.GarminAPI,
    suunto: ServiceNames.SuuntoApp,
    coros: ServiceNames.COROSAPI,
    wahoo: ServiceNames.WahooAPI,
    googleHealth: ServiceNames.GoogleHealthAPI,
  };
  public readonly googleHealthEnabled = !isAndroidBeta;
  public readonly serviceSectionOptions: readonly ServiceSectionOption[] = [
    {
      id: 'garmin',
      href: '/services?serviceName=' + encodeURIComponent(ServiceNames.GarminAPI),
      label: this.serviceLabelBySection.garmin,
      providerId: 'garmin',
      serviceName: ServiceNames.GarminAPI,
      requiresPro: true,
    },
    {
      id: 'suunto',
      href: '/services?serviceName=' + encodeURIComponent(ServiceNames.SuuntoApp),
      label: this.serviceLabelBySection.suunto,
      providerId: 'suunto',
      serviceName: ServiceNames.SuuntoApp,
      requiresPro: true,
    },
    {
      id: 'coros',
      href: '/services?serviceName=' + encodeURIComponent(ServiceNames.COROSAPI),
      label: this.serviceLabelBySection.coros,
      providerId: 'coros',
      serviceName: ServiceNames.COROSAPI,
      requiresPro: true,
    },
    {
      id: 'wahoo',
      href: '/services?serviceName=' + encodeURIComponent(ServiceNames.WahooAPI),
      label: this.serviceLabelBySection.wahoo,
      providerId: 'wahoo',
      serviceName: ServiceNames.WahooAPI,
      requiresPro: true,
    },
    ...(this.googleHealthEnabled ? [{
      id: 'googleHealth',
      href: '/services?serviceName=' + encodeURIComponent(ServiceNames.GoogleHealthAPI),
      label: this.serviceLabelBySection.googleHealth,
      providerId: 'googleHealth',
      serviceName: ServiceNames.GoogleHealthAPI,
      requiresPro: true,
    } satisfies ServiceSectionOption] : []),
    {
      id: 'mcp',
      href: '/services?serviceName=mcp',
      label: this.serviceLabelBySection.mcp,
      providerId: null,
      serviceName: null,
      requiresPro: false,
    },
  ];
  public readonly serviceOverviewCardsBySection: Record<ProviderServiceSectionId, readonly ServiceOverviewCard[]> = {
    garmin: [
      {
        title: 'Import history',
        description: 'Import past activities, sleep and available Health data.',
        icon: 'history',
        actionLabel: 'Choose dates & data',
        tool: 'history',
      },
      {
        title: 'Send route files to Garmin',
        description: 'Send a GPX or FIT route file directly to Garmin Connect as a course without adding it to your Quantified Self route library.',
        icon: 'route',
        actionLabel: 'Send route file',
        tool: 'uploads',
      },
      {
        title: 'Send activities to connected services',
        description: 'Automatically send new Garmin activities to Suunto, Wahoo, or COROS.',
        icon: 'published_with_changes',
        actionLabel: 'Set up automatic sending',
        tool: 'auto-sync',
      },
    ],
    suunto: [
      {
        title: 'Import history',
        description: 'Import past activities, sleep and available 24/7 Health data.',
        icon: 'history',
        actionLabel: 'Choose dates & data',
        tool: 'history',
      },
      {
        title: 'Route sync',
        description: 'Import existing Suunto routes and send saved routes to Garmin, Wahoo, or COROS.',
        icon: 'route',
        actionLabel: 'Set up route sync',
        tool: 'routes',
      },
      {
        title: 'Send activities',
        description: 'Review local FIT files or saved activities and send them to Suunto in the background.',
        icon: 'cloud_upload',
        actionLabel: 'Send activities',
        tool: 'send-activities',
      },
      {
        title: 'Send past activities to Suunto',
        description: 'Choose saved provider imports and manual FIT uploads, preview them, and send a date range to Suunto.',
        icon: 'history',
        actionLabel: 'Send past activities',
        tool: 'historical-send',
      },
      {
        title: 'Send activities to connected services',
        description: 'Automatically send new Suunto activities to Wahoo or COROS.',
        icon: 'published_with_changes',
        actionLabel: 'Set up automatic sending',
        tool: 'activity-sync',
      },
      { title: 'Send route files', description: 'Send GPX or FIT route files to Suunto.', icon: 'route', actionLabel: 'Send route files', tool: 'uploads' },
    ],
    coros: [
      {
        title: 'Import history',
        description: 'Import past activities, sleep and available daily Health data.',
        icon: 'history',
        actionLabel: 'Choose dates & data',
        tool: 'history',
      },
      {
        title: 'Send activities',
        description: 'Send a FIT activity directly to COROS without adding it to your Quantified Self archive.',
        icon: 'send',
        actionLabel: 'Send activities',
        tool: 'send-activities',
      },
      {
        title: 'Send past activities to COROS',
        description: 'Choose saved provider imports and manual FIT uploads, preview them, and send a date range to COROS.',
        icon: 'history',
        actionLabel: 'Send past activities',
        tool: 'historical-send',
      },
      {
        title: 'Send activities to connected services',
        description: 'Automatically send new COROS activities to Suunto or Wahoo.',
        icon: 'published_with_changes',
        actionLabel: 'Set up automatic sending',
        tool: 'auto-sync',
      },
      { title: 'Send route files', description: 'Send GPX or FIT route files to COROS.', icon: 'route', actionLabel: 'Send route files', tool: 'uploads' },
    ],
    googleHealth: [
      {
        title: 'Import history',
        description: 'Import past Google Health workouts from the last 30 days.',
        icon: 'history',
        actionLabel: 'Choose dates & data',
        tool: 'history',
      },
    ],
    wahoo: [
      {
        title: 'Import history',
        description: 'Import past Wahoo-recorded activities.',
        icon: 'history',
        actionLabel: 'Choose dates & data',
        tool: 'history',
      },
      {
        title: 'Send activities',
        description: 'Review local FIT files or saved activities and send them to Wahoo in the background.',
        icon: 'send',
        actionLabel: 'Send activities',
        tool: 'send-activities',
      },
      {
        title: 'Send past activities to Wahoo',
        description: 'Choose saved provider imports and manual FIT uploads, preview them, and send a date range to Wahoo.',
        icon: 'history',
        actionLabel: 'Send past activities',
        tool: 'historical-send',
      },
      {
        title: 'Send activities to connected services',
        description: 'Automatically send new Wahoo activities to Suunto or COROS.',
        icon: 'published_with_changes',
        actionLabel: 'Set up automatic sending',
        tool: 'auto-sync',
      },
      { title: 'Send route files', description: 'Send GPX or FIT route files to Wahoo.', icon: 'route', actionLabel: 'Send route files', tool: 'uploads' },
    ],
  };
  public serviceNames = ServiceNames;
  public hasProAccess = false;
  public isAdmin = false;
  public managedService: ProviderServiceSectionId | null = null;
  public managedTool: ServiceToolId = 'history';
  public managedToolTitle: string | null = null;
  public managedActivitySyncDestination: ServiceDataFlowActivityDestination | null = null;
  public readonly serviceConnectionState: Record<ProviderServiceSectionId, boolean> = {
    garmin: false,
    suunto: false,
    coros: false,
    wahoo: false,
    googleHealth: false,
  };
  public automaticSyncSummaryBySection = createEmptyAutomaticSyncSummaryBySection();
  public dataFlowSummary = createEmptyProviderDataFlowSummary();
  public firstTransferOptions: ReturnType<typeof firstTransferOptions> = [];
  public isDataFlowExpanded = false;
  public isSyncSetup = false;
  public panelOpen = false;
  public showAccountRecovery = false;
  private panelOpener: HTMLElement | null = null;
  readonly directoryStatuses = inject(ConnectionsDirectoryState).statuses;
  public flowCaption = 'Manage activity and route delivery';
  private garminRouteDeliveryReady: boolean | undefined;

  private readonly setup = inject(AnalyzeSetupService);
  private readonly location = inject(Location);
  private setupParams: ParamMap;
  readonly providerSections = PROVIDER_SECTION_BY_SERVICE;
  readonly guidedGarmin = viewChild<ServicesGarminComponent>('guidedGarmin');
  readonly guidedCoros = viewChild<ServicesCorosComponent>('guidedCoros');

  get guided() {
    const current = this.setup.forOwner(this.user?.uid);

    if (!this.setupParams || !current || !this.hasProAccess || (current.stage !== 'connections' && current.stage !== 'authorizing')) return null;
    const params = this.setupParams;

    if (params.get('tool') || params.get('reconnect') || params.get('serviceName') !== (current.provider ?? null)) return null;
    const callback = ['code', 'state', 'error', 'connect'].some(key => params.get(key) != null);

    if (callback) return current.stage === 'authorizing' && current.provider ? current : null;

    return params.get('setup') === 'analyze' ? current : null;
  }

  async chooseProvider(provider?: ServiceNames): Promise<void> {
    const current = this.guided;

    if (!current) return;

    if (await this.router.navigate(['/services'], {
      queryParams: provider ? { setup: 'analyze', serviceName: provider } : { setup: 'analyze' }, replaceUrl: true,
    })) {
      this.setup.select(current.uid, provider);
      this.setup.update(current.uid, { stage: 'connections' });
    }
  }


  private userSubscription!: Subscription;
  private routeSubscription!: Subscription;
  private directPanelClose: Subscription | null = null;
  private serviceToolsDialogRef: MatDialogRef<unknown> | null = null;
  private readonly injector = inject(Injector);
  private requestedHistoryProvider: ProviderServiceSectionId | null = null;
  private historyDetailsRender: AfterRenderRef | null = null;
  private readonly dialog = inject(MatDialog);
  private readonly analyticsService = inject(AppAnalyticsService);
  private readonly paymentService = inject(AppPaymentService);
  readonly hapticsService = inject(AppHapticsService);
  readonly historyImportProgress = inject(HistoryImportProgressService);
  readonly latestHistory = computed(() => {
    const labels: Partial<Record<ProviderServiceSectionId, string>> = {};

    for (const item of this.historyImportProgress.latestImports()) {
      labels[PROVIDER_SECTION_BY_SERVICE[item.serviceName]] = item.label;
    }

    return labels;
  });
  readonly proOffer = signal<ProMembershipOffer | null>(null);
  private offerReadKey: string | null = null;
  private offerReadSubscription: Subscription | null = null;

  constructor(private http: HttpClient, private fileService: AppFileService,
    private eventService: AppEventService,
    public authService: AppAuthService,
    private router: Router,
    private route: ActivatedRoute,
    private windowService: AppWindowService,
    private snackBar: MatSnackBar) {
  }

  ngOnInit() {
    this.isLoading = true;

    // Use resolver data if available
    const resolvedData = this.route.snapshot.data['userData'];

    if (resolvedData) {
      this.isAdmin = resolvedData.user?.admin === true;
      this.processUser(resolvedData.user, resolvedData.isPro);
      this.isLoading = false;
    }

    this.userSubscription = this.authService.user$.subscribe(user => {
      // user$ already contains verified claims. A separate async access check can
      // finish for an older account or after teardown and restart billing reads.
      this.isAdmin = user?.admin === true;

      if (!this.user || user?.uid !== this.user.uid) {
        this.processUser(user, AppUserUtilities.hasProAccess(user, this.isAdmin));
      } else if (user) {
        this.user = user;
        this.hasProAccess = AppUserUtilities.hasProAccess(user, this.isAdmin);

        if (!this.hasProAccess && this.panelPage && this.panelPage.tool !== 'account') {
          this.changePanelPage(null);

          if (this.panelState().settings) {
            this.location.back();
          } else {
            void this.router.navigate([], { relativeTo: this.route, replaceUrl: true,
              queryParams: { panel: null, destination: null }, queryParamsHandling: 'merge' });
          }
        }

        this.automaticSyncSummaryBySection = buildAutomaticSyncSummaryBySection(user);
        this.refreshDataFlowSummary();
        this.refreshProOffer();
        this.scheduleHistoryDetails();
      }
    });

    this.routeSubscription = this.route.queryParamMap.subscribe(params => {
      this.setupParams = params;
      // Callback/connection intent wins over a display-only history link, even
      // for incomplete or denied callbacks. Do not consume or rewrite that URL.
      const authNavigation = ['connect', 'code', 'state', 'error', 'reconnect'].some(key => params.get(key) != null);
      const syncSetup = !authNavigation && params.get('setup') === 'sync' && params.get('serviceName') !== 'mcp';

      if (this.isSyncSetup !== syncSetup) {
        this.isDataFlowExpanded = syncSetup;
        this.isSyncSetup = syncSetup;
        this.refreshDataFlowSummary();
      }

      const previousSection = this.activeSection;
      const requested = params.get('serviceName');
      this.activeSection = this.getSectionFromServiceName(requested);

      // A bare visit keeps the internal default without opening its panel.
      const provider = this.activeSection !== 'mcp' && this.serviceNameByProviderSection[this.activeSection] === requested
        ? this.activeSection : null;

      const wasPanelOpen = this.panelOpen;
      this.panelOpen = !syncSetup && (requested === 'mcp' || !!provider);
      // A permissions failure can require reconnecting an otherwise healthy account.
      this.showAccountRecovery = !!provider && authNavigation;

      // Only a review opened from this owner's history panel has a return step.
      const historyReview = provider && params.get('reconnect') === '1' && this.panelState().review === 'history'
        && params.keys.every(key => key === 'serviceName' || key === 'reconnect');

      const page = !authNavigation && !params.has('setup') && !params.has('tool') && provider
        ? this.resolvePanelPage(provider, params) : null;

      this.changePanelPage(historyReview ? this.accountPage : page, previousSection, this.panelOpen && !wasPanelOpen);
      this.requestedHistoryProvider = !authNavigation && params.get('tool') === 'history' && provider
        ? provider : null;

      if (this.serviceToolsDialogRef && (this.managedService !== this.activeSection || authNavigation)) this.serviceToolsDialogRef.close();
      this.refreshProOffer();
      this.scheduleHistoryDetails();
    });
  }

  private scheduleHistoryDetails(): void {
    this.historyDetailsRender?.destroy();
    this.historyDetailsRender = null;
    const provider = this.requestedHistoryProvider, uid = this.user?.uid;

    if (!provider || !uid || !this.hasProAccess) return;
    this.historyDetailsRender = afterNextRender(() => {
      this.historyDetailsRender = null;

      if (this.requestedHistoryProvider !== provider || this.user?.uid !== uid || !this.hasProAccess
        || !this.serviceToolsDialog || this.serviceToolsDialogRef) return;
      this.requestedHistoryProvider = null;

      if (this.isSyncSetup) this.openServiceTools(provider, {tool: 'history', title: 'History import'});
      // Starting navigation during the render hook changes the shell's route
      // loader mid-check. Consume only this request after the check completes.
      const params = this.setupParams;

      queueMicrotask(() => {
        if (this.setupParams !== params || this.user?.uid !== uid || !this.hasProAccess) return;

        const queryParams = this.isSyncSetup ? { tool: null } : { tool: null, panel: 'history' };
        void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge', replaceUrl: true });
      });
    }, {injector: this.injector});
  }

  public openHistoryProgress(section: ProviderServiceSectionId): void {
    if (!this.user?.uid || !this.hasProAccess || this.serviceToolsDialogRef) return;

    if (this.guided || this.isSyncSetup) this.hapticsService.selection();
    this.openServiceTools(section, {tool: 'history', title: 'History import'});
  }

  async selectService(section: ServiceSectionId, fromDirectory = false) {
    if (section === this.activeSection && !fromDirectory) return;
    this.activeSection = section;
    this.hapticsService.selection();
    this.refreshProOffer();

    const serviceName = section === 'mcp'
      ? 'mcp'
      : this.serviceNameByProviderSection[section];

    this.analyticsService.logEvent('service_section_selected', {
      section,
      service_name: serviceName,
      access: this.hasProAccess ? 'pro' : 'non_pro',
    });
    await this.router.navigate([], {
      relativeTo: this.route,
      state: fromDirectory && this.user?.uid ? { connectionsDirectoryOwner: this.user.uid } : undefined,
      queryParams: { serviceName: serviceName, ...(this.isSyncSetup && section !== 'mcp' ? { setup: 'sync' } : {}) },
      queryParamsHandling: '',
    });
  }

  public onProviderTabClick(event: MouseEvent, section: ServiceSectionId, fromDirectory = false): void {
    // Preserve native open-in-new-tab/window behavior for these real provider links.
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();

    if (fromDirectory && event.currentTarget instanceof HTMLElement) this.panelOpener = event.currentTarget;
    void this.selectService(section, fromDirectory);
  }

  public restoreDirectoryFocus(): void {
    if (this.panelOpen) return;

    const opener = this.panelOpener;
    this.panelOpener = null;

    if (!opener?.isConnected) return;

    // Material can leave focus inside the closing panel until the browser blurs it.
    const { activeElement, body } = opener.ownerDocument;

    if (activeElement === body || activeElement?.closest('.connection-panel')) {
      opener.focus({ preventScroll: true });
    }
  }

  private readonly panelBody = viewChild<ElementRef<HTMLElement>>('panelBody');
  private readonly panelBack = viewChild('panelBack', { read: ElementRef<HTMLButtonElement> });
  private settingsScroll = 0;
  private settingsOpener: HTMLElement | null = null;
  public panelPage: ServiceToolLaunch | null = null;
  public reviewedTool: { section: ServiceSectionId; page: ServiceToolLaunch } | null = null;
  public readonly panelLabels: Record<ServiceToolId, { title: string; hint: string }> = {
    account: { title: 'Account & permissions', hint: '' },
    history: { title: 'Import history', hint: 'Choose dates and data' },
    uploads: { title: 'Send route files', hint: 'Choose a GPX or FIT route' },
    'auto-sync': { title: 'Automatic sending', hint: 'Send new activities automatically' },
    'activity-sync': { title: 'Automatic sending', hint: 'Send new activities automatically' },
    routes: { title: 'Route sync', hint: 'Import and send saved routes' },
    'send-activities': { title: 'Send activities', hint: 'Choose local FIT files' },
    'historical-send': { title: 'Send past activities', hint: 'Choose saved activities by date' },
  };
  public readonly accountPage: ServiceToolLaunch = { tool: 'account', title: this.panelLabels.account.title };

  private panelState() {
    // SAFETY: Only use our own navigation markers after checking the signed-in owner.
    const state = this.location.getState() as {
      connectionsDirectoryOwner?: unknown;
      settingsOwner?: unknown;
      reviewOwner?: unknown;
      reviewTool?: unknown;
      reviewSleep?: unknown;
    } | null;

    const owner = this.user?.uid;

    return {
      directory: !!owner && state?.connectionsDirectoryOwner === owner,
      settings: !!owner && state?.settingsOwner === owner,
      reviewSleep: state?.reviewSleep === true,
      review: !!owner && state?.reviewOwner === owner
        && (state.reviewTool === 'routes' || state.reviewTool === 'uploads' || state.reviewTool === 'history'
          || state.reviewTool === 'auto-sync' || state.reviewTool === 'activity-sync')
        ? state.reviewTool : null,
    };
  }

  get reviewingFailedImport(): boolean {
    return this.showAccountRecovery && this.panelPage?.tool === 'account' && this.panelState().review === 'history';
  }

  get garminPermissionReview(): GarminPermissionReview | null {
    if (this.activeSection !== 'garmin' || this.panelPage?.tool !== 'account' || this.showAccountRecovery) return null;
    const { review, reviewSleep } = this.panelState();

    if (review === 'history') return reviewSleep ? 'sleep' : 'activities';

    return review === 'routes' || review === 'uploads' ? 'routes' : null;
  }

  get panelBackLabel(): string {
    if (!this.panelPage) return 'Connections';
    const state = this.panelState();

    if (state.review) return this.panelLabels[state.review].title;

    return state.settings || !state.directory ? this.serviceLabelBySection[this.activeSection] + ' settings' : 'Connections';
  }

  private resolvePanelPage(section: ProviderServiceSectionId, params: ParamMap): ServiceToolLaunch | null {
    const tool = params.get('panel');

    if (!tool) return null;

    if (tool === 'account') return this.accountPage;

    if (tool === 'send-activities' || tool === 'historical-send') return null;
    const card = this.serviceOverviewCardsBySection[section].find(item => item.tool === tool);

    if (!card || !this.hasProAccess) return null;
    const destination = params.get('destination');

    if ((tool === 'auto-sync' || tool === 'activity-sync') && destination !== section
      && (destination === 'suunto' || destination === 'coros' || destination === 'wahoo')) {
      return { ...card, activitySyncDestination: destination };
    }

    return card;
  }

  private changePanelPage(page: ServiceToolLaunch | null, previousSection = this.activeSection, openingPanel = false): void {
    const previous = this.panelPage;

    // Browser Back updates history.state before the route. Keep the original tool
    // mounted during review, including when the destination is a different provider.
    this.reviewedTool = page?.tool === 'account' && previous && this.panelState().review === previous.tool
      ? { section: previousSection, page: previous } : null;
    this.panelPage = page;

    if (!page && !previous && !openingPanel) return;

    if (openingPanel) {
      this.settingsScroll = 0;
      this.settingsOpener = null;
    }

    const body = this.panelBody()?.nativeElement;

    if (page && !previous && body && !openingPanel) {
      this.settingsScroll = body.scrollTop;
      const active = body.ownerDocument.activeElement;
      this.settingsOpener = active instanceof HTMLElement && body.contains(active) ? active : null;
    }

    afterNextRender(() => {
      const current = this.panelBody()?.nativeElement;

      if (!current || !this.panelOpen || page !== this.panelPage) return;
      current.scrollTop = page || openingPanel ? 0 : this.settingsScroll;

      if (!page && !previous) return;
      const opener = this.settingsOpener;
      const target = !page && opener?.isConnected && opener.getClientRects().length ? opener : this.panelBack()?.nativeElement;
      target?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  public backFromPanel(): void {
    const state = this.panelState();

    if (!this.panelPage || (state.directory && !state.settings && !state.review)) {
      this.closePanel();

      return;
    }

    this.hapticsService.selection();

    if (state.settings || state.review) {
      this.location.back();
    } else {
      void this.router.navigate([], { relativeTo: this.route, replaceUrl: true,
        queryParams: { panel: null, destination: null }, queryParamsHandling: 'merge' });
    }
  }

  public closePanel(): void {
    if (!this.panelOpen || this.directPanelClose) return;
    this.hapticsService.selection();
    const state = this.panelState();
    const depth = Number(state.directory) + Number(state.settings) + Number(!!state.review);

    // Direct links have no directory entry to return to. Pop any nested pages
    // created by this owner before replacing the original direct link.
    if (!state.directory) {
      if (depth) this.closeDirectPanel(depth);
      else void this.router.navigate(['/services'], { replaceUrl: true });

      return;
    }

    if (depth === 1) this.location.back();
    else this.location.historyGo(-depth);
  }

  private closeDirectPanel(depth: number): void {
    const owner = this.user?.uid;

    const closing = this.router.events.pipe(
      filter(event => event instanceof NavigationEnd || event instanceof NavigationSkipped
        || event instanceof NavigationCancel || event instanceof NavigationError),
      take(1),
    ).subscribe(event => {
      if (!(event instanceof NavigationEnd || event instanceof NavigationSkipped)
        || this.router.currentNavigation()?.trigger !== 'popstate') {
        this.directPanelClose = null;

        return;
      }

      // NavigationSkipped also covers returning to a direct link whose URL
      // equals the nested account page. Wait for the browser navigation to settle.
      const params = this.setupParams;

      queueMicrotask(() => {
        if (this.directPanelClose !== closing) return;
        this.directPanelClose = null;

        if (this.user?.uid !== owner || this.setupParams !== params || !this.panelOpen) return;
        const state = this.panelState();

        if (!state.directory && !state.settings && !state.review) {
          void this.router.navigate(['/services'], { replaceUrl: true });
        }
      });
    });

    this.directPanelClose = closing;
    this.location.historyGo(-depth);
  }

  public reviewAccount(service: ServiceNames, reconnect = false, history?: 'sleep' | 'activities'): void {
    const section = PROVIDER_SECTION_BY_SERVICE[service];

    if (!section || !this.panelPage || this.panelPage.tool === 'account' || !this.hasProAccess) return;
    this.navigatePanel(section, this.accountPage, reconnect, history);
  }

  private navigatePanel(section: ProviderServiceSectionId, page: ServiceToolLaunch, reconnect = false, history?: 'sleep' | 'activities'): void {
    const uid = this.user?.uid;
    const fromDirectory = !this.panelOpen;
    const state = this.panelState();
    const reviewing = !!this.panelPage && page.tool === 'account';
    const active = this.panelBody()?.nativeElement.ownerDocument.activeElement;

    if (fromDirectory && active instanceof HTMLElement) this.panelOpener = active;
    const serviceName = this.serviceNameByProviderSection[section];
    const queryParams: Params = reconnect ? { serviceName, reconnect: '1' } : { serviceName, panel: page.tool };

    if (page.activitySyncDestination) queryParams.destination = page.activitySyncDestination;

    // The shared history status already provides feedback for reviewing a reconnect.
    if (!reconnect) this.hapticsService.selection();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      state: {
        connectionsDirectoryOwner: fromDirectory || state.directory ? uid : undefined,
        settingsOwner: !fromDirectory && (!reviewing || state.settings) ? uid : undefined,
        reviewOwner: reviewing ? uid : undefined,
        reviewTool: reviewing ? this.panelPage.tool : undefined,
        reviewSleep: history === 'sleep' || undefined,
      },
    });
  }

  public openDirectoryPath(path: ProviderDataFlowMatrixRoute): void {
    if (this.serviceToolsDialogRef) return;

    this.openServiceTools(path.sourceSection, path);
  }

  public openDirectoryTool(section: ProviderServiceSectionId, type: 'history' | 'sync'): void {
    const card = this.serviceOverviewCardsBySection[section].find(item => type === 'history'
      ? item.tool === 'history' : item.tool === 'activity-sync' || item.tool === 'auto-sync');

    if (!card || this.serviceToolsDialogRef) return;

    this.openServiceTools(section, card);
  }

  public openServiceTools(section: ProviderServiceSectionId, toolLaunch: ServiceToolLaunch): void {
    if (section !== 'garmin' && (toolLaunch.tool === 'send-activities' || toolLaunch.tool === 'historical-send')) {
      void this.router.navigate(['/send-activities', section], { queryParams: { source: toolLaunch.tool === 'historical-send' ? 'saved' : 'files' } });

      return;
    }

    if (toolLaunch.tool !== 'account' && !this.hasProAccess) {
      this.openProPlans(section, 'capability_card', toolLaunch.tool);

      return;
    }

    if (!this.isSyncSetup && !this.guided) {
      this.navigatePanel(section, toolLaunch);

      return;
    }

    if (!this.serviceToolsDialog || this.serviceToolsDialogRef) {
      return;
    }

    this.managedService = section;
    this.managedTool = toolLaunch.tool;
    this.managedToolTitle = toolLaunch.title;
    this.managedActivitySyncDestination = toolLaunch.activitySyncDestination ?? null;

    const dialogRef = this.dialog.open(this.serviceToolsDialog, {
      ariaLabel: `${this.serviceLabelBySection[section]} ${toolLaunch.title} tools`,
      autoFocus: 'dialog',
      maxHeight: 'calc(100dvh - 32px)',
      maxWidth: 'calc(100vw - 32px)',
      restoreFocus: true,
      width: 'min(56rem, calc(100vw - 32px))',
    });

    this.serviceToolsDialogRef = dialogRef;
    dialogRef.afterClosed().subscribe(() => {
      if (this.serviceToolsDialogRef !== dialogRef) {
        return;
      }

      this.serviceToolsDialogRef = null;
      this.managedService = null;
      this.managedTool = 'history';
      this.managedToolTitle = null;
      this.managedActivitySyncDestination = null;
      this.scheduleHistoryDetails();
    });
  }

  public openProPlans(
    section: ProviderServiceSectionId,
    source: 'capability_card' | 'data_flow',
    feature: string,
  ): void {
    this.hapticsService.selection();
    this.analyticsService.logEvent('upsell_triggered', {
      service_name: this.serviceNameByProviderSection[section],
      source,
      feature,
    });
    void this.router.navigate(['/subscriptions']);
  }

  public openActiveProviderDataFlowPlans(): void {
    if (this.activeSection === 'mcp') {
      this.hapticsService.selection();
      this.analyticsService.logEvent('upsell_triggered', {source: 'data_flow', feature: 'provider_data_flow'});
      void this.router.navigate(['/subscriptions']);

      return;
    }

    this.openProPlans(this.activeSection, 'data_flow', 'provider_data_flow');
  }

  public onDataFlowToggle(expanded: boolean): void {
    if (expanded === this.isDataFlowExpanded) return;
    this.isDataFlowExpanded = expanded;
    this.hapticsService.selection();
  }

  private refreshProOffer(): void {
    const key = this.user && !this.hasProAccess ? `${this.user.uid}:${this.user.stripeRole ?? ''}` : null;

    if (!key || key !== this.offerReadKey) {
      this.offerReadSubscription?.unsubscribe();
      this.offerReadSubscription = null;
      this.offerReadKey = null;
      this.proOffer.set(key ? { priceId: null, trialDays: null } : null);
    }

    if (!key || this.activeSection === 'mcp' || key === this.offerReadKey) return;

    this.offerReadKey = key;
    this.proOffer.set({ priceId: null, trialDays: null });
    const role = this.user.stripeRole;
    this.offerReadSubscription = combineLatest([
      this.paymentService.getProducts(),
      from(this.paymentService.hasPaidSubscriptionHistory()).pipe(catchError(() => of(null))),
    ]).pipe(take(1)).subscribe({
      next: ([products, history]) => this.proOffer.set(resolveProMembershipOffer(products, role, history)),
      // Unknown billing data must never advertise a trial or block connection controls.
      error: () => this.proOffer.set({ priceId: null, trialDays: null }),
    });
  }

  public updateGarminDirectoryStatus(status: DirectoryStatus, account: ServicesGarminComponent): void {
    this.updateDirectoryStatus('garmin', {
      ...status,
      activityExportGranted: account.hasPermissionsLoaded ? account.hasGarminActivityExportPermission : undefined,
    });
  }

  public updateDirectoryStatus(section: ProviderServiceSectionId, status: DirectoryStatus): void {
    if (this.isSyncSetup) return;
    this.directoryStatuses.update(statuses => ({ ...statuses, [section]: status }));
    this.setServiceConnectionState(section, status.state === 'connected');
  }

  public setGarminRouteDeliveryReady(ready: boolean): void {
    if (this.garminRouteDeliveryReady === ready) return;
    this.garminRouteDeliveryReady = ready;
    this.refreshDataFlowSummary();
  }

  public setServiceConnectionState(section: ProviderServiceSectionId, connected: boolean): void {
    this.serviceConnectionState[section] = connected;
    this.refreshDataFlowSummary();
  }

  processUser(user: AppUserInterface | null, isPro: boolean) {
    if (this.user?.uid && this.user.uid !== user?.uid) {
      this.directPanelClose?.unsubscribe();
      this.directPanelClose = null;
      this.requestedHistoryProvider = null;
      this.historyDetailsRender?.destroy();
      this.serviceToolsDialogRef?.close();
      this.directoryStatuses.set({});
      this.garminRouteDeliveryReady = undefined;
      this.settingsOpener = null;
      this.reviewedTool = null;
      this.panelPage = null;
      this.panelOpener = null;

      // Closing a panel but keeping its exact URL makes Angular ignore the
      // next owner's click on the same row. Leave setup and callback URLs alone.
      if (this.panelOpen && this.setupParams.has('serviceName')
        && this.setupParams.keys.every(key => ['serviceName', 'panel', 'destination'].includes(key))) {
        void this.router.navigate(['/services'], { replaceUrl: true });
      }

      this.panelOpen = false;

      for (const provider of Object.keys(this.serviceConnectionState) as ProviderServiceSectionId[]) this.serviceConnectionState[provider] = false;
    }

    if (!user) {
      this.user = user;
      this.hasProAccess = false;
      this.isAdmin = false;
      this.refreshProOffer();
      this.automaticSyncSummaryBySection = createEmptyAutomaticSyncSummaryBySection();
      this.dataFlowSummary = createEmptyProviderDataFlowSummary();
      this.firstTransferOptions = [];
      this.isLoading = false;
      this.snackBar.open('You must login if you want to use the service features', 'OK', {
        duration: undefined,
      });

      return;
    }

    this.user = user;
    this.hasProAccess = isPro;
    this.automaticSyncSummaryBySection = buildAutomaticSyncSummaryBySection(user);
    this.refreshDataFlowSummary();

    // Initial check from snapshot if not already set by subscription
    this.activeSection = this.getSectionFromServiceName(this.route.snapshot.queryParamMap.get('serviceName'));
    this.refreshProOffer();
    this.isLoading = false;
    this.scheduleHistoryDetails();
  }

  ngOnDestroy(): void {
    this.directPanelClose?.unsubscribe();
    this.directPanelClose = null;
    this.requestedHistoryProvider = null;
    this.historyDetailsRender?.destroy();
    this.offerReadSubscription?.unsubscribe();
    this.serviceToolsDialogRef?.close();

    if (this.userSubscription) {
      this.userSubscription.unsubscribe();
    }

    if (this.routeSubscription) {
      this.routeSubscription.unsubscribe();
    }
  }

  private getSectionFromServiceName(serviceName: string | null): ServiceSectionId {
    if (serviceName === 'mcp') {
      return 'mcp';
    }

    if (serviceName === ServiceNames.GarminAPI) {
      return 'garmin';
    }

    if (serviceName === ServiceNames.SuuntoApp) {
      return 'suunto';
    }

    if (serviceName === ServiceNames.COROSAPI) {
      return 'coros';
    }

    if (serviceName === ServiceNames.GoogleHealthAPI) {
      return 'googleHealth';
    }

    if (serviceName === ServiceNames.WahooAPI) {
      return 'wahoo';
    }

    return this.hasProAccess || this.isSyncSetup ? 'garmin' : 'mcp';
  }

  private refreshDataFlowSummary(): void {
    const checkingServices = new Set<ProviderServiceSectionId>();
    const statuses = this.directoryStatuses();

    if (!this.isSyncSetup) {
      for (const { providerId } of this.serviceSectionOptions) {
        if (providerId && !this.serviceConnectionState[providerId]
          && (!statuses[providerId] || statuses[providerId].state === 'checking')) {
          checkingServices.add(providerId);
        }
      }
    }

    this.dataFlowSummary = buildProviderDataFlowSummary({
      uid: `${this.user?.uid || ''}`,
      serviceConnectionState: this.serviceConnectionState,
      checkingServices,
      garminRouteDeliveryReady: this.isSyncSetup || this.garminRouteDeliveryReady,
      garminActivityExportGranted: this.isSyncSetup || this.directoryStatuses().garmin?.activityExportGranted,
      activityRouteSettings: this.user?.settings?.serviceSyncSettings?.activitySyncRoutes,
      routeDeliverySettings: this.user?.settings?.serviceSyncSettings?.routeDeliverySyncRoutes,
    });
    this.firstTransferOptions = firstTransferOptions(this.dataFlowSummary.matrixRows);
    const paths = this.dataFlowSummary.matrixRows.flatMap(row => row.cells.flatMap(cell => cell.routes));
    const active = paths.filter(path => path.state === 'active').length;
    const needsConnection = paths.filter(path => path.state === 'attention' && !path.missingPermission).length;
    const checking = paths.some(path => path.state === 'checking');
    const permissions = new Set(paths.flatMap(path => path.missingPermission ? [path.missingPermission] : []));
    this.flowCaption = !this.hasProAccess ? 'Automatic sync requires Pro'
      : needsConnection ? `${needsConnection} ${needsConnection === 1 ? 'path needs' : 'paths need'} a connection`
      : checking ? 'Checking sync connections…'
      : active ? `${active} active sync ${active === 1 ? 'path' : 'paths'}`
      : permissions.size ? 'Garmin needs ' + [...permissions].join(' and ')
      : 'Manage activity and route delivery';
  }

}
