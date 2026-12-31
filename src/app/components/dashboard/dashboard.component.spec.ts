import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AnalyzeSetupService } from '../../services/analyze-setup.service';
import { DashboardComponent } from './dashboard.component';
import { AppEventSummary } from '@shared/event-summary';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppEventService } from '../../services/app.event.service';
import { AppUserService } from '../../services/app.user.service';
import { Router, ActivatedRoute, convertToParamMap } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ApplicationRef, NO_ERRORS_SCHEMA } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { EMPTY, of, Subject, throwError } from 'rxjs';
import {
    ActivityTypes,
    DateRanges,
    ServiceNames,
    User,
} from '@sports-alliance/sports-lib';
import { AppUserInterface } from '../../models/app-user.interface';
import { Analytics } from 'app/firebase/analytics';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { LoggerService } from '../../services/logger.service';
import { ACTIVITY_SYNC_ROUTE_IDS } from '@shared/activity-sync-routes';
import { AppWindowService } from '../../services/app.window.service';
import { buildSuuntoServiceConnectionViewModel } from '../../helpers/suunto-service-connection.helper';
import { AppSleepService } from '../../services/app.sleep.service';
import { SLEEP_PROVIDERS } from '@shared/sleep';
import { MaterialModule } from '../../modules/material.module';
import { APP_STORAGE } from '../../services/storage/app.storage.token';
import { MemoryStorage } from '../../services/storage/memory.storage';
import { AppHapticsService } from '../../services/app.haptics.service';
import type { ConnectionHistoryStatus, ConnectionHistoryStatusProjection, HistoryResource } from '@shared/connection-history';

function historyStatus(status: ConnectionHistoryStatus, resources: HistoryResource[] = ['sleep']): ConnectionHistoryStatusProjection {
    return {
        runId: 'saved-history-run', rangePreset: '30_days', startMs: 1, endMs: 2, updatedAtMs: 2,
        active: ['queued', 'requesting', 'retrying'].includes(status), canRetry: status === 'failed',
        steps: [{ id: resources[0], resources, status, count: 0 }],
    };
}

// Static source contracts run outside component fixture hooks.
describe('DashboardComponent', () => {

    it('uses the shared overlay surface for the no-activity dashboard state', () => {
        const styles = readFileSync(resolve(process.cwd(), 'src/app/components/dashboard/dashboard.component.scss'), 'utf8');

        expect(styles).toContain('.dashboard-no-activity {');
        expect(styles).toContain('--mdc-outlined-card-container-color: var(--qs-overlay-surface);');
        expect(styles).toContain('--mdc-outlined-card-outline-color: var(--qs-panel-outline-color, var(--qs-overlay-surface-border));');
        expect(styles).toContain('background: var(--qs-overlay-surface);');
    });
});

describe('DashboardComponent', () => {
    let component: DashboardComponent;
    let fixture: ComponentFixture<DashboardComponent>;

    let mockAuthService: any;
    let mockEventService: any;
    let mockUserService: any;
    let mockRouter: any;
    let mockActivatedRoute: any;
    let mockDialog: any;
    let mockSnackBar: any;
    let mockLogger: any;
    let mockSleepService: any;
    let mockHaptics: { selection: ReturnType<typeof vi.fn>; success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

    const mockUser = new User('testUser') as AppUserInterface;

    afterEach(() => {
        vi.useRealTimers();
    });

    beforeEach(async () => {
        mockUser.settings = {
            appSettings: {},
            dashboardSettings: {
                dateRange: 0,
                startDate: null,
                endDate: null,
                activityTypes: [],
                tableSettings: {}
            },
            unitSettings: { startOfTheWeek: 1 },
            chartSettings: {}
        } as any;
        mockUser.stripeRole = null;
        mockUser.admin = false;

        mockAuthService = {
            user$: of(mockUser),
            authState$: new BehaviorSubject<{ uid: string } | null>({ uid: mockUser.uid }),
            get currentUser() { return this.authState$.value; },
        };

        mockEventService = {
            getEventSummariesBy: vi.fn().mockReturnValue(of([{ id: 'event1' }])),
            getEventSummariesOnceByWithMeta: vi.fn(),
            getEventCount: vi.fn().mockResolvedValue(1),
            hasAnyActivity: vi.fn().mockResolvedValue(true)
        };

        mockUserService = {
            profileReadState$: of({ status: 'ready', uid: mockUser.uid, profileExists: true }),
            getUserByID: vi.fn().mockReturnValue(of(new User('targetUser'))),
            shouldShowPromo: vi.fn().mockReturnValue(false),
            updateUserProperties: vi.fn().mockReturnValue(Promise.resolve()),
            updateActivitySyncRouteSettings: vi.fn().mockReturnValue(Promise.resolve()),
            backfillGarminHealthForCurrentUser: vi.fn().mockResolvedValue({
                queued: 43,
                startDate: '2016-01-01T00:00:00.000Z',
                endDate: '2026-04-30T12:00:00.000Z',
                nextAllowedAtMs: 1_780_231_200_000,
            }),
            getCurrentUserServiceTokenAndRedirectURI: vi.fn().mockResolvedValue({ redirect_uri: 'https://suunto.example/connect' }),
            getUserMetaForService: vi.fn().mockReturnValue(of(undefined)),
            getServiceToken: vi.fn().mockReturnValue(of([{
                permissions: ['HISTORICAL_DATA_EXPORT', 'HEALTH_EXPORT'],
            }])),
            watchSuuntoServiceConnectionView: vi.fn().mockReturnValue(of(buildSuuntoServiceConnectionViewModel({
                hasToken: false,
                serviceMeta: null,
            }))),
            watchHasAnyActivityServiceConnection: vi.fn().mockReturnValue(of(false)),
            watchActivityServiceConnectionState: vi.fn().mockReturnValue(of({
                [ServiceNames.GarminAPI]: false,
                [ServiceNames.SuuntoApp]: false,
                [ServiceNames.COROSAPI]: false,
            }))
        };
        mockSleepService = {
            watchSyncState: vi.fn().mockReturnValue(of(null)),
        };
        mockHaptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };

        mockRouter = { navigate: vi.fn().mockResolvedValue(true), events: EMPTY, currentNavigation: () => null, url: '/dashboard' };

        mockActivatedRoute = {
            snapshot: {
                paramMap: {
                    get: (_key: string) => null
                },
                data: {}
            }
        };

        mockDialog = { open: vi.fn() };
        mockSnackBar = { open: vi.fn() };
        mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() };

        await TestBed.configureTestingModule({
            imports: [MaterialModule, NoopAnimationsModule],
            declarations: [DashboardComponent],
            providers: [
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: AppEventService, useValue: mockEventService },
                { provide: AppUserService, useValue: mockUserService },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: MatDialog, useValue: mockDialog },
                { provide: MatSnackBar, useValue: mockSnackBar },
                { provide: Analytics, useValue: null },
                { provide: LoggerService, useValue: mockLogger },
                { provide: AppWindowService, useValue: { windowRef: { location: { href: '' } } } },
                { provide: AppSleepService, useValue: mockSleepService },
                { provide: APP_STORAGE, useClass: MemoryStorage },
                { provide: AppHapticsService, useValue: mockHaptics },
            ],
            schemas: [NO_ERRORS_SCHEMA]
        })
            .compileComponents();
    });

    beforeEach(() => {
        fixture = TestBed.createComponent(DashboardComponent);
        component = fixture.componentInstance;
    });

    it.each([
        ['free', false, 'Review plans', '/subscriptions'],
        ['pro', false, 'Connect Garmin', '/services'],
        ['pro', true, 'View progress', '/services'],
    ] as const)('resumes an unfinished %s setup (connected %s) only on an empty owner dashboard', async (role, connected, action, route) => {
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockEventService.hasAnyActivity.mockResolvedValue(false);
        mockUser.stripeRole = role;
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.GarminAPI]: connected }));
        const setup = TestBed.inject(AnalyzeSetupService);
        setup.begin(mockUser.uid);
        setup.select(mockUser.uid, ServiceNames.GarminAPI);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const card = fixture.nativeElement.querySelector('.dashboard-no-activity');
        expect(card.querySelector('.resume-setup').textContent.trim()).toBe(action);
        expect(card.textContent).not.toContain('Connect service');
        expect(mockHaptics.selection).not.toHaveBeenCalled();
        component.targetUser = { ...mockUser, uid: 'another-owner' };
        expect(component.setupReminder).toBeNull();
        component.targetUser = null;
        await component.resumeSetup();
        const queryParams = role === 'pro' ? { setup: 'analyze', serviceName: ServiceNames.GarminAPI } : { setup: 'analyze' };
        expect(mockRouter.navigate).toHaveBeenCalledWith([route], { queryParams });
        expect(mockHaptics.selection).toHaveBeenCalledOnce();
        component.dismissSetup();
        fixture.detectChanges();
        expect(card.querySelector('.resume-setup')).toBeNull();
        expect(setup.forOwner(mockUser.uid)).toBeNull();
        expect(mockHaptics.selection).toHaveBeenCalledTimes(2);
    });

    it('should create', () => {
        fixture.detectChanges();
        expect(component).toBeTruthy();
    });

    it('refreshes the current activity query in place and coalesces two requests', async () => {
        const freshRead = new Subject<{ events: AppEventSummary[]; source: 'server' }>();
        mockEventService.getEventSummariesOnceByWithMeta.mockReturnValue(freshRead);
        fixture.detectChanges();
        const summaries = fixture.nativeElement.querySelector('app-summaries');
        const table = fixture.nativeElement.querySelector('app-event-table');
        const original = component.events;
        summaries.dispatchEvent(new Event('refreshDashboard'));
        summaries.dispatchEvent(new Event('refreshDashboard'));
        fixture.detectChanges();
        expect(mockEventService.getEventSummariesOnceByWithMeta).toHaveBeenCalledOnce();
        expect(mockEventService.getEventSummariesOnceByWithMeta.mock.calls[0].slice(0, 5))
            .toEqual(mockEventService.getEventSummariesBy.mock.calls[0].slice(0, 5));
        expect(component.events).toBe(original);
        expect(component.isLoading).toBe(false);
        expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Refreshing Dashboard');
        freshRead.next({ events: [], source: 'server' });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(component.events).toEqual([]);
        expect(fixture.nativeElement.querySelector('app-event-table')).toBe(table);
        expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        expect(mockHaptics.selection).toHaveBeenCalledOnce();
        expect(mockHaptics.success).toHaveBeenCalledOnce();
    });

    it('keeps existing rows on a cached response and ignores a Retry result after sign-out', async () => {
        const retry = new Subject<{ events: []; source: 'server' }>();
        mockEventService.getEventSummariesOnceByWithMeta.mockReturnValueOnce(of({ events: [], source: 'cache' }))
            .mockReturnValueOnce(retry);
        fixture.detectChanges();
        const original = component.events;
        fixture.nativeElement.querySelector('app-summaries').dispatchEvent(new Event('refreshDashboard'));
        await fixture.whenStable(); fixture.detectChanges();
        expect(component.events).toBe(original);
        expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Cached data');
        fixture.nativeElement.querySelector('button[aria-label="Retry Dashboard refresh"]').click();
        mockAuthService.authState$.next(null);
        retry.next({ events: [], source: 'server' });
        await fixture.whenStable(); fixture.detectChanges();
        expect(component.events).toBe(original);
        expect(mockHaptics.success).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('button[aria-label="Retry Dashboard refresh"]')).toBeNull();
    });

    it('does not expose Dashboard refresh while impersonating another profile', () => {
        mockUser.impersonatedBy = 'synthetic-admin';

        try {
            fixture.detectChanges();
            expect(fixture.nativeElement.hasAttribute('data-dashboard-refresh-enabled')).toBe(false);
            fixture.nativeElement.querySelector('app-summaries').dispatchEvent(new Event('refreshDashboard'));
            expect(mockEventService.getEventSummariesOnceByWithMeta).not.toHaveBeenCalled();
        } finally { delete mockUser.impersonatedBy; }
    });

    it('keeps the initial date context stable through the full application render cycle', () => {
        const app = TestBed.inject(ApplicationRef);
        const expectedContext = `${new Date().setHours(0, 0, 0, 0)}:${Intl.DateTimeFormat().resolvedOptions().timeZone}`;

        // Include post-render callbacks before Angular's development-mode stability check.
        app.attachView(fixture.componentRef.hostView);

        try {
            expect(() => app.tick()).not.toThrow();
            const search = fixture.nativeElement.querySelector('app-event-search') as HTMLElement & { dateContext: string };
            expect(search.dateContext).toBe(expectedContext);
        } finally {
            app.detachView(fixture.componentRef.hostView);
        }
    });

    it('mounts shared import progress only on the signed-in owner dashboard', () => {
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-history-import-cards')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-history-import-cards').getAttribute('placement')).toBe('dashboard');
        component.targetUser = new User('another-owner') as AppUserInterface;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-history-import-cards')).toBeNull();
    });

    it('offers notifications on an established owner dashboard after other prompts are cleared', () => {
        fixture.detectChanges();
        component.hasActivityServiceConnection = true;
        component.showNoActivityDashboardState = false;
        component.dashboardActionPrompts = [];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-notification-offer')).not.toBeNull();

        component.hasActivityServiceConnection = null;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-notification-offer')).toBeNull();
        component.hasActivityServiceConnection = true;
        component.showNoActivityDashboardState = true;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-notification-offer')).toBeNull();
        component.showNoActivityDashboardState = false;
        component.dashboardActionPrompts = [{ id: 'setupUnits' } as any];
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-notification-offer')).toBeNull();
        component.dashboardActionPrompts = [];
        component.targetUser = new User('another-owner') as AppUserInterface;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-notification-offer')).toBeNull();
    });

    it('should place event search filters inside the event table toolbar slot', () => {

        fixture.detectChanges();

        const projectedSearch = fixture.nativeElement.querySelector(
            'app-event-table app-event-search[event-table-filters].table-toolbar-layout.compact-filter-layout'
        ) as HTMLElement;

        expect(projectedSearch).toBeTruthy();
        const emptyAction = fixture.nativeElement.querySelector('app-event-table [event-table-empty-action]');
        expect(emptyAction.textContent).toContain('Change dates');
    });

    it.each([
        { range: DateRanges.thisMonth, sports: [], message: 'No activities in this date range', hint: 'Try a wider date range.' },
        { range: DateRanges.thisMonth, sports: [ActivityTypes.Cycling], message: 'No activities match your filters', hint: 'Change your dates or clear a filter.' },
        { range: DateRanges.all, sports: [], message: 'No activities to show', hint: '' },
        { range: DateRanges.all, sports: [ActivityTypes.Cycling], message: 'No activities match your filters', hint: 'Change your dates or clear a filter.' },
    ])('uses contextual table copy for $range with sports $sports', async ({ range, sports, message, hint }) => {
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockUser.settings.dashboardSettings.eventTableFilters = {
            dateRange: range, activityTypes: sports, searchTerm: null, startDate: null, endDate: null, includeMergedEvents: true,
        };
        fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
        const table = fixture.nativeElement.querySelector('app-event-table');
        expect(table.emptyMessage).toBe(message); expect(table.emptyHint).toBe(hint);
        expect(table.emptyHint).not.toContain('import');
        expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        expect(mockHaptics.selection).not.toHaveBeenCalled();
    });

    it('renders dashboard summaries eagerly before the event table to avoid layout shifts', () => {

        fixture.detectChanges();

        const summaries = fixture.nativeElement.querySelector('app-summaries') as HTMLElement;
        const eventTable = fixture.nativeElement.querySelector('app-event-table') as HTMLElement;
        const template = readFileSync(resolve(process.cwd(), 'src/app/components/dashboard/dashboard.component.html'), 'utf8');

        expect(summaries).toBeTruthy();
        expect(eventTable).toBeTruthy();
        expect(summaries.compareDocumentPosition(eventTable) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(template).not.toContain('@defer');
    });

    it('passes the Readiness focus to Today only while the notification destination is active', () => {
        const queryParamMap = new BehaviorSubject(convertToParamMap({ focus: 'readiness' }));
        mockActivatedRoute.queryParamMap = queryParamMap;

        fixture.detectChanges();
        const summaries = fixture.nativeElement.querySelector('app-summaries');
        expect(summaries.focusReadiness).toBe(true);

        queryParamMap.next(convertToParamMap({}));
        fixture.detectChanges();
        expect(summaries.focusReadiness).toBe(false);
    });

    it('should use resolved events on init', async () => {
        fixture.detectChanges(); // Trigger ngOnInit
        await fixture.whenStable(); // Wait for async operations to complete

        expect(mockEventService.getEventSummariesBy).toHaveBeenCalled();
        expect(component.events.length).toBe(1);
        expect(component.isLoading).toBe(false);
    });

    it('redirects signed-out dashboard visitors to login without opening a snackbar', async () => {
        mockAuthService.user$ = of(null);
        mockAuthService.authState$.next(null);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockRouter.navigate).toHaveBeenCalledWith(['/login'], { queryParams: { returnUrl: '/dashboard' } });
        expect(mockSnackBar.open).not.toHaveBeenCalled();
    });

    it('leaves unit setup to the shared preferences card', async () => {
        mockUser.settings.appSettings.unitSetupCompleted = false;
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'unitSetup')).toBe(false);
        expect(fixture.nativeElement.querySelector('app-preferences-setup')).toBeTruthy();
    });

    it('shows first activity upload prompt for free owner dashboards with no uploaded activities', async () => {
        mockUser.stripeRole = 'free';
        mockEventService.getEventCount.mockResolvedValue(0);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.getEventCount).toHaveBeenCalledWith(mockUser);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(true);
    });

    it('shows first activity upload prompt for basic owner dashboards with no uploaded activities', async () => {
        mockUser.stripeRole = 'basic';
        mockEventService.getEventCount.mockResolvedValue(0);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.getEventCount).toHaveBeenCalledWith(mockUser);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(true);
    });

    it('shows first activity upload prompt for admin owner dashboards with no uploaded activities', async () => {
        mockUser.admin = true;
        mockUser.stripeRole = 'free';
        mockEventService.getEventCount.mockResolvedValue(0);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.getEventCount).toHaveBeenCalledWith(mockUser);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(true);
    });

    it('does not show first activity upload prompt when the user already has activities', async () => {
        mockUser.stripeRole = 'free';
        mockEventService.getEventCount.mockResolvedValue(3);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
    });

    it('keeps a failed activity count unknown and permits a later profile refresh to count again', async () => {
        mockUser.stripeRole = 'free';
        const users = new BehaviorSubject<AppUserInterface | null>(mockUser);
        mockAuthService.user$ = users.asObservable();
        const error = Object.assign(new Error('Server responded with status 504'), { code: 'unknown' });
        mockEventService.getEventCount.mockRejectedValueOnce(error).mockResolvedValue(0);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
        expect(mockLogger.warn).toHaveBeenCalledWith(
            '[DashboardComponent] Failed to read activity count for dashboard prompt',
            { userID: mockUser.uid }, error,
        );

        users.next(mockUser);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(mockEventService.getEventCount).toHaveBeenCalledTimes(2);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(true);
    });

    it('does not show first activity upload prompt when dismissed', async () => {
        mockUser.stripeRole = 'free';
        mockUser.settings.appSettings = {
            dashboardActionPrompts: {
                firstActivityUpload: {
                    state: 'dismissed',
                    dismissedAt: 1,
                },
            },
        } as any;
        mockEventService.getEventCount.mockResolvedValue(0);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
        expect(mockEventService.getEventCount).not.toHaveBeenCalled();
    });

    it('does not count activities for pro users when evaluating first activity upload prompt', async () => {
        mockUser.stripeRole = 'pro';

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.getEventCount).not.toHaveBeenCalled();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
    });

    it.each(['free', 'pro'] as const)('shows first activity actions before unit setup for %s owner dashboards without activities', async (role) => {
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockEventService.hasAnyActivity.mockResolvedValue(false);
        mockUser.stripeRole = role;
        mockUser.settings.appSettings = { unitSetupCompleted: false };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: false,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        const text = fixture.nativeElement.textContent;
        const template = readFileSync(resolve(process.cwd(), 'src/app/components/dashboard/dashboard.component.html'), 'utf8');
        expect(mockEventService.hasAnyActivity).toHaveBeenCalledWith(mockUser);
        expect(component.showNoActivityDashboardState).toBe(true);
        expect(text).toContain('No activities yet');
        expect(text).toContain('Connect a service or upload an activity.');
        const emptyState = fixture.nativeElement.querySelector('.dashboard-no-activity') as HTMLElement;
        const actionPrompts = fixture.nativeElement.querySelector('app-dashboard-action-prompts') as HTMLElement;
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'unitSetup')).toBe(false);
        expect(emptyState.compareDocumentPosition(actionPrompts) & Node.DOCUMENT_POSITION_FOLLOWING)
            .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(template).toContain('[fullWidth]="true"');
        expect(template).toContain('uploadLabel="Upload activity"');
        expect(template).toContain('routerLink="/features/supported-activities"');
        expect(template).not.toContain('href="/features/supported-activities"');
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(false);
    });

    it.each([ServiceNames.GarminAPI, ServiceNames.SuuntoApp, ServiceNames.COROSAPI, ServiceNames.WahooAPI])(
        'does not offer connection setup on an empty dashboard with %s connected', async (serviceName) => {
            mockEventService.getEventSummariesBy.mockReturnValue(of([]));
            mockEventService.hasAnyActivity.mockResolvedValue(false);
            mockUser.stripeRole = 'pro';
            mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [serviceName]: true }));

            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();

            const emptyState = fixture.nativeElement.querySelector('.dashboard-no-activity');
            expect(emptyState.textContent).toContain('No activities yet');
            expect(emptyState.textContent).not.toContain('Connect service');
            expect(emptyState.textContent).not.toContain('Connect a service');
            expect(emptyState.querySelector('app-upload-activities')).toBeTruthy();
            expect(mockHaptics.selection).not.toHaveBeenCalled();
        },
    );

    it.each(['free', 'dismissed'])('checks connections for empty dashboards even when setup prompts are %s', async (state) => {
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockEventService.hasAnyActivity.mockResolvedValue(false);
        mockUser.stripeRole = state === 'free' ? 'free' : 'pro';
        mockUser.settings.appSettings = {
            dashboardActionPrompts: {
                connectActivityService: { state: 'dismissed' },
                enableActivityAutoSync: { state: 'dismissed' },
                backfillGarminSleep: { state: 'dismissed', source: 'garmin-sleep-backfill' },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.SuuntoApp]: true }));

        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(mockUserService.watchActivityServiceConnectionState).toHaveBeenCalledWith(mockUser);
        expect(fixture.nativeElement.querySelector('.dashboard-no-activity').textContent).not.toContain('Connect service');
    });

    it('waits for connection state before offering setup and reacts to a connection', async () => {
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockEventService.hasAnyActivity.mockResolvedValue(false);
        mockUser.stripeRole = 'pro';
        const connections$ = new Subject<Record<string, boolean>>();
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(connections$);

        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.dashboard-no-activity').textContent).not.toContain('Connect service');

        connections$.next({ [ServiceNames.SuuntoApp]: false });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.dashboard-no-activity').textContent).toContain('Connect service');

        connections$.next({ [ServiceNames.SuuntoApp]: true });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.dashboard-no-activity').textContent).not.toContain('Connect service');
    });

    it('does not show the no-activity dashboard state on another user dashboard', async () => {
        component.targetUser = new User('other-user') as AppUserInterface;
        mockEventService.hasAnyActivity.mockResolvedValue(false);

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.hasAnyActivity).not.toHaveBeenCalled();
        expect(component.showNoActivityDashboardState).toBe(false);
    });

    it('dismisses first activity upload prompt and persists action prompt state', async () => {
        mockUser.stripeRole = 'free';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).uploadedActivityCount = 0;
        (component as any).syncDashboardActionPromptState();

        await component.dismissFirstActivityUploadPrompt();

        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
            mockUser,
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            firstActivityUpload: expect.objectContaining({
                                state: 'dismissed',
                                source: 'first-activity-upload',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
    });

    it('shows service connection prompt for pro owner dashboard with no connected activity service', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: false,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(true);
    });

    it('does not show service connection prompt when an activity service is connected', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(false);
    });

    it('does not show service connection prompt when dismissed', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {
            dashboardActionPrompts: {
                connectActivityService: {
                    state: 'dismissed',
                    dismissedAt: 1,
                },
            },
        } as any;

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(false);
    });

    it('does not show service connection prompt on another user dashboard', async () => {
        mockUser.stripeRole = 'pro';
        component.targetUser = new User('other-user') as AppUserInterface;

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(false);
        expect(mockUserService.watchActivityServiceConnectionState).not.toHaveBeenCalled();
    });

    it('shows activity auto-sync prompt for pro owner dashboards with Suunto and a disabled connected source route', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(true);
        expect(component.dashboardActionPrompts.find(prompt => prompt.id === 'enableActivityAutoSync')?.description)
            .toContain('Automatically send new Garmin activities to Suunto');
    });

    it('does not show activity auto-sync prompt when Suunto requires reconnect despite a remaining token', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: false,
        }));
        mockUserService.watchSuuntoServiceConnectionView.mockReturnValue(of(buildSuuntoServiceConnectionViewModel({
            hasToken: true,
            serviceMeta: {
                connectionState: 'reconnect_required',
                lastAuthFailureMessage: 'invalid_grant',
            } as any,
        })));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'reconnectSuuntoService')).toBe(true);
    });

    it('shows activity auto-sync prompt for only the missing disabled route', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: false },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: true,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        const prompt = component.dashboardActionPrompts.find(prompt => prompt.id === 'enableActivityAutoSync');
        expect(prompt?.description).toContain('Automatically send new COROS activities to Suunto');
        expect(prompt?.description).not.toContain('Garmin and COROS');
    });

    it('does not show activity auto-sync prompt when dismissed', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {
            dashboardActionPrompts: {
                enableActivityAutoSync: {
                    state: 'dismissed',
                    dismissedAt: 1,
                },
            },
        } as any;
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
    });

    it('does not show activity auto-sync prompt for non-pro users', async () => {
        mockUser.stripeRole = 'free';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
            },
        };

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
        // Owner connection reads support the empty state; Pro-only sync actions stay unavailable.
        expect(mockUserService.watchActivityServiceConnectionState).toHaveBeenCalledWith(mockUser);
        expect(mockUserService.updateActivitySyncRouteSettings).not.toHaveBeenCalled();
    });

    it('does not show activity auto-sync prompt without a Suunto connection', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
    });

    it('does not show activity auto-sync prompt when all eligible routes are enabled', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: true },
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: true },
            },
        };
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: true,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
    });

    it('does not show activity auto-sync prompt on another user dashboard', async () => {
        mockUser.stripeRole = 'pro';
        component.targetUser = new User('other-user') as AppUserInterface;
        mockUser.settings.appSettings = {};
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
            },
        };

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
        expect(mockUserService.watchActivityServiceConnectionState).not.toHaveBeenCalled();
    });

    it('enables missing activity auto-sync routes directly and keeps unrelated settings', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = { theme: 'dark' } as any;
        mockUser.settings.dashboardSettings = {
            ...(mockUser.settings.dashboardSettings || {}),
            tiles: [{ name: 'Existing' }],
        } as any;
        mockUser.settings.serviceSyncSettings = {
            activitySyncRoutes: {
                [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: { enabled: false },
                [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: { enabled: false },
            },
        };
        (component as any).user = mockUser;
        (component as any).activityServiceConnectionState = {
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: true,
        };
        mockUserService.updateActivitySyncRouteSettings.mockImplementation(async (user: AppUserInterface, routeSettings: Record<string, boolean>) => {
            user.settings = user.settings || {} as any;
            user.settings.serviceSyncSettings = user.settings.serviceSyncSettings || {};
            user.settings.serviceSyncSettings.activitySyncRoutes = {
                ...(user.settings.serviceSyncSettings.activitySyncRoutes || {}),
            };
            Object.entries(routeSettings).forEach(([routeID, enabled]) => {
                user.settings!.serviceSyncSettings!.activitySyncRoutes![routeID as any] = { enabled };
            });
        });

        (component as any).syncDashboardActionPromptState();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(true);

        await component.enableActivityAutoSyncPrompt();

        expect(mockUserService.updateActivitySyncRouteSettings).toHaveBeenCalledWith(mockUser, {
            [ACTIVITY_SYNC_ROUTE_IDS.GarminAPI_to_SuuntoApp]: true,
            [ACTIVITY_SYNC_ROUTE_IDS.COROSAPI_to_SuuntoApp]: true,
        });
        expect(mockUser.settings.appSettings?.theme).toBe('dark');
        expect(mockUser.settings.dashboardSettings?.tiles).toEqual([{ name: 'Existing' }]);
        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'New activities from Garmin and COROS will be sent to Suunto automatically.',
            undefined,
            { duration: 3000 },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
    });

    it('dismisses activity auto-sync prompt and persists action prompt state', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).activityServiceConnectionState = {
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: true,
            [ServiceNames.COROSAPI]: false,
        };
        (component as any).syncDashboardActionPromptState();

        await component.dismissActivityAutoSyncPrompt();

        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
            mockUser,
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            enableActivityAutoSync: expect.objectContaining({
                                state: 'dismissed',
                                source: 'activity-auto-sync',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'enableActivityAutoSync')).toBe(false);
    });

    it('shows Garmin sleep backfill prompt for eligible connected Pro owner dashboards', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));
        mockSleepService.watchSyncState.mockReturnValue(of(null));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockSleepService.watchSyncState).toHaveBeenCalledWith(mockUser.uid, SLEEP_PROVIDERS.GarminAPI);
        const prompt = component.dashboardActionPrompts.find(item => item.id === 'backfillGarminSleep');
        expect(prompt).toBeTruthy();
        expect(prompt?.title).toBe('Import Garmin history');
        expect(prompt?.primaryAction?.id).toBe('backfillGarminSleep');
    });

    it.each<ConnectionHistoryStatus>(['queued', 'requesting', 'retrying', 'requested', 'processed', 'failed', 'skipped'])(
        'does not offer another Garmin history import after returning to a saved %s run', async (status) => {
            mockUser.stripeRole = 'pro';
            mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.GarminAPI]: true }));
            mockUserService.getUserMetaForService.mockReturnValue(of({ connectionHistoryImport: historyStatus(status) }));
            // Recreate the dashboard with persisted metadata and no legacy backfill marker.
            fixture.destroy();
            fixture = TestBed.createComponent(DashboardComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
            await fixture.whenStable();

            expect(mockUserService.getUserMetaForService).toHaveBeenCalledWith(mockUser, ServiceNames.GarminAPI);
            expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
            expect(mockUserService.backfillGarminHealthForCurrentUser).not.toHaveBeenCalled();
        },
    );

    it('waits for saved history metadata and responds when a connection import is accepted', async () => {
        mockUser.stripeRole = 'pro';
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.GarminAPI]: true }));
        const metadata$ = new Subject<{ connectionHistoryImport?: ConnectionHistoryStatusProjection }>();
        mockUserService.getUserMetaForService.mockReturnValue(metadata$);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);

        metadata$.next({});
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(true);
        metadata$.next({ connectionHistoryImport: historyStatus('queued') });
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('does not offer a duplicate import when saved history metadata cannot be read', async () => {
        mockUser.stripeRole = 'pro';
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.GarminAPI]: true }));
        mockUserService.getUserMetaForService.mockReturnValue(throwError(() => new Error('Unavailable')));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('still offers Sleep and Health history when only activity history was imported', async () => {
        mockUser.stripeRole = 'pro';
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({ [ServiceNames.GarminAPI]: true }));
        mockUserService.getUserMetaForService.mockReturnValue(of({ connectionHistoryImport: historyStatus('processed', ['activities']) }));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(true);
    });

    it('does not show Garmin sleep backfill prompt when required Garmin health permissions are missing', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));
        mockUserService.getServiceToken.mockReturnValue(of([{
            permissions: ['HISTORICAL_DATA_EXPORT'],
        }]));
        mockSleepService.watchSyncState.mockReturnValue(of(null));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockUserService.getServiceToken).toHaveBeenCalledWith(mockUser, ServiceNames.GarminAPI);
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('does not show Garmin sleep backfill prompt after a previous backfill request', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchActivityServiceConnectionState.mockReturnValue(of({
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        }));
        mockSleepService.watchSyncState.mockReturnValue(of({
            provider: SLEEP_PROVIDERS.GarminAPI,
            status: 'ready',
            lastBackfillQueuedAtMs: 100,
            updatedAtMs: 100,
        }));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('requests Garmin sleep backfill from the dashboard prompt and hides it after success', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).activityServiceConnectionState = {
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        };
        (component as any).garminSleepSyncStateLoaded = true;
        (component as any).garminSleepBackfillPermissionsLoaded = true;
        (component as any).hasGarminSleepBackfillPermissions = true;
        (component as any).garminConnectionHistoryLoaded = true;
        (component as any).analyticsService.logEvent = vi.fn();
        (component as any).syncDashboardActionPromptState();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(true);

        await component.backfillGarminSleepPrompt();

        expect(mockUserService.backfillGarminHealthForCurrentUser).toHaveBeenCalled();
        expect((component as any).analyticsService.logEvent).toHaveBeenCalledWith('backfilled_sleep_history', {
            method: ServiceNames.GarminAPI,
            source: 'dashboard_prompt',
        });
        expect(mockSnackBar.open).toHaveBeenCalledWith(
            'Garmin sleep history import started for 43 date ranges.',
            undefined,
            { duration: 3000 },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('dismisses Garmin sleep backfill prompt and persists action prompt state', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).activityServiceConnectionState = {
            [ServiceNames.GarminAPI]: true,
            [ServiceNames.SuuntoApp]: false,
            [ServiceNames.COROSAPI]: false,
        };
        (component as any).garminSleepSyncStateLoaded = true;
        (component as any).garminSleepBackfillPermissionsLoaded = true;
        (component as any).hasGarminSleepBackfillPermissions = true;
        (component as any).garminConnectionHistoryLoaded = true;
        (component as any).syncDashboardActionPromptState();

        await component.dismissGarminSleepBackfillPrompt();

        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
            mockUser,
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            backfillGarminSleep: expect.objectContaining({
                                state: 'dismissed',
                                source: 'garmin-sleep-backfill',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'backfillGarminSleep')).toBe(false);
    });

    it('navigates to the selected services provider from the service prompt menu action', async () => {
        component.onDashboardActionPromptMenuAction({
            promptId: 'connectActivityService',
            action: {
                id: 'connectServiceProvider',
                label: 'Garmin',
                value: ServiceNames.GarminAPI,
            },
        });

        await fixture.whenStable();

        expect(mockRouter.navigate).toHaveBeenCalledWith(['/services'], {
            queryParams: { serviceName: ServiceNames.GarminAPI },
        });
    });

    it('navigates to the selected services provider from the no-activity state', async () => {
        await component.onNoActivityConnectService(ServiceNames.COROSAPI);

        expect(mockRouter.navigate).toHaveBeenCalledWith(['/services'], {
            queryParams: { serviceName: ServiceNames.COROSAPI },
        });
    });

    it('navigates to subscriptions from the first activity upgrade action', async () => {
        component.onDashboardActionPromptPrimary({
            promptId: 'firstActivityUpload',
            action: {
                id: 'upgradeToPro',
                label: 'Upgrade to Pro',
            },
        });

        await fixture.whenStable();

        expect(mockRouter.navigate).toHaveBeenCalledWith(['/subscriptions']);
    });

    it('hides first activity upload prompt after a successful upload completes', async () => {
        mockUser.stripeRole = 'free';
        component.user = mockUser;
        (component as any).uploadedActivityCount = 0;
        (component as any).syncDashboardActionPromptState();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(true);

        component.onDashboardActionPromptControlChange({
            promptId: 'firstActivityUpload',
            value: 'activityUploaded',
        });

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'firstActivityUpload')).toBe(false);
    });

    it('hides the no-activity dashboard state after a successful upload completes', () => {
        component.user = mockUser;
        component.isInitialized = true;
        (component as any).hasAnyActivity = false;
        (component as any).syncDashboardActionPromptState();

        expect(component.showNoActivityDashboardState).toBe(true);

        component.onNoActivityUploadComplete();

        expect(component.showNoActivityDashboardState).toBe(false);
    });

    it('does not restore the no-activity dashboard state when auth refreshes after upload', async () => {
        const authUserSubject = new BehaviorSubject<AppUserInterface | null>(mockUser);
        mockAuthService.user$ = authUserSubject.asObservable();
        mockEventService.getEventSummariesBy.mockReturnValue(of([]));
        mockEventService.hasAnyActivity.mockResolvedValue(false);
        mockUser.stripeRole = 'pro';

        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.showNoActivityDashboardState).toBe(true);

        component.onNoActivityUploadComplete();
        authUserSubject.next(mockUser);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(component.showNoActivityDashboardState).toBe(false);
        expect(mockEventService.hasAnyActivity).toHaveBeenCalledTimes(1);
    });

    it('dismisses service connection prompt and persists action prompt state', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).hasActivityServiceConnection = false;
        (component as any).syncDashboardActionPromptState();

        await component.dismissConnectActivityServicePrompt();

        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
            mockUser,
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            connectActivityService: expect.objectContaining({
                                state: 'dismissed',
                                source: 'activity-service-connection',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'connectActivityService')).toBe(false);
    });

    it('shows the Suunto reconnect prompt when service meta requires reconnect', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        mockUserService.watchSuuntoServiceConnectionView.mockReturnValue(of(buildSuuntoServiceConnectionViewModel({
            hasToken: false,
            serviceMeta: {
                connectionState: 'reconnect_required',
                lastAuthFailureMessage: 'invalid_grant',
            } as any,
        })));

        fixture.detectChanges();
        await fixture.whenStable();

        const prompt = component.dashboardActionPrompts.find(item => item.id === 'reconnectSuuntoService');
        expect(prompt).toBeTruthy();
        expect(prompt?.title).toContain('Reconnect Suunto');
        expect(prompt?.primaryAction?.id).toBe('reconnectSuuntoService');
    });

    it('dismisses Suunto reconnect prompt and persists action prompt state', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {};
        component.user = mockUser;
        (component as any).suuntoConnectionView = buildSuuntoServiceConnectionViewModel({
            hasToken: false,
            serviceMeta: { connectionState: 'reconnect_required' } as any,
        });
        (component as any).syncDashboardActionPromptState();

        await component.dismissReconnectSuuntoServicePrompt();

        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(
            mockUser,
            {
                settings: {
                    appSettings: {
                        dashboardActionPrompts: {
                            reconnectSuuntoService: expect.objectContaining({
                                state: 'dismissed',
                                source: 'suunto-reconnect-required:unknown',
                            }),
                        },
                    },
                },
            },
        );
        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'reconnectSuuntoService')).toBe(false);
    });

    it('shows the Suunto reconnect prompt again when a later disconnect incident has a new source timestamp', async () => {
        mockUser.stripeRole = 'pro';
        mockUser.settings.appSettings = {
            dashboardActionPrompts: {
                reconnectSuuntoService: {
                    state: 'dismissed',
                    source: 'suunto-reconnect-required:100',
                },
            },
        } as any;
        mockUserService.watchSuuntoServiceConnectionView.mockReturnValue(of(buildSuuntoServiceConnectionViewModel({
            hasToken: false,
            serviceMeta: {
                connectionState: 'reconnect_required',
                lastDisconnectedAt: 200,
                lastAuthFailureMessage: 'invalid_grant',
            } as any,
        })));

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.dashboardActionPrompts.some(prompt => prompt.id === 'reconnectSuuntoService')).toBe(true);
    });

    it('starts the Suunto reconnect flow from the dashboard prompt', async () => {
        mockUser.stripeRole = 'pro';
        component.user = mockUser;
        const windowService = TestBed.inject(AppWindowService) as any;

        await component.reconnectSuuntoServicePrompt();

        expect(mockUserService.getCurrentUserServiceTokenAndRedirectURI).not.toHaveBeenCalled();
        expect(mockRouter.navigate).toHaveBeenCalledWith(['/services'], { queryParams: { serviceName: ServiceNames.SuuntoApp, reconnect: '1' } });
    });

    it('renders Dashboard before the first live summary arrives and retries a failed query', () => {
        const firstQuery = new Subject<any[]>();
        mockEventService.getEventSummariesBy.mockReturnValueOnce(firstQuery);

        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-table')).not.toBeNull();
        expect(component.isLoading).toBe(true);
        expect(component.events).toEqual([]);

        firstQuery.error(new Error('Offline'));
        fixture.detectChanges();
        expect(component.activityLoadError).toBe(true);
        fixture.nativeElement.querySelector('[role="alert"] button').click();
        fixture.detectChanges();

        expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
        expect(component.activityLoadError).toBe(false);
        expect(component.isLoading).toBe(false);
        expect(component.events).toHaveLength(1);
        expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
    });

    it('should update events when service emits new data', async () => {
        const eventsSubject = new BehaviorSubject([{ id: 'event1' }]);
        mockEventService.getEventSummariesBy.mockReturnValue(eventsSubject.asObservable());

        fixture.detectChanges();
        await fixture.whenStable();

        // Initial state
        expect(component.events.length).toBe(1);
        expect((component.events[0] as any).id).toBe('event1');

        // Emit new data
        eventsSubject.next([{ id: 'event1' }, { id: 'event2' }]);
        fixture.detectChanges();
        await fixture.whenStable();

        // Should update
        expect(component.events.length).toBe(2);
        expect((component.events[1] as any).id).toBe('event2');
    });

    it('keeps the Dashboard filters and rows mounted while the profile refresh changes the activity query', () => {
        const profile$ = new BehaviorSubject(mockUser);
        const nextQuery = new Subject<any[]>();
        mockAuthService.user$ = profile$;
        mockEventService.getEventSummariesBy.mockReturnValueOnce(of([{ id: 'old-event' }]))
            .mockReturnValueOnce(nextQuery);
        fixture.detectChanges();
        expect(component.isLoading).toBe(false);
        const table = fixture.nativeElement.querySelector('app-event-table');
        const filters = fixture.nativeElement.querySelector('app-event-search');
        const previousRows = component.events;

        profile$.next({
            ...mockUser,
            settings: { ...mockUser.settings, unitSettings: { ...mockUser.settings.unitSettings, startOfTheWeek: 0 } },
        } as AppUserInterface);
        expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
        expect(component.isLoading).toBe(true);
        fixture.detectChanges();
        expect(component.events).toBe(previousRows);
        expect(fixture.nativeElement.querySelector('app-event-table')).toBe(table);
        expect(fixture.nativeElement.querySelector('app-event-search')).toBe(filters);

        nextQuery.next([{ id: 'new-event' }]);
        expect(component.isLoading).toBe(false);
        expect(component.events).toEqual([{ id: 'new-event' }]);
    });

    it('should measure events listener emit timing from emission handling, not listener setup', () => {
        const performanceNowSpy = vi.spyOn(performance, 'now')
            .mockReturnValueOnce(100)
            .mockReturnValueOnce(105);

        (component as any).trackEventsListenerEmission([{ id: 'event1', isMerge: true }] as any);

        expect(component.hasMergedEvents).toBe(true);
        expect(mockLogger.info).toHaveBeenCalledWith(
            '[perf] dashboard_events_listener_emit',
            expect.objectContaining({
                durationMs: 5,
                incomingEvents: 1,
            }),
        );

        performanceNowSpy.mockRestore();
    });

    it('should not re-query events when only table settings change', async () => {
        const initialUser = {
            ...mockUser,
            settings: {
                ...mockUser.settings,
                dashboardSettings: {
                    ...mockUser.settings.dashboardSettings,
                    tableSettings: {
                        ...(mockUser.settings.dashboardSettings.tableSettings || {}),
                        active: 'Start Date',
                        direction: 'desc',
                        eventsPerPage: 10
                    }
                }
            }
        } as AppUserInterface;

        const userSubject = new BehaviorSubject(initialUser);
        mockAuthService.user$ = userSubject.asObservable();

        fixture.detectChanges();
        await fixture.whenStable();

        expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(1);

        userSubject.next({
            ...initialUser,
            settings: {
                ...initialUser.settings,
                dashboardSettings: {
                    ...initialUser.settings.dashboardSettings,
                    tableSettings: {
                        ...initialUser.settings.dashboardSettings.tableSettings,
                        active: 'Name',
                        direction: 'asc'
                    }
                }
            }
        } as AppUserInterface);

        await fixture.whenStable();

        expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(1);
    });

    it('should not have throttle delay on data loading', async () => {
        // This test ensures that data is available immediately (in same tick or microtask) 
        // without needing to advance time by a large amount (e.g. 2000ms).
        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.events).toBeDefined();
        expect(component.events.length).toBeGreaterThan(0);
    });

    it('should handle circular references in events safely during comparison', async () => {
        const event1: any = {
            getID: () => 'event1',
            name: 'Event 1',
            startDate: new Date(1000),
            toJSON: () => ({ id: 'event1' })
        };

        // Create a circular reference
        event1.self = event1;

        const eventsSubject = new BehaviorSubject([event1]);
        mockEventService.getEventSummariesBy.mockReturnValue(eventsSubject.asObservable());

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.events.length).toBe(1);

        // This should not throw 'Converting circular structure to JSON'
        expect(() => {
            eventsSubject.next([event1]);
            fixture.detectChanges();
        }).not.toThrow();
    });

    it('should update when an event is renamed or its date changes', async () => {
        class MockEvent {
            constructor(public id: string, public name: string, public startDate: Date) { }
            getID() { return this.id; }
            getActivityTypesAsArray() { return []; }
            toJSON() { return {}; }
        }

        const date1 = new Date(2024, 1, 1);
        const event1 = new MockEvent('e1', 'Original Name', date1) as any;

        const eventsSubject = new BehaviorSubject([event1]);
        mockEventService.getEventSummariesBy.mockReturnValue(eventsSubject.asObservable());

        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.events[0].name).toBe('Original Name');

        // 1. Update with same data (should not trigger change if we were strictly checking, 
        // but here we check if it updates the property if we were to just re-assign)
        const event1Same = new MockEvent('e1', 'Original Name', date1) as any;
        eventsSubject.next([event1Same]);
        fixture.detectChanges();
        // Since they are "equal" by our logic, component.events shouldn't change reference 
        // if we were being super strict, but actually distinctUntilChanged prevents the 
        // subscribe block from running.

        // 2. Update name
        const event1Renamed = new MockEvent('e1', 'New Name', date1) as any;
        eventsSubject.next([event1Renamed]);
        fixture.detectChanges();
        expect(component.events[0].name).toBe('New Name');

        // 3. Update date
        const date2 = new Date(2024, 1, 2);
        const event1NewDate = new MockEvent('e1', 'New Name', date2) as any;
        eventsSubject.next([event1NewDate]);
        fixture.detectChanges();
        expect(component.events[0].startDate.getTime()).toBe(date2.getTime());
    });

    it('treats tag-only event changes as distinct dashboard updates', () => {
        const previous = {
            getID: () => 'event-1', name: 'Run', startDate: new Date(1000), tags: ['Race'],
        } as any;

        const current = {
            getID: () => 'event-1', name: 'Run', startDate: new Date(1000), tags: ['Recovery'],
        } as any;

        expect((component as any).buildEventsIdentityKey([previous])).not.toBe((component as any).buildEventsIdentityKey([current]));
    });

    it('applies metric-only source updates and in-place summary revisions while reusing unchanged emissions', async () => {
        const json = { id: 'event-1', name: 'Run', startDate: 1000, endDate: 2000,
            stats: { Distance: 1000, 'Activity Types': ['Running'] } } as any;

        const original = new AppEventSummary(json);
        const resolved = [original];
        const live = new BehaviorSubject(resolved);
        mockEventService.getEventSummariesBy.mockReturnValue(live);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(component.events).toBe(resolved);

        const changed = new AppEventSummary({ ...json, stats: { ...json.stats, Distance: 2000 } });
        const readRevision = vi.spyOn(changed, 'getReadRevision');
        live.next([changed]);
        expect(readRevision).toHaveBeenCalledTimes(1);
        expect(component.events[0]).toBe(changed);
        expect(component.events[0].getDistance()?.getValue()).toBe(2000);
        const beforeEdit = component.events;

        changed.getDistance()!.setValue(3000);
        live.next([changed]);
        expect(component.events).not.toBe(beforeEdit);
        expect(component.events[0].getDistance()?.getValue()).toBe(3000);
        const afterEdit = component.events;
        live.next([changed]);
        expect(component.events).toBe(afterEdit);
        expect(readRevision).toHaveBeenCalledTimes(3);

        changed.name = 'Updated in place';
        live.next([changed]);
        expect(component.events).not.toBe(afterEdit);
        const afterRename = component.events;
        changed.tags = ['Race'];
        live.next([changed]);
        expect(component.events).not.toBe(afterRename);
        const afterTags = component.events;
        live.next([changed]);
        expect(component.events).toBe(afterTags);
    });

    it('should restore previous state when persisting dashboard search fails', async () => {
        const previousStartDate = new Date('2025-01-01T00:00:00.000Z');
        const previousEndDate = new Date('2025-01-31T23:59:59.000Z');
        const previousActivityTypes = ['running'] as any;

        const userForSearch = {
            ...mockUser,
            settings: {
                ...mockUser.settings,
                dashboardSettings: {
                    ...mockUser.settings.dashboardSettings,
                    includeMergedEvents: true,
                    dateRange: DateRanges.thisMonth,
                    startDate: previousStartDate.getTime(),
                    endDate: previousEndDate.getTime(),
                    activityTypes: previousActivityTypes
                }
            }
        } as any;

        component.user = userForSearch;
        component.searchTerm = 'previous term';
        component.searchStartDate = previousStartDate;
        component.searchEndDate = previousEndDate;

        mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('write failed'));

        await component.search({
            searchTerm: 'new term',
            startDate: new Date('2025-02-01T00:00:00.000Z'),
            endDate: new Date('2025-02-10T23:59:59.000Z'),
            dateRange: DateRanges.lastThirtyDays,
            activityTypes: ['cycling'] as any,
            includeMergedEvents: false
        });

        expect(component.isLoading).toBe(false);
        expect(component.searchTerm).toBe('previous term');
        expect(component.searchStartDate).toEqual(previousStartDate);
        expect(component.searchEndDate).toEqual(previousEndDate);
        expect(component.user.settings.dashboardSettings.includeMergedEvents).toBe(true);
        expect(component.user.settings.dashboardSettings.dateRange).toBe(DateRanges.thisMonth);
        expect(component.user.settings.dashboardSettings.startDate).toBe(previousStartDate.getTime());
        expect(component.user.settings.dashboardSettings.endDate).toBe(previousEndDate.getTime());
        expect(component.user.settings.dashboardSettings.activityTypes).toEqual(previousActivityTypes);
        expect(mockSnackBar.open).toHaveBeenCalledWith('Could not update event table filters');
    });

    it('should persist event search changes only to event table filters', async () => {
        const userForSearch = {
            ...mockUser,
            settings: {
                ...mockUser.settings,
                dashboardSettings: {
                    ...mockUser.settings.dashboardSettings,
                    includeMergedEvents: true,
                    dateRange: DateRanges.all,
                    startDate: null,
                    endDate: null,
                    activityTypes: []
                }
            }
        } as any;

        const startDate = new Date('2025-02-01T00:00:00.000Z');
        const endDate = new Date('2025-02-10T23:59:59.000Z');
        component.user = userForSearch;

        await component.search({
            searchTerm: 'tempo',
            startDate,
            endDate,
            dateRange: DateRanges.lastThirtyDays,
            activityTypes: ['cycling'] as any,
            includeMergedEvents: false
        });

        expect(component.user.settings.dashboardSettings.eventTableFilters).toEqual({
            searchTerm: 'tempo',
            rangeNavigation: null,
            includeMergedEvents: false,
            dateRange: DateRanges.lastThirtyDays,
            startDate: startDate.getTime(),
            endDate: endDate.getTime(),
            activityTypes: ['cycling']
        });
        expect(component.user.settings.dashboardSettings.includeMergedEvents).toBe(true);
        expect(component.user.settings.dashboardSettings.dateRange).toBe(DateRanges.all);
        expect(component.user.settings.dashboardSettings.startDate).toBeNull();
        expect(component.user.settings.dashboardSettings.endDate).toBeNull();
        expect(component.user.settings.dashboardSettings.activityTypes).toEqual([]);
        expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(component.user, {
            settings: {
                dashboardSettings: {
                    eventTableFilters: component.user.settings.dashboardSettings.eventTableFilters,
                },
            },
        });
        expect(mockUserService.updateUserProperties.mock.calls[0][1].settings.appSettings).toBeUndefined();
    });

    it('should re-run manual search when submitting identical filters twice', async () => {
        const eventsSubject = new BehaviorSubject([{ id: 'event1' }] as any);
        mockEventService.getEventSummariesBy.mockReturnValue(eventsSubject.asObservable());

        fixture.detectChanges();
        await fixture.whenStable();

        component.user = {
            ...mockUser,
            settings: {
                ...mockUser.settings,
                dashboardSettings: {
                    ...mockUser.settings.dashboardSettings,
                    includeMergedEvents: true,
                    dateRange: DateRanges.thisMonth,
                    startDate: null,
                    endDate: null,
                    activityTypes: []
                }
            }
        } as AppUserInterface;

        const search = {
            searchTerm: '',
            startDate: null,
            endDate: null,
            dateRange: DateRanges.thisMonth,
            activityTypes: [] as any,
            includeMergedEvents: true
        };

        const baselineCalls = mockEventService.getEventSummariesBy.mock.calls.length;

        await component.search(search);
        await fixture.whenStable();

        expect(component.isLoading).toBe(false);
        expect(mockEventService.getEventSummariesBy.mock.calls.length).toBeGreaterThan(baselineCalls);

        const callsAfterFirstSearch = mockEventService.getEventSummariesBy.mock.calls.length;

        await component.search(search);
        await fixture.whenStable();

        expect(component.isLoading).toBe(false);
        expect(mockEventService.getEventSummariesBy.mock.calls.length).toBeGreaterThan(callsAfterFirstSearch);
    });

    it.each(['success', 'failure'])('keeps table filters disabled until a preference save settles with %s', async outcome => {
        fixture.detectChanges(); await fixture.whenStable();
        let resolveSave!: () => void;
        let rejectSave!: (error: Error) => void;
        mockUserService.updateUserProperties.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
            resolveSave = resolve; rejectSave = reject;
        }));
        const pending = component.search({ dateRange: DateRanges.lastSevenDays, activityTypes: [] });
        fixture.detectChanges();
        // The activity listener can finish before the preference write.
        expect(component.isLoading).toBe(false);
        expect(fixture.nativeElement.querySelector('app-event-search').isLoading).toBe(true);
        const acceptedFilters = component.eventTableFilters;
        const queryCount = mockEventService.getEventSummariesBy.mock.calls.length;
        const writeCount = mockUserService.updateUserProperties.mock.calls.length;
        await component.search({ dateRange: DateRanges.thisYear, activityTypes: [] });
        expect(component.eventTableFilters).toEqual(acceptedFilters);
        expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(queryCount);
        expect(mockUserService.updateUserProperties).toHaveBeenCalledTimes(writeCount);

        if (outcome === 'success') resolveSave(); else rejectSave(new Error('save failed'));
        await pending; fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-search').isLoading).toBe(false);
    });

    it('restores the previous live query and navigation metadata after a date-preference save fails', async () => {
        mockUser.settings.dashboardSettings.eventTableFilters = { searchTerm: null, dateRange: DateRanges.custom,
            rangeNavigation: { preset: 'month', anchor: '2026-10-11' }, startDate: +new Date(2026, 8, 12),
            endDate: +new Date(2026, 9, 11, 23, 59, 59, 999), activityTypes: [], includeMergedEvents: true };
        fixture.detectChanges(); await fixture.whenStable();
        mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('save failed'));
        await component.search({ dateRange: DateRanges.custom, rangeNavigation: { preset: 'month', anchor: '2026-09-11' },
            startDate: new Date(2026, 7, 13), endDate: new Date(2026, 8, 11, 23, 59, 59, 999), activityTypes: [] });
        expect(component.eventTableFilters.rangeNavigation).toEqual({ preset: 'month', anchor: '2026-10-11' });
        expect(mockEventService.getEventSummariesBy.mock.lastCall[1]).toEqual([
            { fieldPath: 'startDate', opStr: '>=', value: +new Date(2026, 8, 12) },
            { fieldPath: 'startDate', opStr: '<=', value: +new Date(2026, 9, 11, 23, 59, 59, 999) },
        ]);
    });

    it('keeps an old account save failure from unlocking or rolling back a new account save', async () => {
        fixture.detectChanges(); await fixture.whenStable();
        let rejectOld!: (error: Error) => void;
        let resolveNew!: () => void;
        mockUserService.updateUserProperties.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectOld = reject; }));
        const oldSave = component.search({ dateRange: DateRanges.lastSevenDays, activityTypes: [] });

        const nextUser = Object.assign(new User('next-user'), { settings: { ...mockUser.settings,
            dashboardSettings: { ...mockUser.settings.dashboardSettings, eventTableFilters: undefined } } });

        component.user = nextUser as AppUserInterface;
        expect(component.isSavingEventTableFilters).toBe(false);
        mockUserService.updateUserProperties.mockReturnValueOnce(new Promise<void>(resolve => { resolveNew = resolve; }));
        const newSave = component.search({ dateRange: DateRanges.thisYear, activityTypes: [] });
        rejectOld(new Error('old save failed')); await oldSave;
        expect(component.isSavingEventTableFilters).toBe(true);
        expect(component.eventTableFilters.dateRange).toBe(DateRanges.thisYear);
        expect(mockSnackBar.open).not.toHaveBeenCalledWith('Could not update event table filters');
        resolveNew(); await newSave;
        expect(component.isSavingEventTableFilters).toBe(false);
    });

    it('refreshes live date windows at rollover without saving preferences or refreshing a fixed historical range', async () => {
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 10, 12));

        try {
            mockUser.settings.dashboardSettings.eventTableFilters = { searchTerm: null, dateRange: DateRanges.lastThirtyDays,
                startDate: null, endDate: null, activityTypes: [], includeMergedEvents: true };
            fixture.detectChanges(); await fixture.whenStable();
            const before = mockEventService.getEventSummariesBy.mock.calls.length;
            mockUserService.updateUserProperties.mockClear(); mockHaptics.selection.mockClear();
            vi.setSystemTime(new Date(2026, 10, 11, 12)); component.refreshEventTableDates();
            expect(mockEventService.getEventSummariesBy.mock.calls.length).toBe(before + 1);
            expect(component.searchEndDate).toEqual(new Date(2026, 10, 11, 23, 59, 59, 999));
            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
            expect(mockHaptics.selection).not.toHaveBeenCalled();
            mockUser.settings.dashboardSettings.eventTableFilters.rangeNavigation = { preset: 'month', anchor: '2026-10-11' };
            mockUser.settings.dashboardSettings.eventTableFilters.dateRange = DateRanges.custom;
            (component as any).applyEventTableFilterDates(component.eventTableFilters, mockUser);
            vi.setSystemTime(new Date(2026, 10, 12, 12)); component.refreshEventTableDates();
            expect(mockEventService.getEventSummariesBy.mock.calls.length).toBe(before + 1);
        } finally { vi.useRealTimers(); }
    });

    it('should default bounded event table ranges to Monday when unit start of week is missing', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-30T12:00:00.000Z'));

        (component as any).applyEventTableFilterDates({
            searchTerm: null,
            dateRange: DateRanges.thisWeek,
            startDate: null,
            endDate: null,
            activityTypes: [],
            includeMergedEvents: true,
        }, {
            settings: {
                unitSettings: {},
                dashboardSettings: {},
            },
        });

        expect(component.searchStartDate).toEqual(new Date('2026-04-27T00:00:00.000'));
        expect(component.searchEndDate).toEqual(new Date('2026-05-03T23:59:59.999'));
    });

    it('returns a stable event table filter object for equivalent dashboard settings', () => {
        mockUser.settings.dashboardSettings.eventTableFilters = {
            searchTerm: null,
            dateRange: DateRanges.thisWeek,
            startDate: null,
            endDate: null,
            activityTypes: [],
            includeMergedEvents: true,
        };
        component.user = mockUser;

        const firstFilters = component.eventTableFilters;
        const secondFilters = component.eventTableFilters;

        expect(secondFilters).toBe(firstFilters);
    });

    it('refreshes the stable event table filter object when dashboard settings change', () => {
        mockUser.settings.dashboardSettings.eventTableFilters = {
            searchTerm: null,
            dateRange: DateRanges.thisWeek,
            startDate: null,
            endDate: null,
            activityTypes: [],
            includeMergedEvents: true,
        };
        component.user = mockUser;

        const firstFilters = component.eventTableFilters;
        mockUser.settings.dashboardSettings.eventTableFilters = {
            ...mockUser.settings.dashboardSettings.eventTableFilters,
            activityTypes: [ActivityTypes.Running],
        };
        const secondFilters = component.eventTableFilters;

        expect(secondFilters).not.toBe(firstFilters);
        expect(secondFilters.activityTypes).toEqual([ActivityTypes.Running]);
    });
});
