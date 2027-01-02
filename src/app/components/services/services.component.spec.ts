import { compile } from 'sass';
import { AnalyzeSetupService } from '../../services/analyze-setup.service';

import { Location } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConnectionsDirectoryComponent } from './connections-directory/connections-directory.component';
import { ServicesComponent } from './services.component';
import { AppUserService } from '../../services/app.user.service';
import { AppAuthService } from '../../authentication/app.auth.service';
import { ActivatedRoute, NavigationEnd, NavigationSkipped, NavigationSkippedCode, Router, convertToParamMap } from '@angular/router';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { AppFileService } from '../../services/app.file.service';
import { AppEventService } from '../../services/app.event.service';
import { AppWindowService } from '../../services/app.window.service';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { Component, CUSTOM_ELEMENTS_SCHEMA, getDebugNode, Input, signal, type DebugElement } from '@angular/core';
import { ServiceNames, User } from '@sports-alliance/sports-lib';
import { MaterialModule } from '../../modules/material.module';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconRegistry } from '@angular/material/icon';
import { SharedModule } from '../../modules/shared.module';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { ROUTE_DELIVERY_SYNC_ROUTE_IDS } from '@shared/route-delivery-sync-routes';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { ProviderDataFlowMatrixComponent } from '../shared/provider-data-flow-matrix/provider-data-flow-matrix.component';
import { AppPaymentService, StripeProduct } from '../../services/app.payment.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { HistoryImportProgressService } from '../../services/history-import-progress.service';
import { buildHistoryImportItems, type HistoryImportProgressItem } from '../../helpers/history-import-progress.helper';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

@Component({ selector: 'app-services-coros', template: '', standalone: true })
class CorosStatusStub {
    @Input() allowBindingVerification = true;
    corosBindingStateCheckError = false;
}

describe('ServicesComponent', () => {
    let component: ServicesComponent;
    let fixture: ComponentFixture<ServicesComponent>;
    let mockUserService: any;
    let mockAuthService: any;
    let mockRouter: any;
    let mockActivatedRoute: any;
    let mockIconRegistry: any;
    let mockDialog: any;
    let mockAnalyticsService: any;
    let dialogClosed$: Subject<void>;
    let mockPaymentService: { getProducts: ReturnType<typeof vi.fn>; hasPaidSubscriptionHistory: ReturnType<typeof vi.fn>; appendCheckoutSession: ReturnType<typeof vi.fn> };
    let mockHapticsService: { selection: ReturnType<typeof vi.fn> };
    const importOwner = signal<{ uid: string } | null>(null);
    const importItems = signal<HistoryImportProgressItem[]>([]);

    beforeEach(async () => {
        importOwner.set(null); importItems.set([]);
        mockUserService = {
            isPro: vi.fn(async () => false),
            isAdmin: vi.fn(async () => false)
        };

        mockAuthService = {
            user$: new Subject<User | null>()
        };

        mockRouter = {
            navigate: vi.fn(),
            createUrlTree: vi.fn(() => ({})),
            serializeUrl: vi.fn(() => '/policies'),
            events: of(),
        };

        mockActivatedRoute = {
            snapshot: {
                data: {},
                queryParamMap: {
                    get: vi.fn()
                }
            },
            queryParamMap: of(convertToParamMap({}))
        };
        mockIconRegistry = {
            getDefaultFontSetClass: vi.fn(() => ['material-icons']),
            getNamedSvgIcon: vi.fn(() => {
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');

                return of(svg);
            }),
        };
        dialogClosed$ = new Subject<void>();
        mockDialog = {
            open: vi.fn(() => ({
                afterClosed: () => dialogClosed$,
                close: vi.fn(),
            })),
        };
        mockAnalyticsService = {
            logEvent: vi.fn(),
        };
        mockPaymentService = { getProducts: vi.fn(() => of([])), hasPaidSubscriptionHistory: vi.fn(async () => false), appendCheckoutSession: vi.fn() };
        mockHapticsService = { selection: vi.fn() };

        await TestBed.configureTestingModule({
            declarations: [ServicesComponent],
            imports: [
                HttpClientTestingModule,
                MatSnackBarModule,
                MaterialModule,
                SharedModule,
                NoopAnimationsModule,
                ProviderDataFlowMatrixComponent,
                ConnectionsDirectoryComponent,
                CorosStatusStub,
            ],
            providers: [
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: AppFileService, useValue: {} },
                { provide: AppEventService, useValue: {} },
                { provide: AppWindowService, useValue: {} },
                { provide: MatDialog, useValue: mockDialog },
                { provide: AppAnalyticsService, useValue: mockAnalyticsService },
                { provide: AppPaymentService, useValue: mockPaymentService },
                { provide: AppHapticsService, useValue: mockHapticsService },
                { provide: HistoryImportProgressService, useValue: { owner: importOwner, latestImports: importItems } },
                { provide: MatIconRegistry, useValue: mockIconRegistry }
            ],
            schemas: [CUSTOM_ELEMENTS_SCHEMA]
        }).compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(ServicesComponent);
        component = fixture.componentInstance;
        component.hasProAccess = true;
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('reveals the COROS retry controls while a guided connection check has failed', () => {
        const setup = TestBed.inject(AnalyzeSetupService);
        const provider = ServiceNames.COROSAPI;
        setup.begin('owner');
        setup.update('owner', { stage: 'connections', provider });
        mockActivatedRoute.queryParamMap = of(convertToParamMap({ serviceName: provider, setup: 'analyze' }));
        mockActivatedRoute.snapshot.data = { userData: { user: { uid: 'owner', stripeRole: 'pro' }, isPro: true } };
        fixture.detectChanges();
        component.setServiceConnectionState('coros', true);
        const root: HTMLElement = fixture.nativeElement;
        const providerPanel = root.querySelector('app-services-coros').parentElement;
        const coros = component.guidedCoros();
        expect(coros).toBeInstanceOf(CorosStatusStub);
        coros.corosBindingStateCheckError = true;
        fixture.detectChanges();
        expect(providerPanel.hidden).toBe(false);
        expect(root.querySelector('app-first-workout')).toBeNull();
        coros.corosBindingStateCheckError = false;
        fixture.detectChanges();
        expect(providerPanel.hidden).toBe(true);
        expect(root.querySelector('app-first-workout')).not.toBeNull();
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        setup.clear();
    });

    it('requires an active Pro owner and a matching pending provider before adopting a callback', () => {
        const setup = TestBed.inject(AnalyzeSetupService);
        const params = new BehaviorSubject(convertToParamMap({serviceName: ServiceNames.GarminAPI, code: 'example', state: 'example'}));
        mockActivatedRoute.queryParamMap = params;
        mockActivatedRoute.snapshot.data = {userData:{user:{uid:'owner', stripeRole:'pro'}, isPro:true}};
        fixture.detectChanges();
        expect(component.guided).toBeNull();
        setup.begin('owner');
        setup.update('owner', {stage:'authorizing', provider:ServiceNames.GarminAPI});
        expect(component.guided?.provider).toBe(ServiceNames.GarminAPI);
        params.next(convertToParamMap({serviceName:ServiceNames.SuuntoApp, error:'denied'}));
        expect(component.guided).toBeNull();
        params.next(convertToParamMap({serviceName:ServiceNames.GarminAPI, setup:'sync'}));
        expect(component.guided).toBeNull();
        params.next(convertToParamMap({serviceName:ServiceNames.GarminAPI, setup:'analyze'}));
        expect(component.guided?.provider).toBe(ServiceNames.GarminAPI);
        component.hasProAccess = false;
        expect(component.guided).toBeNull();
        mockAuthService.user$.next({uid:'other', stripeRole:'pro'});
        expect(component.guided).toBeNull();
    });

    it.each([false, true])('opens sync setup with contextual access, without an automatic action (Pro: %s)', async isPro => {
        const params = convertToParamMap({setup:'sync'});
        mockActivatedRoute.queryParamMap = of(params);
        mockActivatedRoute.snapshot.data = {userData:{user:{uid:'owner', stripeRole:isPro ? 'pro' : 'free'}, isPro}};
        fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        expect(component.isSyncSetup).toBe(true);
        expect(component.isDataFlowExpanded).toBe(true);
        expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Sync between services');
        expect(fixture.nativeElement.querySelectorAll('.service-data-flow').length).toBe(1);
        expect(fixture.nativeElement.textContent.includes('Sync activities with Pro')).toBe(!isPro);
        expect(fixture.nativeElement.querySelector('.first-transfer')).toBeNull();
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockPaymentService.appendCheckoutSession).not.toHaveBeenCalled();
        expect(mockHapticsService.selection).not.toHaveBeenCalled();

        if (!isPro) {
            requireTestElement(fixture.nativeElement.querySelector('.service-data-flow__upgrade'), HTMLButtonElement).click();
            expect(mockRouter.navigate).toHaveBeenCalledWith(['/subscriptions']);
            expect(mockHapticsService.selection).toHaveBeenCalledOnce();
            expect(mockPaymentService.appendCheckoutSession).not.toHaveBeenCalled();
        }
    });

    it('offers only connected eligible recorded-activity paths for a first transfer', async () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({ setup: 'sync' }));
        mockActivatedRoute.snapshot.data = { userData: { user: { uid: 'owner', stripeRole: 'pro' }, isPro: true } };
        fixture.detectChanges();
        await fixture.whenStable();
        component.setServiceConnectionState('garmin', true);
        component.setServiceConnectionState('suunto', true);
        fixture.detectChanges();
        expect(component.firstTransferOptions).toEqual([expect.objectContaining({ source: ServiceNames.GarminAPI, destination: 'suunto' })]);
        expect(fixture.nativeElement.querySelectorAll('.first-transfer-actions a')).toHaveLength(1);
        component.setServiceConnectionState('suunto', false);
        fixture.detectChanges();
        expect(component.firstTransferOptions).toEqual([]);
        expect(fixture.nativeElement.querySelector('.first-transfer')).toBeNull();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockPaymentService.appendCheckoutSession).not.toHaveBeenCalled();
    });

    it('keeps sync context across provider tabs and leaves it for MCP', async () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup:'sync'}));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('a[href*="serviceName=Suunto"]').getAttribute('href')).toContain('&setup=sync');
        await component.selectService('suunto');
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], {relativeTo:mockActivatedRoute,
            queryParams:{serviceName:ServiceNames.SuuntoApp, setup:'sync'}, queryParamsHandling:''});
        await component.selectService('mcp');
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], {relativeTo:mockActivatedRoute,
            queryParams:{serviceName:'mcp'}, queryParamsHandling:''});
    });

    it.each([{connect:'1'}, {reconnect:'1'}, {code:'code'}, {state:'state'}, {error:'access_denied'}, {serviceName:'mcp'}])(
        'does not reinterpret auth or MCP navigation %j as sync setup', async other => {
            mockActivatedRoute.queryParamMap = of(convertToParamMap({setup:'sync', ...other}));
            fixture.detectChanges(); await fixture.whenStable();
            expect(component.isSyncSetup).toBe(false);
            expect(component.isDataFlowExpanded).toBe(false);
            expect(mockRouter.navigate).not.toHaveBeenCalled();
            expect(mockDialog.open).not.toHaveBeenCalled();
        },
    );

    it.each([
        ['garmin', ServiceNames.GarminAPI], ['suunto', ServiceNames.SuuntoApp],
        ['coros', ServiceNames.COROSAPI], ['wahoo', ServiceNames.WahooAPI],
    ])('opens %s history details directly from its notification link without an import action', async (section, service) => {
        const params = convertToParamMap({serviceName: service, tool: 'history'});
        mockActivatedRoute.snapshot.queryParamMap = params; mockActivatedRoute.queryParamMap = of(params);
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        expect(component.activeSection).toBe(section);
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({queryParams: {tool: null, panel: 'history'}, replaceUrl: true}));
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        fixture.detectChanges(); expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
    });

    it('waits for the verified profile and allows closing and following the same history link again', async () => {
        const params = convertToParamMap({serviceName: ServiceNames.SuuntoApp, tool: 'history'});
        const routes = new BehaviorSubject(params);
        mockActivatedRoute.snapshot.queryParamMap = params; mockActivatedRoute.queryParamMap = routes;
        fixture.detectChanges(); expect(mockDialog.open).not.toHaveBeenCalled();
        mockAuthService.user$.next({uid: 'owner', stripeRole: 'pro'});
        fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
        routes.next(convertToParamMap({serviceName: ServiceNames.SuuntoApp, panel: 'history'}));
        fixture.detectChanges();
        expect(component.panelPage?.tool).toBe('history');
        routes.next(convertToParamMap({serviceName: ServiceNames.SuuntoApp}));
        expect(component.panelPage).toBeNull();
        routes.next(params); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        expect(mockRouter.navigate).toHaveBeenCalledTimes(2);
        expect(mockDialog.open).not.toHaveBeenCalled();
    });

    it.each([null, 'mcp', 'unknown'])('does not open history tools for invalid provider %s', async serviceName => {
        const params = convertToParamMap({serviceName, tool: 'history'});
        mockActivatedRoute.snapshot.queryParamMap = params; mockActivatedRoute.queryParamMap = of(params);
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges(); await fixture.whenStable();
        expect(mockDialog.open).not.toHaveBeenCalled();
    });

    it.each([{connect: '1'}, {code: 'synthetic-code'}, {state: 'synthetic-state'}, {error: 'access_denied'},
        {reconnect: '1'}, {code: ''}])('leaves auth and reconnect navigation %j untouched by a history link', async auth => {
        const params = convertToParamMap({serviceName: ServiceNames.GarminAPI, tool: 'history', ...auth});
        mockActivatedRoute.snapshot.queryParamMap = params; mockActivatedRoute.queryParamMap = of(params);
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        expect(mockDialog.open).not.toHaveBeenCalled(); expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('cancels a pending history open when an OAuth callback arrives before the next render', async () => {
        const routes = new BehaviorSubject(convertToParamMap({serviceName: ServiceNames.GarminAPI, tool: 'history'}));
        mockActivatedRoute.queryParamMap = routes;
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges();
        routes.next(convertToParamMap({serviceName: ServiceNames.GarminAPI, tool: 'history', code: 'synthetic-code', state: 'synthetic-state'}));
        await fixture.whenStable(); fixture.detectChanges();
        expect(mockDialog.open).not.toHaveBeenCalled(); expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('keeps the details link passive without Pro and closes an open panel on account change', async () => {
        const params = convertToParamMap({serviceName: ServiceNames.WahooAPI, tool: 'history'});
        const routes = new BehaviorSubject(params);
        mockActivatedRoute.snapshot.queryParamMap = params; mockActivatedRoute.queryParamMap = routes;
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'free'}, isPro: false}};
        fixture.detectChanges(); await fixture.whenStable(); expect(mockRouter.navigate).not.toHaveBeenCalled();
        mockAuthService.user$.next({uid: 'owner', stripeRole: 'pro'});
        fixture.detectChanges(); await fixture.whenStable();
        // Access-only updates must still allow the user's pending navigation to finish.
        expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
        routes.next(convertToParamMap({serviceName: ServiceNames.WahooAPI, panel: 'history'}));
        expect(component.panelPage?.tool).toBe('history');
        component.setServiceConnectionState('wahoo', true);
        component.setServiceConnectionState('googleHealth', true);
        component.processUser({uid: 'different-owner'} as User, true);
        expect(component.panelPage).toBeNull();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(component.serviceConnectionState).toEqual({
            garmin: false, suunto: false, coros: false, wahoo: false, googleHealth: false,
        });
    });

    it.each(['garmin', 'suunto', 'coros', 'wahoo', 'googleHealth'] as const)('keeps the main %s connection badge authoritative while its dialog initializes', section => {
        component.processUser({uid: 'owner'} as User, true); fixture.detectChanges();
        component.managedService = section; component.setServiceConnectionState(section, true);
        const template = (component as unknown as {serviceToolsDialog: import('@angular/core').TemplateRef<unknown>}).serviceToolsDialog;
        const view = template.createEmbeddedView({}); view.detectChanges();
        const tag = section === 'googleHealth' ? 'google-health' : section;

        const child = view.rootNodes.flatMap((node: Node) => node instanceof Element
            ? [...node.querySelectorAll(`app-services-${tag}`)] : [])[0];

        expect(child).toBeTruthy();
        expect(child.showConnectionSummary).toBe(false);
        (getDebugNode(child) as DebugElement).triggerEventHandler('connectionStateChanged', false);
        expect(component.serviceConnectionState[section]).toBe(true);
        view.destroy();
    });

    it.each([{reconnect: '1'}, {connect: '1'}, {code: 'synthetic-code', state: 'synthetic-state'},
        {error: 'access_denied', state: 'synthetic-state'}, {state: 'synthetic-state'}])('closes history details for auth navigation %j without reopening or rewriting it', async auth => {
        const routes = new BehaviorSubject(convertToParamMap({serviceName: ServiceNames.GarminAPI, tool: 'history'}));
        mockActivatedRoute.queryParamMap = routes;
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges(); await fixture.whenStable();
        routes.next(convertToParamMap({serviceName: ServiceNames.GarminAPI, panel: 'history'}));
        expect(component.panelPage?.tool).toBe('history');
        mockRouter.navigate.mockClear();
        routes.next(convertToParamMap({serviceName: ServiceNames.GarminAPI, tool: 'history', panel: 'history', ...auth}));
        expect(component.panelPage).toBeNull();
        fixture.detectChanges(); await fixture.whenStable();
        expect(mockDialog.open).not.toHaveBeenCalled(); expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    function setStarterCatalog() {
        const product: StripeProduct = { id: 'pro', name: 'Pro', active: true, role: 'pro', metadata: { role: 'pro' }, description: null, images: [], prices: [{
            id: 'price_pro_month', active: true, type: 'recurring', recurring: { interval: 'month' }, interval: 'month', interval_count: 1,
            unit_amount: 299, currency: 'eur', description: null, trial_period_days: null, metadata: { trial_days: '30' },
        }] };

        mockPaymentService.getProducts.mockReturnValue(of([product]));
        component.processUser({ uid: 'starter', stripeRole: 'free' } as User, false);
    }

    it('does not read billing on the free MCP tab and loads once across provider changes', async () => {
        setStarterCatalog();
        expect(mockPaymentService.getProducts).not.toHaveBeenCalled();
        expect(mockPaymentService.hasPaidSubscriptionHistory).not.toHaveBeenCalled();
        await component.selectService('garmin');
        await vi.waitFor(() => expect(component.proOffer()).toEqual({ priceId: 'price_pro_month', trialDays: 30 }));
        await component.selectService('suunto');
        expect(mockPaymentService.getProducts).toHaveBeenCalledTimes(1);
        expect(mockPaymentService.hasPaidSubscriptionHistory).toHaveBeenCalledTimes(1);
        expect(mockPaymentService.appendCheckoutSession).not.toHaveBeenCalled();
    });

    it.each([true, null])('uses a paid offer when prior history is %s', async history => {
        setStarterCatalog();
        mockPaymentService.hasPaidSubscriptionHistory.mockResolvedValue(history);
        await component.selectService('garmin');
        await vi.waitFor(() => expect(component.proOffer()).toEqual({ priceId: 'price_pro_month', trialDays: null }));
    });

    it('keeps plan review available when the catalog fails', async () => {
        setStarterCatalog();
        mockPaymentService.getProducts.mockReturnValue(throwError(() => new Error('offline')));
        await component.selectService('garmin');
        expect(component.proOffer()).toEqual({ priceId: null, trialDays: null });
    });

    it('discards an in-flight offer when access changes and on teardown', async () => {
        setStarterCatalog();
        let finishHistory: (value: boolean) => void;
        mockPaymentService.hasPaidSubscriptionHistory.mockReturnValue(new Promise<boolean>(resolve => { finishHistory = resolve; }));
        await component.selectService('garmin');
        component.processUser({ uid: 'starter', stripeRole: 'pro' } as User, true);
        finishHistory(false);
        await Promise.resolve();
        expect(component.proOffer()).toBeNull();
        component.ngOnDestroy();
        expect(mockPaymentService.appendCheckoutSession).not.toHaveBeenCalled();
    });

    it('discards the previous account billing result after an account change', async () => {
        setStarterCatalog();
        let finishHistory: (value: boolean) => void;
        mockPaymentService.hasPaidSubscriptionHistory.mockReturnValueOnce(new Promise<boolean>(resolve => { finishHistory = resolve; }));
        await component.selectService('garmin');
        component.processUser({ uid: 'other', stripeRole: 'basic' } as User, false);
        await component.selectService('suunto');
        await vi.waitFor(() => expect(component.proOffer()).toEqual({ priceId: 'price_pro_month', trialDays: null }));
        finishHistory(false);
        await Promise.resolve();
        expect(component.proOffer()?.trialDays).toBeNull();
    });

    it('gives one selection haptic for changed tabs and disclosures, and stays silent on no-ops', async () => {
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        await component.selectService('garmin');
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        await component.selectService('mcp');
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
        component.onDataFlowToggle(true);
        component.onDataFlowToggle(true);
        component.onDataFlowToggle(false);
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(3);
    });

    it.each([{ctrlKey:true}, {metaKey:true}, {shiftKey:true}, {altKey:true}, {button:1}])('preserves native modified provider links: %j', options => {
        const event = new MouseEvent('click', {cancelable:true, ...options});
        component.onProviderTabClick(event, 'mcp');
        expect(event.defaultPrevented).toBe(false);
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
    });

    it('selects a provider from an ordinary tab activation', () => {
        const event = new MouseEvent('click', {cancelable:true});
        component.onProviderTabClick(event, 'mcp');
        expect(event.defaultPrevented).toBe(true);
        expect(component.activeSection).toBe('mcp');
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
    });

    it.each(['garmin', 'suunto', 'coros', 'wahoo', 'mcp'] as const)('does not carry another provider\'s callback or history request into %s', section => {
        component.activeSection = section === 'garmin' ? 'suunto' : 'garmin';
        mockActivatedRoute.snapshot.queryParamMap = convertToParamMap({serviceName: ServiceNames.GarminAPI,
            code: 'synthetic-code', state: 'synthetic-state', connect: '1', reconnect: '1', tool: 'history'});
        component.onProviderTabClick(new MouseEvent('click', {cancelable: true}), section);
        const target = component.serviceSectionOptions.find(option => option.id === section)!;
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: {serviceName: target.serviceName ?? 'mcp'}, queryParamsHandling: '',
        });
    });

    it.each([true, false])('uses the verified admin claim from resolver data: %s', async admin => {
        mockAuthService.user$ = new Subject();
        mockActivatedRoute.snapshot.data['userData'] = { user: { uid: '123', admin }, isPro: admin };
        await component.ngOnInit();
        expect(component.isAdmin).toBe(admin);
    });

    it('uses the latest verified account without waiting for a second access lookup', async () => {
        const userUpdates$ = new Subject<User>();
        mockAuthService.user$ = userUpdates$;
        mockUserService.isPro.mockReturnValue(new Promise(() => {}));
        await component.ngOnInit();

        userUpdates$.next({ uid: 'basic-owner', stripeRole: 'basic' } as User);
        userUpdates$.next({ uid: 'pro-owner', stripeRole: 'pro' } as User);
        expect(component.user?.uid).toBe('pro-owner');
        expect(component.hasProAccess).toBe(true);
        expect(component.proOffer()).toBeNull();

        userUpdates$.next({ uid: 'admin-owner', stripeRole: 'free', admin: true } as unknown as User);
        expect(component.isAdmin).toBe(true);
        expect(component.hasProAccess).toBe(true);
        userUpdates$.next({ uid: 'admin-owner', stripeRole: 'free', admin: false } as unknown as User);
        expect(component.isAdmin).toBe(false);
        expect(component.hasProAccess).toBe(false);
    });

    it('clears trial messaging and access immediately when the verified profile signs out', async () => {
        setStarterCatalog();
        await component.selectService('garmin');
        await vi.waitFor(() => expect(component.proOffer()?.trialDays).toBe(30));
        const userUpdates$ = new Subject<User | null>();
        mockAuthService.user$ = userUpdates$;
        await component.ngOnInit();

        userUpdates$.next(null);
        expect(component.user).toBeNull();
        expect(component.proOffer()).toBeNull();
        expect(component.hasProAccess).toBe(false);
        expect(component.isAdmin).toBe(false);
    });

    it('does not start another billing read after teardown while an access check was pending', async () => {
        const userUpdates$ = new Subject<User>();
        mockAuthService.user$ = userUpdates$;
        mockActivatedRoute.snapshot.queryParamMap.get.mockReturnValue(ServiceNames.GarminAPI);
        let finishAccess: (value: boolean) => void;
        mockUserService.isPro.mockReturnValue(new Promise<boolean>(resolve => { finishAccess = resolve; }));
        mockUserService.isAdmin.mockResolvedValue(false);
        await component.ngOnInit();
        userUpdates$.next({ uid: 'starter', stripeRole: 'free' } as User);
        const readsBeforeDestroy = mockPaymentService.getProducts.mock.calls.length;
        component.ngOnDestroy();
        finishAccess(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(mockPaymentService.getProducts).toHaveBeenCalledTimes(readsBeforeDestroy);
    });

    it('should navigate with correct query params when selectService is called', async () => {
        component.activeSection = 'mcp';
        await component.selectService('garmin');
        expect(component.activeSection).toBe('garmin');
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: { serviceName: ServiceNames.GarminAPI },
            queryParamsHandling: '',
        });
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('service_section_selected', {
            section: 'garmin',
            service_name: ServiceNames.GarminAPI,
            access: 'pro',
        });
    });

    it('defaults non-Pro users to MCP and Pro users to Garmin without overriding explicit provider links', () => {
        component.hasProAccess = false;
        expect(component['getSectionFromServiceName'](null)).toBe('mcp');
        expect(component['getSectionFromServiceName']('unknown')).toBe('mcp');
        expect(component['getSectionFromServiceName'](ServiceNames.GarminAPI)).toBe('garmin');
        expect(component['getSectionFromServiceName'](ServiceNames.SuuntoApp)).toBe('suunto');
        expect(component['getSectionFromServiceName'](ServiceNames.COROSAPI)).toBe('coros');
        expect(component['getSectionFromServiceName'](ServiceNames.WahooAPI)).toBe('wahoo');

        component.hasProAccess = true;
        expect(component['getSectionFromServiceName'](null)).toBe('garmin');
    });

    it('should expose service navigation sections in display order', () => {
        expect(component.serviceSectionOptions.map(section => section.id)).toEqual([
            'garmin',
            'suunto',
            'coros',
            'wahoo',
            'googleHealth',
            'mcp',
        ]);
    });

    it('shows the Wahoo connection section to every user', () => {
        component.processUser({ uid: 'another-user' } as User, true);

        expect(component.serviceSectionOptions.map(section => section.id)).toEqual([
            'garmin',
            'suunto',
            'coros',
            'wahoo',
            'googleHealth',
            'mcp',
        ]);

        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="Wahoo"]')).toBeTruthy();
    });

    it('keeps Wahoo available when a user signs out', () => {
        component.processUser({ uid: 'another-user' } as User, true);
        component.activeSection = 'wahoo';
        component.processUser(null, false);

        expect(component.activeSection).toBe('wahoo');
        expect(component.serviceSectionOptions.map(section => section.id)).toEqual([
            'garmin',
            'suunto',
            'coros',
            'wahoo',
            'googleHealth',
            'mcp',
        ]);
    });

    it('allows direct Wahoo service selection for every user', async () => {
        component.processUser({ uid: 'another-user' } as User, true);

        await component.selectService('wahoo');

        expect(component.activeSection).toBe('wahoo');
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: { serviceName: ServiceNames.WahooAPI },
            queryParamsHandling: '',
        });
    });

    it('maps the Suunto query parameter to the Suunto panel', () => {
        expect(component['getSectionFromServiceName'](ServiceNames.SuuntoApp)).toBe('suunto');
    });

    it('selects MCP through a stable query parameter', async () => {
        await component.selectService('mcp');

        expect(component.activeSection).toBe('mcp');
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute,
            queryParams: { serviceName: 'mcp' },
            queryParamsHandling: '',
        });
        expect(component['getSectionFromServiceName']('mcp')).toBe('mcp');
    });

    it('keeps full provider labels in the shared Material tab selector', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync'}));
        fixture.detectChanges();

        const providerSelector = fixture.nativeElement.querySelector('.provider-selector');

        const providerLabels = Array.from(providerSelector.querySelectorAll('.provider-selector__name'))
            .map((label: Element) => label.textContent?.trim());

        expect(providerSelector.tagName.toLowerCase()).toBe('nav');
        expect(providerLabels).toEqual(['Garmin', 'Suunto', 'COROS', 'Wahoo', 'Google Health', 'MCP']);
        expect(providerSelector.querySelectorAll('app-service-source-icon')).toHaveLength(0);
        expect(component.serviceSectionOptions.some(section => section.serviceName === ServiceNames.WahooAPI)).toBe(true);
    });

    it('marks provider tabs as Pro and MCP as Free for non-Pro users', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync'}));
        component.hasProAccess = false;
        fixture.detectChanges();

        const selector = fixture.nativeElement.querySelector('.provider-selector');

        const entitlementLabels = Array.from(selector.querySelectorAll('.provider-selector__entitlement mat-chip'))
            .map((chip: Element) => chip.textContent?.trim());

        const ariaLabels = Array.from(selector.querySelectorAll('a[mat-tab-link]'))
            .map((button: Element) => button.getAttribute('aria-label'));

        expect(entitlementLabels).toEqual(['PRO', 'PRO', 'PRO', 'PRO', 'PRO', 'FREE']);
        expect(ariaLabels).toEqual([
            'Garmin, Pro feature',
            'Suunto, Pro feature',
            'COROS, Pro feature',
            'Wahoo, Pro feature',
            'Google Health, Pro feature',
            'MCP, Free',
        ]);
    });

    it('hides entitlement labels for Pro users', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync'}));
        component.hasProAccess = true;
        fixture.detectChanges();

        const selector = fixture.nativeElement.querySelector('.provider-selector');

        expect(selector.querySelectorAll('.provider-selector__entitlement')).toHaveLength(0);
    });

    it('refreshes Pro access when the current user entitlement changes', async () => {
        const userUpdates$ = new Subject<User>();
        mockAuthService.user$ = userUpdates$;
        component.processUser({
            uid: 'user-1',
            stripeRole: 'basic',
        } as User, false);

        await component.ngOnInit();

        userUpdates$.next({
            uid: 'user-1',
            stripeRole: 'pro',
        } as User);
        expect(component.hasProAccess).toBe(true);

        userUpdates$.next({
            uid: 'user-1',
            stripeRole: 'basic',
        } as User);
        expect(component.hasProAccess).toBe(false);
    });

    it('renders one paginated Material tab selector with MCP after fitness providers', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync'}));
        fixture.detectChanges();

        const providerSelector = fixture.nativeElement.querySelector('.provider-selector');

        const providerLabels = Array.from(providerSelector.querySelectorAll('.provider-selector__name'))
            .map((label: Element) => label.textContent?.trim());

        expect(providerSelector.tagName.toLowerCase()).toBe('nav');
        expect(providerSelector.hasAttribute('mat-tab-nav-bar')).toBe(true);
        expect(fixture.nativeElement.querySelectorAll('.provider-selector')).toHaveLength(1);
        expect(providerLabels).toEqual(['Garmin', 'Suunto', 'COROS', 'Wahoo', 'Google Health', 'MCP']);
        const desktopProviderIcons = providerSelector.querySelectorAll('app-service-source-icon');
        expect(desktopProviderIcons).toHaveLength(0);
        expect(providerSelector.textContent).toContain('MCP');
        expect(component.serviceSectionOptions.some(section => section.serviceName === ServiceNames.WahooAPI)).toBe(true);
    });

    it('renders connections without a workspace rail', () => {
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.desktop-section-nav')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-workspace-section-navigation')).toBeNull();
        expect(fixture.nativeElement.querySelector('.provider-selector')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-connections-directory')).toBeTruthy();
        expect(component.panelOpen).toBe(false);
    });

    it('shows a connect-first data-flow state when no services are connected', () => {
        fixture.detectChanges();

        const dataFlow = fixture.nativeElement.querySelector('.service-data-flow');

        expect(dataFlow.textContent).toContain('Your data flow');
        expect(dataFlow.textContent).toContain('No services connected');
        expect(dataFlow.textContent).toContain('Connect a service below');
        expect(dataFlow.querySelector('.provider-data-flow-matrix__table')).toBeNull();
    });

    it('shows a direct Pro data-flow action instead of a connection prompt to non-Pro users', () => {
        component.hasProAccess = false;
        fixture.detectChanges();
        component.activeSection = 'garmin';
        fixture.detectChanges();

        const dataFlow = fixture.nativeElement.querySelector('.service-data-flow');
        const upgradeButton = optionalTestElement(dataFlow.querySelector('.service-data-flow__upgrade'), HTMLButtonElement);

        expect(dataFlow.textContent).toContain('Unlock provider data flow with Pro');
        expect(dataFlow.textContent).not.toContain('Connect a service below');
        expect(upgradeButton).toBeTruthy();

        component.openActiveProviderDataFlowPlans();
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('upsell_triggered', {
            service_name: ServiceNames.GarminAPI,
            source: 'data_flow',
            feature: 'provider_data_flow',
        });
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/subscriptions']);
    });

    it('sends non-Pro capability actions to subscriptions without opening a tool dialog', () => {
        component.hasProAccess = false;
        (component as any).serviceToolsDialog = {};

        component.openServiceTools('garmin', {
            title: 'Sleep history',
            tool: 'history',
        });

        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledWith('upsell_triggered', {
            service_name: ServiceNames.GarminAPI,
            source: 'capability_card',
            feature: 'history',
        });
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/subscriptions']);
    });

    it('starts the data-flow panel collapsed and lets the user expand it', () => {
        fixture.detectChanges();

        const dataFlowHeader = requireTestElement(fixture.nativeElement.querySelector(
            '.service-data-flow mat-expansion-panel-header',
        ), HTMLElement);

        expect(dataFlowHeader.getAttribute('aria-expanded')).toBe('false');

        dataFlowHeader.click();
        fixture.detectChanges();

        expect(component.isDataFlowExpanded).toBe(true);
        expect(dataFlowHeader.getAttribute('aria-expanded')).toBe('true');
    });

    it('removes Material elevation from the data-flow panel', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8',
        );

        const dataFlowRule = styles.match(/\.service-data-flow\s*\{[^}]*\}/)?.[0] ?? '';

        expect(dataFlowRule).toContain('--mat-expansion-container-elevation-shadow: none');
    });

    it('uses one subtle outline tone for Connectivity surfaces', () => {
        const styles = compile('src/app/components/services/services.component.scss').css;
        const dataFlowRule = styles.match(/\.service-data-flow\s*\{[^}]*\}/)?.[0] ?? '';
        const syncSummaryRule = styles.match(/\.service-sync-summary\s*\{[^}]*\}/)?.[0] ?? '';
        const overviewCardRule = styles.match(/\.service-overview-card\s*\{[^}]*\}/)?.[0] ?? '';

        expect(styles).toContain(
            '--services-surface-border: color-mix(in srgb, var(--mat-sys-outline-variant) 55%, transparent)',
        );
        expect(dataFlowRule).toContain('border: 1px solid var(--qs-panel-outline-color, var(--services-surface-border))');
        expect(syncSummaryRule).toContain('--mat-card-outlined-outline-color: var(--qs-panel-outline-color, var(--services-surface-border))');
        expect(overviewCardRule).toContain('border: 1px solid var(--qs-panel-outline-color, var(--services-surface-border))');
    });

    it('shows a single-service import state before the matrix becomes useful', () => {
        component.processUser({ uid: 'test-user-uid' } as User, true);
        component.setServiceConnectionState('garmin', true);
        component.updateDirectoryStatus('suunto', { state: 'disconnected' });
        component.updateDirectoryStatus('coros', { state: 'disconnected' });
        component.updateDirectoryStatus('wahoo', { state: 'disconnected' });
        fixture.detectChanges();

        const dataFlow = fixture.nativeElement.querySelector('.service-data-flow');

        expect(dataFlow.textContent).toContain('Activities are importing into Quantified Self');
        expect(dataFlow.textContent).toContain('Connect another compatible service');
        expect(dataFlow.querySelector('.provider-data-flow-matrix__table')).toBeNull();
    });

    it('keeps configured paths neutral until both provider connections are checked', () => {
        component.processUser(Object.assign(new User('owner'), {
            settings: { serviceSyncSettings: {
                activitySyncRoutes: {
                    [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                    [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_COROSAPI]: { enabled: true },
                },
                routeDeliverySyncRoutes: {
                    [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: { enabled: true },
                },
            } },
        }), true);
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');
        const flow = fixture.nativeElement.querySelector('.service-data-flow');
        expect(flow.textContent).toContain('Checking connections');
        expect(flow.textContent).not.toContain('No services connected');

        component.updateDirectoryStatus('garmin', { state: 'connected', activityExportGranted: true });
        component.updateDirectoryStatus('suunto', { state: 'connected' });
        component.updateDirectoryStatus('wahoo', { state: 'connected' });
        component.updateDirectoryStatus('coros', { state: 'checking' });
        fixture.detectChanges();
        expect(component.flowCaption).toBe('Checking sync connections…');
        expect(directory.textContent).toContain('Checking…');
        expect(directory.textContent).not.toContain('Needs connection');
        expect(directory.querySelectorAll('.paths .warning')).toHaveLength(0);
        const matrix = flow.querySelector('.provider-data-flow-matrix__table');
        expect(matrix.textContent).toContain('Checking…');
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--attention')).toHaveLength(0);

        component.updateDirectoryStatus('coros', { state: 'connected' });
        fixture.detectChanges();
        expect(component.flowCaption).toBe('3 active sync paths');
        expect(directory.querySelectorAll('.paths small')).toHaveLength(0);
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--active')).toHaveLength(3);

        component.updateDirectoryStatus('coros', { state: 'reconnect' });
        fixture.detectChanges();
        expect(component.flowCaption).toBe('2 paths need a connection');
        expect(directory.textContent).toContain('Needs connection');
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--attention')).toHaveLength(2);

        // A confirmed missing connection still wins when a different provider is checking.
        component.updateDirectoryStatus('coros', { state: 'checking' });
        component.updateDirectoryStatus('suunto', { state: 'reconnect' });
        fixture.detectChanges();
        expect(component.flowCaption).toBe('2 paths need a connection');
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--attention')).toHaveLength(2);
        expect(matrix.textContent).toContain('Checking…');
    });

    it('shows connected imports and flags an enabled delivery when a provider needs connection', () => {
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                    },
                },
            },
        } as User, true);
        component.setServiceConnectionState('garmin', true);
        component.setServiceConnectionState('wahoo', true);
        component.updateDirectoryStatus('suunto', { state: 'disconnected' });
        fixture.detectChanges();

        const dataFlow = fixture.nativeElement.querySelector('.service-data-flow');
        const matrix = dataFlow.querySelector('.provider-data-flow-matrix__table');

        expect(dataFlow.textContent).toContain('Choose a path for automatic sync or a one-time transfer.');
        expect(matrix.textContent).toContain('Garmin');
        expect(matrix.textContent).toContain('Suunto');
        expect(matrix.textContent).toContain('Needs connection');
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--attention')).toHaveLength(1);
    });

    it('marks the enabled Suunto route active only after Garmin grants Course Import', () => {
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
                    },
                },
            },
        } as User, true);
        component.setServiceConnectionState('suunto', true);
        component.setServiceConnectionState('garmin', true);
        fixture.detectChanges();

        const suunto = fixture.debugElement.query(By.css('app-services-suunto'));
        expect(component.flowCaption).toBe('Checking sync connections…');
        expect(fixture.nativeElement.querySelector('.provider-data-flow-matrix__route--attention')).toBeNull();

        suunto.triggerEventHandler('garminRouteDeliveryReadyChange', false);
        fixture.detectChanges();
        const blocked = fixture.nativeElement.querySelector('.provider-data-flow-matrix__route--attention');
        expect(blocked.textContent).toContain('Needs Course Import');
        expect(component.flowCaption).toContain('Course Import');

        suunto.triggerEventHandler('garminRouteDeliveryReadyChange', true);
        fixture.detectChanges();
        const matrix = fixture.nativeElement.querySelector('.provider-data-flow-matrix__table');

        expect(matrix.textContent).toContain('Activity');
        expect(matrix.textContent).toContain('Route');
        expect(matrix.textContent).toContain('Available');
        expect(matrix.textContent).toContain('On');
        expect(matrix.querySelectorAll('.provider-data-flow-matrix__route--active')).toHaveLength(1);
    });

    it('keeps each matrix route label and state in an app-owned vertical layout wrapper', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/shared/provider-data-flow-matrix/provider-data-flow-matrix.component.html'),
            'utf8',
        );

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/shared/provider-data-flow-matrix/provider-data-flow-matrix.component.scss'),
            'utf8',
        );

        const routeContentRule = styles.match(/\.provider-data-flow-matrix__route-content\s*\{[^}]*\}/)?.[0] ?? '';

        expect(template).toContain('class="provider-data-flow-matrix__route-content"');
        expect(template).toContain('class="provider-data-flow-matrix__route-label"');
        expect(routeContentRule).toContain('display: grid');
        expect(routeContentRule).toContain('gap: var(--space-1)');
    });

    it('shows a green connected status beside connected providers in the data-flow matrix', () => {
        component.processUser({ uid: 'test-user-uid' } as User, true);
        component.setServiceConnectionState('garmin', true);
        component.setServiceConnectionState('suunto', true);
        fixture.detectChanges();

        const matrix = fixture.nativeElement.querySelector('.provider-data-flow-matrix__table');
        const columnStatuses = matrix.querySelectorAll('thead .provider-data-flow-matrix__provider-status');
        const rowStatuses = matrix.querySelectorAll('tbody .provider-data-flow-matrix__provider-status');

        const mobileSourceStatuses = fixture.nativeElement.querySelectorAll(
            '.provider-data-flow-matrix__mobile-group > h2 .provider-data-flow-matrix__provider-status',
        );

        expect(columnStatuses).toHaveLength(2);
        expect(rowStatuses).toHaveLength(2);
        expect(mobileSourceStatuses).toHaveLength(2);
        expect(columnStatuses[0].getAttribute('aria-label')).toBe('Connected');
    });

    it('during sync setup, opens the matching source settings dialog from activity and route data-flow paths', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.GarminAPI}));
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                    },
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
                    },
                },
            },
        } as User, true);
        component.setServiceConnectionState('garmin', true);
        component.setServiceConnectionState('suunto', true);
        fixture.detectChanges();

        const activityRoute = requireTestElement(fixture.nativeElement.querySelector(
            '.provider-data-flow-matrix__route--activity',
        ), HTMLButtonElement);

        const routeDelivery = requireTestElement(fixture.nativeElement.querySelector(
            '.provider-data-flow-matrix__route--route',
        ), HTMLButtonElement);

        expect(activityRoute.getAttribute('aria-label')).toBe('Manage activity delivery from Garmin to Suunto App, On');
        activityRoute.click();
        expect(component.managedService).toBe('garmin');
        expect(component.managedTool).toBe('auto-sync');
        expect(component.managedToolTitle).toBe('Send activities to Suunto App');
        expect(component.managedActivitySyncDestination).toBe('suunto');
        expect(mockDialog.open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
            ariaLabel: 'Garmin Send activities to Suunto App tools',
        }));

        dialogClosed$.next();
        routeDelivery.click();
        expect(component.managedService).toBe('suunto');
        expect(component.managedTool).toBe('routes');
        expect(component.managedToolTitle).toBe('Send routes to Garmin Connect');
        expect(component.managedActivitySyncDestination).toBeNull();
        expect(mockDialog.open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
            ariaLabel: 'Suunto Send routes to Garmin Connect tools',
        }));
    });

    it('renders a compact stacked matrix for mobile layouts', () => {
        component.processUser({ uid: 'test-user-uid' } as User, true);
        component.setServiceConnectionState('garmin', true);
        component.setServiceConnectionState('suunto', true);
        fixture.detectChanges();

        const mobileMatrix = fixture.nativeElement.querySelector('.provider-data-flow-matrix__mobile');

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/shared/provider-data-flow-matrix/provider-data-flow-matrix.component.scss'),
            'utf8'
        );

        expect(mobileMatrix.textContent).toContain('From Garmin');
        expect(mobileMatrix.textContent).toContain('To Suunto');
        expect(mobileMatrix.textContent).toContain('Activity');
        expect(styles).toContain('.provider-data-flow-matrix__scroll {\n    display: none;');
        expect(styles).toContain('.provider-data-flow-matrix__mobile {\n    display: grid;');
    });

    it('keeps service panels mounted and hides inactive panels during tab switches', () => {
        fixture.detectChanges();

        const servicePanels = fixture.nativeElement.querySelectorAll('.service-detail');
        const garminOverview = servicePanels[0].querySelector('.management-tools');
        const corosOverview = servicePanels[2].querySelector('.management-tools');

        expect(servicePanels.length).toBe(6);
        expect(garminOverview).toBeTruthy();
        expect(corosOverview).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="garmin connect" i]').hidden).toBe(false);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="suunto app" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="coros" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="wahoo" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="google health" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="mcp" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('app-mcp-connections')).toBeNull();

        component.activeSection = 'coros';
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="garmin connect" i]').hidden).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-detail[aria-label="coros" i]').hidden).toBe(false);
        expect(servicePanels[0].querySelector('.management-tools')).toBe(garminOverview);
        expect(servicePanels[2].querySelector('.management-tools')).toBe(corosOverview);
    });

    it('pauses verification on a direct MCP link and resumes on Connections with the same COROS owner', () => {
        const params = new BehaviorSubject(convertToParamMap({ serviceName: 'mcp' }));
        mockActivatedRoute.queryParamMap = params;
        mockActivatedRoute.snapshot.data = { userData: { user: { uid: 'owner', stripeRole: 'pro' }, isPro: true } };
        fixture.detectChanges();
        const owner = fixture.debugElement.query(By.directive(CorosStatusStub)).componentInstance;
        expect(component.panelOpen).toBe(true);
        expect(owner.allowBindingVerification).toBe(false);

        params.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(false);
        expect(fixture.debugElement.query(By.directive(CorosStatusStub)).componentInstance).toBe(owner);
        expect(owner.allowBindingVerification).toBe(true);

        params.next(convertToParamMap({ serviceName: 'mcp' }));
        fixture.detectChanges();
        expect(owner.allowBindingVerification).toBe(false);
    });

    it('opens the default provider only when requested and keeps its owner across directory navigation', () => {
        const params = new BehaviorSubject(convertToParamMap({}));
        mockActivatedRoute.queryParamMap = params;
        fixture.detectChanges();
        const get = (selector: string) => fixture.nativeElement.querySelector(selector);
        const owner = get('app-services-garmin');
        component.user = new User('owner');
        expect(component.panelOpen).toBe(false);
        get('app-connections-directory a[href*="Garmin"]').click();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], {
            relativeTo: mockActivatedRoute, queryParams: {serviceName: ServiceNames.GarminAPI}, queryParamsHandling: '',
            state: { connectionsDirectoryOwner: 'owner' },
        });
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
        params.next(convertToParamMap({serviceName: ServiceNames.GarminAPI}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(true);
        expect(get('app-services-garmin')).toBe(owner);
        params.next(convertToParamMap({serviceName: 'unknown'}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(false);
        expect(mockAnalyticsService.logEvent).toHaveBeenCalledTimes(1);
    });

    it.each([
        { focus: 'page', expected: 'Garmin' },
        { focus: 'panel', expected: 'Garmin' },
        { focus: 'another link', expected: 'Suunto' },
    ])('restores directory focus only when needed after closing with focus on $focus', ({ focus, expected }) => {
        fixture.detectChanges();

        const link = (provider: string): HTMLAnchorElement =>
            fixture.nativeElement.querySelector(`app-connections-directory a[href*="${provider}"]`);

        const panel = fixture.debugElement.query(By.css('.connection-panel'));
        link('Garmin').click();

        if (focus === 'another link') link('Suunto').focus();
        else if (focus === 'panel') panel.nativeElement.querySelector('button').focus();
        else expect(document.activeElement).toBe(document.body);

        panel.triggerEventHandler('closed');
        expect(document.activeElement).toBe(link(expected));

        link(expected).blur();
        panel.triggerEventHandler('closed');
        expect(document.activeElement).toBe(document.body);
    });

    it.each([
        { previousOwner: 'owner', useBack: true },
        { previousOwner: 'other', useBack: false },
        { previousOwner: undefined, useBack: false },
    ])('only goes Back for a directory entry opened by the same owner ($previousOwner)', ({previousOwner, useBack}) => {
        const location = TestBed.inject(Location);
        vi.spyOn(location, 'getState').mockReturnValue({ connectionsDirectoryOwner: previousOwner });
        const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);
        mockActivatedRoute.queryParamMap = of(convertToParamMap({serviceName: ServiceNames.GarminAPI}));
        component.user = new User('owner');
        fixture.detectChanges();
        component.closePanel();
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);

        if (useBack) {
            expect(back).toHaveBeenCalledTimes(1);
            expect(mockRouter.navigate).not.toHaveBeenCalled();
        } else {
            expect(back).not.toHaveBeenCalled();
            expect(mockRouter.navigate).toHaveBeenCalledWith(['/services'], { replaceUrl: true });
        }
    });

    it.each([false, true])('clears the panel URL before a new owner selects the same provider (temporary sign-out: %s)', async signedOut => {
        const params = convertToParamMap({ serviceName: ServiceNames.GarminAPI });
        mockActivatedRoute.snapshot.queryParamMap = params;
        mockActivatedRoute.queryParamMap = of(params);
        component.user = new User('owner');
        fixture.detectChanges();
        expect(component.panelOpen).toBe(true);

        if (signedOut) mockAuthService.user$.next(null);

        mockAuthService.user$.next(new User('new-owner'));
        expect(component.panelOpen).toBe(false);
        expect(mockRouter.navigate).toHaveBeenCalledExactlyOnceWith(['/services'], { replaceUrl: true });
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        await component.selectService('garmin', true);
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({
            queryParams: { serviceName: ServiceNames.GarminAPI },
            state: { connectionsDirectoryOwner: 'new-owner' },
        }));
    });

    it.each([{setup: 'sync'}, {reconnect: '1'}, {code: 'demo', state: 'test'}])('preserves a %j URL through temporary sign-out', extra => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({serviceName: ServiceNames.GarminAPI, ...extra}));
        component.user = new User('owner');
        fixture.detectChanges();
        mockAuthService.user$.next(null);
        mockAuthService.user$.next(new User('new-owner'));
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it.each(['disconnected', 'reconnect'] as const)('uses the Google Health directory link for account management when %s', state => {
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('googleHealth', {state});
        fixture.detectChanges();
        const row = fixture.nativeElement.querySelector('app-connections-directory article[aria-label="Google Health"]');
        expect(row.querySelector('a.manage').getAttribute('aria-label')).toBe('Manage Google Health');
    });

    it('offers history review for a failed Google Health import without offering provider sync', () => {
        const serviceName = ServiceNames.GoogleHealthAPI;
        Object.assign(component, { googleHealthEnabled: true, serviceSectionOptions: [
            {id: 'googleHealth', providerId: 'googleHealth', serviceName, label: 'Google Health', href: '/services', requiresPro: true},
        ] });
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('googleHealth', {state:'connected'});
        importOwner.set({uid: 'owner'});
        importItems.set([{ serviceName, name: 'Google Health', kind: 'attention', label: 'Finished with issues',
            runId: 'demo', rangeLabel: null, steps: [] }]);
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');
        expect(directory.querySelector('.issue').textContent).toContain('Finished with issues');
        expect(directory.querySelector('.paths')).toBeNull();
        expect(directory.querySelector('app-service-source-icon').textContent).toContain('Google Health');
        expect(directory.querySelector('app-service-source-icon mat-icon').getAttribute('data-mat-icon-name')).toBe('google-health');
        directory.querySelector('.issue button').click();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({queryParams: {serviceName, panel: 'history'}}));
        expect(mockDialog.open).not.toHaveBeenCalled();
    });

    it('keeps the connected Google Health inline history tools available when selecting it from sync setup', async () => {
        const serviceName = ServiceNames.GoogleHealthAPI;
        const route = new BehaviorSubject(convertToParamMap({ setup: 'sync' }));
        mockActivatedRoute.queryParamMap = route;
        component.processUser(new User('owner'), true);
        fixture.detectChanges();
        component.setServiceConnectionState('googleHealth', true);
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.provider-selector a[aria-label="Google Health"]').click();
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { serviceName, setup: 'sync' } }));
        route.next(convertToParamMap({ serviceName, setup: 'sync' }));
        fixture.detectChanges();
        await fixture.whenStable();
        const section = fixture.nativeElement.querySelector('.service-detail[aria-label="Google Health"]');
        const account = section.querySelector('app-services-google-health');
        expect(section.hidden).toBe(false);
        expect(account.closest('[hidden]')).toBeNull();
        expect(account.hasProAccess).toBe(true);
        expect(account.showAdvancedTools).toBe(true);
        expect(account.inPanel).toBe(false);
        expect(section.querySelector('.management-account, .management-tools')).toBeNull();
    });

    it('opens the connected Google Health overview with separate account and history tools', async () => {
        const serviceName = ServiceNames.GoogleHealthAPI;
        const route = new BehaviorSubject(convertToParamMap({ serviceName }));
        mockActivatedRoute.queryParamMap = route;
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('googleHealth', { state: 'connected' });
        fixture.detectChanges();
        await fixture.whenStable();
        const section = fixture.nativeElement.querySelector('.service-detail[aria-label="Google Health"]');
        const account = section.querySelector('app-services-google-health');
        const history = section.querySelector('button[data-tool="history"]');
        expect(section.querySelector('.management-account').textContent).toContain('Connected');
        expect(section.querySelectorAll('button[data-tool]')).toHaveLength(1);
        expect(account.closest('[hidden]')).toBeTruthy();
        expect(section.querySelectorAll('app-services-google-health')).toHaveLength(1);
        expect(section.textContent).toContain('Disconnect Google Health');

        const body = fixture.nativeElement.querySelector('.management-body');
        body.scrollTop = 300;
        route.next(convertToParamMap({}));
        fixture.detectChanges();
        route.next(convertToParamMap({ serviceName }));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(body.scrollTop).toBe(0);

        history.click();
        expect(mockRouter.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { serviceName, panel: 'history' } }));
        route.next(convertToParamMap({ serviceName, panel: 'history' }));
        fixture.detectChanges();
        const tool = section.querySelectorAll('app-services-google-health')[1];
        expect(tool.showConnectionSummary).toBe(false);
        expect(tool.showAdvancedTools).toBe(true);
        expect(tool.inPanel).toBe(true);
        expect(tool.closest('[hidden]')).toBeNull();
        expect(account.closest('[hidden]')).toBeTruthy();

        route.next(convertToParamMap({ serviceName, panel: 'account' }));
        fixture.detectChanges();
        expect(account.closest('[hidden]')).toBeNull();
        expect(account.showAdvancedTools).toBe(false);
        expect(section.querySelectorAll('app-services-google-health')).toHaveLength(1);
    });

    it('shows Google Health history links in the panel and leaves account controls with their owner', async () => {
        Object.assign(component, { googleHealthEnabled: true });
        const routes = new BehaviorSubject(convertToParamMap({serviceName: ServiceNames.GoogleHealthAPI, tool: 'history'}));
        mockActivatedRoute.queryParamMap = routes;
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        fixture.detectChanges();
        await fixture.whenStable();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({queryParams: {tool: null, panel: 'history'}, replaceUrl: true}));
        routes.next(convertToParamMap({serviceName: ServiceNames.GoogleHealthAPI, panel: 'history'}));
        component.updateDirectoryStatus('googleHealth', {state:'disconnected'});
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.management-hint')).toBeNull();
        const views = fixture.nativeElement.querySelectorAll('.connection-panel app-services-google-health');
        expect(views).toHaveLength(2);
        expect(views[0].closest('[hidden]')).toBeTruthy();
        expect(views[1].showConnectionSummary).toBe(false);
        expect(views[1].activeProviderTool).toBe('history');
        expect(views[1].inPanel).toBe(true);
        const title = fixture.nativeElement.querySelector('.management-title app-service-source-icon');
        expect(title.textContent).toContain('Google Health');
        expect(title.querySelector('mat-icon').getAttribute('data-mat-icon-name')).toBe('google-health');
        expect(mockDialog.open).not.toHaveBeenCalled();
        routes.next(convertToParamMap({serviceName: ServiceNames.GoogleHealthAPI, reconnect: '1', panel: 'history'}));
        fixture.detectChanges();
        expect(views[0].closest('[hidden]')).toBeNull();
        expect(views[1].isConnected).toBe(false);
    });

    it('opens Google Health history links and account settings when the platform only supports web authorization', async () => {
        Object.assign(component, { googleHealthEnabled: false,
            serviceSectionOptions: component.serviceSectionOptions.filter(section => section.id !== 'googleHealth') });
        mockActivatedRoute.snapshot.data = {userData: {user: {uid: 'owner', stripeRole: 'pro'}, isPro: true}};
        const serviceName = ServiceNames.GoogleHealthAPI;
        const routes = new BehaviorSubject(convertToParamMap({serviceName, tool: 'history'}));
        mockActivatedRoute.queryParamMap = routes;
        component.user = new User('owner');
        fixture.detectChanges();
        component.updateDirectoryStatus('googleHealth', { state: 'connected' });
        component.updateDirectoryStatus('garmin', { state: 'connected' });
        fixture.detectChanges();
        await fixture.whenStable();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({queryParams: {tool: null, panel: 'history'}, replaceUrl: true}));
        expect(component.activeSection).toBe('googleHealth');
        expect(component.panelOpen).toBe(true);

        routes.next(convertToParamMap({serviceName, panel: 'history'}));
        fixture.detectChanges();
        const views = fixture.nativeElement.querySelectorAll('.connection-panel app-services-google-health');
        expect(views).toHaveLength(2);
        expect(views[1].showConnectionSummary).toBe(false);
        expect(views[1].activeProviderTool).toBe('history');
        expect(views[0].closest('[hidden]')).toBeTruthy();

        routes.next(convertToParamMap({serviceName, panel: 'account'}));
        fixture.detectChanges();
        expect(component.activeSection).toBe('googleHealth');
        expect(views[0].closest('[hidden]')).toBeNull();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(component.dataFlowSummary.connectedServiceCount).toBe(1);
    });

    it('counts unique directed paths and launches the source from the destination row', () => {
        const user = Object.assign(new User('demo'), {
            settings: { serviceSyncSettings: {
                activitySyncRoutes: { [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true } },
                routeDeliverySyncRoutes: { [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true } },
            } },
        });

        component.processUser(user, true);
        component.updateDirectoryStatus('garmin', {state:'connected'});
        component.updateDirectoryStatus('suunto', {state:'connected'});
        component.updateDirectoryStatus('wahoo', {state:'disconnected'});
        component.updateDirectoryStatus('coros', {state:'disconnected'});
        component.updateDirectoryStatus('googleHealth', {state:'disconnected'});
        component.setGarminRouteDeliveryReady(false);
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');
        expect(directory.textContent).toContain('2 of 5 connected');
        expect(component.flowCaption).toBe('1 active sync path');
        expect(directory.querySelectorAll('.paths small')).toHaveLength(2);
        expect(directory.querySelector('.paths small').textContent).toContain('Needs Course Import');

        const suunto = fixture.debugElement.query(By.css('app-services-suunto'));
        suunto.triggerEventHandler('garminRouteDeliveryReadyChange', true);
        fixture.detectChanges();
        expect(directory.querySelector('.paths small')).toBeNull();
        expect(directory.textContent).toContain('2 active sync paths');
        expect(directory.querySelectorAll('.paths button')).toHaveLength(4);
        const buttons: HTMLButtonElement[] = Array.from(directory.querySelectorAll('article[aria-label="Suunto"] .paths button'));
        buttons.find(button => button.textContent.includes('Activities from'))!.click();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: {serviceName: ServiceNames.GarminAPI, panel: 'auto-sync', destination: 'suunto'},
            state: expect.objectContaining({ connectionsDirectoryOwner: component.user.uid }),
        }));
        expect(mockDialog.open).not.toHaveBeenCalled();
        suunto.triggerEventHandler('garminRouteDeliveryReadyChange', false);
        fixture.detectChanges();
        expect(component.flowCaption).toBe('1 active sync path');
        expect(directory.textContent).toContain('2 of 5 connected');

        component.updateDirectoryStatus('garmin', { state: 'connected', activityExportGranted: false });
        fixture.detectChanges();
        expect(directory.querySelectorAll('.paths small')).toHaveLength(4);
        expect(component.flowCaption).toContain('Activity Export');
        expect(component.flowCaption).toContain('Course Import');
        suunto.triggerEventHandler('garminRouteDeliveryReadyChange', true);
        fixture.detectChanges();
        expect(component.flowCaption).toBe('1 active sync path');
        expect(directory.querySelectorAll('.paths small')).toHaveLength(2);
        expect(directory.querySelector('.paths small').textContent).toContain('Needs Activity Export');
        expect(directory.querySelectorAll('.paths button')).toHaveLength(4);
        component.updateDirectoryStatus('garmin', { state: 'connected', activityExportGranted: true });
        fixture.detectChanges();
        expect(component.flowCaption).toBe('2 active sync paths');
        expect(directory.querySelector('.paths small')).toBeNull();

        component.updateDirectoryStatus('suunto', {state: 'reconnect'});
        fixture.detectChanges();
        expect(directory.textContent).toContain('1 of 5 connected');
        expect(directory.textContent).toContain('2 paths need a connection');
        expect(directory.querySelector('.issue').textContent).toContain('Reconnect required');
    });

    it.each([
        { serviceName: ServiceNames.GarminAPI, panel: 'auto-sync', destination: 'coros' },
        { serviceName: ServiceNames.SuuntoApp, panel: 'activity-sync', destination: 'wahoo' },
        { serviceName: ServiceNames.WahooAPI, panel: 'auto-sync', destination: 'coros' },
        { serviceName: ServiceNames.COROSAPI, panel: 'auto-sync', destination: 'suunto' },
    ])('restores the selected destination from the matrix for $serviceName', params => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap(params));
        fixture.detectChanges();
        expect(component.panelPage?.activitySyncDestination).toBe(params.destination);
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
    });

    it.each([
        { panel: 'routes' }, { panel: 'send-activities' }, { panel: 'unknown' },
        { panel: 'history', setup: 'sync' }, { panel: 'history', setup: 'analyze' },
        { panel: 'account', code: 'callback' }, { panel: 'account', reconnect: '1' },
    ])('ignores a panel that is invalid for this provider or setup context %j', params => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({ serviceName: ServiceNames.GarminAPI, ...params }));
        fixture.detectChanges();
        expect(component.panelPage).toBeNull();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('exposes reconnect controls even when the last connection projection is healthy', () => {
        const params = new BehaviorSubject(convertToParamMap({ serviceName: ServiceNames.GarminAPI }));
        mockActivatedRoute.queryParamMap = params;
        component.updateDirectoryStatus('garmin', { state: 'connected' });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[aria-label="Back to connections"]')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[aria-label="Close settings"]')).toBeNull();
        const account = fixture.nativeElement.querySelector('app-services-garmin').parentElement;
        expect(account.hidden).toBe(true);
        params.next(convertToParamMap({ serviceName: ServiceNames.GarminAPI, reconnect: '1' }));
        fixture.detectChanges();
        expect(account.hidden).toBe(false);
        expect(component.panelPage).toBeNull();
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it.each([
        ['owner', 'Back'], ['owner', 'Escape'], ['owner', 'Close'], ['other', 'Back'],
        [undefined, 'Back'], [undefined, 'Escape'], [undefined, 'Close'],
    ] as const)('unwinds only the current owner’s settings on Pro loss (%s, %s)', (settingsOwner, dismissal) => {
        const location = TestBed.inject(Location);
        const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);
        const state = vi.spyOn(location, 'getState').mockReturnValue({ settingsOwner, connectionsDirectoryOwner: settingsOwner });
        const serviceName = ServiceNames.GarminAPI;
        const params = new BehaviorSubject(convertToParamMap({ serviceName, panel: 'history' }));
        mockActivatedRoute.queryParamMap = params;
        component.processUser(new User('owner'), true);
        fixture.detectChanges();
        expect(component.panelPage?.tool).toBe('history');
        mockAuthService.user$.next({ uid: 'owner', stripeRole: 'basic' });
        fixture.detectChanges();
        expect(component.panelPage).toBeNull();

        if (settingsOwner === 'owner') {
            expect(back).toHaveBeenCalledOnce();
            expect(mockRouter.navigate).not.toHaveBeenCalled();
            state.mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        } else {
            expect(back).not.toHaveBeenCalled();
            expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({ replaceUrl: true }));
            state.mockReturnValue({});
        }

        params.next(convertToParamMap({ serviceName }));
        fixture.detectChanges();

        if (dismissal === 'Escape') {
            fixture.nativeElement.querySelector('.connection-panel').dispatchEvent(
                new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }),
            );
        } else if (dismissal === 'Close') {
            component.closePanel();
        } else {
            fixture.nativeElement.querySelector('[aria-label="Back to connections"]').click();
        }

        expect(back).toHaveBeenCalledTimes(settingsOwner === 'owner' ? 2 : 0);

        if (settingsOwner !== 'owner') expect(mockRouter.navigate).toHaveBeenLastCalledWith(['/services'], { replaceUrl: true });
        params.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(false);
    });

    it('retains the Google Health history instance through permission review and Back', () => {
        Object.assign(component, { googleHealthEnabled: true });
        const state = vi.spyOn(TestBed.inject(Location), 'getState').mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        const serviceName = ServiceNames.GoogleHealthAPI;
        const history = convertToParamMap({ serviceName, panel: 'history' });
        const routes = new BehaviorSubject(history);
        mockActivatedRoute.queryParamMap = routes;
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('googleHealth', { state: 'reconnect' });
        fixture.detectChanges();
        const receipt = fixture.nativeElement.querySelectorAll('app-services-google-health')[1];
        expect(receipt.activeProviderTool).toBe('history');
        component.reviewAccount(serviceName, true);
        state.mockReturnValue(mockRouter.navigate.mock.calls.at(-1)[1].state);
        routes.next(convertToParamMap({ serviceName, reconnect: '1' }));
        fixture.detectChanges();
        expect(receipt.isConnected).toBe(true);
        expect(receipt.closest('[hidden]')).toBeTruthy();
        expect(component.panelBackLabel).toBe('Import history');

        state.mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        routes.next(history);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('app-services-google-health')[1]).toBe(receipt);
        expect(receipt.closest('[hidden]')).toBeNull();
        routes.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(receipt.isConnected).toBe(false);
    });

    it('keeps the Garmin import form through browser Back from permissions and removes it when leaving history', () => {
        const state = vi.spyOn(TestBed.inject(Location), 'getState').mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        const serviceName = ServiceNames.GarminAPI;
        const history = convertToParamMap({serviceName, panel: 'history'});
        const routes = new BehaviorSubject(history);
        mockActivatedRoute.queryParamMap = routes;
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('garmin', {state: 'connected'});
        fixture.detectChanges();
        const form = fixture.nativeElement.querySelectorAll('app-services-garmin')[1];
        expect(form.activeProviderTool).toBe('history');
        component.reviewAccount(serviceName, false, 'sleep');
        state.mockReturnValue(mockRouter.navigate.mock.calls[0][1].state);
        routes.next(convertToParamMap({serviceName, panel: 'account'}));
        fixture.detectChanges();
        expect(form.closest('[hidden]')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[aria-label="Close settings"]')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('app-services-garmin').permissionReview).toBe('sleep');
        expect(component.panelBackLabel).toBe('Import history');

        // popstate precedes the router's updated query parameters.
        state.mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        fixture.detectChanges();
        routes.next(history);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('app-services-garmin')[1]).toBe(form);
        expect(form.closest('[hidden]')).toBeNull();
        routes.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(form.isConnected).toBe(false);
    });

    it('keeps automatic sending mounted during destination review and releases it on exit', () => {
        const location = TestBed.inject(Location);
        const state = vi.spyOn(location, 'getState').mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        const source = convertToParamMap({serviceName: ServiceNames.GarminAPI, panel: 'auto-sync', destination: 'wahoo'});
        const routes = new BehaviorSubject(source);
        mockActivatedRoute.queryParamMap = routes;
        component.processUser(new User('owner'), true);
        component.updateDirectoryStatus('garmin', {state: 'connected'});
        fixture.detectChanges();
        const sending = fixture.nativeElement.querySelectorAll('app-services-garmin')[1];
        component.reviewAccount(ServiceNames.COROSAPI);
        const review = mockRouter.navigate.mock.calls[0][1];
        expect(review.queryParams).toEqual({serviceName: ServiceNames.COROSAPI, panel: 'account'});
        expect(mockHapticsService.selection).toHaveBeenCalledOnce();
        state.mockReturnValue(review.state);
        routes.next(convertToParamMap(review.queryParams));
        fixture.detectChanges();
        expect(component.panelBackLabel).toBe('Automatic sending');
        expect(sending.closest('[hidden]')).toBeTruthy();
        state.mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        fixture.detectChanges();
        routes.next(source);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('app-services-garmin')[1]).toBe(sending);
        expect(sending.closest('[hidden]')).toBeNull();
        routes.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(sending.isConnected).toBe(false);
    });

    it('returns from a reconnect review only for the current owner and leaves OAuth callbacks alone', () => {
        const location = TestBed.inject(Location);
        const state = vi.spyOn(location, 'getState').mockReturnValue({ connectionsDirectoryOwner: 'owner' });
        const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);
        const reconnect = { serviceName: ServiceNames.SuuntoApp, reconnect: '1' };
        const params = new BehaviorSubject(convertToParamMap({ serviceName: ServiceNames.SuuntoApp, panel: 'history' }));
        mockActivatedRoute.queryParamMap = params;
        component.processUser(new User('owner'), true);
        fixture.detectChanges();
        component.reviewAccount(ServiceNames.SuuntoApp, true);
        const review = mockRouter.navigate.mock.calls[0][1];

        expect(review.queryParams).toEqual(reconnect);
        expect(review.state).toMatchObject({ connectionsDirectoryOwner: 'owner', reviewOwner: 'owner', reviewTool: 'history' });
        expect(mockHapticsService.selection).not.toHaveBeenCalled();
        state.mockReturnValue(review.state);
        params.next(convertToParamMap(reconnect));
        expect(component.panelPage?.tool).toBe('account');
        expect(component.panelBackLabel).toBe('Import history');
        component.backFromPanel();
        expect(back).toHaveBeenCalledOnce();
        params.next(convertToParamMap({ ...reconnect, code: 'callback' }));
        expect(component.panelPage).toBeNull();
        state.mockReturnValue({ ...review.state, reviewOwner: 'other' });
        params.next(convertToParamMap(reconnect));
        expect(component.panelPage).toBeNull();
        expect(mockRouter.navigate).toHaveBeenCalledOnce();
    });

    it('keeps a direct history URL passive on Starter and allows account review', () => {
        const routes = new BehaviorSubject(convertToParamMap({ serviceName: ServiceNames.GarminAPI, panel: 'history' }));
        mockActivatedRoute.queryParamMap = routes;
        component.hasProAccess = false;
        fixture.detectChanges();
        expect(component.panelPage).toBeNull();
        routes.next(convertToParamMap({ serviceName: ServiceNames.GarminAPI, panel: 'account' }));
        expect(component.panelPage?.tool).toBe('account');
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it('only closes the full route review stack owned by the active account', () => {
        const location = TestBed.inject(Location);
        const historyGo = vi.spyOn(location, 'historyGo').mockImplementation(() => undefined);

        const state = vi.spyOn(location, 'getState').mockReturnValue({
            connectionsDirectoryOwner: 'owner', settingsOwner: 'owner', reviewOwner: 'owner', reviewTool: 'routes',
        });

        component.processUser(new User('owner'), true);
        mockActivatedRoute.queryParamMap = of(convertToParamMap({ serviceName: ServiceNames.GarminAPI, panel: 'account' }));
        fixture.detectChanges();
        expect(component.panelBackLabel).toBe('Route sync');
        component.closePanel();
        expect(historyGo).toHaveBeenCalledWith(-3);
        state.mockReturnValue({ connectionsDirectoryOwner: 'other', settingsOwner: 'other', reviewOwner: 'other', reviewTool: 'routes' });
        component.closePanel();
        expect(historyGo).toHaveBeenCalledTimes(1);
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/services'], { replaceUrl: true });
    });

    it.each([
        { settings: false, skipped: false, depth: 1 },
        { settings: true, skipped: false, depth: 2 },
        { settings: true, skipped: true, depth: 2 },
    ])('closes a nested direct-link drawer after unwinding $depth owned entries (same URL: $skipped)', async ({ settings, skipped, depth }) => {
        const owner = 'owner';
        const serviceName = ServiceNames.SuuntoApp;
        const location = TestBed.inject(Location);

        const state = vi.spyOn(location, 'getState').mockReturnValue({
            settingsOwner: settings ? owner : undefined, reviewOwner: owner, reviewTool: 'history',
        });

        const historyGo = vi.spyOn(location, 'historyGo').mockImplementation(() => undefined);
        const events = new Subject<NavigationEnd | NavigationSkipped>();
        mockRouter.events = events;
        mockRouter.currentNavigation = vi.fn(() => ({ trigger: 'popstate' }));
        const reviewParams = convertToParamMap({ serviceName, panel: 'account' });
        const routes = new BehaviorSubject(reviewParams);
        mockActivatedRoute.queryParamMap = routes;
        component.processUser(new User(owner), true);
        fixture.detectChanges();

        component.closePanel();
        component.closePanel();
        expect(historyGo).toHaveBeenCalledExactlyOnceWith(-depth);
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        state.mockReturnValue({});

        if (!skipped) routes.next(convertToParamMap(settings ? { serviceName } : { serviceName, panel: 'history' }));
        const url = '/services?serviceName=Suunto%20app';
        events.next(skipped
            ? new NavigationSkipped(2, url, 'Same URL', NavigationSkippedCode.IgnoredSameUrlNavigation)
            : new NavigationEnd(2, url, url));
        await Promise.resolve();
        expect(mockRouter.navigate).toHaveBeenCalledExactlyOnceWith(['/services'], { replaceUrl: true });
        routes.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(false);
    });

    it('does not replace another navigation while closing a direct-link review', async () => {
        const location = TestBed.inject(Location);
        const state = vi.spyOn(location, 'getState').mockReturnValue({ reviewOwner: 'owner', reviewTool: 'history' });
        vi.spyOn(location, 'historyGo').mockImplementation(() => undefined);
        const events = new Subject<NavigationEnd>();
        mockRouter.events = events;
        mockRouter.currentNavigation = vi.fn(() => ({ trigger: 'imperative' }));
        const routes = new BehaviorSubject(convertToParamMap({ serviceName: ServiceNames.COROSAPI, panel: 'account' }));
        mockActivatedRoute.queryParamMap = routes;
        component.processUser(new User('owner'), true);
        fixture.detectChanges();
        component.closePanel();
        state.mockReturnValue({});
        routes.next(convertToParamMap({ serviceName: ServiceNames.GarminAPI }));
        events.next(new NavigationEnd(2, '/services?serviceName=Garmin', '/services?serviceName=Garmin'));
        await Promise.resolve();
        expect(mockRouter.navigate).not.toHaveBeenCalled();
    });

    it.each(['failed', 'skipped'])('keeps a saved COROS %s receipt accessible through repeated verification outages', status => {
        const owner = new User('owner');
        component.processUser(owner, true);
        const serviceName = ServiceNames.COROSAPI;
        importOwner.set({ uid: owner.uid });
        importItems.set(buildHistoryImportItems([{ serviceName, connectionState: 'connected', projection: {
            runId: 'failed-coro-import', active: false, updatedAtMs: Date.now(),
            steps: [{ id: 'activities', resources: ['activities'], status, message: 'Import requires attention.' }],
        } }]));
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');

        for (const state of ['checking', 'unavailable', 'checking', 'unavailable', 'connected'] as const) {
            component.updateDirectoryStatus('coros', { state });
            fixture.detectChanges();
            expect(directory.querySelector('.issue')?.textContent).toContain('COROS history');
            expect(directory.querySelector('.issue button')?.textContent).toContain('Review import');

            if (state === 'unavailable') expect(directory.querySelector('.issue a')?.textContent).toContain('Review connection');
            expect(!!directory.querySelector('article[aria-label="COROS"] .account .connected')).toBe(state === 'connected');
        }

        directory.querySelector('.issue button').click();
        expect(mockRouter.navigate).toHaveBeenCalledExactlyOnceWith([], expect.objectContaining({
            queryParams: { serviceName, panel: 'history' },
        }));
        component.updateDirectoryStatus('coros', { state: 'unavailable' });
        importOwner.set({ uid: 'another' });
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('Review import');
        importOwner.set({ uid: owner.uid });
        component.processUser(owner, false);
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('Review import');
        component.processUser(owner, true);
        component.updateDirectoryStatus('coros', { state: 'disconnected' });
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('Review import');
    });

    it.each(['failed', 'skipped'])('keeps a %s import review separate from reconnect and scoped to the current Pro owner', status => {
        const user = new User('owner');
        component.processUser(user, true);
        component.updateDirectoryStatus('suunto', { state: 'reconnect' });
        const serviceName = ServiceNames.SuuntoApp;

        const projection = {
            runId: 'failed-import', active: false, updatedAtMs: Date.now(),
            steps: [{ id: 'activities', resources: ['activities'], status, message: 'Reconnect to restore permission.' }],
        };

        importItems.set(buildHistoryImportItems([{ serviceName, projection, connectionState: 'reconnect_required' }]));
        importOwner.set({ uid: 'another' });
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');
        expect(directory.textContent).not.toContain('Review import');

        importOwner.set({ uid: 'owner' });
        fixture.detectChanges();
        expect(directory.textContent).toContain('Reconnect required');
        expect(directory.textContent).toContain('Review import');
        expect(directory.querySelector('article[aria-label="Suunto"] .account .connected')).toBeNull();
        directory.querySelector('.issue button').click();
        expect(mockRouter.navigate).toHaveBeenCalledExactlyOnceWith([], expect.objectContaining({
            queryParams: { serviceName, panel: 'history' },
        }));

        component.processUser(user, false);
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('Review import');
        component.processUser(user, true);
        component.updateDirectoryStatus('suunto', { state: 'disconnected' });
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('Review import');
    });

    it('limits directory history to the signed-in owner and clears status after an account switch', () => {
        component.processUser(new User('demo'), true);
        component.updateDirectoryStatus('garmin', {state:'connected', account:'demo-account'});
        component.updateDirectoryStatus('coros', {state:'unavailable'});
        importOwner.set({uid:'another'});
        importItems.set(buildHistoryImportItems([{ serviceName: ServiceNames.GarminAPI, projection: {
            runId: 'demo-import', active: false, updatedAtMs: Date.now(),
            steps: [{id:'activities', resources:['activities'], status:'requested'}],
        } }]));
        fixture.detectChanges();
        const directory = fixture.nativeElement.querySelector('app-connections-directory');
        expect(directory.textContent).toContain('demo-account');
        expect(directory.querySelector('.issue').textContent).toContain('Status unavailable');
        expect(directory.textContent).not.toContain('History requested');
        importOwner.set({uid:'demo'});
        fixture.detectChanges();
        expect(directory.textContent).toContain('History requested');
        directory.querySelector('.history button').click();
        expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({
            queryParams: {serviceName: ServiceNames.GarminAPI, panel: 'history'},
        }));
        expect(mockDialog.open).not.toHaveBeenCalled();
        expect(mockHapticsService.selection).toHaveBeenCalledTimes(1);
        component.processUser(new User('other'), true);
        fixture.detectChanges();
        expect(directory.textContent).not.toContain('demo-account');
        expect(directory.textContent).not.toContain('History requested');
    });

    it('loads free MCP only on explicit selection and keeps the existing connection owners', () => {
        const params = new BehaviorSubject(convertToParamMap({}));
        mockActivatedRoute.queryParamMap = params;
        component.hasProAccess = false;
        fixture.detectChanges();
        const get = (selector: string) => fixture.nativeElement.querySelector(selector);
        const owner = get('app-services-garmin');
        expect(owner).toBeTruthy();
        expect(get('app-mcp-connections')).toBeNull();
        expect(get('a[aria-label="Manage MCP permissions"]').getAttribute('href')).toBe('/services?serviceName=mcp');
        params.next(convertToParamMap({serviceName: 'mcp'}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(true);
        expect(get('app-mcp-connections')).toBeTruthy();
        expect(get('.services-workspace-main--mcp')).toBeTruthy();
        expect(get('app-services-garmin')).toBe(owner);
        params.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(false);
        expect(get('app-mcp-connections')).toBeNull();
        expect(mockPaymentService.getProducts).not.toHaveBeenCalled();
    });

    it('during sync setup, opens the three Garmin actions at their matching tools with specific labels', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.GarminAPI}));
        fixture.detectChanges();
        const panel = fixture.nativeElement.querySelector('[aria-label="Garmin Connect"]');
        const buttons = panel.querySelectorAll('.service-overview-card button') as NodeListOf<HTMLButtonElement>;
        expect(buttons).toHaveLength(3);
        expect(panel.textContent).not.toContain('Sleep & Health history');

        const expected = [
            { label: 'Choose dates & data', tool: 'history', title: 'Import history' },
            { label: 'Send route file', tool: 'uploads', title: 'Send route files to Garmin' },
            { label: 'Set up automatic sending', tool: 'auto-sync', title: 'Send activities to connected services' },
        ];

        expected.forEach((action, index) => {
            expect(buttons[index].textContent).toContain(action.label);
            expect(buttons[index].getAttribute('aria-label')).toBe(action.label + ' for Garmin');
            buttons[index].click(); fixture.detectChanges();
            expect(component.managedService).toBe('garmin');
            expect(component.managedTool).toBe(action.tool);
            expect(component.managedToolTitle).toBe(action.title);
            expect(mockDialog.open.mock.calls[index][1]).toEqual(expect.objectContaining({
                ariaLabel: 'Garmin ' + action.title + ' tools', autoFocus: 'dialog',
                maxHeight: 'calc(100dvh - 32px)', maxWidth: 'calc(100vw - 32px)', restoreFocus: true,
                width: 'min(56rem, calc(100vw - 32px))',
            }));
            dialogClosed$.next();
            expect(component.managedService).toBeNull();
            expect(component.managedTool).toBe('history');
            expect(component.managedToolTitle).toBeNull();
        });
    });

    it('shows only the current owner and provider history status below the unified action', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.GarminAPI}));
        component.user = { uid: 'owner' } as User;
        importOwner.set({ uid: 'owner' });
        const now = Date.now();
        importItems.set(buildHistoryImportItems([
            { serviceName: ServiceNames.GarminAPI, projection: { runId: 'garmin-run', active: true, updatedAtMs: now,
                steps: [{ id: 'activities', resources: ['activities'], status: 'queued', count: 0 }] } },
            { serviceName: ServiceNames.COROSAPI, unavailable: true },
        ]));
        fixture.detectChanges();
        const panel = fixture.nativeElement.querySelector('[aria-label="Garmin Connect"]');
        expect(panel.querySelectorAll('.service-overview-card__status')).toHaveLength(1);
        expect(panel.querySelector('.service-overview-card__status').textContent).toContain('Requesting history');
        expect(panel.querySelector('.service-overview-card__status').textContent).toContain('Updated');
        expect(panel.querySelector('.service-overview-card__status').textContent).not.toContain('unavailable');
        importOwner.set({ uid: 'another-owner' }); fixture.detectChanges();
        expect(panel.querySelector('.service-overview-card__status')).toBeNull();
    });

    it.each([
        { section: 'garmin', tools: ['history', 'uploads', 'auto-sync'] },
        { section: 'suunto', tools: ['history', 'routes', 'send-activities', 'historical-send', 'activity-sync', 'uploads'] },
        { section: 'coros', tools: ['history', 'send-activities', 'historical-send', 'auto-sync', 'uploads'] },
        { section: 'wahoo', tools: ['history', 'send-activities', 'historical-send', 'auto-sync', 'uploads'] },
    ] as const)('opens every $section directory action at its provider and source', ({section, tools}) => {
        const serviceName = component.serviceNameByProviderSection[section];
        mockActivatedRoute.queryParamMap = of(convertToParamMap({ serviceName }));
        fixture.detectChanges();
        expect(component.panelOpen).toBe(true);
        expect(component.activeSection).toBe(section);

        const root: HTMLElement = fixture.nativeElement;

        const actions = root.querySelectorAll<HTMLButtonElement>(
            '.connection-panel .service-detail:not([hidden]) button[data-tool]'
        );

        expect(actions).toHaveLength(tools.length);

        tools.forEach((tool, i) => {
            mockRouter.navigate.mockClear();
            actions[i].click();

            if (tool === 'send-activities' || tool === 'historical-send') {
                expect(component.managedService).toBeNull();
                expect(mockRouter.navigate).toHaveBeenCalledWith(['/send-activities', section], {
                    queryParams: { source: tool === 'historical-send' ? 'saved' : 'files' },
                });
            } else {
                expect(mockRouter.navigate).toHaveBeenCalledWith([], expect.objectContaining({
                    queryParams: { serviceName, panel: tool },
                }));
                expect(mockDialog.open).not.toHaveBeenCalled();
            }
        });
    });

    it('describes the supported file and saved activity sources', () => {
        expect(component.serviceOverviewCardsBySection.suunto[2].description)
            .toBe('Review local FIT files or saved activities and send them to Suunto in the background.');
        expect(component.serviceOverviewCardsBySection.coros[1].description)
            .toBe('Send a FIT activity directly to COROS without adding it to your Quantified Self archive.');
    });

    it.each(['garmin', 'suunto', 'coros', 'wahoo'] as const)('keeps %s feature cards focused on their description and action', section => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.GarminAPI}));
        fixture.detectChanges();
        component.activeSection = section;
        fixture.detectChanges();
        const overview = requireTestElement(fixture.nativeElement.querySelector('.service-detail:not([hidden]) .service-overview'), HTMLElement);
        expect(overview.querySelectorAll('.service-overview-card')).toHaveLength(component.serviceOverviewCardsBySection[section].length);
        expect(overview.querySelector('.service-overview-card__detail')).toBeNull();
        expect(overview.textContent).not.toContain('cooldown');
        expect(overview.textContent).not.toContain('check_circle');

        for (const card of component.serviceOverviewCardsBySection[section]) {
            expect(overview.textContent).toContain(card.title);
            expect(overview.textContent).toContain(card.description);
        }
    });

    it('summarizes enabled activity and route delivery for every affected provider', () => {
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                        [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_WahooAPI]: { enabled: true },
                    },
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI]: { enabled: true },
                    },
                },
            },
        } as User, true);

        expect(component.automaticSyncSummaryBySection.garmin).toEqual({
            activities: [{
                id: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
                label: 'Garmin → Suunto App',
            }],
            routes: [{
                id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
                label: 'Suunto → Garmin Connect',
            }],
        });
        expect(component.automaticSyncSummaryBySection.suunto).toEqual({
            activities: [{
                id: ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp,
                label: 'Garmin → Suunto App',
            }],
            routes: [
                {
                    id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI,
                    label: 'Suunto → Garmin Connect',
                },
                {
                    id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI,
                    label: 'Suunto → Wahoo',
                },
            ],
        });
        expect(component.automaticSyncSummaryBySection.coros.activities).toEqual([{
            id: ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_WahooAPI,
            label: 'COROS → Wahoo',
        }]);
        expect(component.automaticSyncSummaryBySection.wahoo).toEqual({
            activities: [{
                id: ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_WahooAPI,
                label: 'COROS → Wahoo',
            }],
            routes: [{
                id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI,
                label: 'Suunto → Wahoo',
            }],
        });
    });

    it('renders enabled activity and route delivery without opening a tools dialog', () => {
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                    },
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_GarminAPI]: { enabled: true },
                    },
                },
            },
        } as User, true);
        fixture.detectChanges();

        const garminPanel = fixture.nativeElement.querySelector('[aria-label="Garmin Connect"]');
        const summary = garminPanel.querySelector('.service-sync-summary');

        expect(summary.classList.contains('qs-card-plain')).toBe(true);
        expect(summary.textContent).toContain('Enabled automatic sync');
        expect(summary.textContent).toContain('Activity sending');
        expect(summary.textContent).toContain('Garmin → Suunto App');
        expect(summary.textContent).toContain('Route sending');
        expect(summary.textContent).toContain('Suunto → Garmin Connect');
        expect(mockDialog.open).not.toHaveBeenCalled();
    });

    it('summarizes enabled COROS route settings for any eligible user', () => {
        component.processUser({
            uid: 'general-availability-user',
            settings: {
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI]: { enabled: true },
                    },
                },
            },
        } as User, true);

        const expectedRoute = {
            id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_COROSAPI,
            label: 'Suunto → COROS',
        };

        expect(component.automaticSyncSummaryBySection.suunto.routes).toEqual([expectedRoute]);
        expect(component.automaticSyncSummaryBySection.coros.routes).toEqual([expectedRoute]);
    });

    it('describes non-Pro automatic sync without implying an unconfigured route exists', () => {
        fixture.detectChanges();
        component.processUser({ uid: 'test-user-uid' } as User, false);
        component.activeSection = 'garmin';
        fixture.detectChanges();

        const garminPanel = fixture.nativeElement.querySelector('[aria-label="Garmin Connect"]');
        const summary = garminPanel.querySelector('.service-sync-summary');

        expect(summary.textContent).toContain('Automatic sync');
        expect(summary.textContent).toContain('Provider delivery is available with Pro');
        expect(summary.textContent).not.toContain('Configured provider delivery is paused');
    });

    it('marks configured provider delivery as paused after Pro access ends', () => {
        fixture.detectChanges();
        component.processUser({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    activitySyncRoutes: {
                        [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                    },
                },
            },
        } as User, false);
        component.activeSection = 'garmin';
        fixture.detectChanges();

        const garminPanel = fixture.nativeElement.querySelector('[aria-label="Garmin Connect"]');
        const summary = garminPanel.querySelector('.service-sync-summary');

        expect(summary.textContent).toContain('Configured provider delivery is paused without Pro access');
        expect(summary.textContent).toContain('Garmin → Suunto App');
    });

    it('refreshes the summary when sync settings change for the signed-in user', async () => {
        const userUpdates$ = new Subject<User>();
        mockAuthService.user$ = userUpdates$;
        component.processUser({ uid: 'test-user-uid' } as User, true);

        await component.ngOnInit();
        userUpdates$.next({
            uid: 'test-user-uid',
            settings: {
                serviceSyncSettings: {
                    routeDeliverySyncRoutes: {
                        [ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI]: { enabled: true },
                    },
                },
            },
        } as User);

        expect(component.automaticSyncSummaryBySection.wahoo.routes).toEqual([{
            id: ROUTE_DELIVERY_SYNC_ROUTE_IDS.SuuntoApp_to_WahooAPI,
            label: 'Suunto → Wahoo',
        }]);
    });

    it('during sync setup, opens the Suunto route and upload cards at their matching tools', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.SuuntoApp}));
        component.activeSection = 'suunto';
        fixture.detectChanges();

        const activePanel = fixture.nativeElement.querySelector('[aria-label="Suunto App"]');
        const manageButtons = activePanel.querySelectorAll('.service-overview-card button') as NodeListOf<HTMLButtonElement>;

        expect(manageButtons).toHaveLength(6);
        expect(activePanel.textContent).toContain('Import history');
        expect(activePanel.textContent).toContain('Import past activities, sleep and available 24/7 Health data.');
        expect(activePanel.querySelector('.service-overview').textContent).not.toContain('cooldown');
        expect(manageButtons[0].getAttribute('aria-label')).toBe('Choose dates & data for Suunto');
        expect(manageButtons[1].getAttribute('aria-label')).toBe('Set up route sync for Suunto');
        expect(manageButtons[2].getAttribute('aria-label')).toBe('Send activities for Suunto');
        expect(manageButtons[3].getAttribute('aria-label')).toBe('Send past activities for Suunto');
        expect(manageButtons[4].getAttribute('aria-label')).toBe('Set up automatic sending for Suunto');

        manageButtons[0].click();
        expect(component.managedService).toBe('suunto');
        expect(component.managedTool).toBe('history');
        expect(component.managedToolTitle).toBe('Import history');

        dialogClosed$.next();
        manageButtons[1].click();
        expect(component.managedService).toBe('suunto');
        expect(component.managedTool).toBe('routes');
        expect(component.managedToolTitle).toBe('Route sync');

        dialogClosed$.next();
        manageButtons[2].click();

        expect(component.managedService).toBeNull();
        expect(component.managedTool).toBe('history');
        expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/send-activities', 'suunto'], { queryParams: { source: 'files' } });

        dialogClosed$.next();
        manageButtons[3].click();

        expect(component.managedService).toBeNull();
        expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith(['/send-activities', 'suunto'], { queryParams: { source: 'saved' } });

        dialogClosed$.next();
        manageButtons[4].click();

        expect(component.managedService).toBe('suunto');
        expect(component.managedTool).toBe('activity-sync');
        expect(component.managedToolTitle).toBe('Send activities to connected services');
    });

    it('during sync setup, opens the unified COROS history action including Sleep and daily Health data', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync', serviceName: ServiceNames.COROSAPI}));
        component.activeSection = 'coros';
        fixture.detectChanges();

        const activePanel = fixture.nativeElement.querySelector('.service-detail[aria-label="COROS"]');
        const manageButtons = activePanel.querySelectorAll('.service-overview-card button') as NodeListOf<HTMLButtonElement>;

        expect(manageButtons).toHaveLength(5);
        expect(activePanel.textContent).toContain('Import history');
        expect(activePanel.textContent).toContain('Import past activities, sleep and available daily Health data.');
        expect(activePanel.querySelector('.service-overview').textContent).not.toContain('cooldown');
        expect(manageButtons[0].getAttribute('aria-label')).toBe('Choose dates & data for COROS');

        manageButtons[0].click();

        expect(component.managedService).toBe('coros');
        expect(component.managedTool).toBe('history');
        expect(component.managedToolTitle).toBe('Import history');
    });

    it('gives the service tools dialog an accessible close action', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.html'),
            'utf8'
        );

        expect(template).toContain('aria-label="Close tools dialog"');
    });

    it('uses specific, consistently styled actions for connection features', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.html'),
            'utf8'
        );

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8'
        );

        const actionRule = styles.match(/\.service-overview-card__action\s*\{[^}]*\}/)?.[0] ?? '';

        expect(template).toContain('class="service-overview-card__action"');
        expect(template).toContain("hasProAccess ? card.actionLabel : 'Unlock with Pro'");
        expect(template).toContain("hasProAccess ? 'arrow_forward' : 'workspace_premium'");
        expect(actionRule).toContain('min-width: 104px');
        const compiled = compile('src/app/components/services/services.component.scss').css;
        expect(template).toContain('class="service-tools-dialog__header" data-section-divider="secondary"');
        expect(template).toContain('class="management-title" data-section-divider="primary"');
        const managementHeader = compiled.match(/\.management-header\s*\{[^}]*\}/)?.[0] ?? '';
        expect(managementHeader).toContain('height: calc(var(--space-8) * 2)');
        expect(managementHeader).not.toContain('border-bottom');
    });

    it('keeps the tools dialog focused on tool content', () => {
        const template = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.html'),
            'utf8'
        );

        const toolsOnlyBindings = template.match(/\[showConnectionSummary\]="false"/g) ?? [];
        const initialToolBindings = template.match(/\[activeProviderTool\]="tool"/g) ?? [];
        const focusedToolBindings = template.match(/\[showOnlyActiveProviderTool\]="true"/g) ?? [];

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services-abstract-component.directive.scss'),
            'utf8'
        );

        const toolsOnlyRule = styles.match(/\.service-container--tools-only\s*\{[^}]*\}/)?.[0] ?? '';

        const historyFormStyles = readFileSync(
            resolve(process.cwd(), 'src/app/components/history-import-form/history-import.form.component.css'),
            'utf8'
        );

        const historyFormRule = historyFormStyles.match(/\.history-import-form\s*\{[^}]*\}/)?.[0] ?? '';

        expect(toolsOnlyBindings).toHaveLength(5);
        expect(initialToolBindings).toHaveLength(5);
        expect(focusedToolBindings).toHaveLength(5);
        expect(template).not.toContain('service-tools-dialog__description');
        expect(toolsOnlyRule).toContain('width: 100%');
        expect(toolsOnlyRule).toContain('max-width: none');
        expect(historyFormRule).toContain('width: 100%');
        expect(historyFormRule).toContain('max-width: none');
    });

    it('shows live connection state in the desktop provider selector', () => {
        mockActivatedRoute.queryParamMap = of(convertToParamMap({setup: 'sync'}));
        component.setServiceConnectionState('garmin', true);
        fixture.detectChanges();

        const connectionStates = fixture.nativeElement.querySelectorAll('.provider-selector__connection-state');
        expect(connectionStates).toHaveLength(1);
        expect(connectionStates[0].textContent).toContain('Connected');

        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8'
        );

        const connectionStateRule = styles.match(/\.provider-selector__connection-state\s*\{[^}]*\}/)?.[0] ?? '';
        expect(connectionStateRule).toContain('color: var(--qs-theme-success)');
    });

    it('lets the services route grow with content instead of forcing viewport height', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8'
        );

        const settingsContainerRule = styles.match(/\.settings-container\s*\{[^}]*\}/)?.[0] ?? '';

        expect(settingsContainerRule).not.toContain('min-height');
        expect(styles).not.toMatch(/@supports\s*\(height:\s*100dvh\)\s*\{\s*\.settings-container/);
    });

    it('centers the connections content in the shared focused page column', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8'
        );

        const contentRule = styles.match(/\.settings-content\s*\{[^}]*\}/)?.[0] ?? '';

        expect(contentRule).toContain('max-width: var(--qs-page-width-focused)');
        expect(contentRule).toContain('margin: 0 auto');
        expect(contentRule).not.toContain('1180px');
    });

    it('clips provider paints and explicitly removes inactive panels from layout', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services.component.scss'),
            'utf8'
        );

        const workspaceRule = styles.match(/\.services-workspace-main\s*\{[^}]*\}/)?.[0] ?? '';
        const mcpWorkspaceRule = styles.match(/\.services-workspace-main--mcp\s*\{[^}]*\}/)?.[0] ?? '';
        const hiddenPanelRule = styles.match(/\.service-detail\[hidden\]\s*\{[^}]*\}/)?.[0] ?? '';

        expect(workspaceRule).toContain('overflow: clip');
        expect(workspaceRule).toContain('contain: paint');
        expect(mcpWorkspaceRule).toContain('overflow: visible');
        expect(mcpWorkspaceRule).toContain('contain: none');
        expect(hiddenPanelRule).toContain('display: none');
    });

    it('keeps service content wrappers from becoming nested scroll containers', () => {
        const styles = readFileSync(
            resolve(process.cwd(), 'src/app/components/services/services-abstract-component.directive.scss'),
            'utf8'
        );

        const wrappers = [
            '.service-container',
            '.connection-details',
            '.connection-account-info',
            '.connected-account-list',
            '.connected-account-copy',
        ];

        for (const wrapper of wrappers) {
            const escapedWrapper = wrapper.replace('.', '\\.');
            const rule = styles.match(new RegExp(`${escapedWrapper}\\s*\\{[^}]*\\}`))?.[0] ?? '';

            expect(rule).not.toContain('overflow-x');
            expect(rule).not.toContain('overflow-y');
            expect(rule).not.toContain('overflow: auto');
        }

        const connectedAccountTitleRule = styles.match(/\.connected-account-title\s*\{[^}]*\}/)?.[0] ?? '';
        expect(connectedAccountTitleRule).toContain('overflow: hidden');
        expect(connectedAccountTitleRule).toContain('text-overflow: ellipsis');
    });
});
