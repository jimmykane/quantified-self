
import { AppHapticsService } from '../../../services/app.haptics.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { RouteDeliverySyncRouteControlComponent } from '../route-delivery-sync-route-control/route-delivery-sync-route-control.component';
import { ConnectionsDirectoryState } from '../connections-directory/connections-directory-state';
import { ServicesSuuntoComponent } from './services.suunto.component';
import { ServiceSyncingStateComponent } from '../../shared/service-syncing-state/service-syncing-state.component';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatButtonModule } from '@angular/material/button';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterTestingModule } from '@angular/router/testing';
import { MatDialog } from '@angular/material/dialog';
import { Analytics } from 'app/firebase/analytics';
import { AppEventService } from '../../../services/app.event.service';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppWindowService } from '../../../services/app.window.service';
import { LoggerService } from '../../../services/logger.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { of, BehaviorSubject } from 'rxjs';
import { ActivatedRoute, convertToParamMap, ParamMap, Router } from '@angular/router';
import { ServiceNames, User } from '@sports-alliance/sports-lib';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '@shared/route-delivery-sync-routes';
import { ServiceConnectionStatusComponent } from '../service-connection-status/service-connection-status.component';
import { optionalTestElement } from '../../../test-support/dom-elements';

describe('ServicesSuuntoComponent', () => {
    let component: ServicesSuuntoComponent;
    let fixture: ComponentFixture<ServicesSuuntoComponent>;
    let mockUserService: any;
    let mockEventService: any;
    let mockSnackBar: any;
    let mockDialog: any;
    let mockAnalyticsService: any;
    let routeParams: BehaviorSubject<ParamMap>;

    beforeEach(async () => {
        routeParams = new BehaviorSubject(convertToParamMap({}));
        mockUserService = {
            user: vi.fn(() => ({ uid: 'user-1' })),
            isAdmin: vi.fn(),
            requestAndSetCurrentUserSuuntoAppAccessToken: vi.fn(),
            getServiceToken: vi.fn().mockReturnValue(of([])),
            getUserMetaForService: vi.fn().mockReturnValue(of(undefined)),
            watchGarminRouteSendContext: vi.fn().mockReturnValue(of({
                connected: false,
                reconnectRequired: false,
                missingPermissions: [],
                providerUserId: null,
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: null,
            })),
            watchActivityServiceConnectionState: vi.fn().mockReturnValue(of({
                [ServiceNames.COROSAPI]: false,
                [ServiceNames.GarminAPI]: false,
                [ServiceNames.SuuntoApp]: true,
                [ServiceNames.WahooAPI]: false,
            })),
            updateRouteDeliverySyncRouteSettings: vi.fn().mockResolvedValue(undefined),
            backfillRouteDeliverySyncRouteForCurrentUser: vi.fn().mockResolvedValue({
                scanned: 2,
                queued: 1,
                skippedByReason: { already_synced: 1 },
                failedCount: 0,
                failedRoutes: [],
            }),
            addSuuntoRoutesToQueueForCurrentUser: vi.fn().mockResolvedValue({
                queuedCount: 2,
                skippedCount: 1,
                failureCount: 0,
                totalCount: 3,
            }),
            getCurrentUserServiceTokenAndRedirectURI: vi.fn(),
            deauthorizeService: vi.fn().mockResolvedValue(undefined),
        };
        mockEventService = {
        };
        mockSnackBar = {
            open: vi.fn(),
        };
        mockDialog = {
            open: vi.fn(() => ({
                afterClosed: () => of(true),
            })),
        };
        mockAnalyticsService = {
            logEvent: vi.fn(),
        };

        await TestBed.configureTestingModule({
            declarations: [ServicesSuuntoComponent, RouteDeliverySyncRouteControlComponent, ServiceSyncingStateComponent, ServiceConnectionStatusComponent],
            imports: [
                MatCardModule,
                MatChipsModule,
                MatDividerModule,
                MatIconModule,
                HttpClientTestingModule,
                MatProgressBarModule,
                MatSnackBarModule,
                MatTabsModule,
                MatSlideToggleModule,
                MatButtonModule,
                RouterTestingModule
            ],
            providers: [
                ConnectionsDirectoryState,
                { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) }, queryParamMap: routeParams } },
                { provide: Analytics, useValue: {} },
                { provide: AppEventService, useValue: mockEventService },
                { provide: AppAuthService, useValue: { user$: { pipe: () => ({ subscribe: () => { } }) } } },
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppWindowService, useValue: { currentDomain: 'http://localhost', windowRef: { location: { href: '' } } } },
                { provide: LoggerService, useValue: { error: vi.fn(), log: vi.fn(), captureException: vi.fn() } },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: MatSnackBar, useValue: mockSnackBar },
                { provide: MatDialog, useValue: mockDialog },
                { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn() } },
            ],
            schemas: [CUSTOM_ELEMENTS_SCHEMA]
        }).compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(ServicesSuuntoComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('keeps the original COROS send and its result through route tab changes', async () => {
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });

        mockUserService.backfillRouteDeliverySyncRouteForCurrentUser.mockReturnValue(
            pending.then(() => ({ scanned: 8, queued: 5, failedCount: 0 })),
        );
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.COROSAPI]: true }));
        TestBed.inject(ConnectionsDirectoryState).statuses.set({ coros: { state: 'connected' } });
        component.user = new User('user-1');
        component.hasProAccess = true;
        component.inPanel = true;
        component.showOnlyActiveProviderTool = true;
        component.activeProviderTool = 'routes';
        component.serviceTokens = [{ providerUserId: 'suunto-user' }];
        fixture.detectChanges();

        const control = () => fixture.nativeElement.querySelector('app-route-delivery-sync-route-control');
        const send = () => control().querySelector('button[mat-flat-button]');

        const switchTabs = () => {
            component.selectRouteImport(true);
            fixture.detectChanges();
            component.selectRouteImport(false);
            fixture.detectChanges();
        };

        send().click();
        switchTabs();
        expect(send().disabled).toBe(true);
        send().click();
        expect(mockUserService.backfillRouteDeliverySyncRouteForCurrentUser).toHaveBeenCalledOnce();
        finish();
        await fixture.whenStable();
        switchTabs();
        expect(send().disabled).toBe(false);
        expect(control().textContent).toContain('Found: 8 | Scheduled: 5');
    });

    it('signals only an accepted change of route direction', () => {
        const haptics = TestBed.inject(AppHapticsService);
        component.selectRouteImport(false);
        expect(haptics.selection).not.toHaveBeenCalled();
        component.selectRouteImport(true);
        component.selectRouteImport(true);
        expect(component.importRoutes).toBe(true);
        expect(haptics.selection).toHaveBeenCalledTimes(1);
        component.selectRouteImport(false);
        expect(haptics.selection).toHaveBeenCalledTimes(2);
    });

    it.each(['denied', 'incomplete'])('settles a %s callback in the main view without claiming a connection', async kind => {
        const values: Record<string, string> = {serviceName: component.serviceName, state: 'synthetic-state',
            ...(kind === 'denied' ? {error: 'access_denied'} : {})};

        vi.spyOn(TestBed.inject(ActivatedRoute).snapshot.queryParamMap, 'get').mockImplementation(key => values[key] ?? null);
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open').mockReturnValue(undefined);
        Object.assign(TestBed.inject(AppUserService), {getServiceToken: vi.fn(() => of([])),
            getUserMetaForService: vi.fn(() => of(undefined))});
        fixture.componentRef.setInput('user', {uid: 'auth-owner', settings: {}});
        component.showConnectionSummary = true;
        await component.ngOnChanges();
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['services'], {
            queryParams: {serviceName: component.serviceName}, queryParamsHandling: ''}));
        expect(notice).toHaveBeenCalledWith(expect.stringContaining(kind === 'denied'
            ? 'was cancelled. You can try again.' : 'callback is missing state or code'), undefined, {duration: 10000});
        expect(TestBed.inject(AppUserService).requestAndSetCurrentUserSuuntoAppAccessToken).not.toHaveBeenCalled();
        expect(component.forceConnected).toBe(false); expect(component.isConnecting).toBe(false);
    });

    it.each(['callback', 'connect link'])('keeps a tools-only history dialog from consuming an OAuth %s', async kind => {
        const values: Record<string, string> = {serviceName: component.serviceName, tool: 'history',
            ...(kind === 'callback' ? {code: 'synthetic-code', state: 'synthetic-state'} : {connect: '1'})};

        vi.spyOn(TestBed.inject(ActivatedRoute).snapshot.queryParamMap, 'get').mockImplementation(key => values[key] ?? null);
        vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        Object.assign(TestBed.inject(AppUserService), {getServiceToken: vi.fn(() => of([])),
            getUserMetaForService: vi.fn(() => of({connectionState: 'connected'}))});
        fixture.componentRef.setInput('user', {uid: 'auth-owner', settings: {}});
        component.showConnectionSummary = false;
        const exchange = vi.spyOn(component, 'requestAndSetToken').mockResolvedValue({connected: true, outcome: 'connected'});
        await component.ngOnChanges();
        expect(exchange).not.toHaveBeenCalled(); expect(component.isConnecting).toBe(false);
        expect(component.serviceMeta?.connectionState).toBe('connected');
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it.each([
        [ServiceNames.SuuntoApp, 'functions/failed-precondition', 'suunto_oauth_restart_required', true],
        [ServiceNames.SuuntoApp, 'failed-precondition', 'suunto_oauth_restart_required', true],
        [ServiceNames.SuuntoApp, 'functions/internal', 'suunto_oauth_restart_required', false],
        [ServiceNames.SuuntoApp, 'functions/failed-precondition', 'another_failure', false],
        [ServiceNames.COROSAPI, 'functions/failed-precondition', 'suunto_oauth_restart_required', false],
    ] as const)('keeps only a confirmed Suunto sign-in restart at WARNING (%s, %s, %s)', async (service, code, reason, warning) => {
        component.serviceName = service;
        component.user = { uid: 'user-1', settings: {} } as typeof component.user;
        const params = { serviceName: service, state: 'synthetic-state', code: 'synthetic-code' };
        vi.spyOn(TestBed.inject(ActivatedRoute).snapshot.queryParamMap, 'get')
            .mockImplementation(key => params[key] ?? null);
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

        const error = Object.assign(new Error('Suunto could not complete sign-in. Start the connection again using your Suunto email and password instead of Facebook.'), {
            code, details: { reason },
        });

        vi.spyOn(component, 'requestAndSetToken').mockRejectedValueOnce(error);

        await component.ngOnChanges();
        await vi.waitFor(() => expect(component.isConnecting).toBe(false));

        const logger = TestBed.inject(LoggerService);

        if (warning) {
            expect(logger.captureException).toHaveBeenCalledExactlyOnceWith(error, { level: 'warning' });
            expect(logger.error).not.toHaveBeenCalled();
        } else {
            expect(logger.error).toHaveBeenCalledExactlyOnceWith(error);
            expect(logger.captureException).not.toHaveBeenCalled();
        }

        expect(mockSnackBar.open).toHaveBeenCalledWith(`Could not connect due to ${error.message}`, undefined, { duration: 10000 });
        expect(navigate).toHaveBeenCalledWith(['services'], { queryParams: { serviceName: service }, queryParamsHandling: '' });
        expect(component.forceConnected).toBe(false);
    });

    it.each([
        { state: 'connect', pro: true, connected: false, reconnect: false, summary: true, visible: true },
        { state: 'reconnect', pro: true, connected: true, reconnect: true, summary: true, visible: true },
        { state: 'connected', pro: true, connected: true, reconnect: false, summary: true, visible: false },
        { state: 'upgrade', pro: false, connected: false, reconnect: false, summary: true, visible: false },
        { state: 'tools only', pro: true, connected: false, reconnect: false, summary: false, visible: false },
    ])('shows Suunto sign-in guidance only beside an available connection action: $state', ({ pro, connected, reconnect, summary, visible }) => {
        component.hasProAccess = pro;
        component.forceConnected = connected;
        component.reconnectRequested = reconnect;
        component.showConnectionSummary = summary;
        component.showAdvancedTools = false;
        fixture.detectChanges();

        const hint = optionalTestElement(fixture.nativeElement.querySelector('#suunto-sign-in-hint'), HTMLElement);
        expect(!!hint).toBe(visible);

        if (hint) {
            expect(hint.textContent.replace(/\s+/g, ' ').trim()).toBe(
                'Sign in to Suunto with email and password. Avoid Facebook sign-in, which can cause connection errors.',
            );
            const actions = hint.closest('[connection-actions]');
            expect(actions).toBeTruthy();
            expect(actions.querySelector('button')?.getAttribute('aria-describedby')).toBe(hint.id);
            expect(fixture.nativeElement.querySelector('.service-connection-status--compact')).toBeTruthy();
        }
    });

    it('does not restart secondary listeners after teardown during initialization', async () => {
        component.user = { uid: 'user-1', settings: {} } as typeof component.user;
        const pending = component.ngOnChanges();
        fixture.destroy();
        await pending;
        expect(mockUserService.watchGarminRouteSendContext).not.toHaveBeenCalled();
        expect(mockUserService.watchActivityServiceConnectionState).not.toHaveBeenCalled();
    });

    it('reveals reconnect options for route changes on the existing Connections page', () => {
        component.importRecentHistory = false;
        routeParams.next(convertToParamMap({ serviceName: ServiceNames.WahooAPI, reconnect: '1' }));
        expect(component.reconnectRequested).toBe(false);
        routeParams.next(convertToParamMap({ serviceName: ServiceNames.SuuntoApp, reconnect: '1' }));
        expect(component.reconnectRequested).toBe(true);
        expect(component.importRecentHistory).toBe(false);
        expect(mockUserService.getCurrentUserServiceTokenAndRedirectURI).not.toHaveBeenCalled();
        routeParams.next(convertToParamMap({ serviceName: ServiceNames.SuuntoApp }));
        expect(component.reconnectRequested).toBe(false);
        fixture.destroy();
        routeParams.next(convertToParamMap({ serviceName: ServiceNames.SuuntoApp, reconnect: '1' }));
        expect(component.reconnectRequested).toBe(false);
    });

    it('restores default history consent when the signed-in user changes', async () => {
        component.user = { uid: 'user-1', settings: {} } as typeof component.user;
        await component.ngOnChanges();
        component.importRecentHistory = false;
        component.importHistoryRange = '30_days';

        component.user = { uid: 'user-2', settings: {} } as typeof component.user;
        await component.ngOnChanges();

        expect(component.importRecentHistory).toBe(true);
        expect(component.importHistoryRange).toBe('maximum');
    });

    it('exchanges a returned OAuth code and state', async () => {
        vi.spyOn(component['route'].snapshot.queryParamMap, 'get').mockImplementation((key: string) => ({
            state: 'state-token',
            code: 'auth-code',
        }[key] ?? null));

        await component.requestAndSetToken();

        expect(mockUserService.requestAndSetCurrentUserSuuntoAppAccessToken)
            .toHaveBeenCalledWith('state-token', 'auth-code');
    });

    it('rejects an incomplete OAuth callback', async () => {
        vi.spyOn(component['route'].snapshot.queryParamMap, 'get').mockReturnValue(null);

        await expect(component.requestAndSetToken())
            .rejects.toThrow('Suunto App authorization callback is missing state or code.');
    });

    it('keeps the guided reconnect action visible for a retained Suunto account', async () => {
        const state = vi.fn();
        component.connectionStateChanged.subscribe(state);
        component.guided = true;
        fixture.componentRef.setInput('user', { uid: 'user-1', settings: {} });
        mockUserService.getUserMetaForService.mockReturnValue(of({
            connectionState: 'reconnect_required', connectionAccounts: [{ providerUserId: 'suunto' }],
        }));
        await component.ngOnChanges();
        expect(component.isReconnectRequired).toBe(true);
        expect(state).toHaveBeenLastCalledWith(false);
    });

    it.each([false, true])('completes a Suunto callback without connect (guided %s)', async guided => {
        const state = vi.fn();
        component.connectionStateChanged.subscribe(state);
        component.guided = guided;
        component.user = { uid: 'user-1' } as any;
        mockUserService.requestAndSetCurrentUserSuuntoAppAccessToken.mockResolvedValueOnce({
            connected: true,
            outcome: 'connected',
        });
        vi.spyOn(component['router'], 'navigate').mockResolvedValue(true);
        vi.spyOn(component['route'].snapshot.queryParamMap, 'get').mockImplementation((key: string) => ({
            serviceName: component.serviceName,
            state: 'state-token',
            code: 'auth-code',
            connect: null,
        }[key] ?? null));

        await component.ngOnChanges();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(mockUserService.requestAndSetCurrentUserSuuntoAppAccessToken)
            .toHaveBeenCalledWith('state-token', 'auth-code');
        expect(component.forceConnected).toBe(true);

        if (guided) expect(state).toHaveBeenLastCalledWith(true);
    });

    it.each(Object.values(ServiceNames).flatMap(service => [true, false].map(checked => [service, checked] as const)))('sends explicit history consent for %s checked=%s through the shared connection flow', async (service, checked) => {
        component.serviceName = service; component.hasProAccess = true; component.importRecentHistory = checked;
        mockUserService.getCurrentUserServiceTokenAndRedirectURI.mockResolvedValue({ redirect_uri: 'https://provider.example/authorize' });
        await component.connectWithService(new MouseEvent('click'));
        expect(mockUserService.getCurrentUserServiceTokenAndRedirectURI).toHaveBeenCalledWith(
            service,
            checked,
            'maximum',
            expect.any(Function),
        );
    });

    it('starts only one OAuth flow while the authorization URL request is pending', async () => {
        component.hasProAccess = true;
        let resolveAuthorization!: (value: { redirect_uri: string }) => void;

        const authorizationRequest = new Promise<{ redirect_uri: string }>(resolve => {
            resolveAuthorization = resolve;
        });

        mockUserService.getCurrentUserServiceTokenAndRedirectURI.mockReturnValue(authorizationRequest);

        const firstAttempt = component.connectWithService(new MouseEvent('click'));
        const duplicateAttempt = component.connectWithService(new MouseEvent('click'));

        expect(mockUserService.getCurrentUserServiceTokenAndRedirectURI).toHaveBeenCalledTimes(1);

        resolveAuthorization({ redirect_uri: 'https://suunto.example.test/authorize' });
        await Promise.all([firstAttempt, duplicateAttempt]);
    });

    it('shows a useful retry message while a disconnect is still finishing', async () => {
        component.hasProAccess = true;
        mockUserService.getCurrentUserServiceTokenAndRedirectURI.mockRejectedValueOnce({
            code: 'functions/unavailable',
            message: 'internal',
            details: {
                reason: 'service_disconnect_in_progress',
                blocker: 'disconnect_operation',
                retryAt: Date.now() + 2_000,
                retryDeadlineAt: Date.now() + 60_000,
            },
        });

        await component.connectWithService(new MouseEvent('click'));

        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'Suunto App is still finishing a disconnect. Please try connecting again shortly.',
            undefined,
            expect.objectContaining({ duration: 5000 }),
        );
    });

    it('should show syncing state when forceConnected is true but tokens are not yet loaded', () => {
        component.forceConnected = true;
        component.serviceTokens = undefined;
        component.hasProAccess = true;
        fixture.detectChanges();

        const syncingText = fixture.nativeElement.textContent;
        expect(syncingText).toContain('Syncing connection details...');

        const accountIcon = fixture.nativeElement.querySelector('.connected-account-icon');
        expect(accountIcon).toBeFalsy();
    });

    it('renders connection status outside the provider tool tabs', () => {
        fixture.detectChanges();

        const connectionStatus = fixture.nativeElement.querySelector('.service-connection-status');
        const providerToolTabs = fixture.nativeElement.querySelector('.provider-tools-tabs');
        const providerToolPanel = fixture.nativeElement.querySelector('.provider-tools-panel');
        const providerTabs = fixture.nativeElement.querySelectorAll('a[mat-tab-link]');

        expect(connectionStatus).toBeTruthy();
        expect(connectionStatus.textContent).toContain('Suunto App');
        expect(providerToolTabs.tagName.toLowerCase()).toBe('nav');
        expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeFalsy();
        expect(providerToolPanel).toBeTruthy();
        expect(providerTabs.length).toBe(4);
        expect(fixture.nativeElement.querySelector('.provider-tools-panel .service-connection-status')).toBeFalsy();
    });

    it('renders tools without repeating the connection summary when requested', () => {
        component.showConnectionSummary = false;
        fixture.detectChanges();

        const serviceContainer = fixture.nativeElement.querySelector('.service-container');

        expect(serviceContainer.classList).toContain('service-container--tools-only');
        expect(fixture.nativeElement.querySelector('.service-connection-status')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('.connection-tools-divider')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('.provider-tools-tabs')).toBeTruthy();
    });

    it('renders the selected tool directly without tab chrome in focused mode', () => {
        component.activeProviderTool = 'routes';
        component.showOnlyActiveProviderTool = true;
        fixture.detectChanges();

        const toolPanels = fixture.nativeElement.querySelectorAll('.provider-tool-panel');

        expect(fixture.nativeElement.querySelector('.provider-tools-tabs')).toBeNull();
        expect(fixture.nativeElement.querySelector('.provider-tools-panel')).toBeNull();
        expect(toolPanels).toHaveLength(1);
        expect(toolPanels[0].hidden).toBe(false);
        expect(toolPanels[0].textContent).toContain('Importing and sending routes is a Pro feature.');
    });

    it('renders the Wahoo activity-sync control in focused mode', () => {
        component.activeProviderTool = 'activity-sync';
        component.showOnlyActiveProviderTool = true;
        fixture.detectChanges();

        const toolPanels = fixture.nativeElement.querySelectorAll('.provider-tool-panel');

        expect(toolPanels).toHaveLength(1);
        expect(toolPanels[0].hidden).toBe(false);
        expect(toolPanels[0].querySelector('app-activity-sync-route-control')).toBeTruthy();
    });

    it('hides inactive provider tool panels when switching tabs', () => {
        component.hasProAccess = true;
        component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
        fixture.detectChanges();

        const tabs = fixture.nativeElement.querySelectorAll('a[mat-tab-link]');
        const panels = fixture.nativeElement.querySelectorAll('.provider-tool-panel');

        expect(panels.length).toBe(4);
        expect(panels[0].hidden).toBe(false);
        expect(panels[1].hidden).toBe(true);
        expect(getComputedStyle(panels[1]).display).toBe('none');

        tabs[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        fixture.detectChanges();

        expect(component.activeProviderTool).toBe('routes');
        expect(panels[0].hidden).toBe(true);
        expect(getComputedStyle(panels[0]).display).toBe('none');
        expect(panels[1].hidden).toBe(false);
        expect(panels[1].textContent).toContain('Import routes from Suunto');

        tabs[2].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        fixture.detectChanges();

        expect(component.activeProviderTool).toBe('uploads');
        expect(panels[1].hidden).toBe(true);
        expect(panels[2].hidden).toBe(false);
        expect(panels[2].textContent).toContain('Send activities');
    });

    it('renders disconnect beside the connected account details', () => {
        component.hasProAccess = true;
        component.serviceTokens = [{
            accessToken: 'token',
            userName: 'suunto-user',
            dateCreated: new Date('2026-05-03T10:00:00Z'),
        } as any];
        fixture.detectChanges();

        const accountRow = fixture.nativeElement.querySelector('.connection-account-row');

        expect(accountRow).toBeTruthy();
        expect(accountRow.textContent).toContain('suunto-user');
        expect(accountRow.querySelector('.connected-account-list')).toBeTruthy();
        expect(accountRow.querySelector('.connected-account-title')?.textContent).toContain('suunto-user');
        expect(accountRow.querySelector('.connected-account-line')?.textContent).toContain('Connected:');
        expect(accountRow.querySelector('mat-list')).toBeFalsy();
        expect(accountRow.querySelector('.connection-disconnect-button')?.textContent).toContain('Disconnect');
        expect(fixture.nativeElement.querySelector('.service-connection-status__actions .connection-disconnect-button')).toBeFalsy();
    });

    it('renders reconnect-required state when Suunto must be reconnected', () => {
        component.hasProAccess = true;
        component.serviceTokens = [];
        component.serviceMeta = {
            connectionState: 'reconnect_required',
            lastAuthFailureMessage: 'User no longer active/connected with the partner',
        } as any;
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent;
        const banner = fixture.nativeElement.querySelector('.reconnect-required-banner');

        expect(content).toContain('Reconnect required');
        expect(content).toContain('Suunto needs to be reconnected');
        expect(content).toContain('User no longer active/connected with the partner');
        expect(fixture.nativeElement.querySelector('.service-connection-status--attention')).toBeTruthy();
        expect(banner).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.qs-mat-primary')?.textContent).toContain('Reconnect');
    });

    it('does not treat preserved Suunto tokens as connected while disconnect is pending', () => {
        component.hasProAccess = true;
        component.serviceTokens = [{
            accessToken: 'token',
            userName: 'suunto-user',
            dateCreated: new Date('2026-05-03T10:00:00Z'),
        } as any];
        component.serviceMeta = { connectionState: 'disconnect_pending' } as any;
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent;

        expect(component.isDisconnectPending).toBe(true);
        expect(component.isConnectedToService()).toBe(false);
        expect(content).toContain('Disconnect pending');
        expect(fixture.nativeElement.querySelector('.connection-disconnect-button')).toBeFalsy();
    });

    it('shows reconnect action instead of retry copy when pending disconnect needs manual review', () => {
        component.hasProAccess = false;
        component.user = { uid: 'user-1' } as any;
        component.serviceTokens = [{
            accessToken: 'token',
            userName: 'suunto-user',
            dateCreated: new Date('2026-05-03T10:00:00Z'),
        } as any];
        component.serviceMeta = {
            connectionState: 'disconnect_pending',
            disconnectManualReviewRequired: true,
        } as any;
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent;
        const connectButton = fixture.nativeElement.querySelector('.qs-mat-primary');

        expect(component.isDisconnectManualReviewRequired).toBe(true);
        expect(component.shouldShowConnectAction).toBe(true);
        expect(component.canConnectServiceWithCurrentAccess).toBe(true);
        expect(content).toContain('Reconnect Suunto');
        expect(content).toContain('Suunto disconnect retries have stopped');
        expect(content).not.toContain('retrying the partner disconnect');
        expect(connectButton?.textContent).toContain('Reconnect');
        expect(connectButton?.disabled).toBe(false);
    });

    it('shows an enabled Pro plans action while keeping disconnect available without Pro', () => {
        component.hasProAccess = false;
        component.user = { uid: 'user-1' } as any;
        component.serviceTokens = [] as any;
        component.serviceMeta = null as any;
        fixture.detectChanges();

        const connectButton = fixture.nativeElement.querySelector('.qs-mat-primary');

        expect(component.canConnectServiceWithCurrentAccess).toBe(false);
        expect(component['canDisconnectWithoutProAccess']).toBe(true);
        expect(connectButton?.textContent).toContain('View Pro plans');
        expect(connectButton?.disabled).toBe(false);
    });

    describe('History Import Tab', () => {
        it('should be unlocked/available if user has pro access AND is connected', () => {
            component.hasProAccess = true;
            component.isAdmin = false;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            fixture.detectChanges();

            const historyForm = fixture.nativeElement.querySelector('app-history-import-form');

            expect(historyForm).toBeTruthy();
        });

        it('should show connect message if user has pro access but is NOT connected', () => {
            component.hasProAccess = true;
            component.serviceTokens = []; // Not connected
            fixture.detectChanges();

            const historyForm = fixture.nativeElement.querySelector('app-history-import-form');
            const content = fixture.nativeElement.textContent;

            expect(historyForm).toBeFalsy();
            expect(content).toContain('before importing history');
        });

        it('should keep history import locked when reconnect is required even if a stale token remains', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'stale-token' } as any];
            component.serviceMeta = {
                connectionState: 'reconnect_required',
                lastAuthFailureMessage: 'Reconnect before importing history.',
            } as any;
            fixture.detectChanges();

            const historyForm = fixture.nativeElement.querySelector('app-history-import-form');
            const content = fixture.nativeElement.textContent;

            expect(historyForm).toBeFalsy();
            expect(content).toContain('before importing history');
        });
    });

    describe('Uploads Tab', () => {
        it('should hide upload actions and show connect-first messaging when pro user is not connected', () => {
            component.hasProAccess = true;
            component.serviceTokens = [];
            fixture.detectChanges();

            const content = fixture.nativeElement.textContent;

            expect(fixture.nativeElement.querySelector('a[href="/send-activities/suunto"]')).toBeFalsy();
            expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeFalsy();
            expect(content).toContain('before uploading activities');
            expect(content).toContain('before uploading routes');
        });

        it('should render upload actions when pro user is connected', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('a[href="/send-activities/suunto"]')).toBeTruthy();
            expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeTruthy();
        });

        it('should hide upload actions when reconnect is required even if a stale token remains', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'stale-token' } as any];
            component.serviceMeta = {
                connectionState: 'reconnect_required',
                lastAuthFailureMessage: 'Reconnect before uploading.',
            } as any;
            fixture.detectChanges();

            const content = fixture.nativeElement.textContent;

            expect(fixture.nativeElement.querySelector('a[href="/send-activities/suunto"]')).toBeFalsy();
            expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeFalsy();
            expect(content).toContain('before uploading activities');
            expect(content).toContain('before uploading routes');
        });
    });

    describe('Route Sync Tab', () => {
        it('should render route sync controls when pro user is connected', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            const content = fixture.nativeElement.textContent;
            expect(content).toContain('Import routes from Suunto');
            expect(content).toContain('Import existing routes');
        });

        it('does not show legacy global route catch-up completion when connected accounts lack provider-scoped state', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.serviceMeta = {
                didLastRouteImport: 1710000000000,
            } as any;
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            expect(component.didLastRouteImport).toBeNull();
        });

        it('treats a same-account reconnect as incomplete until the new source key completes', () => {
            component.hasProAccess = true;
            component.serviceTokens = [{
                accessToken: 'token',
                userName: 'suunto-user',
                dateCreated: 1711000000000,
            } as any];
            component.serviceMeta = {
                didLastRouteImport: 1710000000000,
                routeImportStatesByProviderSourceKey: [
                    {
                        sourceKey: 'suunto-user:1710000000000',
                        providerUserId: 'suunto-user',
                        didLastRouteImport: 1710000000000,
                    },
                ],
            } as any;
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            expect(component.didLastRouteImport).toBeNull();
        });

        it('queues Suunto routes from the services page', async () => {
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            fixture.detectChanges();

            await component.queueRoutesFromSuunto(new MouseEvent('click'));

            expect(mockUserService.addSuuntoRoutesToQueueForCurrentUser).toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith('Route import started for 2 routes. Already up to date: 1.', undefined, { duration: 3500 });
        });

        it('renders Suunto to Garmin course delivery controls for a regular user', () => {
            component.user = {
                uid: 'user-1',
                settings: {
                    serviceSyncSettings: {
                        routeDeliverySyncRoutes: {
                            [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: false },
                        },
                    },
                },
            } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.garminRouteSendContext = {
                connected: true,
                reconnectRequired: false,
                missingPermissions: [],
                providerUserId: 'garmin-user',
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: null,
            };
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            const content = fixture.nativeElement.textContent;
            expect(component.isSuuntoToGarminRouteAvailableForUser).toBe(true);
            expect(content).toContain('Send Suunto routes to Garmin');
            expect(content).toContain('Send routes');
            expect(content).toContain('routes already saved in Quantified Self');
            expect(component.canEnableSuuntoToGarminRoute).toBe(true);
        });

        it('blocks enabling Suunto to Garmin delivery when Garmin COURSE_IMPORT is missing', async () => {
            component.user = { uid: 'user-1', settings: {} } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.garminRouteSendContext = {
                connected: true,
                reconnectRequired: false,
                missingPermissions: ['COURSE_IMPORT'],
                providerUserId: 'garmin-user',
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: 'source',
            };
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            await component.onSuuntoToGarminRouteToggle(true);

            expect(mockUserService.updateRouteDeliverySyncRouteSettings).not.toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Connect Suunto and Garmin, and allow Course Import in Garmin Connect.',
                undefined,
                { duration: 4500 },
            );
        });

        it('blocks enabling Suunto to Garmin delivery while Suunto connection details are still loading', async () => {
            component.user = { uid: 'user-1', settings: {} } as any;
            component.hasProAccess = true;
            component.forceConnected = true;
            component.serviceTokens = undefined;
            component.garminRouteSendContext = {
                connected: true,
                reconnectRequired: false,
                missingPermissions: [],
                providerUserId: 'garmin-user',
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: null,
            };
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            expect(component.isConnectedToService()).toBe(true);
            expect(component.hasConnectedSuuntoAccount).toBe(false);
            expect(component.canEnableSuuntoToGarminRoute).toBe(false);

            await component.onSuuntoToGarminRouteToggle(true);

            expect(mockUserService.updateRouteDeliverySyncRouteSettings).not.toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Connect Suunto and Garmin, and allow Course Import in Garmin Connect.',
                undefined,
                { duration: 4500 },
            );
        });

        it('writes route delivery sync settings when toggled by a ready user', async () => {
            component.user = { uid: 'user-1', settings: {} } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.garminRouteSendContext = {
                connected: true,
                reconnectRequired: false,
                missingPermissions: [],
                providerUserId: 'garmin-user',
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: null,
            };
            fixture.detectChanges();

            await component.onSuuntoToGarminRouteToggle(true);

            expect(mockUserService.updateRouteDeliverySyncRouteSettings).toHaveBeenCalledWith(component.user, {
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: true,
            });
            expect(mockSnackBar.open).toHaveBeenCalledWith('New Suunto routes will be sent to Garmin automatically.', undefined, { duration: 3000 });
        });

        it('queues Suunto to Garmin delivery from saved Quantified Self routes', async () => {
            component.user = { uid: 'user-1', settings: {} } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.garminRouteSendContext = {
                connected: true,
                reconnectRequired: false,
                missingPermissions: [],
                providerUserId: 'garmin-user',
                providerStates: [],
                serviceMeta: null,
                permissionPromptSource: null,
            };
            fixture.detectChanges();

            await component.queueSuuntoToGarminRouteDelivery(new MouseEvent('click'));

            expect(mockUserService.backfillRouteDeliverySyncRouteForCurrentUser).toHaveBeenCalledWith(
                ServiceNames.SuuntoApp,
                ServiceNames.GarminAPI,
            );
            expect(component.routeDeliveryBackfillSummary).toEqual({
                scanned: 2,
                queued: 1,
                skippedByReason: { already_synced: 1 },
                failedCount: 0,
                failedRoutes: [],
            });
            expect(mockSnackBar.open).toHaveBeenCalledWith('Route sending started for 1 route.', undefined, { duration: 4000 });
        });

        it('renders and enables Suunto to Wahoo route delivery for a connected Wahoo account', async () => {
            component.user = {
                uid: 'user-1',
                settings: {
                    serviceSyncSettings: {
                        routeDeliverySyncRoutes: {
                            [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI]: { enabled: false },
                        },
                    },
                },
            } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.isWahooRouteDeliveryConnected = true;
            component.activeProviderTool = 'routes';
            fixture.detectChanges();

            expect(component.isSuuntoToWahooRouteAvailableForUser).toBe(true);
            expect(component.canEnableSuuntoToWahooRoute).toBe(true);
            expect(fixture.nativeElement.textContent).toContain('Send Suunto routes to Wahoo');
            expect(fixture.nativeElement.textContent).toContain('Wahoo receives each route as a FIT course');

            await component.onSuuntoToWahooRouteToggle(true);

            expect(mockUserService.updateRouteDeliverySyncRouteSettings).toHaveBeenCalledWith(component.user, {
                [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI]: true,
            });
            expect(mockSnackBar.open).toHaveBeenCalledWith('New Suunto routes will be sent to Wahoo automatically.', undefined, { duration: 3000 });
        });

        it('queues saved Suunto routes for Wahoo delivery', async () => {
            component.user = { uid: 'user-1', settings: {} } as any;
            component.hasProAccess = true;
            component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
            component.isWahooRouteDeliveryConnected = true;
            fixture.detectChanges();

            await component.queueSuuntoToWahooRouteDelivery(new MouseEvent('click'));

            expect(mockUserService.backfillRouteDeliverySyncRouteForCurrentUser).toHaveBeenCalledWith(
                ServiceNames.SuuntoApp,
                ServiceNames.WahooAPI,
            );
            expect(component.wahooRouteDeliveryBackfillSummary).toEqual({
                scanned: 2,
                queued: 1,
                skippedByReason: { already_synced: 1 },
                failedCount: 0,
                failedRoutes: [],
            });
        });
    });

    it('should show neutral usage status when connected service is used by active route', () => {
        component.hasProAccess = true;
        component.user = {
            uid: 'u-1',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true }
                    }
                }
            }
        } as any;
        component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
        fixture.detectChanges();

        const usageStatus = fixture.nativeElement.querySelector('.active-sync-usage');
        expect(usageStatus).toBeTruthy();
        expect(usageStatus.querySelector('mat-icon')?.textContent?.trim()).toBe('sync_alt');
        expect((usageStatus.textContent || '').trim()).toContain('Used by automatic sync');
    });

    it('should show neutral usage status when connected service is used by active route delivery sync', () => {
        component.hasProAccess = true;
        component.user = {
            uid: 'u-1',
            settings: {
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true }
                    }
                }
            }
        } as any;
        component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
        fixture.detectChanges();

        const usageStatus = fixture.nativeElement.querySelector('.active-sync-usage');
        expect(usageStatus).toBeTruthy();
        expect(usageStatus.querySelector('mat-icon')?.textContent?.trim()).toBe('sync_alt');
        expect((usageStatus.textContent || '').trim()).toContain('Used by automatic sync');
    });

    it('should ask for confirmation before disconnect when active route depends on Suunto', async () => {
        component.hasProAccess = true;
        component.user = {
            uid: 'u-1',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true }
                    }
                }
            }
        } as any;
        component.serviceTokens = [{ accessToken: 'token', userName: 'suunto-user' } as any];
        mockDialog.open.mockReturnValueOnce({
            afterClosed: () => of(false),
        });

        await component.deauthorizeService(new MouseEvent('click'));

        expect(mockDialog.open).toHaveBeenCalled();
        expect(mockUserService.deauthorizeService).not.toHaveBeenCalled();
    });

    it('treats malformed Suunto tokens without a provider identity as disconnected', () => {
        component.hasProAccess = true;
        component.serviceTokens = [{ accessToken: 'token', dateCreated: 1711000000000 } as any];
        fixture.detectChanges();

        expect(component.connectionView.connected).toBe(false);
        expect(component.isConnectedToService()).toBe(false);
        expect(component.connectedSuuntoServiceTokens).toEqual([]);
        expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('a[href="/send-activities/suunto"]')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeFalsy();
        expect(fixture.nativeElement.textContent).toContain('before importing history');
        expect(fixture.nativeElement.textContent).toContain('before uploading activities');
        expect(fixture.nativeElement.textContent).toContain('before uploading routes');
    });

    it('shows only valid connected Suunto accounts when malformed tokens are mixed in', () => {
        component.hasProAccess = true;
        component.serviceTokens = [
            { accessToken: 'broken-token', dateCreated: 1710000000000 } as any,
            { accessToken: 'token', userName: 'suunto-user', dateCreated: 1711000000000 } as any,
        ];
        fixture.detectChanges();

        const accountTitles = Array.from(
            fixture.nativeElement.querySelectorAll('.connected-account-title'),
        ).map((element: Element) => element.textContent?.trim());

        expect(component.isConnectedToService()).toBe(true);
        expect(component.connectedSuuntoServiceTokens).toHaveLength(1);
        expect(component.connectedSuuntoAccounts).toHaveLength(1);
        expect(component.connectedSuuntoAccounts[0].userName).toBe('suunto-user');
        expect(accountTitles).toEqual(['suunto-user']);
        expect(fixture.nativeElement.textContent).not.toContain('Syncing connection details...');
    });

    it('renders connected Suunto accounts in a stable sorted order', () => {
        component.hasProAccess = true;
        component.serviceTokens = [
            { accessToken: 'token-b', userName: 'bravo', dateCreated: 1711000000000 } as any,
            { accessToken: 'token-a', userName: 'alpha', dateCreated: 1710000000000 } as any,
        ];
        fixture.detectChanges();

        const accountTitles = Array.from(
            fixture.nativeElement.querySelectorAll('.connected-account-title'),
        ).map((element: Element) => element.textContent?.trim());

        expect(component.connectedSuuntoAccounts.map(account => account.userName)).toEqual(['alpha', 'bravo']);
        expect(accountTitles).toEqual(['alpha', 'bravo']);
        expect(component.connectedSuuntoAccounts[0].trackKey).toBe('alpha:1710000000000');
    });
});
