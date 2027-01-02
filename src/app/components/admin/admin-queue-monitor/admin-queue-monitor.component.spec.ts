import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminQueueMonitorComponent } from './admin-queue-monitor.component';
import { AdminService } from '../../../services/admin.service';
import { LoggerService } from '../../../services/logger.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppThemes } from '@sports-alliance/sports-lib';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { CompactSelectComponent } from '../../shared/compact-select/compact-select.component';
import { By } from '@angular/platform-browser';

describe('AdminQueueMonitorComponent', () => {
    let fixture: ComponentFixture<AdminQueueMonitorComponent>;
    let component: AdminQueueMonitorComponent;
    let adminServiceSpy: { getQueueStats: ReturnType<typeof vi.fn> };
    const routeData = { queueView: 'workout' };

    const mockQueueStats = {
        pending: 2,
        succeeded: 8,
        stuck: 1,
        providers: [],
        cloudTasks: {
            pending: 11,
            queues: {
                workout: { queueId: 'processWorkoutTask', pending: 3 },
                activitySync: { queueId: 'processActivitySyncTask', pending: 0 },
                routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 5 },
                routeSync: { queueId: 'processRouteSyncTask', pending: 2 },
                sleepSync: { queueId: 'processSleepSyncTask', pending: 1 },
                sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 2 },
                sportsLibRouteReparse: { queueId: 'processSportsLibRouteReparseTask', pending: 4 },
                derivedMetricsIngress: { queueId: 'processDerivedMetricsIngressTask', pending: 2 },
                derivedMetrics: { queueId: 'processDerivedMetricsTask', pending: 6 }
            }
        },
        reparse: {
            queuePending: 2,
            targetSportsLibVersion: '9.1.5',
            jobs: { total: 10, pending: 2, processing: 1, completed: 6, failed: 1 },
            checkpoint: {
                cursorEventPath: null,
                lastScanAt: null,
                lastPassStartedAt: null,
                lastPassCompletedAt: null,
                lastScanCount: 0,
                lastEnqueuedCount: 0,
                overrideUsersInProgress: 0
            },
            recentFailures: []
        },
        routeReparse: {
            queuePending: 4,
            targetSportsLibVersion: '9.1.5',
            jobs: { total: 8, pending: 4, processing: 1, completed: 2, skipped: 0, failed: 1 },
            checkpoint: {
                cursorProcessingDocPath: null,
                cursorProcessingVersionCode: null,
                lastScanAt: null,
                lastPassStartedAt: null,
                lastPassCompletedAt: null,
                lastScanCount: 0,
                lastEnqueuedCount: 0,
                overrideUsersInProgress: 0
            },
            recentFailures: []
        },
        advanced: {
            throughput: 0,
            maxLagMs: 0,
            retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 },
            topErrors: []
        },
        derivedMetrics: {
            coordinators: { idle: 1, queued: 1, processing: 1, staleQueued: 0, staleProcessing: 0, failed: 0, total: 3 },
            recentFailures: []
        }
    };

    beforeEach(async () => {
        routeData.queueView = 'workout';
        adminServiceSpy = {
            getQueueStats: vi.fn().mockReturnValue(of(mockQueueStats))
        };

        const chartMock = {
            setOption: vi.fn(),
            resize: vi.fn(),
            dispose: vi.fn(),
            isDisposed: vi.fn().mockReturnValue(false)
        };

        await TestBed.configureTestingModule({
            imports: [AdminQueueMonitorComponent],
            providers: [
                { provide: AdminService, useValue: adminServiceSpy },
                { provide: LoggerService, useValue: { error: vi.fn(), log: vi.fn() } },
                { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } },
                { provide: ActivatedRoute, useValue: { snapshot: { data: routeData } } },
                { provide: AppThemeService, useValue: { getAppTheme: vi.fn().mockReturnValue(of(AppThemes.Light)) } },
                {
                    provide: EChartsLoaderService,
                    useValue: {
                        init: vi.fn().mockResolvedValue(chartMock),
                        setOption: vi.fn(),
                        resize: vi.fn(),
                        dispose: vi.fn(),
                        subscribeToViewportResize: vi.fn(() => () => { }),
                        attachMobileSeriesTapFeedback: vi.fn(() => () => { })
                    }
                }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(AdminQueueMonitorComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should configure workout queue view from route data', () => {
        expect(component.queueView).toBe('workout');
        expect(component.pageTitle).toContain('Workout Queue');
    });

    it('should load queue stats on init', () => {
        expect(adminServiceSpy.getQueueStats).toHaveBeenCalledWith(true);
        expect(component.queueStats).toEqual(mockQueueStats);
        expect(component.isLoadingStats).toBe(false);
        expect(component.queueStatsLoadFailed).toBe(false);
    });

    it('marks a refresh failure without replacing last-known queue stats with zeroes', () => {
        adminServiceSpy.getQueueStats.mockReturnValue(throwError(() => new Error('stats unavailable')));

        component.fetchQueueStats();

        expect(component.queueStats).toEqual(mockQueueStats);
        expect(component.queueStatsLoadFailed).toBe(true);
        expect(component.isLoadingStats).toBe(false);
    });

    it('ignores an older refresh failure after a newer refresh succeeds', () => {
        const olderRequest = new Subject<typeof mockQueueStats>();
        const newerRequest = new Subject<typeof mockQueueStats>();
        adminServiceSpy.getQueueStats
            .mockReturnValueOnce(olderRequest.asObservable())
            .mockReturnValueOnce(newerRequest.asObservable());

        component.fetchQueueStats();
        component.fetchQueueStats();
        newerRequest.next(mockQueueStats);
        newerRequest.complete();
        olderRequest.error(new Error('older request failed'));

        expect(component.queueStats).toEqual(mockQueueStats);
        expect(component.queueStatsLoadFailed).toBe(false);
        expect(component.isLoadingStats).toBe(false);
    });

    it('should fallback to all view when route data is invalid', () => {
        routeData.queueView = 'unexpected';

        const fallbackFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const fallbackComponent = fallbackFixture.componentInstance;
        fallbackFixture.detectChanges();

        expect(fallbackComponent.queueView).toBe('all');
        expect(fallbackComponent.pageTitle).toContain('Queue Monitoring');
    });

    it('should configure derived queue view from route data', () => {
        routeData.queueView = 'derived';
        const derivedFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const derivedComponent = derivedFixture.componentInstance;
        derivedFixture.detectChanges();

        expect(derivedComponent.queueView).toBe('derived');
        expect(derivedComponent.pageTitle).toContain('Derived Metrics Queue');
    });

    it('should configure activity sync queue view from route data', () => {
        routeData.queueView = 'activity-sync';
        const activitySyncFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const activitySyncComponent = activitySyncFixture.componentInstance;
        activitySyncFixture.detectChanges();

        expect(activitySyncComponent.queueView).toBe('activity-sync');
        expect(activitySyncComponent.pageTitle).toContain('Activity Sync Queue');
    });

    it('should configure route sync queue view from route data', () => {
        routeData.queueView = 'route-sync';
        const routeSyncFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const routeSyncComponent = routeSyncFixture.componentInstance;
        routeSyncFixture.detectChanges();

        expect(routeSyncComponent.queueView).toBe('route-sync');
        expect(routeSyncComponent.pageTitle).toContain('Route Sync Queue');
    });

    it('should configure route delivery sync queue view from route data', () => {
        routeData.queueView = 'route-delivery-sync';
        const routeDeliverySyncFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const routeDeliverySyncComponent = routeDeliverySyncFixture.componentInstance;
        routeDeliverySyncFixture.detectChanges();

        expect(routeDeliverySyncComponent.queueView).toBe('route-delivery-sync');
        expect(routeDeliverySyncComponent.pageTitle).toContain('Route Delivery Sync Queue');
    });

    it('keeps the active queue disabled and leaves navigation feedback to the shell', () => {
        routeData.queueView = 'training-delivery';
        const trainingFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        trainingFixture.detectChanges();
        expect(trainingFixture.componentInstance.queueView).toBe('training-delivery');
        expect(trainingFixture.componentInstance.pageTitle).toBe('Training Delivery Queue');
        const buttons = trainingFixture.debugElement.queryAll(By.css('.queue-link'));
        expect(buttons).toHaveLength(9);
        expect(buttons.filter(button => button.nativeElement.disabled)).toHaveLength(1);
        expect(buttons.find(button => button.nativeElement.disabled)?.nativeElement.textContent).toContain('Training Delivery Queue');
        const picker = trainingFixture.debugElement.query(By.directive(CompactSelectComponent)).componentInstance;
        expect(picker.selectedLabel()).toBe('Training Delivery Queue');
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
        picker.select('training-delivery');
        expect(navigate).not.toHaveBeenCalled();
        picker.select('derived');
        expect(navigate).toHaveBeenCalledExactlyOnceWith('/admin/queues/derived-metrics');
        expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('should configure sleep sync queue view from route data', () => {
        routeData.queueView = 'sleep-sync';
        const sleepSyncFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const sleepSyncComponent = sleepSyncFixture.componentInstance;
        sleepSyncFixture.detectChanges();

        expect(sleepSyncComponent.queueView).toBe('sleep-sync');
        expect(sleepSyncComponent.pageTitle).toContain('Sleep & Health Sync Queue');
    });

    it('should configure route reparse queue view from route data', () => {
        routeData.queueView = 'route-reparse';
        const routeReparseFixture = TestBed.createComponent(AdminQueueMonitorComponent);
        const routeReparseComponent = routeReparseFixture.componentInstance;
        routeReparseFixture.detectChanges();

        expect(routeReparseComponent.queueView).toBe('route-reparse');
        expect(routeReparseComponent.pageTitle).toContain('Route Reparse Queue');
    });

    it('should render route navigation buttons', () => {
        const host: HTMLElement = fixture.nativeElement;
        const text = host.textContent || '';
        expect(text).toContain('Back to dashboard');
        expect(text).toContain('Workout Queue');
        expect(text).toContain('Activity Sync Queue');
        expect(text).toContain('Route Delivery Sync Queue');
        expect(text).toContain('Route Sync Queue');
        expect(text).toContain('Sleep & Health Sync Queue');
        expect(text).toContain('Event Reparse Queue');
        expect(text).toContain('Route Reparse Queue');
        expect(text).toContain('Derived Metrics Queue');
    });
});
