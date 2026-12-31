import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConnectionsDirectoryState } from '../connections-directory/connections-directory-state';
import { ServicesCorosComponent } from './services.coros.component';
import { ServiceSyncingStateComponent } from '../../shared/service-syncing-state/service-syncing-state.component';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { MatSnackBarModule, MatSnackBar } from '@angular/material/snack-bar';
import { RouterTestingModule } from '@angular/router/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatChipsModule } from '@angular/material/chips';
import { MatInputModule } from '@angular/material/input';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatButtonModule } from '@angular/material/button';
import { MatDividerModule } from '@angular/material/divider';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatDialog } from '@angular/material/dialog';
import { AppFileService } from '../../../services/app.file.service';
import { Analytics } from 'app/firebase/analytics';
import { AppEventService } from '../../../services/app.event.service';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppWindowService } from '../../../services/app.window.service';
import { LoggerService } from '../../../services/logger.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { of, Subject } from 'rxjs';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { ServiceConnectionStatusComponent } from '../service-connection-status/service-connection-status.component';
import { buildSuuntoServiceConnectionViewModel } from '../../../helpers/suunto-service-connection.helper';
import { Auth2ServiceTokenInterface, ServiceNames, User } from '@sports-alliance/sports-lib';
import { AppUserInterface, AppUserServiceMetaInterface } from '../../../models/app-user.interface';
import { ServiceOAuthCompletionResult } from '@shared/service-connection';

describe('ServicesCorosComponent', () => {
    let component: ServicesCorosComponent;
    let fixture: ComponentFixture<ServicesCorosComponent>;
    let mockUserService: any;
    let mockAnalyticsService: any;
    let mockDialog: any;
    let mockHapticsService: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

    beforeEach(async () => {
        mockHapticsService = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
        mockDialog = {
            open: vi.fn(() => ({
                afterClosed: () => of(true),
            })),
        };
        mockAnalyticsService = {
            logEvent: vi.fn(),
            logActivitySyncRouteToggle: vi.fn(),
            logActivitySyncRouteBackfill: vi.fn(),
        };
        mockUserService = {
            user: vi.fn(() => ({ uid: 'user-1' })),
            isAdmin: vi.fn(),
            requestAndSetCurrentUserCOROSAPIAccessToken: vi.fn(),
            checkCurrentUserCOROSBindingState: vi.fn().mockResolvedValue({ status: 'bound', bound: true }),
            getCurrentUserServiceTokenAndRedirectURI: vi.fn(),
            getServiceToken: vi.fn().mockReturnValue(of([])),
            watchSuuntoServiceConnectionView: vi.fn().mockReturnValue(of(buildSuuntoServiceConnectionViewModel({
                hasToken: false,
                serviceMeta: null,
            }))),
            getUserMetaForService: vi.fn().mockReturnValue(of(undefined)),
            updateUserProperties: vi.fn().mockResolvedValue(undefined),
            updateActivitySyncRouteSettings: vi.fn().mockResolvedValue(undefined),
            backfillActivitySyncRouteForCurrentUser: vi.fn().mockResolvedValue({ scanned: 0, queued: 0, skippedByReason: {}, failedCount: 0, failedEvents: [] }),
            deauthorizeService: vi.fn().mockResolvedValue(undefined),
        };

        await TestBed.configureTestingModule({
            declarations: [ServicesCorosComponent, ServiceSyncingStateComponent, ServiceConnectionStatusComponent],
            imports: [
                MatCardModule,
                MatIconModule,
                HttpClientTestingModule,
                MatSnackBarModule,
                RouterTestingModule,
                FormsModule,
                MatDatepickerModule,
                MatNativeDateModule,
                MatChipsModule,
                MatInputModule,
                MatFormFieldModule,
                MatSlideToggleModule,
                MatButtonModule,
                MatDividerModule,
                MatProgressBarModule,
                MatTabsModule,
            ],
            providers: [
                ConnectionsDirectoryState,
                { provide: AppFileService, useValue: {} },
                { provide: Analytics, useValue: {} },
                { provide: AppEventService, useValue: {} },
                { provide: AppAuthService, useValue: { user$: { pipe: () => ({ subscribe: () => { } }) } } },
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppWindowService, useValue: { currentDomain: 'http://localhost', windowRef: { location: { href: '' } } } },
                { provide: LoggerService, useValue: { error: vi.fn(), log: vi.fn() } },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: AppHapticsService, useValue: mockHapticsService },
                { provide: MatDialog, useValue: mockDialog },
            ],
            schemas: [CUSTOM_ELEMENTS_SCHEMA]
        }).compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(ServicesCorosComponent);
        component = fixture.componentInstance;
        component.hasProAccess = true;
        fixture.detectChanges();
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
        expect(TestBed.inject(AppUserService).requestAndSetCurrentUserCOROSAPIAccessToken).not.toHaveBeenCalled();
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

    it('does not restart secondary listeners after teardown during initialization', async () => {
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        const pending = component.ngOnChanges();
        fixture.destroy();
        await pending;
        expect(mockUserService.watchSuuntoServiceConnectionView).not.toHaveBeenCalled();
    });

    it('renders connection status outside the provider tool tabs', () => {
        fixture.detectChanges();

        const connectionStatus = fixture.nativeElement.querySelector('.service-connection-status');
        const providerToolTabs = fixture.nativeElement.querySelector('.provider-tools-tabs');
        const providerToolPanel = fixture.nativeElement.querySelector('.provider-tools-panel');
        const providerTabs = fixture.nativeElement.querySelectorAll('a[mat-tab-link]');

        expect(connectionStatus).toBeTruthy();
        expect(connectionStatus.textContent).toContain('COROS');
        expect(providerToolTabs.tagName.toLowerCase()).toBe('nav');
        expect(fixture.nativeElement.querySelector('mat-tab-group')).toBeFalsy();
        expect(providerToolPanel).toBeTruthy();
        expect(providerTabs.length).toBe(2);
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
        component.hasProAccess = false;
        component.user = { uid: 'user-1', settings: {} } as any;
        component.activeProviderTool = 'auto-sync';
        component.showOnlyActiveProviderTool = true;
        fixture.detectChanges();

        const toolPanels = fixture.nativeElement.querySelectorAll('.provider-tool-panel');

        expect(fixture.nativeElement.querySelector('.provider-tools-tabs')).toBeNull();
        expect(fixture.nativeElement.querySelector('.provider-tools-panel')).toBeNull();
        expect(toolPanels).toHaveLength(1);
        expect(toolPanels[0].hidden).toBe(false);
        expect(toolPanels[0].classList).toContain('provider-tool-panel--focused');
        expect(toolPanels[0].querySelector('.activity-sync-destination-selector')).toBeTruthy();
        expect(toolPanels[0].textContent).toContain('To Wahoo');
        expect(toolPanels[0].querySelector('.tool-subsection-title')?.textContent)
            .toContain('Send COROS activities to Suunto');
        expect(toolPanels[0].textContent).toContain('Sending COROS activities to Suunto is a Pro feature.');
    });

    it('renders disconnect beside the connected account details', () => {
        component.hasProAccess = true;
        component.serviceTokens = [{
            accessToken: 'token',
            openId: 'coros-user',
            dateCreated: new Date('2026-05-03T10:00:00Z'),
        } as any];
        fixture.detectChanges();

        const accountRow = fixture.nativeElement.querySelector('.connection-account-row');

        expect(accountRow).toBeTruthy();
        expect(accountRow.textContent).toContain('coros-user');
        expect(accountRow.querySelector('.connected-account-list')).toBeTruthy();
        expect(accountRow.querySelector('.connected-account-title')?.textContent).toContain('coros-user');
        expect(accountRow.querySelector('.connected-account-line')?.textContent).toContain('Connected:');
        expect(accountRow.querySelector('.connected-account-line')?.textContent).toContain('Active account');
        expect(accountRow.querySelector('mat-list')).toBeFalsy();
        expect(accountRow.querySelector('.connection-disconnect-button')?.textContent).toContain('Disconnect');
        expect(fixture.nativeElement.querySelector('.service-connection-status__actions .connection-disconnect-button')).toBeFalsy();
    });

    it('checks the active COROS binding once when the connection summary is shown', async () => {
        component.user = { uid: 'user-1', settings: {} } as any;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as any;

        (component as any).onServiceDataChanged();
        (component as any).onServiceDataChanged();
        await Promise.resolve();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledWith('user-1', 'coros-user', undefined);
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(component.corosBindingStateCheckError).toBe(false);
    });

    it.each(['hasProAccess', 'allowBindingVerification'])('does not verify a retained COROS account while %s is false', async flag => {
        mockUserService.getUserMetaForService.mockReturnValue(of({
            connectionState: 'connected',
            connectionAccounts: [{ providerUserId: 'coros-user' }],
        }));
        const statuses = vi.fn();
        component.directoryStatusChange.subscribe(statuses);
        fixture.componentRef.setInput('user', new User('user-1'));
        fixture.componentRef.setInput('inPanel', true);
        fixture.componentRef.setInput(flag, false);
        fixture.detectChanges();
        component.retryCOROSBindingStateCheck();
        await Promise.resolve();
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(statuses).toHaveBeenLastCalledWith({ state: 'unavailable' });

        fixture.componentRef.setInput(flag, true);
        fixture.detectChanges();
        await Promise.resolve();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(statuses).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'connected' }));
    });

    it.each(['hasProAccess', 'allowBindingVerification'])('invalidates an in-flight check when %s changes and verifies again on return', async flag => {
        let finishFirst!: (result: any) => void;
        let finishSecond!: (result: any) => void;
        mockUserService.checkCurrentUserCOROSBindingState
            .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
            .mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve; }));
        mockUserService.getUserMetaForService.mockReturnValue(of({
            connectionState: 'connected',
            connectionAccounts: [{ providerUserId: 'coros-user' }],
        }));
        const statuses = vi.fn();
        component.directoryStatusChange.subscribe(statuses);
        fixture.componentRef.setInput('user', { uid: 'user-1', settings: {} });
        fixture.componentRef.setInput('inPanel', true);
        fixture.componentRef.setInput('hasProAccess', true);
        fixture.detectChanges();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(component.isCheckingCOROSBindingState).toBe(true);

        fixture.componentRef.setInput(flag, false);
        fixture.detectChanges();
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(statuses).toHaveBeenLastCalledWith({ state: 'unavailable' });
        component.retryCOROSBindingStateCheck();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(fixture.nativeElement.querySelector('.coros-binding-check--error button')).toBeNull();

        fixture.componentRef.setInput(flag, true);
        fixture.detectChanges();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        finishFirst({ status: 'unbound', bound: false });
        await Promise.resolve();
        expect(component.isCheckingCOROSBindingState).toBe(true);
        expect(component.isReconnectRequired).toBe(false);
        finishSecond({ status: 'bound', bound: true });
        await Promise.resolve();
        expect(statuses).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'connected' }));
    });

    it('does not check binding state in the tools-only dialog or while reconnect is required', async () => {
        component.user = { uid: 'user-1', settings: {} } as any;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as any;
        component.showConnectionSummary = false;

        (component as any).onServiceDataChanged();
        await Promise.resolve();
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();

        component.showConnectionSummary = true;
        component.serviceMeta = { connectionState: 'reconnect_required' } as any;
        (component as any).onServiceDataChanged();
        await Promise.resolve();
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
    });

    it('distinguishes a retained COROS account from an active connection', () => {
        component.inPanel = true;
        component.serviceTokens = [{ providerUserId: 'old-account' }];
        Object.assign(component, { serviceMeta: { connectionState: 'reconnect_required' } });
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Previous account');
        expect(fixture.nativeElement.textContent).not.toContain('Active account');
    });

    it('checks again after the same COROS account reconnects', async () => {
        component.user = { uid: 'user-1', settings: {} } as any;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as any;
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user' } as any;

        (component as any).onServiceDataChanged();
        await Promise.resolve();
        component.serviceMeta = { connectionState: 'reconnect_required', providerUserId: 'coros-user' } as any;
        (component as any).onServiceDataChanged();
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user' } as any;
        (component as any).onServiceDataChanged();
        await Promise.resolve();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
    });

    it.each(['isConnecting', 'isDisconnecting'] as const)('pauses automatic and manual binding checks while %s', async pendingState => {
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component[pendingState] = true;

        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();
        component.retryCOROSBindingStateCheck();
        await Promise.resolve();

        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
    });

    it.each(['existing connection', 'new connection', 'late first snapshot'] as const)('pauses and resumes binding checks around OAuth for the %s', async connection => {
        const status = vi.fn();
        component.inPanel = true;
        component.directoryStatusChange.subscribe(status);
        let finishCheck!: () => void;

        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(
            new Promise<void>(resolve => { finishCheck = resolve; }).then(() => ({ status: 'bound', bound: true })),
        );
        const meta$ = new Subject<AppUserServiceMetaInterface | undefined>();
        mockUserService.getUserMetaForService.mockReturnValue(meta$);
        let completeOAuth!: (result: ServiceOAuthCompletionResult) => void;
        mockUserService.requestAndSetCurrentUserCOROSAPIAccessToken.mockReturnValueOnce(
            new Promise<ServiceOAuthCompletionResult>(resolve => { completeOAuth = resolve; }),
        );
        const route = TestBed.inject(ActivatedRoute);
        let queryParams = convertToParamMap({ serviceName: ServiceNames.COROSAPI, code: 'code', state: 'state' });
        vi.spyOn(route.snapshot, 'queryParamMap', 'get').mockImplementation(() => queryParams);
        vi.spyOn(TestBed.inject(Router), 'navigate').mockImplementation(async () => {
            queryParams = convertToParamMap({ serviceName: ServiceNames.COROSAPI });

            return true;
        });
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        await component.ngOnChanges();
        meta$.next(connection === 'existing connection'
            ? { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'old-generation',
                connectionAccounts: [{ providerUserId: 'coros-user' }] }
            : undefined);

        expect(component.isConnecting).toBe(true);
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();

        const account = { connectionState: 'connected' as const, providerUserId: 'coros-user', connectionStateGeneration: 'new-generation',
            connectionAccounts: [{ providerUserId: 'coros-user' }] };

        if (connection !== 'late first snapshot') meta$.next(account);

        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
        expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
        completeOAuth({ connected: true, outcome: 'connected' });

        await vi.waitFor(() => expect(component.isConnecting).toBe(false));

        if (connection === 'late first snapshot') {
            expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
            expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
            meta$.next(account);
        }

        await vi.waitFor(() => expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1));
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledWith('user-1', 'coros-user', 'new-generation');
        fixture.detectChanges();
        expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));
        expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
        expect(fixture.nativeElement.querySelector('.service-connection-status__state').textContent).not.toContain('Connected');
        finishCheck();
        await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith({ state: 'connected', account: 'coros-user' }));
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        expect(mockHapticsService.success).toHaveBeenCalledTimes(1);
    });

    it('keeps the COROS receipt and recovery available while new imports and retries wait for verification', () => {
        const directory = TestBed.inject(ConnectionsDirectoryState);
        component.user = new User('owner');
        component.hasProAccess = true;
        component.inPanel = true;
        component.showOnlyActiveProviderTool = true;
        component.showConnectionSummary = false;
        component.activeProviderTool = 'history';
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        const root = fixture.nativeElement;

        for (const state of ['checking', 'unavailable', 'reconnect'] as const) {
            directory.statuses.set({ coros: { state } });
            fixture.detectChanges();
            const receipt = root.querySelector('app-connection-history-status');
            expect(receipt.retryDisabled).toBe(true);
            expect(receipt.disabled).toBe(false);
            expect(root.querySelector('app-history-import-form')).toBeNull();
        }

        directory.statuses.set({ coros: { state: 'connected' } });
        fixture.detectChanges();
        expect(root.querySelector('app-connection-history-status').retryDisabled).toBe(false);
        expect(root.querySelector('app-history-import-form')).toBeTruthy();
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
    });

    it('keeps a completed disconnect disconnected while its old account projection is still visible', async () => {
        component.hasProAccess = true;
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.forceConnected = true;
        component.serviceMeta = { connectionStateGeneration: 'disconnected-generation' };

        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();
        component.retryCOROSBindingStateCheck();
        await Promise.resolve();
        fixture.detectChanges();

        expect(component.isConnectedToService()).toBe(false);
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('.connected-account-item')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('.connection-disconnect-button')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('.qs-mat-primary')?.textContent).toContain('Connect');
        expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('a[href="/send-activities/coros"]')).toBeFalsy();
    });

    it('discards a missing-connection error from a check that raced a completed disconnect', async () => {
        let rejectCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise((_resolve, reject) => {
            rejectCheck = reject;
        }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'connected-generation' };
        const serviceData = component as unknown as { onServiceDataChanged(): void };
        serviceData.onServiceDataChanged();
        component.serviceMeta = { connectionState: 'disconnect_pending', providerUserId: 'coros-user', connectionStateGeneration: 'pending-generation' };
        serviceData.onServiceDataChanged();
        component.serviceMeta = { connectionStateGeneration: 'disconnected-generation' };
        serviceData.onServiceDataChanged();

        rejectCheck(Object.assign(new Error('Connect COROS before sending data.'), { code: 'functions/unauthenticated' }));
        await Promise.resolve();
        fixture.detectChanges();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(component.corosBindingStateCheckError).toBe(false);
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(fixture.nativeElement.querySelector('.coros-binding-check--error')).toBeFalsy();
        expect(mockHapticsService.error).not.toHaveBeenCalled();
    });

    it('discards a check failure while disconnect confirmation is open before metadata changes', async () => {
        let rejectCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise((_resolve, reject) => {
            rejectCheck = reject;
        }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();
        component.isDisconnecting = true;

        rejectCheck(new Error('old check failed'));
        await Promise.resolve();

        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(component.corosBindingStateCheckError).toBe(false);
        expect(component.isCheckingCOROSBindingState).toBe(false);
    });

    it('resumes a discarded binding check after cancelling disconnect confirmation', async () => {
        const dialogClosed = new Subject<boolean>();
        mockDialog.open.mockReturnValueOnce({ afterClosed: () => dialogClosed.asObservable() });
        let rejectCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise((_resolve, reject) => {
            rejectCheck = reject;
        }));
        component.user = {
            uid: 'user-1',
            settings: { serviceSyncSettings: { activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true },
            } } },
        } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();
        const disconnect = component.deauthorizeService(null);
        expect(component.isDisconnecting).toBe(true);

        rejectCheck(new Error('discarded check'));
        await Promise.resolve();
        dialogClosed.next(false);
        await disconnect;
        await Promise.resolve();

        expect(mockUserService.deauthorizeService).not.toHaveBeenCalled();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        expect(component.isDisconnecting).toBe(false);
        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(component.corosBindingStateCheckError).toBe(false);
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
    });

    it('does not restart a binding check after successful disconnect while metadata is catching up', async () => {
        let completeDisconnect!: () => void;
        const connectionStates: boolean[] = [];
        component.connectionStateChanged.subscribe(state => connectionStates.push(state));
        mockUserService.deauthorizeService.mockReturnValueOnce(new Promise<void>(resolve => { completeDisconnect = resolve; }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'old-generation' };
        const serviceData = component as unknown as { onServiceDataChanged(): void };
        serviceData.onServiceDataChanged();
        await Promise.resolve();
        const disconnect = component.deauthorizeService(null);
        await Promise.resolve();
        serviceData.onServiceDataChanged();

        completeDisconnect();
        await disconnect;
        await Promise.resolve();
        serviceData.onServiceDataChanged();
        component.retryCOROSBindingStateCheck();

        expect(mockUserService.deauthorizeService).toHaveBeenCalledTimes(1);
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(component.isConnectedToService()).toBe(false);
        expect(connectionStates.at(-1)).toBe(false);

        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'reconnected-generation' };
        serviceData.onServiceDataChanged();
        await Promise.resolve();

        expect(component.isConnectedToService()).toBe(true);
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
    });

    it('discards an earlier check that fails after disconnect succeeds before metadata arrives', async () => {
        let rejectCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise((_resolve, reject) => {
            rejectCheck = reject;
        }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'connected-generation' };
        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();

        await component.deauthorizeService(null);
        expect(component.isDisconnecting).toBe(false);
        rejectCheck(Object.assign(new Error('Connect COROS before sending data.'), { code: 'functions/unauthenticated' }));
        await Promise.resolve();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(component.corosBindingStateCheckError).toBe(false);
        expect(component.isCheckingCOROSBindingState).toBe(false);
    });

    it('checks a newer connection that arrives while an earlier disconnect is finishing', async () => {
        let completeDisconnect!: () => void;
        mockUserService.deauthorizeService.mockReturnValueOnce(new Promise<void>(resolve => { completeDisconnect = resolve; }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'old-generation' };
        const serviceData = component as unknown as { onServiceDataChanged(): void };
        serviceData.onServiceDataChanged();
        await Promise.resolve();
        const disconnect = component.deauthorizeService(null);
        await Promise.resolve();
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'new-generation' };
        serviceData.onServiceDataChanged();
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

        completeDisconnect();
        await disconnect;
        await Promise.resolve();

        expect(component.isConnectedToService()).toBe(true);
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenLastCalledWith('user-1', 'coros-user', 'new-generation');
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
    });

    it('does not emit another connection state if disconnect completion tears down the view', async () => {
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        const emit = vi.spyOn(component.connectionStateChanged, 'emit');
        mockAnalyticsService.logEvent.mockImplementation(event => {
            if (event === 'disconnected_from_service') fixture.destroy();
        });

        await component.deauthorizeService(null);

        expect(emit).toHaveBeenCalledTimes(1);
        expect(mockUserService.checkCurrentUserCOROSBindingState).not.toHaveBeenCalled();
    });

    it('checks a new generation of the same COROS account and ignores the earlier rejection', async () => {
        let rejectOldCheck!: (reason: unknown) => void;
        let resolveNewCheck!: (result: { status: 'bound'; bound: true }) => void;
        mockUserService.checkCurrentUserCOROSBindingState
            .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOldCheck = reject; }))
            .mockReturnValueOnce(new Promise(resolve => { resolveNewCheck = resolve; }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        component.serviceMeta = { connectionState: 'connected', providerUserId: 'coros-user', connectionStateGeneration: 'old-generation' };
        const serviceData = component as unknown as { onServiceDataChanged(): void };
        serviceData.onServiceDataChanged();
        component.serviceMeta = { ...component.serviceMeta, connectionStateGeneration: 'new-generation' };
        serviceData.onServiceDataChanged();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        rejectOldCheck(new Error('old generation failed'));
        await Promise.resolve();
        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(component.isCheckingCOROSBindingState).toBe(true);
        expect(component.corosBindingStateCheckError).toBe(false);

        resolveNewCheck({ status: 'bound', bound: true });
        await Promise.resolve();
        expect(component.isCheckingCOROSBindingState).toBe(false);
    });

    it('continues reporting a missing-connection error when the current connection has not changed', async () => {
        const error = Object.assign(new Error('Connect COROS before sending data.'), { code: 'functions/unauthenticated' });
        mockUserService.checkCurrentUserCOROSBindingState.mockRejectedValueOnce(error);
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];

        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();
        await Promise.resolve();
        fixture.detectChanges();

        expect(TestBed.inject(LoggerService).error).toHaveBeenCalledWith(error);
        expect(component.corosBindingStateCheckError).toBe(true);
        expect(fixture.nativeElement.querySelector('.coros-binding-check--error')).toBeTruthy();
        expect(mockHapticsService.error).not.toHaveBeenCalled();
    });

    it.each(['user', 'provider'] as const)('ignores an earlier check rejection after the %s account changes', async changedAccount => {
        let rejectCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise((_resolve, reject) => {
            rejectCheck = reject;
        }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        (component as unknown as { onServiceDataChanged(): void }).onServiceDataChanged();

        if (changedAccount === 'user') {
            component.user = { uid: 'user-2', settings: {} } as AppUserInterface;
        } else {
            component.serviceTokens = [{ providerUserId: 'coros-other-user' }];
        }

        rejectCheck(new Error('earlier account failed'));
        await Promise.resolve();

        expect(TestBed.inject(LoggerService).error).not.toHaveBeenCalled();
        expect(component.corosBindingStateCheckError).toBe(false);
    });

    it('preserves the newer retry state when a legacy account leaves and returns before an old check rejects', async () => {
        let rejectOldCheck!: (reason: unknown) => void;
        mockUserService.checkCurrentUserCOROSBindingState
            .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOldCheck = reject; }))
            .mockRejectedValueOnce(new Error('current check failed'));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        const serviceData = component as unknown as { onServiceDataChanged(): void };
        serviceData.onServiceDataChanged();
        component.serviceTokens = [];
        serviceData.onServiceDataChanged();
        component.serviceTokens = [{ providerUserId: 'coros-user' }];
        serviceData.onServiceDataChanged();
        await Promise.resolve();

        rejectOldCheck(new Error('earlier check failed'));
        await Promise.resolve();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        expect(TestBed.inject(LoggerService).error).toHaveBeenCalledTimes(1);
        expect(TestBed.inject(LoggerService).error).toHaveBeenCalledWith(expect.objectContaining({ message: 'current check failed' }));
        expect(component.corosBindingStateCheckError).toBe(true);
        expect(component.isCheckingCOROSBindingState).toBe(false);
    });

    it('checks the current token once after the stale-result cooldown expires', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-16T10:00:00Z'));

        try {
            const retryAt = Date.now() + 15_000;
            mockUserService.checkCurrentUserCOROSBindingState
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt })
                .mockResolvedValueOnce({ status: 'bound', bound: true });
            component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
            component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as Auth2ServiceTokenInterface[];
            const testComponent = component as unknown as { onServiceDataChanged(): void };

            testComponent.onServiceDataChanged();
            await Promise.resolve();
            await Promise.resolve();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

            testComponent.onServiceDataChanged();
            await Promise.resolve();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(14_999);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);

            expect(component.isCheckingCOROSBindingState).toBe(false);
            expect(component.corosBindingStateCheckError).toBe(false);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it('does not chain automatic retries when the delayed stale retry is also stale', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-16T10:00:00Z'));

        try {
            mockUserService.checkCurrentUserCOROSBindingState
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt: Date.now() + 15_000 })
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt: Date.now() + 30_000 })
                .mockResolvedValueOnce({ status: 'bound', bound: true });
            component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
            component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as Auth2ServiceTokenInterface[];
            const testComponent = component as unknown as { onServiceDataChanged(): void };

            testComponent.onServiceDataChanged();
            await Promise.resolve();
            await Promise.resolve();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(15_000);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(30_000);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    async function openDirectoryAccount() {
        const metadata = new Subject<AppUserServiceMetaInterface>();
        mockUserService.getUserMetaForService.mockReturnValue(metadata);
        const status = vi.fn();
        component.directoryStatusChange.subscribe(status);
        component.inPanel = true;
        component.user = new User('user-1');
        await component.ngOnChanges();
        const account = { connectionState: 'connected' as const, connectionAccounts: [{ providerUserId: 'coros-user' }] };
        metadata.next(account);
        await Promise.resolve();

        return { status, metadata, account };
    }

    it('keeps the directory checking throughout the stale interval until COROS confirms the binding', async () => {
        vi.useFakeTimers();

        try {
            mockUserService.checkCurrentUserCOROSBindingState
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt: Date.now() + 15_000 })
                .mockResolvedValueOnce({ status: 'bound', bound: true });
            const { status, metadata, account } = await openDirectoryAccount();
            expect(status).toHaveBeenLastCalledWith({ state: 'checking' });

            await vi.advanceTimersByTimeAsync(14_999);
            metadata.next({ ...account, providerUserId: 'coros-user' });
            fixture.detectChanges();
            expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
            expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));
            expect(fixture.nativeElement.querySelector('.service-connection-status__state').textContent).toContain('Checking');
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(1);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
            expect(status).toHaveBeenLastCalledWith({ state: 'connected', account: 'coros-user' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps COROS unavailable after a second stale result until a manual retry succeeds', async () => {
        vi.useFakeTimers();

        try {
            mockUserService.checkCurrentUserCOROSBindingState
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt: Date.now() + 15_000 })
                .mockResolvedValueOnce({ status: 'stale', bound: null, retryAt: Date.now() + 30_000 })
                .mockResolvedValueOnce({ status: 'bound', bound: true });
            const { status, metadata, account } = await openDirectoryAccount();
            await vi.advanceTimersByTimeAsync(15_000);
            expect(status).toHaveBeenLastCalledWith({ state: 'unavailable' });
            metadata.next({ ...account, providerUserId: 'coros-user' });
            fixture.detectChanges();
            const retry = fixture.nativeElement.querySelector('.coros-binding-check--error button');
            expect(retry.disabled).toBe(true);
            expect(fixture.nativeElement.querySelector('.service-connection-status__state').textContent).toContain('unavailable');

            await vi.advanceTimersByTimeAsync(15_000);
            fixture.detectChanges();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
            expect(status).toHaveBeenLastCalledWith({ state: 'unavailable' });
            expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));
            expect(retry.disabled).toBe(false);
            retry.click();
            expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
            await Promise.resolve();
            expect(status).toHaveBeenLastCalledWith({ state: 'connected', account: 'coros-user' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the first unbound result across old account snapshots until the generation changes', async () => {
        mockUserService.checkCurrentUserCOROSBindingState.mockResolvedValueOnce({ status: 'unbound', bound: false });
        const { status, metadata, account } = await openDirectoryAccount();
        metadata.next({ ...account, providerUserId: 'coros-user' });
        fixture.detectChanges();

        expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));
        expect(status).toHaveBeenLastCalledWith({ state: 'reconnect' });
        expect(fixture.nativeElement.querySelector('.service-connection-status__state').textContent).toContain('Reconnect required');
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);

        metadata.next({ ...account, connectionStateGeneration: 'next' });
        expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
        await Promise.resolve();
        expect(status).toHaveBeenLastCalledWith({ state: 'connected', account: 'coros-user' });
    });

    it('does not publish a connected account between an unbound retry and the reconnect metadata', async () => {
        vi.useFakeTimers();

        try {
            mockUserService.checkCurrentUserCOROSBindingState
                .mockResolvedValueOnce({ status: 'stale', bound: null })
                .mockResolvedValueOnce({ status: 'unbound', bound: false });
            const { status, metadata, account } = await openDirectoryAccount();
            await vi.advanceTimersByTimeAsync(15_000);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
            expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));

            metadata.next({ ...account, connectionState: 'reconnect_required' });
            expect(status).toHaveBeenLastCalledWith({ state: 'reconnect' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the directory unverified across metadata changes until a binding retry succeeds', async () => {
        mockUserService.checkCurrentUserCOROSBindingState.mockRejectedValueOnce(new Error('temporarily unavailable'));
        const { status, metadata, account } = await openDirectoryAccount();
        expect(status).toHaveBeenLastCalledWith({ state: 'unavailable' });

        metadata.next({ ...account, providerUserId: 'coros-user' });
        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
        expect(status).toHaveBeenLastCalledWith({ state: 'unavailable' });
        expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ state: 'connected' }));

        component.retryCOROSBindingStateCheck();
        expect(status).toHaveBeenLastCalledWith({ state: 'checking' });
        await Promise.resolve();
        expect(status).toHaveBeenLastCalledWith({ state: 'connected', account: 'coros-user' });
    });

    it('shows a retry action when the binding check is temporarily unavailable', async () => {
        mockUserService.checkCurrentUserCOROSBindingState
            .mockRejectedValueOnce(new Error('temporarily unavailable'))
            .mockResolvedValueOnce({ status: 'bound', bound: true });
        component.user = { uid: 'user-1', settings: {} } as any;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as any;

        (component as any).onServiceDataChanged();
        await Promise.resolve();
        fixture.detectChanges();

        expect(component.corosBindingStateCheckError).toBe(true);
        expect(fixture.nativeElement.querySelector('.coros-binding-check--error')?.textContent)
            .toContain('Could not verify the COROS connection.');

        component.retryCOROSBindingStateCheck();
        await Promise.resolve();
        fixture.detectChanges();

        expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        expect(component.corosBindingStateCheckError).toBe(false);
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
    });

    it('keeps Retry disabled until the server-provided binding cooldown expires', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-16T10:00:00Z'));

        try {
            const retryAt = Date.now() + 15_000;
            mockUserService.checkCurrentUserCOROSBindingState
                .mockRejectedValueOnce({ details: { retryAt } })
                .mockResolvedValueOnce({ status: 'bound', bound: true });
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as any;

            (component as any).onServiceDataChanged();
            await Promise.resolve();
            fixture.detectChanges();

            const retryButton = fixture.nativeElement.querySelector('.coros-binding-check--error button');
            expect(retryButton?.disabled).toBe(true);
            component.retryCOROSBindingStateCheck();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(1);
            expect(mockHapticsService.selection).not.toHaveBeenCalled();

            vi.advanceTimersByTime(15_000);
            fixture.detectChanges();
            expect(retryButton?.disabled).toBe(false);

            component.retryCOROSBindingStateCheck();
            await Promise.resolve();
            fixture.detectChanges();

            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
            expect(component.corosBindingStateCheckError).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the active account cooldown when an earlier account check resolves late', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-16T10:00:00Z'));

        try {
            let resolveFirstCheck!: (value: { status: 'bound'; bound: true }) => void;
            let rejectSecondCheck!: (reason: unknown) => void;
            mockUserService.checkCurrentUserCOROSBindingState
                .mockReturnValueOnce(new Promise(resolve => {
                    resolveFirstCheck = resolve;
                }))
                .mockReturnValueOnce(new Promise((_resolve, reject) => {
                    rejectSecondCheck = reject;
                }));
            component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
            component.serviceTokens = [{ accessToken: 'token-a', openId: 'coros-a' }] as Auth2ServiceTokenInterface[];
            const testComponent = component as unknown as { onServiceDataChanged(): void };

            testComponent.onServiceDataChanged();
            component.serviceTokens = [{ accessToken: 'token-b', openId: 'coros-b' }] as Auth2ServiceTokenInterface[];
            testComponent.onServiceDataChanged();

            rejectSecondCheck({ details: { retryAt: Date.now() + 15_000 } });
            await Promise.resolve();
            await Promise.resolve();
            fixture.detectChanges();

            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenNthCalledWith(1, 'user-1', 'coros-a', undefined);
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenNthCalledWith(2, 'user-1', 'coros-b', undefined);
            expect(component.isCOROSBindingStateRetryDisabled).toBe(true);

            resolveFirstCheck({ status: 'bound', bound: true });
            await Promise.resolve();
            await Promise.resolve();
            fixture.detectChanges();

            const retryButton = fixture.nativeElement.querySelector('.coros-binding-check--error button');
            expect(retryButton?.disabled).toBe(true);
            component.retryCOROSBindingStateCheck();
            expect(mockUserService.checkCurrentUserCOROSBindingState).toHaveBeenCalledTimes(2);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it('does not update the view after an in-flight binding check outlives the component', async () => {
        let resolveBindingState!: (value: { status: 'bound'; bound: true }) => void;
        mockUserService.checkCurrentUserCOROSBindingState.mockReturnValueOnce(new Promise(resolve => {
            resolveBindingState = resolve;
        }));
        component.user = { uid: 'user-1', settings: {} } as AppUserInterface;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' }] as Auth2ServiceTokenInterface[];

        const testComponent = component as unknown as {
            onServiceDataChanged(): void;
            changeDetectorRef: { markForCheck(): void };
        };

        const markForCheck = vi.spyOn(testComponent.changeDetectorRef, 'markForCheck');

        testComponent.onServiceDataChanged();
        await Promise.resolve();
        markForCheck.mockClear();
        component.ngOnDestroy();
        resolveBindingState({ status: 'bound', bound: true });
        await Promise.resolve();
        await Promise.resolve();

        expect(component.isCheckingCOROSBindingState).toBe(false);
        expect(markForCheck).not.toHaveBeenCalled();
    });

    it('renders only the pinned active COROS account when legacy tokens remain', () => {
        component.hasProAccess = true;
        component.serviceMeta = { providerUserId: 'coros-active' } as any;
        component.serviceTokens = [
            {
                accessToken: 'old-token',
                openId: 'coros-old',
                dateCreated: 10,
                dateRefreshed: 10,
            },
            {
                accessToken: 'active-token',
                openId: 'coros-active',
                dateCreated: 20,
                dateRefreshed: 20,
            },
        ] as any;
        fixture.detectChanges();

        const accountItems = fixture.nativeElement.querySelectorAll('.connected-account-item');
        expect(accountItems).toHaveLength(1);
        expect(accountItems[0].textContent).toContain('coros-active');
        expect(accountItems[0].textContent).not.toContain('coros-old');
    });

    it('fails closed when the pinned COROS token is missing', () => {
        component.serviceMeta = { providerUserId: 'coros-missing' } as any;
        component.serviceTokens = [{ accessToken: 'token', openId: 'coros-other' }] as any;

        expect(component.activeCorosServiceToken).toBeUndefined();
        expect(component.isConnectedToService()).toBe(false);
    });

    it('does not treat preserved COROS tokens as connected while disconnect is pending', () => {
        component.serviceMeta = { connectionState: 'disconnect_pending' } as any;
        component.serviceTokens = [{
            accessToken: 'token',
            openId: 'coros-user',
        } as any];

        expect(component.isDisconnectPending).toBe(true);
        expect(component.isConnectedToService()).toBe(false);
        expect(component.connectionDescription).toContain('Disconnect is pending');
    });

    it('offers reconnect and blocks COROS tools when the preserved token requires reconnect', () => {
        component.hasProAccess = true;
        component.user = { uid: 'test-user-uid', settings: {} } as any;
        component.serviceMeta = { connectionState: 'reconnect_required' } as any;
        component.serviceTokens = [{
            accessToken: 'token',
            openId: 'coros-user',
        } as any];
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent;
        const connectButton = fixture.nativeElement.querySelector('.qs-mat-primary');

        expect(component.isReconnectRequired).toBe(true);
        expect(component.hasStoredCOROSConnection).toBe(true);
        expect(component.isConnectedToService()).toBe(false);
        expect(component.shouldShowConnectAction).toBe(true);
        expect(component.connectButtonLabel).toBe('Reconnect');
        expect(component.connectionDescription).toContain('Reconnect COROS');
        expect(content).toContain('Reconnect required');
        expect(content).toContain('Reconnect COROS before importing history.');
        expect(content).toContain('Reconnect COROS before uploading activities.');
        expect(content).toContain('Reconnect COROS before uploading routes.');
        expect(connectButton?.textContent).toContain('Reconnect');
        expect(fixture.nativeElement.querySelector('.connected-account-item')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.connection-disconnect-button')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('app-history-import-form')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('a[href="/send-activities/coros"]')).toBeFalsy();
        expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeFalsy();
    });

    it('shows reconnect action instead of retry copy when pending disconnect needs manual review', () => {
        component.hasProAccess = false;
        component.user = { uid: 'user-1' } as any;
        component.serviceMeta = {
            connectionState: 'disconnect_pending',
            disconnectManualReviewRequired: true,
        } as any;
        component.serviceTokens = [{
            accessToken: 'token',
            openId: 'coros-user',
        } as any];
        fixture.detectChanges();

        const content = fixture.nativeElement.textContent;
        const connectButton = fixture.nativeElement.querySelector('.qs-mat-primary');

        expect(component.isDisconnectManualReviewRequired).toBe(true);
        expect(component.shouldShowConnectAction).toBe(true);
        expect(component.canConnectServiceWithCurrentAccess).toBe(true);
        expect(content).toContain('Reconnect COROS');
        expect(content).toContain('COROS disconnect retries have stopped');
        expect(content).not.toContain('retrying the COROS disconnect');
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
        expect((component as any).canDisconnectWithoutProAccess).toBe(true);
        expect(connectButton?.textContent).toContain('View Pro plans');
        expect(connectButton?.disabled).toBe(false);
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

    describe('History Import Tab', () => {
        it('should be unlocked/available if user has pro access AND is connected', () => {
            component.hasProAccess = true;
            component.isAdmin = false;
            component.serviceTokens = [{ accessToken: 'token', openId: 'coros-user' } as any];
            fixture.detectChanges();

            const historyForm = fixture.nativeElement.querySelector('app-history-import-form');

            expect(historyForm).toBeTruthy();
        });

        it('should show connect message if user has pro access but is NOT connected', () => {
            component.hasProAccess = true;
            component.serviceTokens = [];
            fixture.detectChanges();

            const historyForm = fixture.nativeElement.querySelector('app-history-import-form');
            const content = fixture.nativeElement.textContent;

            expect(historyForm).toBeFalsy();
            expect(content).toContain('before importing history');
        });
    });

    describe('Upload Card', () => {
        it('shows direct activity and route uploads when COROS is connected', () => {
            component.hasProAccess = true;
            component.user = { uid: 'coros-tools-user', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' } as any];
            fixture.detectChanges();

            const uploadComponent = fixture.nativeElement.querySelector('a[href="/send-activities/coros"]');
            const routeUploadComponent = fixture.nativeElement.querySelector('app-upload-route-to-service');
            const content = fixture.nativeElement.textContent;
            expect(uploadComponent).toBeTruthy();
            expect(routeUploadComponent).toBeTruthy();
            expect(content).toContain('Send activities');
            expect(content).toContain('Upload GPX or FIT Route');
        });

        it('shows activity and route upload for another connected Pro user', () => {
            component.hasProAccess = true;
            component.user = { uid: 'another-coros-tools-user', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' } as any];
            fixture.detectChanges();

            expect(fixture.nativeElement.querySelector('a[href="/send-activities/coros"]')).toBeTruthy();
            expect(fixture.nativeElement.querySelector('app-upload-route-to-service')).toBeTruthy();
            expect(fixture.nativeElement.textContent).toContain('Upload GPX or FIT Route');
        });
    });

    describe('Activity Sync Card', () => {
        it('should show route toggle when COROS and Suunto are connected', () => {
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });
            fixture.detectChanges();

            const routeToggle = fixture.nativeElement.querySelector('mat-slide-toggle');
            expect(routeToggle).toBeTruthy();
        });

        it('allows only opt-out from COROS to Suunto until the account is verified', async () => {
            const directory = TestBed.inject(ConnectionsDirectoryState);
            const routeId = ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp;
            const route = { enabled: true };

            component.user = Object.assign(new User('user-1'), {
                settings: { serviceSyncSettings: { activitySyncRoutes: { [routeId]: route } } },
            });
            component.inPanel = true;
            component.showOnlyActiveProviderTool = true;
            component.activeProviderTool = 'auto-sync';
            component.hasProAccess = true;
            component.serviceTokens = [{ providerUserId: 'coros-user' }];
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true });
            directory.statuses.set({ coros: { state: 'checking' } });
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('mat-slide-toggle button').disabled).toBe(false);
            await component.onCorosToSuuntoRouteToggle(false);
            expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, { [routeId]: false });

            route.enabled = false;
            directory.statuses.set({ coros: { state: 'unavailable' } });
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeNull();
            await component.onCorosToSuuntoRouteToggle(true);
            expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenCalledOnce();

            directory.statuses.set({ coros: { state: 'connected' } });
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('mat-slide-toggle button').disabled).toBe(false);
            await component.onCorosToSuuntoRouteToggle(true);
            expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenLastCalledWith(component.user, { [routeId]: true });
        });

        it('should persist COROS->Suunto route toggle to settings', async () => {
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });

            await component.onCorosToSuuntoRouteToggle(true);

            expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, {
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: true
            });
            expect(mockAnalyticsService.logActivitySyncRouteToggle).toHaveBeenCalledWith(
                ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp,
                true
            );
        });

        it('should require both connections when enabling COROS->Suunto route', async () => {
            const snackBar = TestBed.inject(MatSnackBar);
            const snackBarSpy = vi.spyOn(snackBar, 'open');
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });

            await component.onCorosToSuuntoRouteToggle(true);

            expect(mockUserService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
            expect(snackBarSpy).toHaveBeenCalledWith(
                'Connect COROS and Suunto before turning on automatic activity sync.',
                undefined,
                { duration: 4000 }
            );
        });

        it('should block enabling COROS->Suunto route when Suunto requires reconnect despite a token', async () => {
            const snackBar = TestBed.inject(MatSnackBar);
            const snackBarSpy = vi.spyOn(snackBar, 'open');
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({
                hasToken: true,
                serviceMeta: { connectionState: 'reconnect_required' } as any,
            });

            await component.onCorosToSuuntoRouteToggle(true);

            expect(mockUserService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
            expect(snackBarSpy).toHaveBeenCalledWith(
                'Reconnect Suunto before turning on automatic activity sync.',
                undefined,
                { duration: 4000 }
            );
        });

        it('should block enabling COROS->Suunto route when COROS requires reconnect despite a token', async () => {
            const snackBar = TestBed.inject(MatSnackBar);
            const snackBarSpy = vi.spyOn(snackBar, 'open');
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceMeta = { connectionState: 'reconnect_required' } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });

            await component.onCorosToSuuntoRouteToggle(true);

            expect(mockUserService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
            expect(snackBarSpy).toHaveBeenCalledWith(
                'Reconnect COROS before turning on automatic activity sync.',
                undefined,
                { duration: 4000 }
            );
        });

        it('should allow disabling COROS->Suunto route when a service is disconnected', async () => {
            component.hasProAccess = true;
            component.user = {
                uid: 'user-1',
                settings: {
                    serviceSyncSettings: {
                        activitySyncRoutes: {
                            [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true }
                        }
                    }
                }
            } as any;
            component.serviceTokens = [] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: false, serviceMeta: null });

            await component.onCorosToSuuntoRouteToggle(false);

            expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(component.user, {
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: false
            });
            expect(mockAnalyticsService.logActivitySyncRouteToggle).toHaveBeenCalledWith(
                ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp,
                false
            );
        });

        it('should show reconnect-required copy instead of route controls when Suunto requires reconnect', () => {
            component.hasProAccess = true;
            component.user = { uid: 'user-1', settings: {} } as any;
            component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
            component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({
                hasToken: true,
                serviceMeta: { connectionState: 'reconnect_required' } as any,
            });

            fixture.detectChanges();

            expect(fixture.nativeElement.textContent).toContain('Reconnect Suunto before syncing COROS activities.');
            expect(fixture.nativeElement.querySelector('mat-slide-toggle')).toBeFalsy();
        });

        it('should show activity sync card for users outside the old rollout UID list', () => {
            component.hasProAccess = true;
            component.user = { uid: 'non-allowlisted-user', settings: {} } as any;
            fixture.detectChanges();

            expect(fixture.nativeElement.textContent).toContain('Send COROS activities to Suunto');
        });

    });

    it('should show neutral usage status when connected service is used by active route', () => {
        component.hasProAccess = true;
        component.user = {
            uid: 'u-1',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true }
                    }
                }
            }
        } as any;
        component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
        component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });
        fixture.detectChanges();

        const usageStatus = fixture.nativeElement.querySelector('.active-sync-usage');
        expect(usageStatus).toBeTruthy();
        expect(usageStatus.querySelector('mat-icon')?.textContent?.trim()).toBe('sync_alt');
        expect((usageStatus.textContent || '').trim()).toContain('Used by automatic sync');
    });

    it('should require confirmation before disconnect when active sync route would be disabled', async () => {
        component.hasProAccess = true;
        component.user = {
            uid: 'u-1',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true }
                    }
                }
            }
        } as any;
        component.serviceTokens = [{ accessToken: 'coros-token', openId: 'coros-user' }] as any;
        component.suuntoConnectionView = buildSuuntoServiceConnectionViewModel({ hasToken: true, serviceMeta: null });
        mockDialog.open.mockReturnValueOnce({
            afterClosed: () => of(false),
        });

        await component.deauthorizeService(new MouseEvent('click'));

        expect(mockDialog.open).toHaveBeenCalled();
        expect(mockDialog.open).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                data: expect.objectContaining({
                    confirmLabel: 'Disconnect and disable sync',
                    cancelLabel: 'Keep connected',
                }),
            })
        );
        expect(mockUserService.deauthorizeService).not.toHaveBeenCalled();
    });
});
