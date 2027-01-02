import { BackLayers } from './services/android-back';
import { ActivitySendService } from './services/activity-send.service';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { DeferredLoadErrorComponent } from './components/shared/deferred-load-error/deferred-load-error.component';
import { Component, OnDestroy, input, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { APP_SHELL_HEADER_HEIGHT_PX, AppShellComponent } from './app-shell.component';
import { AppAuthService } from './authentication/app.auth.service';
import { AppSideNavService } from './services/side-nav/app-side-nav.service';
import { AppUserService } from './services/app.user.service';
import { AppRemoteConfigService } from './services/app.remote-config.service';
import { RemoteConfig } from './firebase/remote-config';
import { APP_STORAGE_PROVIDER } from './services/storage/app.storage.token';
import * as remoteConfig from 'firebase/remote-config';
import { AppAnalyticsService } from './services/app.analytics.service';
import { SeoService } from './services/seo.service';
import { AppIconService } from './services/app.icon.service';
import { AppThemeService } from './services/app.theme.service';
import { AppLocaleService } from './services/app.locale.service';
import { AppWindowService } from './services/app.window.service';
import { LoggerService } from './services/logger.service';
import { AppWhatsNewService } from './services/app.whats-new.service';
import { AppUpdateService } from './services/app.update.service';
import { MatDialog } from '@angular/material/dialog';
import { AppHapticsService } from './services/app.haptics.service';
import * as androidWebView from './helpers/android-webview.helper';
import { ANDROID_STARTUP_SCREEN_ID } from './helpers/android-startup-screen';
import { ShellNavigationEffectsService } from './services/shell-navigation-effects.service';
import type { readShellHeaderContext } from './helpers/shell-header-context.helper';

import { Router, ActivatedRoute, NavigationEnd, NavigationError, NavigationStart } from '@angular/router';
import { DomSanitizer } from '@angular/platform-browser';
import { of, Subject } from 'rxjs';
import { MatTabsModule } from '@angular/material/tabs';
import { MatSidenav, MatSidenavModule } from '@angular/material/sidenav';
import { MatTooltipModule } from '@angular/material/tooltip';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { RouterTestingModule } from '@angular/router/testing';
import { AppThemes } from '@sports-alliance/sports-lib';
import { optionalTestElement } from './test-support/dom-elements';

const { WhatsNewDialogStub } = vi.hoisted(() => ({
    WhatsNewDialogStub: class WhatsNewDialogStub {},
}));

// This suite checks dialog orchestration; the dialog's own spec covers its UI.
// Keep lazy component compilation outside this test's execution deadline.
vi.mock('./components/whats-new/whats-new-dialog.component', () => ({
    WhatsNewDialogComponent: WhatsNewDialogStub,
}));

const navigationLifecycle = { created: vi.fn(), destroyed: vi.fn() };

interface RouterStateFixture {
    snapshot: { root: Parameters<typeof readShellHeaderContext>[0] };
}

@Component({ selector: 'app-sidenav', template: '<button type="button">Navigation contents</button>', standalone: false })
class NavigationContentsFixture implements OnDestroy {
    readonly accountStatus = input<'loading' | 'recovery' | null>(null);
    readonly showAdminLink = input(false);
    constructor() { navigationLifecycle.created(); }
    ngOnDestroy() { navigationLifecycle.destroyed(); }
}


describe('AppShellComponent', () => {
    let component: AppShellComponent;
    let fixture: ComponentFixture<AppShellComponent>;

    const syncRoute = (url: string) => {
        mockRouter.url = url;
        component['syncCurrentRouteState']();
    };

    const mockAppAuthService = {
        user$: of<{ uid: string } | null>(null),
        authState$: new Subject<{ uid: string } | null>(),
    };

    const routerState: RouterStateFixture = { snapshot: { root: undefined } };

    const mockRouter = {
        events: new Subject(),
        navigate: vi.fn(),
        createUrlTree: vi.fn(),
        serializeUrl: vi.fn(),
        routerState,
        lastSuccessfulNavigation: {},
        url: '/'
    };

    const mockActivatedRoute = {
        snapshot: { data: {} }
    };

    const mockAppSideNavService = {
        setSidenav: vi.fn(),
        toggle: vi.fn(),
        closeIfOpen: vi.fn(),
    };

    const mockAppIconService = {
        registerIcons: vi.fn()
    };

    const mockDomSanitizer = {
        bypassSecurityTrustResourceUrl: vi.fn()
    };

    const mockRemoteConfigService = {
        maintenanceMode: signal(false),
        maintenanceMessage: signal(''),
        isLoading: signal(true),
    };

    const mockSeoService = {
        init: vi.fn()
    };

    const mockAnalyticsService = {
        setAnalyticsCollectionEnabled: vi.fn()
    };

    const mockThemeService = {
        getAppTheme: vi.fn().mockReturnValue(of(AppThemes.Normal)),
        applyBodyTheme: vi.fn(),
        setAppTheme: vi.fn(),
        themeChange$: new Subject()
    };

    const mockHapticsService = {
        selection: vi.fn()
    };

    const mockLocaleService = {
        reconcileAccountPreference: vi.fn()
    };


    const renderShellFixture = () => {
        fixture = TestBed.createComponent(AppShellComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    };

    const holdNavigationIdleWork = () => {
        let resumeIdle: () => void;
        vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
            resumeIdle = callback;

            return 1;
        });
        vi.stubGlobal('cancelIdleCallback', vi.fn());
        TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Playthrough });

        return () => resumeIdle();
    };

    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.removeItem('qsReturningUser');
        document.getElementById('qs-home-startup')?.remove();
    });

    beforeEach(async () => {
        navigationLifecycle.created.mockClear();
        navigationLifecycle.destroyed.mockClear();
        window.history.pushState({}, '', '/');
        mockRouter.events = new Subject();
        mockRouter.url = '/';
        mockRouter.routerState.snapshot.root = undefined;
        mockRouter.lastSuccessfulNavigation = {};
        mockThemeService.themeChange$ = new Subject();
        mockAppAuthService.user$ = of(null);
        mockAppAuthService.authState$ = new Subject();
        mockAppSideNavService.closeIfOpen.mockReset();
        mockHapticsService.selection.mockClear();
        mockLocaleService.reconcileAccountPreference.mockReset();

        await TestBed.configureTestingModule({
            declarations: [AppShellComponent, NavigationContentsFixture],
            imports: [
                DeferredLoadErrorComponent,
                MatSidenavModule,
                MatTabsModule,
                MatTooltipModule,
                NoopAnimationsModule,
                RouterTestingModule
            ],
            providers: [
                { provide: ActivitySendService, useValue: {} },
                { provide: AppAuthService, useValue: mockAppAuthService },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: AppSideNavService, useValue: mockAppSideNavService },
                { provide: AppIconService, useValue: mockAppIconService },
                { provide: DomSanitizer, useValue: mockDomSanitizer },
                { provide: AppRemoteConfigService, useValue: mockRemoteConfigService },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: SeoService, useValue: mockSeoService },
                { provide: AppThemeService, useValue: mockThemeService },
                { provide: AppLocaleService, useValue: mockLocaleService },
                {
                    provide: AppUserService, useValue: {
                        updateUserProperties: vi.fn().mockReturnValue(Promise.resolve()),
                        getSubscriptionRole: vi.fn().mockReturnValue(Promise.resolve('free')),
                        gracePeriodUntil: signal(null),
                        profileReadState: signal({ status: 'initializing' }),
                        getStartupDiagnostics: vi.fn().mockReturnValue({ activeStages: [], pendingProfileDocuments: [], lastFailedStage: null }),
                        isAdmin: vi.fn().mockReturnValue(Promise.resolve(false)),
                        hasIncompleteProfileReads: vi.fn().mockReturnValue(false)
                    }
                },
                {
                    provide: AppWhatsNewService, useValue: {
                        unreadCount: signal(0),
                        markAsRead: vi.fn(),
                        ensureChangelogsLoaded: vi.fn(),
                        setAdminMode: vi.fn()
                    }
                },
                { provide: AppUpdateService, useValue: { isUpdateAvailable: signal(false) } },
                {
                    provide: MatDialog, useValue: {
                        open: vi.fn()
                    }
                },
                { provide: AppHapticsService, useValue: mockHapticsService }
            ],
            schemas: [CUSTOM_ELEMENTS_SCHEMA]
        }).compileComponents();

    });

    it.each(['mat-bottom-sheet-container', 'dialog'])('sends Escape to %s before attempting to close the drawer on Android Back', kind => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const overlay = document.createElement('div');
        overlay.className = 'cdk-overlay-pane';
        const content = document.createElement(kind === 'dialog' ? 'div' : kind);

        if (kind === 'dialog') content.setAttribute('role', 'dialog');
        overlay.append(content);
        const escape = vi.fn();
        document.body.append(overlay);
        document.body.addEventListener('keydown', escape);

        try {
            const shell = TestBed.createComponent(AppShellComponent);
            shell.detectChanges();
            const back = new Event('qs-android-back', { cancelable: true });

            expect(window.dispatchEvent(back)).toBe(false);
            expect(escape).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'Escape', keyCode: 27 }));
            expect(mockAppSideNavService.closeIfOpen).not.toHaveBeenCalled();
            expect(mockRouter.navigate).not.toHaveBeenCalled();
        } finally {
            document.body.removeEventListener('keydown', escape);
            overlay.remove();
            platform.mockRestore();
        }
    });

    it.each(['', 'webkit'])('dismisses a popup before %s fullscreen and only then releases Back to history', prefix => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const element = prefix ? 'webkitFullscreenElement' : 'fullscreenElement';
        const exit = prefix ? 'webkitExitFullscreen' : 'exitFullscreen';
        const changed = prefix + 'fullscreenchange';
        const close = vi.fn().mockResolvedValue(undefined);
        const back = () => window.dispatchEvent(new Event('qs-android-back', { cancelable: true }));
        mockAppSideNavService.closeIfOpen.mockReturnValue(false);

        try {
            const shell = TestBed.createComponent(AppShellComponent);
            shell.detectChanges();
            Object.defineProperty(document, element, { value: document.body, configurable: true });
            Object.defineProperty(document, exit, { value: close, configurable: true });
            document.dispatchEvent(new Event(changed));
            const popup = TestBed.inject(BackLayers).register(() => popup());
            expect(back()).toBe(false);
            expect(close).not.toHaveBeenCalled();
            expect(back()).toBe(false);
            expect(back()).toBe(false);
            expect(close).toHaveBeenCalledOnce();
            Reflect.deleteProperty(document, element);
            document.dispatchEvent(new Event(changed));
            expect(back()).toBe(true);
        } finally {
            Reflect.deleteProperty(document, exit);
            Reflect.deleteProperty(document, element);
            platform.mockRestore();
        }
    });

    it('closes the drawer, then the newest transient view, then yields to Android history', () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const layers = TestBed.inject(BackLayers);
        const calls: string[] = [];
        const panel = layers.register(() => { calls.push('panel'); panel(); });
        const popup = layers.register(() => { calls.push('popup'); popup(); });
        const back = () => window.dispatchEvent(new Event('qs-android-back', { cancelable: true }));
        mockAppSideNavService.closeIfOpen.mockReturnValueOnce(true).mockReturnValue(false);

        try {
            const shell = TestBed.createComponent(AppShellComponent);
            shell.detectChanges();
            expect(back()).toBe(false);
            expect(calls).toEqual([]);
            expect(back()).toBe(false);
            expect(calls).toEqual(['popup']);
            expect(back()).toBe(false);
            expect(calls).toEqual(['popup', 'panel']);
            expect(back()).toBe(true);
        } finally { platform.mockRestore(); }
    });

    it('consumes Android Back for an open drawer and lets Android handle the next Back', () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        mockAppSideNavService.closeIfOpen.mockReturnValueOnce(true).mockReturnValueOnce(false);

        try {
            const shell = TestBed.createComponent(AppShellComponent);
            shell.detectChanges();

            expect(window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))).toBe(false);
            expect(window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))).toBe(true);
            expect(mockAppSideNavService.closeIfOpen).toHaveBeenCalledTimes(2);
            expect(mockRouter.navigate).not.toHaveBeenCalled();
        } finally {
            platform.mockRestore();
        }
    });

    it('leaves browser handling alone', () => {
        const shell = TestBed.createComponent(AppShellComponent);
        shell.detectChanges();

        expect(window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))).toBe(true);
        expect(mockAppSideNavService.closeIfOpen).not.toHaveBeenCalled();
    });

    const createPendingStartup = () => {
        window.history.pushState({}, '', '/dashboard');
        mockRouter.url = '/dashboard';
        const authUser = new Subject<any>();
        mockAppAuthService.user$ = authUser.asObservable();
        const pendingFixture = TestBed.createComponent(AppShellComponent);
        pendingFixture.detectChanges();

        return { pendingFixture, pendingComponent: pendingFixture.componentInstance, authUser };
    };

    it('replaces stalled startup with recovery at the deadline and reports it once', async () => {
        vi.useFakeTimers();
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const { pendingFixture, pendingComponent } = createPendingStartup();

        try {
            await vi.advanceTimersByTimeAsync(14_999);
            expect(pendingComponent.startupStalled()).toBe(false);
            expect(report).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            pendingFixture.detectChanges();
            expect(pendingFixture.nativeElement.querySelector('.qs-app-boot-screen')).toBeNull();
            expect(pendingFixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Loading is taking longer');
            expect(report).toHaveBeenCalledExactlyOnceWith('App startup stalled', {
                level: 'warning', tags: { startup_failure: 'timeout', profile_state: 'initializing', startup_stage: 'auth-state' },
                contexts: { accountStartup: { activeStages: [], pendingProfileDocuments: [], lastFailedStage: null } },
            });
            expect(pendingComponent.authState).toBeNull();
            await vi.advanceTimersByTimeAsync(120_000);
            expect(report).toHaveBeenCalledTimes(1);
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('keeps the branded startup screen until the restored account and route are ready', async () => {
        vi.useFakeTimers();
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();
        const startupScreen = () => pendingFixture.nativeElement.querySelector('.qs-app-boot-screen');

        try {
            const initialScreen = startupScreen();
            expect(initialScreen.querySelector('.qs-app-boot-mark').getAttribute('aria-hidden')).toBe('true');
            expect(initialScreen.querySelector('.qs-app-boot-brand').textContent).toBe('Quantified Self');
            expect(initialScreen.classList.contains('qs-app-boot-screen--pending')).toBe(true);
            await vi.advanceTimersByTimeAsync(2_000);
            authUser.next({ uid: 'u1' });
            pendingFixture.detectChanges();
            expect(startupScreen()).toBe(initialScreen);
            expect(pendingFixture.nativeElement.querySelector('.app-layout-wrapper').hasAttribute('inert')).toBe(true);
            expect(pendingComponent.showInitialLoader).toBe(true);

            mockRouter.events.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
            pendingFixture.detectChanges();
            expect(startupScreen()).toBeNull();
            expect(pendingFixture.nativeElement.querySelector('.app-layout-wrapper').hasAttribute('inert')).toBe(false);
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('keeps the original Android startup screen until the restored detail has a record outcome', () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const pending = signal(true);
        const workspace = vi.spyOn(TestBed.inject(ShellNavigationEffectsService), 'workspaceStartupPending').mockImplementation(pending);
        const screen = document.createElement('div');
        screen.id = ANDROID_STARTUP_SCREEN_ID;
        document.body.append(screen);
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            authUser.next({ uid: 'u1' });
            mockRouter.events.next(new NavigationEnd(1, '/user/u1/event/item', '/user/u1/event/item'));
            pendingFixture.detectChanges();
            expect(pendingComponent.showInitialLoader).toBe(true);
            expect(screen.isConnected).toBe(true);
            expect(pendingFixture.nativeElement.querySelector('.qs-loader-overlay')).toBeNull();
            expect(pendingFixture.nativeElement.querySelector('.app-layout-wrapper').hasAttribute('inert')).toBe(true);

            pending.set(false);
            pendingFixture.detectChanges();
            expect(pendingComponent.showInitialLoader).toBe(false);
            expect(screen.isConnected).toBe(false);
            expect(pendingFixture.nativeElement.querySelector('.app-layout-wrapper').hasAttribute('inert')).toBe(false);
        } finally { screen.remove(); pendingFixture.destroy(); workspace.mockRestore(); platform.mockRestore(); }
    });

    it('lets Dashboard replace a stalled optional restore without showing startup recovery first', async () => {
        vi.useFakeTimers();
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        const pending = signal(true);
        const shell = TestBed.inject(ShellNavigationEffectsService);
        const workspace = vi.spyOn(shell, 'workspaceStartupPending').mockImplementation(pending);
        const fallback = vi.spyOn(shell, 'fallbackFromWorkspaceRestore').mockReturnValueOnce(true);
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            authUser.next({ uid: 'u1' });
            mockRouter.events.next(new NavigationEnd(1, '/user/u1/event/item', '/user/u1/event/item'));
            await vi.advanceTimersByTimeAsync(15_000);
            expect(fallback).toHaveBeenCalledOnce();
            expect(pendingComponent.startupStalled()).toBe(false);
            pending.set(false);
            mockRouter.events.next(new NavigationEnd(2, '/dashboard', '/dashboard'));
            pendingFixture.detectChanges();
            expect(pendingComponent.showInitialLoader).toBe(false);
        } finally { pendingFixture.destroy(); workspace.mockRestore(); fallback.mockRestore(); platform.mockRestore(); vi.useRealTimers(); }
    });

    it('keeps the branded startup screen for a signed-out Dashboard visit until Login is ready', async () => {
        vi.useFakeTimers();
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, authUser } = createPendingStartup();

        try {
            await vi.advanceTimersByTimeAsync(300);
            pendingFixture.detectChanges();
            expect(pendingFixture.nativeElement.querySelector('.qs-app-boot-screen')).not.toBeNull();

            authUser.next(null);
            mockRouter.events.next(new NavigationEnd(1, '/dashboard', '/login'));
            pendingFixture.detectChanges();
            expect(pendingFixture.nativeElement.querySelector('.qs-loader-overlay')).toBeNull();
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('shows startup recovery when the initial route fails after authentication resolves', () => {
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const location = { href: new URL('/', window.location.href).href, replace: vi.fn(), reload: vi.fn() };
        vi.spyOn(TestBed.inject(AppWindowService), 'windowRef', 'get').mockReturnValue({ location } as unknown as Window);
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            authUser.next(null);
            mockRouter.events.next(new NavigationError(1, '/dashboard', new Error('Chunk failed')));
            pendingFixture.detectChanges();
            expect(pendingComponent.startupStalled()).toBe(true);
            expect(report).toHaveBeenCalledWith('App startup stalled', expect.objectContaining({
                tags: expect.objectContaining({ startup_failure: 'navigation-error', startup_stage: 'route-navigation' }),
            }));
            pendingFixture.nativeElement.querySelector('.startup-recovery button').click();
            expect(location.replace).toHaveBeenCalledExactlyOnceWith(window.location.href);
            expect(location.reload).not.toHaveBeenCalled();
        } finally { pendingFixture.destroy(); }
    });

    it('shows first-route recovery under the original Android wordmark and keeps the original retry URL', async () => {
        const location = { href: new URL('/', window.location.href).href, replace: vi.fn(), reload: vi.fn() };
        vi.spyOn(TestBed.inject(AppWindowService), 'windowRef', 'get').mockReturnValue({ location } as unknown as Window);
        const screen = document.createElement('div');
        screen.id = ANDROID_STARTUP_SCREEN_ID;
        screen.className = 'qs-app-boot-screen qs-app-boot-screen--pending qs-android-startup-overlay';
        screen.innerHTML = '<span class="qs-app-boot-brand">Quantified Self</span><p class="qs-android-startup-message">Starting Quantified Self…</p>';
        const wordmark = screen.firstElementChild;
        document.body.append(screen);
        mockRouter.lastSuccessfulNavigation = null;
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            authUser.next(null);
            mockRouter.events.next(new NavigationError(1, '/dashboard', new Error('Chunk failed')));
            pendingFixture.detectChanges();

            expect(document.getElementById(ANDROID_STARTUP_SCREEN_ID)).toBe(screen);
            expect(screen.firstElementChild).toBe(wordmark);
            expect(screen.classList.contains('qs-device-startup')).toBe(true);
            expect(screen.querySelector('.qs-android-startup-message')).toBeNull();
            expect(screen.querySelector('[role="alert"] h1').textContent.trim()).toBe('Couldn’t finish startup');
            const retry = screen.querySelector('button');
            expect(retry.textContent.trim()).toBe('Retry');
            retry.click();
            pendingFixture.detectChanges();
            expect(retry.disabled).toBe(true);
            expect(location.replace).toHaveBeenCalledExactlyOnceWith(window.location.href);
            expect(mockHapticsService.selection).toHaveBeenCalledOnce();

            mockRouter.events.next(new NavigationEnd(2, '/dashboard', '/dashboard'));
            pendingFixture.detectChanges();
            await pendingFixture.whenStable();
            expect(pendingComponent.showInitialLoader).toBe(false);
            expect(screen.isConnected).toBe(false);
        } finally { pendingFixture.destroy(); screen.remove(); }
    });

    it.each(['before', 'after'])('accepts late auth %s the startup deadline without a reload', async timing => {
        vi.useFakeTimers();
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            await vi.advanceTimersByTimeAsync(timing === 'before' ? 14_999 : 15_000);
            authUser.next(null);
            pendingFixture.detectChanges();
            expect(pendingComponent.startupStalled()).toBe(false);
            expect(pendingComponent.showInitialLoader).toBe(false);
            expect(pendingComponent.authState).toBe(false);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(report).toHaveBeenCalledTimes(timing === 'before' ? 0 : 1);
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('attaches the pending startup stage and document types to a stalled-shell report', async () => {
        vi.useFakeTimers();
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});

        const diagnostic = { elapsedMs: 15_000, activeStages: ['profile-listener'] as const,
            activeStageElapsedMs: { 'profile-listener': 10_000 }, completedStageMs: { 'auth-token': 200 },
            pendingProfileDocuments: ['settings'] as const, lastFailedStage: null };

        vi.spyOn(TestBed.inject(AppUserService), 'getStartupDiagnostics').mockReturnValue({ ...diagnostic,
            activeStages: [...diagnostic.activeStages], pendingProfileDocuments: [...diagnostic.pendingProfileDocuments] });
        const { pendingFixture } = createPendingStartup();

        try {
            await vi.advanceTimersByTimeAsync(15_000);
            expect(report).toHaveBeenCalledWith('App startup stalled', expect.objectContaining({
                tags: expect.objectContaining({ startup_stage: 'profile-listener' }),
                contexts: { accountStartup: diagnostic },
            }));
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('opens a late authenticated session without discarding it or writing account data', async () => {
        vi.useFakeTimers();
        vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            await vi.advanceTimersByTimeAsync(15_000);
            authUser.next({ uid: 'u1', acceptedPrivacyPolicy: true, acceptedDataPolicy: true,
                acceptedTos: true, onboardingCompleted: true, hasSubscribedOnce: true });
            pendingFixture.detectChanges();
            expect(pendingComponent.startupStalled()).toBe(false);
            expect(pendingComponent.authState).toBe(true);
            expect(pendingComponent.currentUser?.uid).toBe('u1');
            expect(TestBed.inject(AppUserService).updateUserProperties).not.toHaveBeenCalled();
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('keeps public content visible when authentication is pending', async () => {
        vi.useFakeTimers();
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        mockAppAuthService.user$ = new Subject<{ uid: string } | null>().asObservable();
        const publicFixture = TestBed.createComponent(AppShellComponent);
        publicFixture.detectChanges();

        try {
            await vi.advanceTimersByTimeAsync(30_000);
            expect(publicFixture.componentInstance.startupStalled()).toBe(false);
            expect(publicFixture.componentInstance.showInitialLoader).toBe(false);
            expect(report).not.toHaveBeenCalled();
        } finally { publicFixture.destroy(); vi.useRealTimers(); }
    });

    function startReturningVisit() {
        localStorage.setItem('qsReturningUser', '1');
        const screen = document.createElement('div');
        screen.id = 'qs-home-startup';
        document.body.append(screen);
        const users = new Subject<{ uid: string } | null>();
        mockAppAuthService.user$ = users.asObservable();
        renderShellFixture();

        return { users, screen };
    }

    it('holds the returning visit through home navigation and profile loading until Dashboard opens', () => {
        const { users, screen } = startReturningVisit();
        mockRouter.events.next(new NavigationEnd(1, '/', '/'));
        expect(screen.isConnected).toBe(true);
        expect(component.showInitialLoader).toBe(false);
        users.next({ uid: 'synthetic' });
        mockRouter.events.next(new NavigationStart(2, '/dashboard'));
        expect(screen.isConnected).toBe(true);
        mockRouter.url = '/dashboard';
        mockRouter.events.next(new NavigationEnd(2, '/dashboard', '/dashboard'));
        expect(screen.isConnected).toBe(false);
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('sets only a visual hint after a confirmed user and removes it on sign-out', () => {
        const users = new Subject<{ uid: string } | null>();
        mockAppAuthService.user$ = users.asObservable();
        renderShellFixture();
        mockAppAuthService.authState$.next({ uid: 'synthetic' });
        expect(localStorage.getItem('qsReturningUser')).toBeNull();
        users.next({ uid: 'synthetic' });
        expect(localStorage.getItem('qsReturningUser')).toBe('1');
        expect(document.getElementById('qs-home-startup')).toBeNull();
        mockAppAuthService.authState$.next(null);
        users.next(null);
        expect(localStorage.getItem('qsReturningUser')).toBeNull();
    });

    it('reveals home on a failed profile read but keeps the hint until Firebase confirms sign-out', () => {
        const { users, screen } = startReturningVisit();
        mockAppAuthService.authState$.next({ uid: 'synthetic' });
        users.next(null);
        expect(screen.isConnected).toBe(false);
        expect(localStorage.getItem('qsReturningUser')).toBe('1');

        // The profile stream deduplicates consecutive null results.
        mockAppAuthService.authState$.next(null);
        expect(localStorage.getItem('qsReturningUser')).toBeNull();
    });

    it('clears a stale hint and immediately reveals home when the session has expired', () => {
        const { screen } = startReturningVisit();
        mockAppAuthService.authState$.next(null);
        expect(localStorage.getItem('qsReturningUser')).toBeNull();
        expect(screen.isConnected).toBe(false);
    });

    it.each(['error', 'complete', 'navigation error', 'destroy'])('reveals home on %s', outcome => {
        const { users, screen } = startReturningVisit();

        switch (outcome) {
            case 'error': users.error(new Error('Unavailable')); break;
            case 'complete': users.complete(); break;
            case 'navigation error': mockRouter.events.next(new NavigationError(2, '/dashboard', new Error('Failed'))); break;
            case 'destroy': fixture.destroy(); break;
        }

        expect(screen.isConnected).toBe(false);
        expect(component.startupStalled()).toBe(false);
    });

    it('keeps session and visibility updates working when hint writes are blocked', () => {
        const { users, screen } = startReturningVisit();
        const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Blocked'); });
        const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('Blocked'); });

        try {
            mockAppAuthService.authState$.next({ uid: 'synthetic' });
            users.next({ uid: 'synthetic' });
            expect(component.authState).toBe(true);
            expect(set).toHaveBeenCalledWith('qsReturningUser', '1');
            mockAppAuthService.authState$.next(null);
            users.next(null);
            expect(remove).toHaveBeenCalledWith('qsReturningUser');
            expect(component.authState).toBe(false);
            expect(screen.isConnected).toBe(false);
        } finally { set.mockRestore(); remove.mockRestore(); }
    });

    it('does not save a web startup hint in the packaged Android app', () => {
        const platform = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

        try {
            mockAppAuthService.user$ = of({ uid: 'synthetic' });
            renderShellFixture();
            expect(localStorage.getItem('qsReturningUser')).toBeNull();
        } finally { platform.mockRestore(); }
    });

    it.each(['error', 'complete'])('shows startup recovery when the user stream ends with %s before emitting', end => {
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const { pendingFixture, pendingComponent, authUser } = createPendingStartup();

        try {
            if (end === 'error') authUser.error(new Error('stream failed'));
            else authUser.complete();
            pendingFixture.detectChanges();
            expect(pendingComponent.startupStalled()).toBe(true);
            expect(report).toHaveBeenCalledTimes(1);
        } finally { pendingFixture.destroy(); }
    });

    it('cancels the startup deadline on destruction', async () => {
        vi.useFakeTimers();
        const report = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => {});
        const { pendingFixture } = createPendingStartup();
        pendingFixture.destroy();

        try {
            await vi.advanceTimersByTimeAsync(120_000);
            expect(report).not.toHaveBeenCalled();
        } finally { vi.useRealTimers(); }
    });

    it('keeps recovery usable if telemetry throws and guards explicit reload clicks', async () => {
        vi.useFakeTimers();
        vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => { throw new Error('telemetry blocked'); });
        const reload = vi.fn();
        const { pendingFixture, pendingComponent } = createPendingStartup();
        vi.spyOn(TestBed.inject(AppWindowService), 'windowRef', 'get').mockReturnValue({
            location: { href: window.location.href, reload }
        } as unknown as Window);

        try {
            await vi.advanceTimersByTimeAsync(15_000);
            pendingFixture.detectChanges();
            const button = pendingFixture.nativeElement.querySelector('button');
            button.click();
            pendingFixture.detectChanges();
            button.click();
            expect(reload).toHaveBeenCalledTimes(1);
            expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
            expect(button.disabled).toBe(true);
            expect(button.textContent).toContain('Reloading');
            await vi.advanceTimersByTimeAsync(5_000);
            pendingFixture.detectChanges();
            expect(button.disabled).toBe(false);
            expect(pendingComponent.startupStalled()).toBe(true);
        } finally { pendingFixture.destroy(); vi.useRealTimers(); }
    });

    it('should create', () => {
        renderShellFixture();
        expect(component).toBeTruthy();
    });

    it('should initialize analytics service', () => {
        renderShellFixture();
        expect(component['analyticsService']).toBeTruthy();
    });

    it('reconciles the regional format when an authenticated account hydrates', () => {
        const user = { uid: 'locale-user', settings: { appSettings: { formatLocale: 'fr-FR' } } };
        mockLocaleService.reconcileAccountPreference.mockReset();
        mockAppAuthService.user$ = of(user);

        const authenticatedFixture = TestBed.createComponent(AppShellComponent);
        authenticatedFixture.detectChanges();

        expect(mockLocaleService.reconcileAccountPreference).toHaveBeenCalledWith(user);
        authenticatedFixture.destroy();
    });

    it('should keep prerendered public startup pages visible while browser auth resolves', () => {
        window.history.pushState({}, '', '/features/ai-insights');

        const publicFixture = TestBed.createComponent(AppShellComponent);
        const publicComponent = publicFixture.componentInstance;

        expect(publicComponent.authState).toBeNull();
        expect(publicComponent.showInitialLoader).toBe(false);

        publicFixture.destroy();
    });

    it('should keep the workout file analyzer public startup page visible while browser auth resolves', () => {
        window.history.pushState({}, '', '/features/fit-gpx-tcx-file-analyzer');

        const publicFixture = TestBed.createComponent(AppShellComponent);
        const publicComponent = publicFixture.componentInstance;

        expect(publicComponent.authState).toBeNull();
        expect(publicComponent.showInitialLoader).toBe(false);

        publicFixture.destroy();
    });

    it('should keep compare routes neutral while browser auth resolves', () => {
        window.history.pushState({}, '', '/tools/compare');

        const compareFixture = TestBed.createComponent(AppShellComponent);
        const compareComponent = compareFixture.componentInstance;

        expect(compareComponent.authState).toBeNull();
        expect(compareComponent.showInitialLoader).toBe(false);
        expect(compareComponent.renderPublicShellWhileAuthPending).toBe(true);

        compareFixture.destroy();
    });

    it('should keep saved comparisons neutral while browser auth resolves', () => {
        window.history.pushState({}, '', '/tools/compare/saved');

        const publicFixture = TestBed.createComponent(AppShellComponent);
        const publicComponent = publicFixture.componentInstance;

        expect(publicComponent.authState).toBeNull();
        expect(publicComponent.showInitialLoader).toBe(false);
        expect(publicComponent.renderPublicShellWhileAuthPending).toBe(true);

        publicFixture.destroy();
    });

    it('keeps the public shell mounted when the router starts at home or moves to another public page', () => {
        window.history.pushState({}, '', '/tools/compare');

        const compareFixture = TestBed.createComponent(AppShellComponent);
        const compareComponent = compareFixture.componentInstance;
        mockRouter.url = '/features/fit-gpx-tcx-file-analyzer';

        compareComponent['syncCurrentRouteState']();

        expect(compareComponent.renderPublicShellWhileAuthPending).toBe(true);
        compareFixture.detectChanges();
        expect(compareFixture.nativeElement.querySelector('router-outlet')).not.toBeNull();

        compareFixture.destroy();
    });

    it('should leave compare auth-pending shell mode after auth resolves', () => {
        window.history.pushState({}, '', '/tools/compare');

        const compareFixture = TestBed.createComponent(AppShellComponent);
        const compareComponent = compareFixture.componentInstance;

        expect(compareComponent.renderPublicShellWhileAuthPending).toBe(true);

        compareFixture.detectChanges();

        expect(compareComponent.authState).toBe(false);
        expect(compareComponent.renderPublicShellWhileAuthPending).toBe(false);

        compareFixture.destroy();
    });

    it('should keep the initial loader behavior for private startup routes', () => {
        window.history.pushState({}, '', '/dashboard');

        const privateFixture = TestBed.createComponent(AppShellComponent);
        const privateComponent = privateFixture.componentInstance;

        expect(privateComponent.authState).toBeNull();
        expect(privateComponent.showInitialLoader).toBe(true);

        privateFixture.destroy();
    });

    it('should show navigation for free users on subscriptions page', () => {
        renderShellFixture();
        // Mock user as free
        component['currentUser'] = { stripeRole: undefined };
        component.onboardingCompleted = true;

        // Mock router URL
        mockRouter.url = '/subscriptions';

        expect(component.showNavigation()).toBe(true);
    });

    it('should show navigation for free users on dashboard', () => {
        renderShellFixture();
        // Mock user as free
        component['currentUser'] = { stripeRole: undefined };
        component.onboardingCompleted = true;

        // Mock router URL
        mockRouter.url = '/dashboard';

        expect(component.showNavigation()).toBe(true);
    });

    it('should show navigation for basic users on subscriptions page', () => {
        renderShellFixture();
        // Mock user as basic
        component['currentUser'] = { stripeRole: 'basic' };
        component.onboardingCompleted = true;

        // Mock router URL
        mockRouter.url = '/subscriptions';

        expect(component.showNavigation()).toBe(true);
    });

    it('should include grace period banner component', () => {
        renderShellFixture();
        fixture.detectChanges();
        const bannerComponent = fixture.nativeElement.querySelector('app-grace-period-banner');
        expect(bannerComponent).toBeTruthy();
    });

    it('keeps workspace offsets below a wrapped header and the existing banner', () => {
        renderShellFixture(); component.onboardingCompleted = true;
        component.onBannerHeightChanged(24); component.onHeaderHeightChanged(112); fixture.detectChanges();
        expect(component.layoutTopOffsetPx).toBe(136);
        expect(component.visibleTopOffsetPx).toBe(136);
        component.headerHidden = true; expect(component.visibleTopOffsetPx).toBe(24);
        component.onHeaderHeightChanged(NaN); component.onHeaderHeightChanged(0);
        expect(component.layoutTopOffsetPx).toBe(136);
    });

    it('should expose layout css variables based on banner height', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.onBannerHeightChanged(36);
        fixture.detectChanges();

        const expectedTopOffsetPx = `${component.bannerHeight + APP_SHELL_HEADER_HEIGHT_PX}px`;
        const wrapper = optionalTestElement(fixture.nativeElement.querySelector('.app-layout-wrapper'), HTMLElement);
        const scrollContent = optionalTestElement(fixture.nativeElement.querySelector('.app-shell-scroll-content'), HTMLElement);
        expect(wrapper).toBeTruthy();
        expect(scrollContent).toBeTruthy();
        expect(component.layoutTopOffsetPx).toBe(component.bannerHeight + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.effectiveTopOffsetPx).toBe(component.bannerHeight + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.visibleTopOffsetPx).toBe(component.bannerHeight + APP_SHELL_HEADER_HEIGHT_PX);
        expect(wrapper?.style.getPropertyValue('--qs-layout-top-offset')).toBe(expectedTopOffsetPx);
        expect(wrapper?.style.getPropertyValue('--qs-effective-top-offset')).toBe(expectedTopOffsetPx);
        expect(wrapper?.style.getPropertyValue('--qs-visible-top-offset')).toBe(expectedTopOffsetPx);
        expect(wrapper?.style.getPropertyValue('--qs-banner-height')).toBe('36px');
        expect(scrollContent?.style.paddingTop).toBe(expectedTopOffsetPx);
    });

    it('should expose zero effective top offset when onboarding is not completed', () => {
        renderShellFixture();
        component.onboardingCompleted = false;
        component.onBannerHeightChanged(36);
        fixture.detectChanges();

        const wrapper = optionalTestElement(fixture.nativeElement.querySelector('.app-layout-wrapper'), HTMLElement);
        const scrollContent = optionalTestElement(fixture.nativeElement.querySelector('.app-shell-scroll-content'), HTMLElement);
        expect(wrapper).toBeTruthy();
        expect(scrollContent).toBeTruthy();
        expect(wrapper?.style.getPropertyValue('--qs-layout-top-offset')).toBe('0px');
        expect(wrapper?.style.getPropertyValue('--qs-effective-top-offset')).toBe('0px');
        expect(wrapper?.style.getPropertyValue('--qs-visible-top-offset')).toBe('0px');
        expect(wrapper?.style.getPropertyValue('--qs-banner-height')).toBe('0px');
        expect(scrollContent?.style.paddingTop).toBe('0px');
    });

    it('should hide header after scrolling beyond threshold', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.bannerHeight = 24;
        component.headerHidden = false;
        component['lastShellScrollTop'] = 0;

        component['updateHeaderVisibilityFromScroll'](90);

        expect(component.headerHidden).toBe(true);
        expect(component.layoutTopOffsetPx).toBe(24 + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.effectiveTopOffsetPx).toBe(24 + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.visibleTopOffsetPx).toBe(24);
    });

    it('should reveal header again near the top of the page', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.headerHidden = true;
        component['lastShellScrollTop'] = 90;

        component['updateHeaderVisibilityFromScroll'](24);

        expect(component.headerHidden).toBe(false);
        expect(component.layoutTopOffsetPx).toBe(APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.effectiveTopOffsetPx).toBe(APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.visibleTopOffsetPx).toBe(APP_SHELL_HEADER_HEIGHT_PX);
    });

    it('should keep the content top offsets stable when the header is hidden', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.bannerHeight = 18;
        component.headerHidden = false;

        const visibleOffset = component.layoutTopOffsetPx;

        component.headerHidden = true;

        expect(visibleOffset).toBe(18 + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.layoutTopOffsetPx).toBe(18 + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.effectiveTopOffsetPx).toBe(18 + APP_SHELL_HEADER_HEIGHT_PX);
        expect(component.visibleTopOffsetPx).toBe(18);
    });

    it('should ignore small scroll deltas once threshold is crossed', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.headerHidden = false;
        component['lastShellScrollTop'] = 60;
        component['headerVisibilityAnchorScrollTop'] = 60;

        component['updateHeaderVisibilityFromScroll'](61);
        expect(component.headerHidden).toBe(false);

        component['updateHeaderVisibilityFromScroll'](85);
        expect(component.headerHidden).toBe(true);
    });

    it('should require sustained upward scrolling before revealing the header again', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.headerHidden = true;
        component['lastShellScrollTop'] = 120;
        component['headerVisibilityAnchorScrollTop'] = 120;

        component['updateHeaderVisibilityFromScroll'](119);
        expect(component.headerHidden).toBe(true);

        component['updateHeaderVisibilityFromScroll'](95);
        expect(component.headerHidden).toBe(false);
    });

    it('should ignore nested scroll containers when tracking header visibility globally', () => {
        renderShellFixture();
        component.onboardingCompleted = true;
        component.headerHidden = false;
        component['lastShellScrollTop'] = 0;
        fixture.detectChanges();

        const shellScroller = optionalTestElement(fixture.nativeElement.querySelector('.app-sidenav-container .mat-drawer-content'), HTMLElement);
        expect(shellScroller).toBeTruthy();

        const nestedPanel = document.createElement('div');
        nestedPanel.className = 'nested-scroll-panel';
        nestedPanel.scrollTop = 120;
        shellScroller?.appendChild(nestedPanel);

        nestedPanel.dispatchEvent(new Event('scroll', { bubbles: true }));

        expect(component.headerHidden).toBe(false);
    });

    it('should use window scroll as a fallback when no shell scroller is registered', () => {
        renderShellFixture();
        const originalScrollY = window.scrollY;

        component.onboardingCompleted = true;
        component.headerHidden = false;
        component['lastShellScrollTop'] = 0;
        component['currentSidenavContainer'] = null;

        Object.defineProperty(window, 'scrollY', {
            configurable: true,
            value: 120
        });

        window.dispatchEvent(new Event('scroll'));

        expect(component.headerHidden).toBe(true);

        Object.defineProperty(window, 'scrollY', {
            configurable: true,
            value: originalScrollY
        });
    });

    it('should reveal the header when navigating to onboarding even if the shell scroller is still offset', () => {
        renderShellFixture();
        component['currentUser'] = {
            uid: 'u1',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true,
            acceptedTos: true,
            stripeRole: 'pro',
            onboardingCompleted: true
        };
        component.headerHidden = true;
        component['lastShellScrollTop'] = 120;
        fixture.detectChanges();

        const shellScroller = optionalTestElement(fixture.nativeElement.querySelector('.app-sidenav-container .mat-drawer-content'), HTMLElement);
        expect(shellScroller).toBeTruthy();

        if (shellScroller) {
            shellScroller.scrollTop = 120;
        }

        syncRoute('/onboarding/profile');
        (mockRouter.events as Subject<any>).next(new NavigationEnd(1, '/onboarding/profile', '/onboarding/profile'));

        expect(component.isOnboardingRoute).toBe(true);
        expect(component.showNavigation()).toBe(true);
        expect(component.headerHidden).toBe(false);
    });

    it('should return true for isDashboardRoute when url includes dashboard', () => {
        renderShellFixture();
        syncRoute('/dashboard');
        expect(component.isDashboardRoute).toBe(true);
    });

    it('should return true for isLoginRoute when url includes login', () => {
        renderShellFixture();
        syncRoute('/login');
        expect(component.isLoginRoute).toBe(true);
    });

    it('should return true for isAdminRoute when url includes admin', () => {
        renderShellFixture();
        syncRoute('/admin');
        expect(component.isAdminRoute).toBe(true);
    });

    it('should return true for isHomeRoute when url is /', () => {
        renderShellFixture();
        syncRoute('/');
        expect(component.isHomeRoute).toBe(true);
    });

    it('should return true for isHomeRoute when url is /?param=value', () => {
        renderShellFixture();
        syncRoute('/?param=value');
        expect(component.isHomeRoute).toBe(true);
    });

    it('should return false for isHomeRoute when url is /dashboard', () => {
        renderShellFixture();
        syncRoute('/dashboard');
        expect(component.isHomeRoute).toBe(false);
    });

    it('starts activity delivery tracking on sign-in and reuses it across account changes', async () => {
        const users = new Subject<{ uid: string } | null>();
        mockAppAuthService.user$ = users;
        const startTracking = vi.fn(() => ({}));
        TestBed.overrideProvider(ActivitySendService, { useFactory: startTracking });
        renderShellFixture();
        users.next(null);
        await vi.dynamicImportSettled();
        expect(startTracking).not.toHaveBeenCalled();

        users.next({ uid: 'first' });
        await vi.waitFor(() => expect(startTracking).toHaveBeenCalledTimes(1));
        users.next(null);
        users.next({ uid: 'second' });
        await vi.dynamicImportSettled();
        expect(startTracking).toHaveBeenCalledTimes(1);
    });

    it('skips activity delivery tracking if the user signs out while it loads', async () => {
        mockAppAuthService.user$ = of({ uid: 'first' }, null);
        const startTracking = vi.fn(() => ({}));
        TestBed.overrideProvider(ActivitySendService, { useFactory: startTracking });
        renderShellFixture();
        await vi.dynamicImportSettled();
        expect(startTracking).not.toHaveBeenCalled();
    });

    it('should expose showUploadActivities only on dashboard with user', () => {
        renderShellFixture();
        syncRoute('/dashboard');
        component['currentUser'] = { uid: 'u1' };
        expect(component.showUploadActivities()).toBe(true);

        syncRoute('/subscriptions');
        expect(component.showUploadActivities()).toBe(false);
    });

    it('leaves preferences to the owner Dashboard even when unit setup is unfinished', async () => {
        TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Manual });
        renderShellFixture();
        component['currentUser'] = {
            uid: 'u1', onboardingCompleted: true, acceptedTos: true, acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true, settings: { appSettings: { unitSetupCompleted: false } }
        };

        for (const route of ['/onboarding', '/subscriptions?setup=analyze', '/services?setup=analyze',
            '/services', '/services?setup=sync', '/tools/compare', '/tools/compare/saved', '/training', '/calendar',
            '/activities', '/health', '/routes', '/mytracks', '/dashboard']) {
            syncRoute(route);
            fixture.detectChanges();

            for (const block of await fixture.getDeferBlocks()) await block.render(DeferBlockState.Complete);

            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-preferences-setup'), route).toBeNull();
        }
    });

    it('renders home during maintenance when the browser denies storage reads', async () => {
        const fetch = vi.spyOn(remoteConfig, 'fetchAndActivate').mockResolvedValue(true);

        const readConfig = vi.spyOn(remoteConfig, 'getString').mockImplementation((_config, key) =>
            key === 'dev_enabled' ? 'true' : '');

        const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new DOMException('Denied', 'SecurityError');
        });

        try {
            TestBed.configureTestingModule({
                providers: [
                    AppRemoteConfigService,
                    { provide: RemoteConfig, useValue: { settings: {} } },
                    APP_STORAGE_PROVIDER,
                ],
            });
            const config = TestBed.inject(AppRemoteConfigService);
            await vi.waitFor(() => expect(config.configLoaded()).toBe(true));
            renderShellFixture();
            expect(read).toHaveBeenCalledWith('bypass_maintenance');
            expect(fixture.nativeElement.querySelector('router-outlet')).not.toBeNull();
            expect(fixture.nativeElement.querySelector('app-maintenance')).toBeNull();

            syncRoute('/#home-plans');
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('router-outlet')).not.toBeNull();

            syncRoute('/dashboard');
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-maintenance')).not.toBeNull();
        } finally {
            read.mockRestore();
            readConfig.mockRestore();
            fetch.mockRestore();
        }
    });

    it('should place the impersonation banner inside the maintenance branch', () => {
        renderShellFixture();
        syncRoute('/dashboard');
        mockRemoteConfigService.maintenanceMode.set(true);
        fixture.detectChanges();

        const banners = fixture.nativeElement.querySelectorAll('app-impersonation-banner');
        expect(banners).toHaveLength(1);
    });

    it('should return unread whats-new count from service signal', () => {
        renderShellFixture();
        expect(component.unreadWhatsNewCount).toBe(0);
    });

    it('passes live app update availability to the header independently of release notes', () => {
        renderShellFixture();
        const header = fixture.nativeElement.querySelector('app-shell-header');
        const available = TestBed.inject(AppUpdateService).isUpdateAvailable;
        expect(header.isUpdateAvailable).toBe(false);
        available.set(true);
        fixture.detectChanges();
        expect(header.isUpdateAvailable).toBe(true);
        expect(header.unreadWhatsNewCount).toBe(0);
        available.set(false);
        fixture.detectChanges();
        expect(header.isUpdateAvailable).toBe(false);
    });

    it('updates the displayed context only after successful navigation, including redirects', () => {
        TestBed.overrideProvider(AppRemoteConfigService, { useValue: { ...mockRemoteConfigService, maintenanceMode: signal(false) } });

        const route = (shellHeader: string[]) => ({
            routeConfig: { data: { shellHeader } }, outlet: 'primary', children: [], queryParamMap: { get: () => null },
        });

        mockRouter.routerState.snapshot.root = route(['Dashboard']);
        renderShellFixture();
        const header = () => fixture.nativeElement.querySelector('app-shell-header');
        expect(header().context).toEqual({ parents: [], title: 'Dashboard' });

        mockRouter.events.next(new NavigationStart(1, '/tools/compare/saved'));
        fixture.detectChanges();
        expect(header().context).toEqual({ parents: [], title: 'Dashboard' });

        mockRouter.routerState.snapshot.root = route(['Tools', 'Compare', 'Saved comparisons']);
        mockRouter.url = '/tools/compare/saved';
        mockRouter.events.next(new NavigationEnd(1, '/redirect', mockRouter.url));
        fixture.detectChanges();
        expect(component.headerContext()).toEqual({ parents: ['Tools', 'Compare'], title: 'Saved comparisons' });
        expect(header().context).toEqual(component.headerContext());
    });

    it('should navigate to dashboard on logo click when authenticated', () => {
        renderShellFixture();
        component.authState = true;
        component.onLogoClick();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/dashboard']);
    });

    it('should navigate home on logo click when unauthenticated', () => {
        renderShellFixture();
        component.authState = false;
        component.onLogoClick();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/']);
    });

    it('leaves closed navigation contents unconstructed during public startup', () => {
        const resumeIdle = holdNavigationIdleWork();
        renderShellFixture();
        expect(fixture.debugElement.query(By.directive(MatSidenav))).toBeTruthy();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBeNull();
        expect(navigationLifecycle.created).not.toHaveBeenCalled();
        fixture.destroy();
        resumeIdle();
        expect(navigationLifecycle.destroyed).not.toHaveBeenCalled();
        expect(navigationLifecycle.created).not.toHaveBeenCalled();
    });
    it('renders explicit navigation recovery when the deferred view fails', async () => {
        TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Manual });
        const capture = vi.spyOn(TestBed.inject(LoggerService), 'captureMessage').mockImplementation(() => undefined);
        renderShellFixture();
        const [block] = await fixture.getDeferBlocks();
        await block.render(DeferBlockState.Error); fixture.detectChanges();
        expect(fixture.debugElement.query(By.directive(DeferredLoadErrorComponent))).toBeTruthy();
        expect(fixture.nativeElement.querySelector('mat-sidenav').textContent).toContain("Navigation couldn't load");
        expect(capture).toHaveBeenCalledWith('Deferred content failed to load', expect.objectContaining({
            tags: { operation: 'deferred-load', area: 'navigation' },
        }));
    });

    it('constructs navigation on first open and retains the same contents through close/reopen', async () => {
        holdNavigationIdleWork();
        renderShellFixture();
        const drawer = fixture.debugElement.query(By.directive(MatSidenav)).componentInstance as MatSidenav;
        expect(navigationLifecycle.created).not.toHaveBeenCalled();
        const open = drawer.open();
        fixture.detectChanges();
        await fixture.whenStable();
        await open;
        fixture.detectChanges();
        const contents = fixture.nativeElement.querySelector('app-sidenav');
        expect(contents?.textContent).toContain('Navigation contents');
        expect(navigationLifecycle.created).toHaveBeenCalledOnce();
        const close = drawer.close();
        fixture.detectChanges();
        await fixture.whenStable();
        await close;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBe(contents);
        expect(navigationLifecycle.destroyed).not.toHaveBeenCalled();
        const reopen = drawer.open();
        fixture.detectChanges();
        await fixture.whenStable();
        await reopen;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBe(contents);
        expect(navigationLifecycle.created).toHaveBeenCalledOnce();
        fixture.destroy();
        expect(navigationLifecycle.destroyed).toHaveBeenCalledOnce();
    });

    it('prepares closed navigation during idle time and reuses it when opened', async () => {
        const resumeIdle = holdNavigationIdleWork();
        renderShellFixture();
        const drawer = fixture.debugElement.query(By.directive(MatSidenav)).componentInstance as MatSidenav;
        expect(navigationLifecycle.created).not.toHaveBeenCalled();
        resumeIdle();
        await fixture.whenStable();
        fixture.detectChanges();
        const contents = fixture.nativeElement.querySelector('app-sidenav');
        expect(contents?.textContent).toContain('Navigation contents');
        expect(drawer.opened).toBe(false);
        expect(navigationLifecycle.created).toHaveBeenCalledOnce();
        const open = drawer.open();
        fixture.detectChanges();
        await fixture.whenStable();
        await open;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBe(contents);
        expect(navigationLifecycle.created).toHaveBeenCalledOnce();
    });

    it('cancels pending menu preparation when onboarding removes navigation', async () => {
        const resumeIdle = holdNavigationIdleWork();
        renderShellFixture();
        component.onboardingCompleted = false;
        fixture.detectChanges();
        resumeIdle();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.debugElement.query(By.directive(MatSidenav))).toBeNull();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBeNull();
        expect(navigationLifecycle.created).not.toHaveBeenCalled();

        component.onboardingCompleted = true;
        fixture.detectChanges();
        const drawer = fixture.debugElement.query(By.directive(MatSidenav)).componentInstance as MatSidenav;
        expect(mockAppSideNavService.setSidenav).toHaveBeenLastCalledWith(drawer);
        const open = drawer.open();
        fixture.detectChanges();
        await fixture.whenStable();
        await open;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBeTruthy();
        expect(navigationLifecycle.created).toHaveBeenCalledOnce();
    });

    it('replaces a prepared menu after onboarding without retaining its old view', async () => {
        const resumeIdle = holdNavigationIdleWork();
        renderShellFixture();
        resumeIdle();
        await fixture.whenStable();
        fixture.detectChanges();
        const previousContents = fixture.nativeElement.querySelector('app-sidenav');
        expect(previousContents).toBeTruthy();

        component.onboardingCompleted = false;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-sidenav')).toBeNull();
        expect(navigationLifecycle.destroyed).toHaveBeenCalledOnce();

        component.onboardingCompleted = true;
        fixture.detectChanges();
        const drawer = fixture.debugElement.query(By.directive(MatSidenav)).componentInstance as MatSidenav;
        expect(mockAppSideNavService.setSidenav).toHaveBeenLastCalledWith(drawer);
        const open = drawer.open();
        fixture.detectChanges();
        await fixture.whenStable();
        await open;
        fixture.detectChanges();
        const currentContents = fixture.nativeElement.querySelector('app-sidenav');
        expect(currentContents).toBeTruthy();
        expect(currentContents).not.toBe(previousContents);
        expect(navigationLifecycle.created).toHaveBeenCalledTimes(2);
        fixture.destroy();
        expect(navigationLifecycle.destroyed).toHaveBeenCalledTimes(2);
    });

    it('should toggle sidenav through side nav service', () => {
        renderShellFixture();
        mockHapticsService.selection.mockClear();
        component.toggleSidenav();
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
        expect(mockAppSideNavService.toggle).toHaveBeenCalled();
    });

    it('should navigate to dashboard', () => {
        renderShellFixture();
        component.navigateToDashboard();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/dashboard']);
    });

    it('should navigate to admin', () => {
        renderShellFixture();
        component.navigateToAdmin();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/admin']);
    });

    it('should navigate to login', () => {
        renderShellFixture();
        component.navigateToLogin();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/login']);
    });

    it('should place the impersonation banner inside the main shell content', () => {
        renderShellFixture();
        mockRemoteConfigService.maintenanceMode.set(false);
        fixture.detectChanges();

        const sidenavContent = optionalTestElement(fixture.nativeElement.querySelector('mat-sidenav-content'), HTMLElement);
        const banner = sidenavContent?.querySelector('app-impersonation-banner');
        expect(banner).toBeTruthy();
    });

    it('should no-op banner updates when height and state are unchanged', () => {
        renderShellFixture();
        component.bannerHeight = 0;
        component.hasBanner = false;

        component.onBannerHeightChanged(0);

        expect(component.bannerHeight).toBe(0);
        expect(component.hasBanner).toBe(false);
    });

    it('should ignore tiny banner height deltas to prevent shell wobble', () => {
        renderShellFixture();
        component.bannerHeight = 56;
        component.hasBanner = true;

        component.onBannerHeightChanged(58);

        expect(component.bannerHeight).toBe(56);
        expect(component.hasBanner).toBe(true);

        component.onBannerHeightChanged(60);

        expect(component.bannerHeight).toBe(60);
        expect(component.hasBanner).toBe(true);
    });

    it('should reset banner fields when dismissing grace period banner', () => {
        renderShellFixture();
        component.bannerHeight = 42;
        component.hasBanner = true;
        component.dismissGracePeriodBanner();
        expect(component.bannerHeight).toBe(0);
        expect(component.hasBanner).toBe(false);
    });

    it('should open whats new dialog with expected config', async () => {
        renderShellFixture();
        const dialog = TestBed.inject(MatDialog) as any;
        const whatsNewService = TestBed.inject(AppWhatsNewService);
        await component.openWhatsNew();
        const [, config] = dialog.open.mock.calls.at(-1);

        expect(whatsNewService.ensureChangelogsLoaded).toHaveBeenCalledOnce();
        expect(dialog.open).toHaveBeenCalledExactlyOnceWith(
            WhatsNewDialogStub,
            expect.objectContaining({
                width: '860px',
                maxWidth: '96vw',
                autoFocus: false
            })
        );
        expect(config.panelClass).toBeUndefined();
    });

    it('should apply and clear theme overlay during reveal animation', () => {
        renderShellFixture();
        vi.useFakeTimers();
        mockThemeService.setAppTheme.mockClear();

        (component as any).triggerThemeReveal('Dark');
        expect(component.themeOverlayActive).toBe(true);
        expect(component.themeOverlayClass).toBe('dark-theme');

        vi.advanceTimersByTime(300);
        expect(mockThemeService.setAppTheme).toHaveBeenCalledWith('Dark', false);

        vi.advanceTimersByTime(300);
        expect(component.themeOverlayActive).toBe(false);

        (component as any).triggerThemeReveal('Light');
        vi.advanceTimersByTime(300);
        expect(mockThemeService.setAppTheme).toHaveBeenCalledWith('Light', false);

        vi.useRealTimers();
    });

    it('should hide the initial loader before the admin-role lookup completes', async () => {
        window.history.pushState({}, '', '/dashboard');
        mockRouter.url = '/dashboard';
        const authUser$ = new Subject<any>();
        mockAppAuthService.user$ = authUser$.asObservable();
        const appUserService = TestBed.inject(AppUserService) as any;
        let resolveAdminLookup: (isAdmin: boolean) => void;
        appUserService.isAdmin.mockReturnValue(new Promise<boolean>(resolve => {
            resolveAdminLookup = resolve;
        }));
        const privateFixture = TestBed.createComponent(AppShellComponent);
        const privateComponent = privateFixture.componentInstance;
        privateFixture.detectChanges();

        expect(privateComponent.showInitialLoader).toBe(true);

        authUser$.next({
            uid: 'u1',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true,
            acceptedTos: true,
            hasSubscribedOnce: true,
            onboardingCompleted: true
        });

        expect(privateComponent.showInitialLoader).toBe(false);

        resolveAdminLookup!(false);
        await Promise.resolve();
        privateFixture.destroy();
    });

    it('never forwards a slow Admin lookup from the previous account to the compact drawer', async () => {
        TestBed.configureTestingModule({ deferBlockBehavior: DeferBlockBehavior.Manual });
        const users = new Subject<any>();
        mockAppAuthService.user$ = users.asObservable();
        const roles = vi.mocked(TestBed.inject(AppUserService).isAdmin);
        let resolveAdmin: (value: boolean) => void;
        roles.mockReturnValueOnce(new Promise(resolve => { resolveAdmin = resolve; })).mockResolvedValue(false);
        renderShellFixture();
        const compact = signal(true);
        component.isHandset = compact;
        const ready = { acceptedPrivacyPolicy: true, acceptedDataPolicy: true, acceptedTos: true, hasSubscribedOnce: true, onboardingCompleted: true };
        users.next({ ...ready, uid: 'admin' });
        users.next({ ...ready, uid: 'regular' });
        await Promise.resolve();
        fixture.detectChanges();
        const [block] = await fixture.getDeferBlocks();
        await block.render(DeferBlockState.Complete);
        const drawer = fixture.debugElement.query(By.directive(NavigationContentsFixture)).componentInstance as NavigationContentsFixture;
        resolveAdmin!(true);
        await fixture.whenStable();
        fixture.detectChanges();
        expect(drawer.showAdminLink()).toBe(false);

        roles.mockResolvedValueOnce(true);
        users.next({ ...ready, uid: 'admin' });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(drawer.showAdminLink()).toBe(true);
        compact.set(false);
        fixture.detectChanges();
        expect(drawer.showAdminLink()).toBe(false);

        compact.set(true);
        users.next(null);
        fixture.detectChanges();
        expect(drawer.showAdminLink()).toBe(false);
    });

    it('does not render a shell overlay while maintenance configuration is still resolving', () => {
        renderShellFixture();
        mockRemoteConfigService.maintenanceMode.set(false);
        mockRemoteConfigService.isLoading.set(true);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.loading-overlay')).toBeNull();
        expect(fixture.nativeElement.querySelector('.logo-spinner')).toBeNull();
    });

    it('keeps startup hidden on later navigations', () => {
        renderShellFixture();

        mockRouter.events.next(new NavigationEnd(2, '/dashboard', '/dashboard'));
        fixture.detectChanges();

        expect(component.showInitialLoader).toBe(false);
        expect(fixture.nativeElement.querySelector('.qs-app-boot-screen')).toBeNull();
    });

    it('should reset scroll to top when NavigationEnd changes route', () => {
        renderShellFixture();
        const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => { });
        fixture.detectChanges();
        component.headerHidden = true;

        const shellScroller = optionalTestElement(fixture.nativeElement.querySelector('.mat-drawer-content'), HTMLElement);

        if (shellScroller) {
            shellScroller.scrollTop = 120;
            shellScroller.scrollLeft = 20;
        }

        // The shell resets only for an actual path change, not a duplicate NavigationEnd.
        (mockRouter.events as Subject<any>).next(new NavigationEnd(1, '/dashboard', '/dashboard'));
        (mockRouter.events as Subject<any>).next(new NavigationEnd(2, '/help', '/help'));

        if (shellScroller) {
            expect(shellScroller.scrollTop).toBe(0);
            expect(shellScroller.scrollLeft).toBe(0);
        }

        expect(component.headerHidden).toBe(false);
        expect(scrollSpy).not.toHaveBeenCalled();
    });

    it('should trigger haptics for imperative navigations after initial navigation', () => {
        renderShellFixture();
        mockHapticsService.selection.mockClear();

        (mockRouter.events as Subject<any>).next(new NavigationEnd(1, '/dashboard', '/dashboard'));
        expect(mockHapticsService.selection).not.toHaveBeenCalled();

        (mockRouter.events as Subject<any>).next(new NavigationStart(2, '/help', 'imperative'));
        (mockRouter.events as Subject<any>).next(new NavigationEnd(2, '/help', '/help'));
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
    });

    it('should not trigger haptics for popstate navigations', () => {
        renderShellFixture();
        mockHapticsService.selection.mockClear();

        (mockRouter.events as Subject<any>).next(new NavigationEnd(1, '/dashboard', '/dashboard'));
        (mockRouter.events as Subject<any>).next(new NavigationStart(2, '/dashboard', 'popstate'));
        (mockRouter.events as Subject<any>).next(new NavigationEnd(2, '/dashboard', '/dashboard'));

        expect(mockHapticsService.selection).not.toHaveBeenCalled();
    });

    it('should persist hasSubscribedOnce and onboardingCompleted for paid users with accepted terms', () => {
        renderShellFixture();
        const appUserService = TestBed.inject(AppUserService) as any;
        appUserService.updateUserProperties.mockClear();

        component['currentUser'] = {
            uid: 'u1',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: true,
            acceptedTos: true,
            stripeRole: 'pro',
            hasSubscribedOnce: false,
            onboardingCompleted: false
        };
        mockRouter.url = '/dashboard';

        component['updateOnboardingState']();

        expect(appUserService.updateUserProperties).toHaveBeenCalledWith(
            component['currentUser'],
            { hasSubscribedOnce: true, onboardingCompleted: true }
        );
    });

    it('should not persist onboardingCompleted when terms are not accepted', () => {
        renderShellFixture();
        const appUserService = TestBed.inject(AppUserService) as any;
        appUserService.updateUserProperties.mockClear();

        component['currentUser'] = {
            uid: 'u1',
            acceptedPrivacyPolicy: true,
            acceptedDataPolicy: false,
            acceptedTos: true,
            stripeRole: 'pro',
            hasSubscribedOnce: false,
            onboardingCompleted: false
        };
        mockRouter.url = '/dashboard';

        component['updateOnboardingState']();

        expect(appUserService.updateUserProperties).toHaveBeenCalledWith(
            component['currentUser'],
            { hasSubscribedOnce: true }
        );
    });

    it('should defer onboarding persistence when profile reads are incomplete', () => {
        renderShellFixture();
        const appUserService = TestBed.inject(AppUserService) as any;
        appUserService.updateUserProperties.mockClear();
        appUserService.hasIncompleteProfileReads.mockReturnValue(true);

        component['currentUser'] = {
            uid: 'u1',
            acceptedPrivacyPolicy: false,
            acceptedDataPolicy: false,
            acceptedTos: false,
            stripeRole: 'pro',
            hasSubscribedOnce: false,
            onboardingCompleted: false
        };
        mockRouter.url = '/dashboard';

        component['updateOnboardingState']();

        expect(component.onboardingCompleted).toBe(true);
        expect(appUserService.updateUserProperties).not.toHaveBeenCalled();
    });

});
