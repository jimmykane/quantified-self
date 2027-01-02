import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AppThemes } from '@sports-alliance/sports-lib';

import { AdminDashboardComponent } from './admin-dashboard.component';
import {
    AdminDashboardHistoryResponse,
    AdminService,
    FinancialStats,
    MaintenanceStatus,
    QueueStats,
    SubscriptionHistoryTrendResponse,
    UserCountStats,
    UserGrowthTrendResponse,
} from '../../../services/admin.service';
import { LoggerService } from '../../../services/logger.service';
import { AppWhatsNewService, ChangelogPost, type ChangelogLoadStatus } from '../../../services/app.whats-new.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { AdminUserAnalyticsStore } from '../../../services/admin-user-analytics.store';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { HapticTapDirective } from '../../../directives/haptic-tap.directive';
import { By } from '@angular/platform-browser';
import { requireTestElement } from '../../../test-support/dom-elements';

interface ChangelogServiceMock {
    changelogs: WritableSignal<ChangelogPost[]>;
    loadStatus: WritableSignal<ChangelogLoadStatus>;
    setAdminMode: ReturnType<typeof vi.fn>;
    requestAdminMode: ReturnType<typeof vi.fn>;
}

describe('AdminDashboardComponent', () => {
    let fixture: ComponentFixture<AdminDashboardComponent>;
    let component: AdminDashboardComponent;

    let adminServiceSpy: {
        getFinancialStats: ReturnType<typeof vi.fn>;
        getTotalUserCount: ReturnType<typeof vi.fn>;
        getUserGrowthTrend: ReturnType<typeof vi.fn>;
        getSubscriptionHistoryTrend: ReturnType<typeof vi.fn>;
        getAdminDashboardHistory: ReturnType<typeof vi.fn>;
        getQueueStats: ReturnType<typeof vi.fn>;
        getMaintenanceStatus: ReturnType<typeof vi.fn>;
    };

    let whatsNewServiceSpy: ChangelogServiceMock;
    let loggerSpy: { error: ReturnType<typeof vi.fn>; log: ReturnType<typeof vi.fn> };
    let releaseChangelogAdminModeSpy: ReturnType<typeof vi.fn>;

    let userAnalyticsSpy: {
        stats: WritableSignal<UserCountStats | null>;
        userGrowthTrend: WritableSignal<UserGrowthTrendResponse | null>;
        subscriptionHistoryTrend: WritableSignal<SubscriptionHistoryTrendResponse | null>;
        history: WritableSignal<AdminDashboardHistoryResponse | null>;
        loadingKpis: WritableSignal<boolean>;
        loadingHistory: WritableSignal<boolean>;
        refreshingAll: WritableSignal<boolean>;
        loadingAll: WritableSignal<boolean>;
        statsError: WritableSignal<string | null>;
        trendWarning: WritableSignal<string | null>;
        historyError: WritableSignal<string | null>;
        refreshAll: ReturnType<typeof vi.fn>;
    };

    const mockFinancialStats: FinancialStats = {
        revenue: { total: 1000, currency: 'USD', invoiceCount: 10 },
        cost: {
            billingAccountId: null,
            projectId: 'quantified-self-io',
            reportUrl: 'https://example.com/report',
            currency: 'USD',
            total: 2500,
            budget: null
        }
    };

    const mockUserStats: UserCountStats = {
        total: 120,
        pro: 30,
        basic: 25,
        free: 65,
        monthlyPaid: 40,
        yearlyPaid: 14,
        subscriptionCadence: {
            pro: { monthly: 18, yearly: 11, unknown: 1 },
            basic: { monthly: 22, yearly: 3, unknown: 0 },
        },
        everPaid: 70,
        canceled: 15,
        cancelScheduled: 3,
        onboardingCompleted: 90,
        marketingConsent: 35,
        providers: { 'google.com': 80 },
        events: { total: 1_250, computedAt: '2026-06-01T10:00:00.000Z' },
        routes: { total: 42 },
        connections: {
            serviceUsers: 65,
            mcpUsers: 15,
            both: 12,
            providers: { Garmin: 35, Suunto: 15, COROS: 10, Wahoo: 5 },
        },
        authActivity: {
            last24Hours: 14,
            last7Days: 42,
            last30Days: 60,
            computedAt: '2026-06-01T10:05:00.000Z',
            byPlan: null,
        },
    };

    const mockGrowthTrend: UserGrowthTrendResponse = {
        months: 12,
        buckets: [],
        totals: { registeredUsers: 18, onboardedUsers: 12 },
    };

    const mockSubscriptionTrend: SubscriptionHistoryTrendResponse = {
        months: 12,
        buckets: [],
        totals: {
            newSubscriptions: 10,
            plannedCancellations: 4,
            net: 6,
            basicNewSubscriptions: 4,
            basicPlannedCancellations: 1,
            basicNet: 3,
            proNewSubscriptions: 6,
            proPlannedCancellations: 3,
            proNet: 3,
        },
    };

    const mockUserHistory: AdminDashboardHistoryResponse = {
        days: 365,
        startDate: '2025-08-28',
        endDate: '2026-08-27',
        snapshots: [],
    };

    const mockQueueStats: QueueStats = {
        pending: 2,
        succeeded: 10,
        stuck: 0,
        providers: [{ name: 'Garmin', pending: 2, succeeded: 5, stuck: 0, dead: 0 }],
        dlq: { total: 1, byContext: [], byProvider: [] },
        cloudTasks: {
            pending: 16,
            queues: {
                workout: { queueId: 'workout', pending: 3 },
                activitySync: { queueId: 'activity', pending: 0 },
                routeDeliverySync: { queueId: 'delivery', pending: 1 },
                routeSync: { queueId: 'route', pending: 0 },
                sleepSync: { queueId: 'sleep', pending: 2 },
                sportsLibReparse: { queueId: 'reparse', pending: 4 },
                sportsLibReparseHeavy: { queueId: 'heavy', pending: 1 },
                sportsLibRouteReparse: { queueId: 'route-reparse', pending: 0 },
                derivedMetricsIngress: { queueId: 'derived-ingress', pending: 2 },
                derivedMetrics: { queueId: 'derived', pending: 3 },
            },
        },
        advanced: {
            throughput: 6,
            maxLagMs: 65_000,
            retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 },
            topErrors: [],
        },
        activitySync: {
            pending: 0,
            succeeded: 20,
            stuck: 0,
            dead: 0,
            dlqByContext: [],
            advanced: { throughput: 7, maxLagMs: 0, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
        },
        routeDeliverySync: {
            pending: 1,
            succeeded: 12,
            skipped: 5,
            stuck: 0,
            dead: 0,
            dlqByContext: [],
            advanced: { throughput: 3, maxLagMs: 1_000, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
        },
        routeSync: {
            pending: 0,
            succeeded: 8,
            skipped: 2,
            stuck: 0,
            dead: 0,
            dlqByContext: [],
            advanced: { throughput: 2, maxLagMs: 0, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
        },
        sleepSync: {
            pending: 2,
            succeeded: 30,
            providerDisabled: 1,
            disabledProviders: ['Garmin'],
            providers: [],
            stuck: 0,
            dead: 0,
            dlqByContext: [],
            advanced: { throughput: 5, maxLagMs: 5_000, retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 }, topErrors: [] },
        },
        reparse: {
            automaticScanEnabled: false,
            queuePending: 5,
            targetSportsLibVersion: '9.1.5',
            jobs: { total: 20, pending: 5, processing: 2, completed: 12, failed: 1 },
            checkpoint: {
                cursorEventPath: null,
                lastScanAt: null,
                lastPassStartedAt: null,
                lastPassCompletedAt: null,
                lastScanCount: 0,
                lastEnqueuedCount: 0,
                overrideUsersInProgress: 0,
            },
            recentFailures: [],
        },
        routeReparse: {
            automaticScanEnabled: false,
            queuePending: 0,
            targetSportsLibVersion: '9.1.5',
            jobs: { total: 10, pending: 0, processing: 0, completed: 8, skipped: 2, failed: 0 },
            checkpoint: {
                cursorProcessingDocPath: null,
                cursorProcessingVersionCode: null,
                lastScanAt: null,
                lastPassStartedAt: null,
                lastPassCompletedAt: null,
                lastScanCount: 0,
                lastEnqueuedCount: 0,
                overrideUsersInProgress: 0,
            },
            recentFailures: [],
        },
        derivedMetrics: {
            coordinators: { idle: 4, queued: 1, processing: 1, staleQueued: 0, staleProcessing: 1, failed: 0, total: 7 },
            recentFailures: [],
        },
    };

    const mockMaintenanceStatus: MaintenanceStatus = {
        prod: { enabled: false, message: '' },
        beta: { enabled: true, message: 'Deploying' },
        dev: { enabled: false, message: '' },
    };

    beforeEach(async () => {
        adminServiceSpy = {
            getFinancialStats: vi.fn().mockReturnValue(of(mockFinancialStats)),
            getTotalUserCount: vi.fn().mockReturnValue(of(mockUserStats)),
            getUserGrowthTrend: vi.fn().mockReturnValue(of(mockGrowthTrend)),
            getSubscriptionHistoryTrend: vi.fn().mockReturnValue(of(mockSubscriptionTrend)),
            getAdminDashboardHistory: vi.fn().mockReturnValue(of(mockUserHistory)),
            getQueueStats: vi.fn().mockReturnValue(of(mockQueueStats)),
            getMaintenanceStatus: vi.fn().mockReturnValue(of(mockMaintenanceStatus)),
        };
        releaseChangelogAdminModeSpy = vi.fn();
        whatsNewServiceSpy = {
            loadStatus: signal<ChangelogLoadStatus>('live'),
            changelogs: signal([
                { id: 'old', title: 'Old', description: '', date: new Date('2026-01-01T00:00:00Z'), published: true, type: 'minor' },
                { id: 'new', title: 'New Draft', description: '', date: new Date('2026-02-01T00:00:00Z'), published: false, type: 'patch' },
            ]),
            setAdminMode: vi.fn(),
            requestAdminMode: vi.fn(() => releaseChangelogAdminModeSpy),
        };
        loggerSpy = { error: vi.fn(), log: vi.fn() };
        userAnalyticsSpy = {
            stats: signal(mockUserStats),
            userGrowthTrend: signal(mockGrowthTrend),
            subscriptionHistoryTrend: signal(mockSubscriptionTrend),
            history: signal(mockUserHistory),
            loadingKpis: signal(false),
            loadingHistory: signal(false),
            refreshingAll: signal(false),
            loadingAll: signal(false),
            statsError: signal(null),
            trendWarning: signal(null),
            historyError: signal(null),
            refreshAll: vi.fn(() => Promise.resolve()),
        };

        await TestBed.configureTestingModule({
            imports: [AdminDashboardComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: AdminService, useValue: adminServiceSpy },
                { provide: AppWhatsNewService, useValue: whatsNewServiceSpy },
                { provide: LoggerService, useValue: loggerSpy },
                { provide: AdminUserAnalyticsStore, useValue: userAnalyticsSpy },
                { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } },
                { provide: AppThemeService, useValue: { getAppTheme: () => of(AppThemes.Normal) } },
                {
                    provide: EChartsLoaderService,
                    useValue: {
                        init: vi.fn(),
                        setOption: vi.fn(),
                        resize: vi.fn(),
                        dispose: vi.fn(),
                        subscribeToViewportResize: vi.fn(() => () => { }),
                        attachMobileSeriesTapFeedback: vi.fn(() => () => { }),
                    },
                },
            ]
        }).compileComponents();
    });

    function createComponent(): void {
        fixture = TestBed.createComponent(AdminDashboardComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    it('reports unavailable changelog data in place of draft counts', () => {
        createComponent();
        whatsNewServiceSpy.loadStatus.set('unavailable');
        fixture.detectChanges();

        expect(component.changelogOverview()).toEqual({ value: 'Unavailable', subtitle: 'Release notes could not load' });
        expect(fixture.nativeElement.textContent).toContain('Changelog entries are temporarily unavailable.');
        expect(fixture.nativeElement.textContent).not.toContain('Total Entries');
    });

    it('should request scoped changelog admin mode', () => {
        createComponent();

        expect(component).toBeTruthy();
        expect(whatsNewServiceSpy.setAdminMode).not.toHaveBeenCalled();
        expect(whatsNewServiceSpy.requestAdminMode).toHaveBeenCalledOnce();
    });
    it('links directly to the dedicated inactive accounts route', () => {
        createComponent();
        const link = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('a[href="/admin/inactive-accounts"]');
        expect(link?.textContent).toContain('Inactive accounts');
    });

    it('should load all dashboard sections independently on init', () => {
        createComponent();

        expect(adminServiceSpy.getFinancialStats).toHaveBeenCalled();
        expect(userAnalyticsSpy.refreshAll).toHaveBeenCalled();
        expect(adminServiceSpy.getQueueStats).toHaveBeenCalledWith(true);
        expect(adminServiceSpy.getMaintenanceStatus).toHaveBeenCalled();
        expect(component.financialStats()).toEqual(mockFinancialStats);
        expect(component.userAnalytics.stats()).toEqual(mockUserStats);
        expect(component.userAnalytics.history()).toEqual(mockUserHistory);
        expect(component.queueRows()).toHaveLength(8);
        expect(component.maintenanceCards()).toHaveLength(3);
    });

    it('groups the four existing readings in one named overview and retains the management links', () => {
        createComponent();
        const root = requireTestElement(fixture.nativeElement, HTMLElement);
        const summary = root.querySelector('app-section[aria-labelledby="admin-overview-title"]');
        expect(summary?.querySelectorAll('.overview-value')).toHaveLength(4);
        expect(summary?.querySelector('[data-section-divider="primary"] h2')?.textContent).toBe('Overview');
        expect(root.querySelectorAll('nav.admin-links a')).toHaveLength(3);
    });

    it('should render user KPIs, queue rows, maintenance cards, and changelog summary', () => {
        createComponent();

        const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
        expect(text).toContain('Active 24h');
        expect(text).toContain('Active 7d');
        expect(text).toContain('Active 30d');
        expect(text).toContain('70% of 30-day active');
        expect(text).toContain('enabled, non-admin accounts');
        expect(text).toContain('sign-in or ID token refresh');
        expect(text).toContain('Monthly 18 · Yearly 11 · Unknown 1');
        expect(text).not.toContain('Monthly 22 · Yearly 3');
        expect(text).toContain('split into Free and paid Pro');
        expect(text).toContain('Paid totals also show monthly and yearly subscription cadence');
        expect(text).toContain('aggregate snapshots without user identifiers');
        expect(text).toContain('Collecting daily history');
        expect(text).toContain('Total Users');
        expect(text).toContain('Marketing Opt-ins');
        expect(text).toContain('Scheduled Cancels');
        expect(text).toContain('Any Connection');
        expect(text).not.toContain('Ever Paid');
        expect(text).not.toContain('Service Connected');
        expect(text).not.toContain('MCP Connected');
        expect(text).toContain('Workout');
        expect(text).toContain('Event Reparse');
        expect(text).toContain('Automatic scan: disabled');
        expect(text).toContain('Derived Metrics');
        expect(text).toContain('Beta');
        expect(text).toContain('Deploying');
        expect(text).toContain('Old');
        expect(text).toContain('Database backlog');
        expect(text).toContain('Tasks queued');
        expect(text).toContain('processing health');
    });

    it('renders accurate connection-history labels on desktop and mobile without fake counts', () => {
        adminServiceSpy.getQueueStats.mockReturnValue(of({
            ...mockQueueStats,
            connectionHistory: { pending: 3, finished: 17, failed: 1, maxLagMs: 8 * 86400000 },
        }));
        createComponent();

        const elements = [...requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('tr.mat-mdc-row, .queue-card')]
            .filter(element => element.textContent?.includes('Connection history'));

        expect(elements).toHaveLength(2);

        for (const element of elements) {
            const text = element.textContent ?? '';
            expect(text).toContain('Oldest import age');
            expect(text).toContain('Finished runs');
            expect(text).toContain('17');
            expect(text).toContain('Retained failed runs');
            expect(text).toContain('—');
            expect(text).not.toContain('30 days');
            expect(text).not.toContain('Longest wait');
        }

        expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('links Training delivery to its admin queue with one selection feedback', () => {
        adminServiceSpy.getQueueStats.mockReturnValue(of({
            ...mockQueueStats,
            trainingDelivery: {
                jobsAvailable: true,
                jobs: { total: 5, due: 2, reconcile: 1, delivery: 3, verification: 1, oldestDueLagMs: 1000 },
                statusCountsAvailable: true,
                outcomes: { delivered: 4, retrying: 0, failed: 0, needsAttention: 0 },
                providers: [],
            },
        }));
        createComponent();
        expect(component.queueRows().find(row => row.id === 'training-delivery')).toEqual(expect.objectContaining({
            route: '/admin/queues/training-delivery', pendingDb: 2, completed: 4,
        }));
        const button = fixture.debugElement.query(By.css('button[aria-label="Open Training Delivery queue"]'));
        expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
        button.injector.get(HapticTapDirective).onHostClick();
        expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
    });

    it('renders unavailable Training counts as dashes on desktop and mobile', () => {
        adminServiceSpy.getQueueStats.mockReturnValue(of({
            ...mockQueueStats,
            cloudTasks: { pending: 0, queues: { trainingDelivery: {
                queueId: 'processTrainingDeliveryTask', pending: 0, state: 'UNKNOWN', enabled: null,
            } } },
            trainingDelivery: {
                jobsAvailable: false,
                jobs: { total: 0, due: 0, reconcile: 0, delivery: 0, verification: 0, oldestDueLagMs: 0 },
                statusCountsAvailable: false,
                outcomes: { delivered: 0, retrying: 0, failed: 0, needsAttention: 0 },
                providers: [],
            },
        }));
        createComponent();
        const row = component.queueRows().find(item => item.id === 'training-delivery');
        expect(row?.severity).toBe('warning');

        const tableRow = [...requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('tr.mat-mdc-row')]
            .find(element => element.textContent?.includes('Training Delivery'));

        const card = [...requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('.queue-card')]
            .find(element => element.textContent?.includes('Training Delivery'));

        expect(tableRow?.textContent).toContain('—');
        expect(card?.textContent).toContain('—');
        expect(tableRow?.textContent).toContain('Outcome counts unavailable');
    });

    it('should provide actionable at-a-glance status summaries', () => {
        createComponent();

        expect(component.queueOverview()).toEqual({
            value: '3 need attention',
            subtitle: '3 errors',
        });
        expect(component.maintenanceOverview()).toEqual({
            value: 'Action needed',
            subtitle: '1 unavailable',
        });
        expect(component.changelogOverview()).toEqual({
            value: '1 draft',
            subtitle: '1 published release note',
        });
        expect(component.financialOverview()).toEqual({
            value: '10',
            subtitle: 'Paid invoices this month',
        });
    });

    it('should render section-level error states without blocking other sections', () => {
        adminServiceSpy.getQueueStats.mockReturnValue(throwError(() => new Error('queue failed')));
        createComponent();

        const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
        expect(text).toContain('Queue stats are unavailable.');
        expect(text).toContain('Unavailable');
        expect(text).toContain('Queue stats could not load');
        expect(text).toContain('Total Users');
        expect(text).toContain('Maintenance');
        expect(loggerSpy.error).toHaveBeenCalledWith('Failed to load admin queue stats:', expect.any(Error));
    });

    it('should keep core user KPIs visible when trend data is unavailable', () => {
        userAnalyticsSpy.userGrowthTrend.set(null);
        userAnalyticsSpy.subscriptionHistoryTrend.set(null);
        userAnalyticsSpy.trendWarning.set('User growth trend is unavailable.');
        createComponent();

        const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
        expect(text).toContain('Total Users');
        expect(text).toContain('12-Month Growth');
        expect(text).toContain('User growth trend is unavailable.');
        expect(text).not.toContain('User KPIs are unavailable.');
    });

    it('should isolate daily history failures from live user KPIs', () => {
        userAnalyticsSpy.history.set(null);
        userAnalyticsSpy.historyError.set('User history is unavailable.');
        createComponent();

        const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
        expect(text).toContain('Total Users');
        expect(text).toContain('User history is unavailable.');
        expect(text).not.toContain('User KPIs are unavailable.');
    });

    it('should show top-level unavailable state when financial stats fail', () => {
        adminServiceSpy.getFinancialStats.mockReturnValue(throwError(() => new Error('financial failed')));
        createComponent();

        const text = requireTestElement(fixture.nativeElement, HTMLElement).textContent || '';
        expect(text).toContain('Paid Invoices');
        expect(text).toContain('Unavailable');
        expect(text).toContain('Financial stats are unavailable.');
        expect(text).not.toContain('GCP Billing');
    });

    it('should release scoped changelog admin mode on destroy', () => {
        createComponent();

        fixture.destroy();

        expect(whatsNewServiceSpy.setAdminMode).not.toHaveBeenCalled();
        expect(releaseChangelogAdminModeSpy).toHaveBeenCalledOnce();
    });

    it('should call fetchFinancialStats and update signal state', () => {
        createComponent();
        adminServiceSpy.getFinancialStats.mockClear();

        component.fetchFinancialStats();

        expect(adminServiceSpy.getFinancialStats).toHaveBeenCalled();
        expect(component.financialStats()).toEqual(mockFinancialStats);
        expect(component.isLoadingFinancials()).toBe(false);
    });
});
