import {
  Component,
  computed,
  DestroyRef,
  ElementRef,
  EnvironmentInjector,
  OnDestroy,
  OnInit,
  PLATFORM_ID,
  ViewChild,
  afterEveryRender,
  afterNextRender,
  effect,
  inject,
  signal,
} from '@angular/core';
import { DOCUMENT, Location, isPlatformBrowser } from '@angular/common';
import { OverlayContainer } from '@angular/cdk/overlay';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { MatSidenav, MatSidenavContainer } from '@angular/material/sidenav';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Observable, Subscription } from 'rxjs';
import { filter, finalize, map } from 'rxjs/operators';
import { NavigationEnd, NavigationError, Router } from '@angular/router';
import { AppAuthService } from './authentication/app.auth.service';
import { AppUserService } from './services/app.user.service';
import { AppSideNavService } from './services/side-nav/app-side-nav.service';
import { AppRemoteConfigService } from './services/app.remote-config.service';
import { LoggerService } from './services/logger.service';
import { AppAnalyticsService } from './services/app.analytics.service';
import { SeoService } from './services/seo.service';
import { AppIconService } from './services/app.icon.service';
import { AppThemeService } from './services/app.theme.service';
import { AppLocaleService } from './services/app.locale.service';
import { AppWindowService } from './services/app.window.service';
import { AppWhatsNewService } from './services/app.whats-new.service';
import { AppUpdateService } from './services/app.update.service';
import { MatDialog } from '@angular/material/dialog';
import { AppThemes } from '@sports-alliance/sports-lib';
import { AppHapticsService } from './services/app.haptics.service';
import { AppUserInterface } from './models/app-user.interface';
import { AppUserAccess } from './helpers/user-access.helper';
import { readShellHeaderContext } from './helpers/shell-header-context.helper';
import { ShellNavigationEffectsService } from './services/shell-navigation-effects.service';
import { markErrorForExplicitRecovery } from './services/global-error-handler.service';
import { handleAndroidBackOverlay, hasAndroidBackOverlay, isAndroidWebView, updateAndroidWebBack } from './helpers/android-webview.helper';
import { ANDROID_SHELL_STARTUP, ANDROID_STARTUP_SCREEN_ID, showAndroidStartupRecovery } from './helpers/android-startup-screen';
import {
  hasAngularServerContext,
  isAuthSensitivePublicStartupDocument,
  isAuthSensitivePublicStartupPath,
  isPublicStartupDocument,
  isReturningCompareStartupDocument,
} from './shared/public-startup-route';

export const APP_SHELL_HEADER_HEIGHT_PX = 64;
const APP_SHELL_BANNER_HEIGHT_WOBBLE_TOLERANCE_PX = 2;
const APP_SHELL_HEADER_VISIBILITY_TOGGLE_DELTA_PX = 24;
const APP_STARTUP_TIMEOUT_MS = 15_000;

@Component({
  selector: 'app-shell',
  templateUrl: './app-shell.component.html',
  styleUrls: ['./app-shell.component.scss'],
  host: { '(window:qs-android-back)': 'onAndroidBack($event)' },
  standalone: false
})

export class AppShellComponent implements OnInit, OnDestroy {
  @ViewChild(MatSidenavContainer) set sidenavContainer(container: MatSidenavContainer | undefined) {
    if (!container) {
      this.currentSidenavContainer = null;
      this.shellNavigationEffectsService.setShellScroller(null);

      if (this.shellScrollSubscription) {
        this.shellScrollSubscription.unsubscribe();
        this.shellScrollSubscription = null;
      }

      return;
    }

    if (this.currentSidenavContainer === container) {
      return;
    }

    this.currentSidenavContainer = container;
    this.bindShellScrollTracking(container);
  }

  @ViewChild('sidenav') set sidenav(sidenav: MatSidenav | undefined) {
    this.sideNavService.setSidenav(sidenav);

    if (!sidenav) this.sidenavOpen.set(false);
  }
  private readonly bannerHeightSignal = signal(0);
  readonly sidenavOpen = signal(false);
  private readonly headerHeightSignal = signal(APP_SHELL_HEADER_HEIGHT_PX);
  private readonly hasBannerSignal = signal(false);
  public authState: boolean | null = null;
  private readonly showInitialLoaderSignal = signal(true);
  public readonly startupStalled = signal(false);
  public readonly startupReloading = signal(false);
  private startupUrl: string | null = null;
  private startupTimeout: ReturnType<typeof setTimeout> | null = null;
  private startupReloadTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly renderPublicShellWhileAuthPendingSignal = signal(false);
  private readonly currentUrlSignal = signal('');
  private readonly isOnboardingRouteComputed = computed(() => this.currentUrlSignal().includes('onboarding'));
  private readonly isDashboardRouteComputed = computed(() => this.currentUrlSignal().includes('/dashboard'));
  private readonly isLoginRouteComputed = computed(() => this.currentUrlSignal().includes('/login'));
  private readonly isAdminRouteComputed = computed(() => this.currentUrlSignal().includes('/admin'));
  private readonly isHomeRouteComputed = computed(() => this.currentUrlSignal().split(/[?#]/, 1)[0] === '/');
  private destroyRef = inject(DestroyRef);
  private readonly injector = inject(EnvironmentInjector);
  private shellNavigationEffectsService = inject(ShellNavigationEffectsService);
  private readonly onboardingCompletedSignal = signal(true); // Default to true to avoid hiding chrome of non-authenticated users prematurely
  private readonly currentUserSignal = signal<AppUserInterface | null>(null);
  public readonly showNavigation = computed(() => {
    if (!this.onboardingCompletedSignal()) {
      return false;
    }

    // Requirement: Hide sidenav/toolbar if user has NO product (undefined role) AND is on pricing page
    // A resolved subscription role means the user has completed plan selection.
    // Constraint removed: Free tier users (no role) should still see nav on pricing page
    // if (this.currentUserSignal() && this.currentUrlSignal().includes('pricing')) {
    //   const stripeRole = this.currentUserSignal()?.stripeRole;
    //   if (!stripeRole) {
    //     return false;
    //   }
    // }
    return true;
  });
  public readonly showUploadActivities = computed(() => this.isDashboardRouteComputed() && !!this.currentUserSignal() && !this.currentUserSignal()?.demoAccount);
  public authService = inject(AppAuthService);
  private userService = inject(AppUserService);
  public router = inject(Router);
  readonly headerContext = toSignal(this.router.events.pipe(
    filter((event): event is NavigationEnd => event instanceof NavigationEnd),
    map(() => readShellHeaderContext(this.router.routerState?.snapshot.root)),
  ), { initialValue: readShellHeaderContext(this.router.routerState?.snapshot.root) });
  public sideNavService = inject(AppSideNavService);
  private remoteConfigService = inject(AppRemoteConfigService);
  private logger = inject(LoggerService);
  private analyticsService = inject(AppAnalyticsService);
  private seoService = inject(SeoService);
  private iconService = inject(AppIconService);
  private themeService = inject(AppThemeService);
  private localeService = inject(AppLocaleService);
  private windowService = inject(AppWindowService);
  private whatsNewService = inject(AppWhatsNewService);
  public readonly isUpdateAvailable = inject(AppUpdateService).isUpdateAvailable;
  public dialog = inject(MatDialog);
  public maintenanceMode = this.remoteConfigService.maintenanceMode;
  public maintenanceMessage = this.remoteConfigService.maintenanceMessage;
  public readonly isAdminUser = signal(false);
  private adminLookupVersion = 0;
  public currentTheme$: Observable<AppThemes> = this.themeService.getAppTheme();
  private readonly headerHiddenSignal = signal(false);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  // Circular reveal animation state
  private readonly themeOverlayActiveSignal = signal(false);
  private readonly themeOverlayClassSignal = signal('');
  private themeOverlayApplyTimeout: ReturnType<typeof setTimeout> | null = null;
  private themeOverlayResetTimeout: ReturnType<typeof setTimeout> | null = null;
  private initialAuthResolved = false;
  private initialNavigationResolved = false;

  private breakpointObserver = inject(BreakpointObserver);
  public isHandset = toSignal(this.breakpointObserver.observe([Breakpoints.XSmall, Breakpoints.Small]).pipe(map(result => result.matches)), { initialValue: false });
  private hapticsService = inject(AppHapticsService);
  private documentRef = inject(DOCUMENT);
  protected readonly androidStartupScreen = this.isBrowser ? this.documentRef.getElementById(ANDROID_STARTUP_SCREEN_ID) : null;
  @ViewChild('startupRecovery') private startupRecovery?: ElementRef<HTMLElement>;
  private currentSidenavContainer: MatSidenavContainer | null = null;
  private shellScrollSubscription: Subscription | null = null;
  private globalScrollListener: ((event: Event) => void) | null = null;
  private lastShellScrollTop = 0;
  private headerVisibilityAnchorScrollTop = 0;
  private readonly hideHeaderScrollThresholdPx = 48;

  get bannerHeight(): number {
    return this.bannerHeightSignal();
  }

  set bannerHeight(value: number) {
    this.bannerHeightSignal.set(value);
  }

  get hasBanner(): boolean {
    return this.hasBannerSignal();
  }

  set hasBanner(value: boolean) {
    this.hasBannerSignal.set(value);
  }

  get showInitialLoader(): boolean {
    return this.showInitialLoaderSignal();
  }

  set showInitialLoader(value: boolean) {
    this.showInitialLoaderSignal.set(value);
  }

  get renderPublicShellWhileAuthPending(): boolean {
    return this.renderPublicShellWhileAuthPendingSignal();
  }

  get isOnboardingRoute(): boolean {
    return this.isOnboardingRouteComputed();
  }

  get onboardingCompleted(): boolean {
    return this.onboardingCompletedSignal();
  }

  set onboardingCompleted(value: boolean) {
    this.onboardingCompletedSignal.set(value);
  }

  get headerHidden(): boolean {
    return this.headerHiddenSignal();
  }

  set headerHidden(value: boolean) {
    this.headerHiddenSignal.set(value);
  }

  get themeOverlayActive(): boolean {
    return this.themeOverlayActiveSignal();
  }

  set themeOverlayActive(value: boolean) {
    this.themeOverlayActiveSignal.set(value);
  }

  get themeOverlayClass(): string {
    return this.themeOverlayClassSignal();
  }

  set themeOverlayClass(value: string) {
    this.themeOverlayClassSignal.set(value);
  }

  get currentUser(): AppUserInterface | null {
    return this.currentUserSignal();
  }

  set currentUser(value: AppUserInterface | null) {
    this.currentUserSignal.set(value);
  }

  get layoutTopOffsetPx(): number {
    if (!this.showNavigation()) {
      return 0;
    }

    return this.bannerHeight + this.headerHeightSignal();
  }

  get effectiveTopOffsetPx(): number {
    return this.layoutTopOffsetPx;
  }

  get visibleTopOffsetPx(): number {
    if (!this.showNavigation()) {
      return 0;
    }

    return this.bannerHeight + (this.headerHidden ? 0 : this.headerHeightSignal());
  }

  onHeaderHeightChanged(height: number): void {
    if (Number.isFinite(height) && height >= APP_SHELL_HEADER_HEIGHT_PX) this.headerHeightSignal.set(Math.ceil(height));
  }

  constructor() {
    const watchAndroidLinks = inject(ANDROID_SHELL_STARTUP, { optional: true })?.();
    // this.afa.setAnalyticsCollectionEnabled(true)
    this.iconService.registerIcons();

    if (this.isBrowser && this.shouldUsePublicStartupState()) {
      if (this.shouldUseAuthSensitivePublicStartupState()) {
        this.renderPublicShellWhileAuthPendingSignal.set(true);
      } else {
        this.authState = false;
      }

      this.showInitialLoader = false;
    }

    if (!this.isBrowser) {
      this.authState = false;
      this.showInitialLoader = false;

      return;
    }

    const startupScreen = this.androidStartupScreen;

    if (startupScreen) {
      const handoff = afterEveryRender({ write: () => {
        if (!this.showInitialLoader) {
          startupScreen.remove();
          handoff.destroy();

          return;
        }

        const recovery = this.startupRecovery?.nativeElement;

        if (recovery && recovery.parentElement !== startupScreen) {
          // Move the rendered recovery below the existing wordmark before the next paint.
          showAndroidStartupRecovery(startupScreen);
          startupScreen.append(recovery);
        }
      } });
    }

    // Mark app as hydrated after Angular takes over (reveals SVG icons)
    afterNextRender(() => {
      document.body.classList.add('app-hydrated');
      watchAndroidLinks?.();
    });

    const window = this.documentRef.defaultView;

    if (isAndroidWebView(window)) {
      if ((typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE)) {
        this.authService.authState$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
          next: user => this.shellNavigationEffectsService.setWorkspaceAccount(user?.uid ?? null),
          error: () => this.shellNavigationEffectsService.setWorkspaceAccount(null),
        });
        effect(() => {
          if (!this.shellNavigationEffectsService.workspaceStartupPending()) this.finishStartupIfReady();
        });
      }

      const location = inject(Location);
      const overlays = inject(OverlayContainer);
      let lastOverlayOpen: boolean | undefined;

      const update = (refreshHistory = false) => {
        const overlayOpen = this.sidenavOpen() || hasAndroidBackOverlay(this.documentRef);

        if (overlayOpen === lastOverlayOpen && !refreshHistory) return;
        lastOverlayOpen = overlayOpen;
        updateAndroidWebBack(window, overlayOpen);
      };

      effect(() => update());
      const offUrlChange = location.onUrlChange(() => update(true));
      const observer = new MutationObserver(() => update());
      observer.observe(overlays.getContainerElement(), { childList: true, subtree: true });
      this.destroyRef.onDestroy(() => {
        offUrlChange();
        observer.disconnect();
      });
    }
  }

  async ngOnInit() {
    this.seoService.init(); // Initialize SEO service
    this.syncCurrentRouteState();

    if (!this.isBrowser) {
      this.onboardingCompleted = true;

      return;
    }

    if (this.showInitialLoader) {
      this.startupUrl = this.documentRef.defaultView?.location.href ?? null;
      this.startupTimeout = setTimeout(() => this.showStartupRecovery('timeout'), APP_STARTUP_TIMEOUT_MS);
    }

    // theme-init.js owns the independent three-second deadline, including failed bootstrap.
    const dismissHomeStartup = () => this.documentRef.getElementById('qs-home-startup')?.remove();
    this.initialNavigationResolved = !!this.router.lastSuccessfulNavigation;
    this.router.events
      .pipe(
        filter((event): event is NavigationError => event instanceof NavigationError),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(event => {
        dismissHomeStartup();

        if (!this.showInitialLoader) return;
        markErrorForExplicitRecovery(event.error);
        this.showStartupRecovery('navigation-error');
      });

    // A profile or claims error can emit null and mask a later sign-out in user$.
    if (!isAndroidWebView(this.documentRef.defaultView)) {
      this.authService.authState$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: session => {
          if (session) return;
          dismissHomeStartup();
          this.rememberReturningUser(false);
        },
        error: dismissHomeStartup,
      });
    }

    this.authService.user$
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(dismissHomeStartup))
      .subscribe({
        next: async user => {
          if (!user) dismissHomeStartup();

          if (user && !this.authState) this.rememberReturningUser(true);

          const adminLookupVersion = ++this.adminLookupVersion;

          if (user?.uid !== this.currentUser?.uid) {
            if (user?.uid) void this.startActivitySendTracking(user.uid);
            this.isAdminUser.set(false);
            this.whatsNewService.setAdminMode(false);
          }

          this.localeService.reconcileAccountPreference(user);
          this.authState = !!user;

          if (this.renderPublicShellWhileAuthPendingSignal()) {
            this.renderPublicShellWhileAuthPendingSignal.set(false);
          }

          this.currentUser = user;
          this.shellNavigationEffectsService.setHistoryAccount(user?.uid ?? null);
          this.updateOnboardingState();

          if (!this.initialAuthResolved) {
            this.initialAuthResolved = true;

            if (this.showInitialLoader) {
              this.documentRef.defaultView?.performance.mark?.('qs-startup:account-ready');
              this.finishStartupIfReady();
            }
          }

          if (!user) return;
          let isAdmin = false;

          try {
            isAdmin = await this.userService.isAdmin();
          } catch {
            // Failed role checks keep Admin hidden.
          }

          if (this.destroyRef.destroyed || adminLookupVersion !== this.adminLookupVersion) return;
          this.isAdminUser.set(isAdmin);
          this.whatsNewService.setAdminMode(isAdmin);
        },
        error: () => this.showStartupRecovery('user-stream-error'),
        complete: () => this.showStartupRecovery('user-stream-completed'),
      });

    this.shellNavigationEffectsService.navigationEnd$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        // The first NavigationEnd is still the homepage. Wait for the existing redirect to finish.
        if (this.router.url !== '/') dismissHomeStartup();
        this.initialNavigationResolved = true;
        this.finishStartupIfReady();
        this.updateOnboardingState();

        if (this.shouldForceVisibleHeader()) {
          this.resetHeaderVisibilityTracking(0);
          this.setHeaderHidden(false);

          return;
        }

        this.syncHeaderVisibilityFromCurrentScrollPosition();
      });

    // Subscribe to theme changes for circular reveal animation
    this.themeService.themeChange$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(change => {
        if (change) {
          this.triggerThemeReveal(change.theme);
        }
      });

    this.bindGlobalScrollTracking();
  }

  get isDashboardRoute(): boolean {
    return this.isDashboardRouteComputed();
  }

  get isLoginRoute(): boolean {
    return this.isLoginRouteComputed();
  }

  get isAdminRoute(): boolean {
    return this.isAdminRouteComputed();
  }

  get isHomeRoute(): boolean {
    return this.isHomeRouteComputed();
  }

  private updateOnboardingState() {
    this.syncCurrentRouteState();
    const user = this.currentUser;

    if (user) {
      if (this.userService.hasIncompleteProfileReads(user.uid)) {
        this.onboardingCompleted = true;
      } else {
        const termsAccepted = user.acceptedPrivacyPolicy === true &&
          user.acceptedDataPolicy === true &&
          user.acceptedTos === true;

        const hasSubscribedOnce = user.hasSubscribedOnce === true;
        const hasPaidAccess = AppUserAccess.hasPaidAccessUser(user);

        const explicitOnboardingComplete = user.onboardingCompleted === true;
        this.onboardingCompleted = termsAccepted && (hasPaidAccess || hasSubscribedOnce || explicitOnboardingComplete);

        const onboardingPatch: Partial<Pick<AppUserInterface, 'hasSubscribedOnce' | 'onboardingCompleted'>> = {};

        // If user has paid access now, persist the historical marker for future downgrades.
        if (hasPaidAccess && !hasSubscribedOnce) {
          onboardingPatch.hasSubscribedOnce = true;
        }

        // Auto-heal users that are paid and legally accepted but missing explicit onboarding flag.
        if (hasPaidAccess && termsAccepted && !explicitOnboardingComplete) {
          onboardingPatch.onboardingCompleted = true;
        }

        if (Object.keys(onboardingPatch).length > 0) {
          this.userService.updateUserProperties(user, onboardingPatch).catch(err => this.logger.error('Failed to persist onboarding state', err));
        }
      }
    } else {
      // Not logged in - show chrome (login/landing page)
      this.onboardingCompleted = true;
    }

    if (this.shouldForceVisibleHeader()) {
      this.resetHeaderVisibilityTracking(this.lastShellScrollTop);
      this.setHeaderHidden(false);
    }
  }

  private shouldForceVisibleHeader(): boolean {
    return this.isOnboardingRoute || !this.showNavigation();
  }

  private syncCurrentRouteState(): void {
    const currentUrl = this.router.url;

    if (this.currentUrlSignal() === currentUrl) {
      return;
    }

    this.currentUrlSignal.set(currentUrl);

    if (this.renderPublicShellWhileAuthPendingSignal() && !isAuthSensitivePublicStartupPath(currentUrl)) {
      this.renderPublicShellWhileAuthPendingSignal.set(false);
    }
  }

  public onLogoClick() {
    if (this.authState) {
      this.router.navigate(['/dashboard']);
    } else {
      this.router.navigate(['/']);
    }
  }

  public toggleSidenav() {
    this.hapticsService.selection();
    this.sideNavService.toggle();
  }

  onAndroidBack(event: Event): void {
    if (!isAndroidWebView(this.documentRef.defaultView)) return;

    if (handleAndroidBackOverlay(this.documentRef, event)) return;

    if (this.sideNavService.closeIfOpen()) event.preventDefault();
  }

  public navigateToDashboard() {
    this.router.navigate(['/dashboard']);
  }

  public navigateToAdmin() {
    this.router.navigate(['/admin']);
  }

  public navigateToLogin() {
    this.router.navigate(['/login']);
  }

  dismissGracePeriodBanner() {
    this.bannerHeight = 0;
    this.hasBanner = false;
  }

  onBannerHeightChanged(height: number) {
    const nextHasBanner = height > 0;
    const heightDelta = Math.abs(this.bannerHeight - height);

    if (this.hasBanner === nextHasBanner && heightDelta <= APP_SHELL_BANNER_HEIGHT_WOBBLE_TOLERANCE_PX) {
      return;
    }

    this.bannerHeight = height;
    this.hasBanner = nextHasBanner;
  }

  private bindShellScrollTracking(container: MatSidenavContainer): void {
    if (this.shellScrollSubscription) {
      this.shellScrollSubscription.unsubscribe();
      this.shellScrollSubscription = null;
    }

    const shellScroller = container.scrollable.getElementRef().nativeElement as HTMLElement;
    this.shellNavigationEffectsService.setShellScroller(shellScroller);
    this.lastShellScrollTop = Math.max(0, shellScroller.scrollTop);
    this.headerVisibilityAnchorScrollTop = this.lastShellScrollTop;

    this.shellScrollSubscription = container.scrollable.elementScrolled().subscribe(() => {
      this.updateHeaderVisibilityFromScroll(shellScroller.scrollTop);
    });
  }

  private bindGlobalScrollTracking(): void {
    const doc = this.documentRef;
    const windowRef = doc?.defaultView;

    if (!windowRef || this.globalScrollListener) {
      return;
    }

    this.globalScrollListener = () => {
      const shellScroller = this.currentSidenavContainer?.scrollable.getElementRef().nativeElement as HTMLElement | undefined;

      if (!shellScroller) {
        this.updateHeaderVisibilityFromScroll(windowRef.scrollY || 0);
      }
    };

    windowRef.addEventListener('scroll', this.globalScrollListener);
  }

  private unbindGlobalScrollTracking(): void {
    const doc = this.documentRef;
    const windowRef = doc?.defaultView;

    if (!windowRef || !this.globalScrollListener) {
      return;
    }

    windowRef.removeEventListener('scroll', this.globalScrollListener);
    this.globalScrollListener = null;
  }

  private updateHeaderVisibilityFromScroll(scrollTop: number): void {
    const nextScrollTop = Math.max(0, scrollTop);

    if (!this.showNavigation()) {
      this.resetHeaderVisibilityTracking(nextScrollTop);
      this.setHeaderHidden(false);

      return;
    }

    if (nextScrollTop <= this.hideHeaderScrollThresholdPx) {
      this.resetHeaderVisibilityTracking(nextScrollTop);
      this.setHeaderHidden(false);

      return;
    }

    const delta = nextScrollTop - this.lastShellScrollTop;
    this.lastShellScrollTop = nextScrollTop;

    if (delta === 0) {
      return;
    }

    if (!this.headerHidden) {
      if (delta < 0) {
        this.headerVisibilityAnchorScrollTop = nextScrollTop;

        return;
      }

      if ((nextScrollTop - this.headerVisibilityAnchorScrollTop) < APP_SHELL_HEADER_VISIBILITY_TOGGLE_DELTA_PX) {
        return;
      }

      this.headerVisibilityAnchorScrollTop = nextScrollTop;
      this.setHeaderHidden(true);

      return;
    }

    if (delta > 0) {
      this.headerVisibilityAnchorScrollTop = nextScrollTop;

      return;
    }

    if ((this.headerVisibilityAnchorScrollTop - nextScrollTop) < APP_SHELL_HEADER_VISIBILITY_TOGGLE_DELTA_PX) {
      return;
    }

    this.headerVisibilityAnchorScrollTop = nextScrollTop;
    this.setHeaderHidden(false);
  }

  private syncHeaderVisibilityFromCurrentScrollPosition(): void {
    const shellScroller = this.currentSidenavContainer?.scrollable.getElementRef().nativeElement as HTMLElement | undefined;

    if (shellScroller) {
      this.updateHeaderVisibilityFromScroll(shellScroller.scrollTop);

      return;
    }

    const windowRef = this.documentRef?.defaultView;

    if (windowRef) {
      this.updateHeaderVisibilityFromScroll(windowRef.scrollY || 0);

      return;
    }

    this.updateHeaderVisibilityFromScroll(0);
  }

  private setHeaderHidden(hidden: boolean): void {
    if (this.headerHidden === hidden) {
      return;
    }

    this.headerHidden = hidden;
  }

  private resetHeaderVisibilityTracking(scrollTop: number): void {
    this.lastShellScrollTop = scrollTop;
    this.headerVisibilityAnchorScrollTop = scrollTop;
  }

  private triggerThemeReveal(theme: AppThemes) {
    this.clearThemeOverlayTimeouts();

    this.themeOverlayClass = theme === AppThemes.Dark ? 'dark-theme' : '';

    // Activate overlay immediately
    this.themeOverlayActive = true;

    this.themeOverlayApplyTimeout = setTimeout(() => {
      this.themeService.setAppTheme(theme, false);
    }, 300); // Apply at ~50% of 600ms animation

    this.themeOverlayResetTimeout = setTimeout(() => {
      this.themeOverlayActive = false;
    }, 600); // Match animation duration
  }

  private clearThemeOverlayTimeouts() {
    if (this.themeOverlayApplyTimeout) {
      clearTimeout(this.themeOverlayApplyTimeout);
      this.themeOverlayApplyTimeout = null;
    }

    if (this.themeOverlayResetTimeout) {
      clearTimeout(this.themeOverlayResetTimeout);
      this.themeOverlayResetTimeout = null;
    }
  }

  private finishStartupIfReady(): void {
    if (!this.showInitialLoader || !this.initialAuthResolved || !this.initialNavigationResolved
      || this.shellNavigationEffectsService.workspaceStartupPending()) return;
    this.clearStartupTimeouts();
    this.startupStalled.set(false);
    this.startupReloading.set(false);
    this.showInitialLoader = false;
    this.documentRef.defaultView?.performance.mark?.('qs-startup:ready');
  }

  private showStartupRecovery(reason: 'timeout' | 'user-stream-error' | 'user-stream-completed' | 'navigation-error'): void {
    if (this.destroyRef.destroyed || !this.showInitialLoader || this.startupStalled()) return;

    if (this.initialAuthResolved && (reason === 'user-stream-error' || reason === 'user-stream-completed')) return;

    if ((reason === 'timeout' || reason === 'navigation-error') && this.shellNavigationEffectsService.fallbackFromWorkspaceRestore()) {
      this.clearStartupTimeouts();
      this.startupTimeout = setTimeout(() => this.showStartupRecovery('timeout'), APP_STARTUP_TIMEOUT_MS);

      return;
    }

    const navigationPending = reason === 'navigation-error' || this.initialAuthResolved;
    this.clearStartupTimeouts();
    this.startupStalled.set(true);

    try {
      const diagnostic = this.userService.getStartupDiagnostics();
      this.logger.captureMessage('App startup stalled', {
        level: 'warning',
        tags: { startup_failure: reason, profile_state: this.userService.profileReadState().status,
          startup_stage: navigationPending ? 'route-navigation' : diagnostic.activeStages[0] ?? diagnostic.lastFailedStage ?? 'auth-state' },
        contexts: { accountStartup: diagnostic },
      });
    } catch { /* Reporting must never block the recovery controls. */ }
  }

  public reloadStartup(): void {
    if (!this.startupStalled() || this.startupReloading()) return;
    this.startupReloading.set(true);
    this.hapticsService.selection();
    // Navigation can be cancelled by the browser; allow another explicit try.
    this.startupReloadTimeout = setTimeout(() => {
      this.startupReloadTimeout = null;
      this.startupReloading.set(false);
    }, 5_000);
    const location = this.windowService.windowRef.location;

    // The router can restore the previous URL after an initial navigation error.
    if (this.startupUrl && this.startupUrl !== location.href) {
      location.replace(this.startupUrl);
    } else {
      location.reload();
    }
  }

  private clearStartupTimeouts(): void {
    if (this.startupTimeout !== null) clearTimeout(this.startupTimeout);

    if (this.startupReloadTimeout !== null) clearTimeout(this.startupReloadTimeout);
    this.startupTimeout = null;
    this.startupReloadTimeout = null;
  }

  private rememberReturningUser(signedIn: boolean): void {
    const browser = this.documentRef.defaultView;

    if (!browser || isAndroidWebView(browser)) return;

    try {
      if (signedIn) browser.localStorage.setItem('qsReturningUser', '1');
      else browser.localStorage.removeItem('qsReturningUser');
    } catch { /* Storage is optional for the startup screen. */ }
  }

  private shouldUsePublicStartupState(): boolean {
    // The guest DOM is rebuilt on this route. Keep the shell loader and recovery until it has a destination.
    if (isReturningCompareStartupDocument(this.documentRef)) return false;

    return hasAngularServerContext(this.documentRef) || isPublicStartupDocument(this.documentRef);
  }

  private shouldUseAuthSensitivePublicStartupState(): boolean {
    return isAuthSensitivePublicStartupDocument(this.documentRef);
  }

  private async startActivitySendTracking(uid: string): Promise<void> {
    try {
      // The root service watches account changes and restores active deliveries on every route.
      const { ActivitySendService } = await import('./services/activity-send.service');

      if (this.destroyRef.destroyed || this.currentUser?.uid !== uid) return;

      this.injector.get(ActivitySendService);
    } catch (error) {
      this.logger.error('[AppShellComponent] Failed to start activity delivery tracking', error);
    }
  }

  public async openWhatsNew(): Promise<void> {
    try {
      this.whatsNewService.ensureChangelogsLoaded();

      const { WhatsNewDialogComponent } = await import(
        './components/whats-new/whats-new-dialog.component'
      );

      this.dialog.open(WhatsNewDialogComponent, {
        width: '860px',
        maxWidth: '96vw',
        autoFocus: false
      });
    } catch (error) {
      this.logger.error("[AppShellComponent] Failed to open What's New dialog", error);
    }
  }

  get unreadWhatsNewCount() {
    return this.whatsNewService.unreadCount();
  }

  ngOnDestroy(): void {
    this.clearStartupTimeouts();
    this.clearThemeOverlayTimeouts();

    if (this.shellScrollSubscription) {
      this.shellScrollSubscription.unsubscribe();
      this.shellScrollSubscription = null;
    }

    this.shellNavigationEffectsService.setShellScroller(null);
    this.unbindGlobalScrollTracking();
  }
}
