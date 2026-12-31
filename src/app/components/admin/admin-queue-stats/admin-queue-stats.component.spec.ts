import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AdminQueueStatsComponent } from './admin-queue-stats.component';
import { AdminService, QueueStats } from '../../../services/admin.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { of, Subject } from 'rxjs';
import { AppThemes } from '@sports-alliance/sports-lib';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { SimpleChange } from '@angular/core';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDialog } from '@angular/material/dialog';
import { getLocalDateTimeFormatter } from '../../../helpers/date-time-format.helper';
import { requireTestElement } from '../../../test-support/dom-elements';

function createReparseQueueStats(
    enabled = false,
    targetUid: string | null = null,
): QueueStats {
    return {
        pending: 0,
        succeeded: 0,
        stuck: 0,
        providers: [],
        cloudTasks: { pending: 0 },
        reparse: {
            automaticScanEnabled: enabled,
            runtimeSettings: {
                enabled,
                targetUid,
                source: 'firestore',
                configurationValid: true,
                updatedAt: null,
                updatedBy: 'admin-user',
            },
            queuePending: 0,
            targetSportsLibVersion: '20.3.1',
            jobs: { total: 0, pending: 0, processing: 0, completed: 0, failed: 0 },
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
    };
}

describe('AdminQueueStatsComponent', () => {
    let component: AdminQueueStatsComponent;
    let fixture: ComponentFixture<AdminQueueStatsComponent>;
    let mockThemeService: any;
    let mockEchartsService: any;
    let mockAdminService: any;
    let mockSnackBar: any;
    let mockDialog: any;

    if (!global.requestAnimationFrame) {
        global.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(cb, 0);
    }

    beforeEach(async () => {
        mockThemeService = {
            getAppTheme: vi.fn().mockReturnValue(of(AppThemes.Light))
        };

        const chartMock = {
            setOption: vi.fn(),
            resize: vi.fn(),
            dispose: vi.fn(),
            isDisposed: vi.fn().mockReturnValue(false)
        };

        mockEchartsService = {
            init: vi.fn().mockResolvedValue(chartMock),
            setOption: vi.fn(),
            resize: vi.fn(),
            dispose: vi.fn(),
            subscribeToViewportResize: vi.fn(() => () => { }),
            attachMobileSeriesTapFeedback: vi.fn(() => () => { }),
        };

        mockAdminService = {
            retrySportsLibReparseHeavyJob: vi.fn().mockReturnValue(of({
                success: true,
                jobId: 'job1',
                taskCreated: true
            })),
            setSportsLibReparseSettings: vi.fn().mockReturnValue(of({
                success: true,
                settings: {
                    enabled: true,
                    targetUid: 'target-user',
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            })),
        };

        mockSnackBar = {
            open: vi.fn()
        };
        mockDialog = {
            open: vi.fn().mockReturnValue({ afterClosed: () => of(false) }),
        };

        await TestBed.configureTestingModule({
            imports: [AdminQueueStatsComponent],
            providers: [
                { provide: AppThemeService, useValue: mockThemeService },
                { provide: EChartsLoaderService, useValue: mockEchartsService },
                { provide: AdminService, useValue: mockAdminService },
                { provide: MatSnackBar, useValue: mockSnackBar },
                { provide: MatDialog, useValue: mockDialog }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(AdminQueueStatsComponent);
        component = fixture.componentInstance;
        component['snackBar'] = mockSnackBar;
        component['dialog'] = mockDialog;
        fixture.detectChanges();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    describe('event reparse scanner settings', () => {
        it('renders the persisted enablement and target UID', async () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(true, 'target-user');

            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();

            const host: HTMLElement = fixture.nativeElement;
            const targetInput = host.querySelector<HTMLInputElement>('.reparse-settings-card input');
            expect(host.textContent).toContain('Automatic Scanner');
            expect(host.textContent).toContain('A pass already running and jobs already queued continue.');
            expect(host.textContent).toContain('Enabled');
            expect(host.textContent).toContain('Selected scope: target-user');
            expect(targetInput?.value).toBe('target-user');
        });

        it('requires confirmation before enabling a targeted scan', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            component.reparseTargetUid = ' target-user ';
            const changed = vi.fn();
            component.reparseSettingsChanged.subscribe(changed);
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Enable Event Reparse Scanner?',
                        message: expect.stringContaining('target-user'),
                        confirmText: 'Enable Scanner',
                        confirmColor: 'warn',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(true, 'target-user', false);
            expect(changed).toHaveBeenCalledTimes(1);
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Event reparse scanner enabled for user target-user.',
                'Dismiss',
                { duration: 5000 },
            );
        });

        it('requires confirmation before enabling a global scan', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: true,
                    targetUid: null,
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({ title: 'Enable Global Event Reparse?' }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(true, null, true);
        });

        it('requires confirmation before disabling the scanner', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(true, 'target-user');
            component.reparseScanEnabled = false;

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Disable Event Reparse Scanner?',
                        message: expect.stringContaining('jobs already queued will continue'),
                        confirmText: 'Disable Scanner',
                        confirmColor: 'warn',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
        });

        it('saves a confirmed scanner disablement', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(true, 'target-user');
            component.reparseScanEnabled = false;
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: false,
                    targetUid: 'target-user',
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            component.saveReparseSettings();

            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(
                false,
                'target-user',
                false,
            );
        });

        it('confirms expanding an enabled scan to all users', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(true, 'target-user');
            component.reparseTargetUid = '';
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: true,
                    targetUid: null,
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Change Event Reparse Scope to All Users?',
                        confirmColor: 'warn',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(true, null, true);
        });

        it('confirms changing the target of an enabled scan', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(true, 'target-user');
            component.reparseTargetUid = 'different-user';
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: true,
                    targetUid: 'different-user',
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Change Event Reparse Target?',
                        message: expect.stringContaining('different-user'),
                        confirmText: 'Change Target',
                        confirmColor: 'warn',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(
                true,
                'different-user',
                false,
            );
        });

        it('confirms changing the saved target while the scanner remains disabled', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseTargetUid = 'target-user';
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: false,
                    targetUid: 'target-user',
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Change Saved Event Reparse Target?',
                        confirmText: 'Save Target',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(
                false,
                'target-user',
                false,
            );
        });

        it('opens only one settings confirmation while a decision is pending', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            const confirmation = new Subject<boolean>();
            mockDialog.open.mockReturnValue({ afterClosed: () => confirmation.asObservable() });

            component.saveReparseSettings();
            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledTimes(1);
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();

            confirmation.next(true);
            confirmation.complete();

            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledTimes(1);
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(true, null, true);
        });

        it('does not apply a stale confirmation after settings become unavailable', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            const confirmation = new Subject<boolean>();
            mockDialog.open.mockReturnValue({ afterClosed: () => confirmation.asObservable() });

            component.saveReparseSettings();
            const unavailableStats = createReparseQueueStats(false, null);
            delete unavailableStats.reparse!.runtimeSettings;
            component.stats = unavailableStats;
            confirmation.next(true);
            confirmation.complete();

            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Scanner settings changed or became unavailable. Review them and save again.',
                'Dismiss',
                { duration: 6000 },
            );
        });

        it('does not apply a stale confirmation after persisted settings change', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            component.reparseTargetUid = 'target-user';
            const confirmation = new Subject<boolean>();
            mockDialog.open.mockReturnValue({ afterClosed: () => confirmation.asObservable() });

            component.saveReparseSettings();
            component.stats = createReparseQueueStats(true, 'different-user');
            confirmation.next(true);

            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Scanner settings changed or became unavailable. Review them and save again.',
                'Dismiss',
                { duration: 6000 },
            );
        });

        it('does not apply a confirmation after the proposed target changes', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            component.reparseTargetUid = 'target-user';
            const confirmation = new Subject<boolean>();
            mockDialog.open.mockReturnValue({ afterClosed: () => confirmation.asObservable() });

            component.saveReparseSettings();
            component.reparseTargetUid = 'different-user';
            confirmation.next(true);

            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
            expect(mockSnackBar.open).toHaveBeenCalledWith(
                'Scanner settings changed or became unavailable. Review them and save again.',
                'Dismiss',
                { duration: 6000 },
            );
        });

        it('preserves the proposal across an unchanged stats refresh while confirmation is open', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            component.reparseTargetUid = 'target-user';
            const confirmation = new Subject<boolean>();
            mockDialog.open.mockReturnValue({ afterClosed: () => confirmation.asObservable() });

            component.saveReparseSettings();
            component.stats = createReparseQueueStats(false, null);
            confirmation.next(true);

            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(
                true,
                'target-user',
                false,
            );
        });

        it('does not save a cancelled settings change or an invalid target UID', () => {
            component.loading = false;
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;

            component.saveReparseSettings();
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();

            component.reparseTargetUid = 'invalid/user';
            expect(component.reparseTargetUidValidationMessage).toContain('unsupported');
            expect(component.canSaveReparseSettings).toBe(false);
            component.saveReparseSettings();
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
        });

        it('allows a fail-closed malformed setting to be repaired while remaining disabled', () => {
            component.loading = false;
            const stats = createReparseQueueStats(false, null);
            stats.reparse!.runtimeSettings!.configurationValid = false;
            component.stats = stats;
            mockAdminService.setSportsLibReparseSettings.mockReturnValue(of({
                success: true,
                settings: {
                    enabled: false,
                    targetUid: null,
                    source: 'firestore',
                    configurationValid: true,
                    updatedAt: null,
                    updatedBy: 'admin-user',
                },
            }));

            expect(component.canSaveReparseSettings).toBe(true);
            mockDialog.open.mockReturnValue({ afterClosed: () => of(true) });
            component.saveReparseSettings();

            expect(mockDialog.open).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    data: expect.objectContaining({
                        title: 'Repair Event Reparse Settings?',
                        confirmText: 'Repair Settings',
                    }),
                }),
            );
            expect(mockAdminService.setSportsLibReparseSettings).toHaveBeenCalledWith(false, null, false);
            expect(component.persistedReparseConfigurationValid).toBe(true);
            expect(component.canSaveReparseSettings).toBe(false);
        });

        it('keeps settings read-only when the current runtime setting is unavailable', async () => {
            component.loading = false;
            component.queueView = 'reparse';
            const stats = createReparseQueueStats(false, null);
            delete stats.reparse!.runtimeSettings;
            component.stats = stats;
            component.reparseScanEnabled = true;

            expect(component.reparseSettingsAvailable).toBe(false);
            expect(component.canSaveReparseSettings).toBe(false);
            component.saveReparseSettings();
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();

            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();

            const host: HTMLElement = fixture.nativeElement;
            const targetInput = host.querySelector<HTMLInputElement>('.reparse-settings-card input');
            expect(targetInput?.disabled).toBe(true);
            expect(host.textContent).toContain('Saving is disabled to avoid overwriting an unknown setting.');
        });

        it('keeps last-known settings read-only after the surrounding stats refresh fails', () => {
            component.loading = false;
            component.stats = createReparseQueueStats(false, null);
            component.reparseScanEnabled = true;
            component.statsLoadFailed = true;
            component.ngOnChanges({
                statsLoadFailed: new SimpleChange(false, true, false),
            });

            expect(component.reparseSettingsAvailable).toBe(true);
            expect(component.canSaveReparseSettings).toBe(false);
            component.saveReparseSettings();
            expect(mockAdminService.setSportsLibReparseSettings).not.toHaveBeenCalled();
        });
    });

    describe('formatDuration', () => {
        it('should format milliseconds to readable string', () => {
            expect(component.formatDuration(1000)).toBe('1s');
            expect(component.formatDuration(61000)).toBe('1m 1s');
            expect(component.formatDuration(3661000)).toBe('1h 1m');
        });

        it('should return 0s for 0 or null', () => {
            expect(component.formatDuration(0)).toBe('0s');
        });
    });

    describe('formatTimestamp', () => {
        it('should format epoch milliseconds numbers', () => {
            const timestamp = 1700000000000;
            expect(component.formatTimestamp(timestamp))
                .toBe(getLocalDateTimeFormatter().format(new Date(timestamp)));
        });

        it('should format firestore-like objects with _seconds', () => {
            const result = component.formatTimestamp({ _seconds: 1700000000, _nanoseconds: 0 });
            expect(result).not.toBe('[object Object]');
            expect(result).not.toBe('N/A');
        });

        it('should format timestamp objects with toMillis', () => {
            const result = component.formatTimestamp({ toMillis: () => 1700000000000 });
            expect(result).not.toBe('[object Object]');
            expect(result).not.toBe('N/A');
        });
    });

    describe('getServiceLogo', () => {
        it('should return correct path for providers', () => {
            expect(component.getServiceLogo('Garmin')).toBe('assets/logos/garmin.svg');
            expect(component.getServiceLogo('suunto')).toBe('assets/logos/suunto.svg');
            expect(component.getServiceLogo('Coros')).toBe('assets/logos/coros.svg');
            expect(component.getServiceLogo('Wahoo')).toBe('assets/logos/wahoo.svg');
            expect(component.getServiceLogo('Google Health')).toBe('assets/logos/google-health.svg');
        });

        it('should return empty string for unknown', () => {
            expect(component.getServiceLogo('unknown')).toBe('');
        });
    });

    describe('Chart Updates', () => {
        it('should initialize chart when retry container appears after async stats load', async () => {
            component.loading = true;
            component.stats = null;
            mockEchartsService.init.mockClear();
            fixture.detectChanges();
            await fixture.whenStable();

            expect(mockEchartsService.init).not.toHaveBeenCalled();

            const asyncStats: QueueStats = {
                pending: 4,
                succeeded: 20,
                stuck: 1,
                providers: [],
                advanced: {
                    throughput: 11,
                    maxLagMs: 2000,
                    retryHistogram: {
                        '0-3': 2,
                        '4-7': 1,
                        '8-9': 0
                    },
                    topErrors: []
                },
                cloudTasks: {
                    pending: 1,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 1 },
                        routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 0 },
                        routeSync: { queueId: 'processRouteSyncTask', pending: 0 },
                        sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 0 }
                    }
                },
                dlq: { total: 0, byContext: [], byProvider: [] }
            };

            component.loading = false;
            component.stats = asyncStats;
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.init).toHaveBeenCalledTimes(1);
            expect(mockEchartsService.setOption).toHaveBeenCalled();
        });

        it('should update chart data on input change', async () => {
            const mockStats: QueueStats = {
                pending: 10,
                succeeded: 100,
                stuck: 5,
                providers: [],
                advanced: {
                    throughput: 50,
                    maxLagMs: 1000,
                    retryHistogram: {
                        '0-3': 5,
                        '4-7': 3,
                        '8-9': 2,
                        '10-19': 4
                    },
                    topErrors: []
                },
                cloudTasks: {
                    pending: 2,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 2 },
                        routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 0 },
                        routeSync: { queueId: 'processRouteSyncTask', pending: 0 },
                        sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 0 }
                    }
                },
                dlq: { total: 0, byContext: [], byProvider: [] }
            };

            component.stats = mockStats;
            component.ngOnChanges({ stats: new SimpleChange(null, mockStats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls[0][1];
            expect(optionArg.backgroundColor).toBe('transparent');
            expect(optionArg.series[0].data).toEqual([5, 3, 2, 4]);
            expect(optionArg.xAxis.data).toEqual(['0-3 Retries', '4-7 Retries', '8-9 Retries', '10-19 Retries']);
        });

        it('shows retry data when all pending jobs are in the 10-19 bucket', async () => {
            component.stats = {
                pending: 3, succeeded: 0, stuck: 0, providers: [], cloudTasks: { pending: 3 },
                advanced: {
                    throughput: 0, maxLagMs: 0, topErrors: [],
                    retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0, '10-19': 3 },
                },
            };
            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(component.hasRetryData).toBe(true);
            expect(optionArg.series[0].data).toEqual([0, 0, 0, 3]);
        });

        it('should use activity sync retry histogram in activity-sync view', async () => {
            component.queueView = 'activity-sync';
            component.loading = false;
            component.stats = {
                pending: 0,
                succeeded: 0,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 4,
                    queues: {
                        activitySync: { queueId: 'processActivitySyncTask', pending: 4 }
                    }
                },
                activitySync: {
                    pending: 3,
                    succeeded: 11,
                    manualReconciliationRequired: 2,
                    stuck: 1,
                    dead: 0,
                    dlqByContext: [],
                    advanced: {
                        throughput: 7,
                        maxLagMs: 12000,
                        retryHistogram: { '0-3': 2, '4-7': 1, '8-9': 0 },
                        topErrors: []
                    }
                }
            };

            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(optionArg.series[0].data).toEqual([2, 1, 0]);

            const manualReconciliationCard = Array.from(
                requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('mat-card')
            ).find(card => card.textContent?.includes('Manual Reconciliation (Sync)'));

            expect(manualReconciliationCard?.textContent).toContain('2');
        });

        it('should use route sync retry histogram in route-sync view', async () => {
            component.queueView = 'route-sync';
            component.loading = false;
            component.stats = {
                pending: 0,
                succeeded: 0,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 2,
                    queues: {
                        routeSync: { queueId: 'processRouteSyncTask', pending: 2 }
                    }
                },
                routeSync: {
                    pending: 4,
                    succeeded: 8,
                    skipped: 3,
                    stuck: 1,
                    dead: 0,
                    dlqByContext: [],
                    advanced: {
                        throughput: 6,
                        maxLagMs: 20000,
                        retryHistogram: { '0-3': 3, '4-7': 1, '8-9': 1 },
                        topErrors: []
                    }
                }
            };

            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(optionArg.series[0].data).toEqual([3, 1, 1]);
        });

        it('should use route delivery sync retry histogram in route-delivery-sync view', async () => {
            component.queueView = 'route-delivery-sync';
            component.loading = false;
            component.stats = {
                pending: 0,
                succeeded: 0,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 2,
                    queues: {
                        routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 2 }
                    }
                },
                routeDeliverySync: {
                    pending: 4,
                    succeeded: 8,
                    skipped: 3,
                    manualReconciliationRequired: 4,
                    stuck: 1,
                    dead: 0,
                    dlqByContext: [],
                    advanced: {
                        throughput: 6,
                        maxLagMs: 20000,
                        retryHistogram: { '0-3': 3, '4-7': 1, '8-9': 1 },
                        topErrors: []
                    }
                }
            };

            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(optionArg.series[0].data).toEqual([3, 1, 1]);

            const manualReconciliationCard = Array.from(
                requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('mat-card')
            ).find(card => card.textContent?.includes('Manual Reconciliation (Route Delivery)'));

            expect(manualReconciliationCard?.textContent).toContain('4');
        });

        it('should use sleep sync retry histogram in sleep-sync view', async () => {
            component.queueView = 'sleep-sync';
            component.loading = false;
            component.stats = {
                pending: 0,
                succeeded: 0,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 3,
                    queues: {
                        sleepSync: { queueId: 'processSleepSyncTask', pending: 3 }
                    }
                },
                sleepSync: {
                    pending: 5,
                    succeeded: 20,
                    providerDisabled: 2,
                    stuck: 1,
                    dead: 0,
                    disabledProviders: ['Garmin', 'COROS'],
                    providers: [],
                    dlqByContext: [],
                    advanced: {
                        throughput: 9,
                        maxLagMs: 45000,
                        retryHistogram: { '0-3': 4, '4-7': 1, '8-9': 0 },
                        topErrors: []
                    }
                }
            };

            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(optionArg.series[0].data).toEqual([4, 1, 0]);
        });

        it('should render zeroed retry chart when histogram data is missing', async () => {
            component.queueView = 'workout';
            component.loading = false;
            component.stats = {
                pending: 2,
                succeeded: 10,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 1,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 1 }
                    }
                }
            };

            component.ngOnChanges({ stats: new SimpleChange(null, component.stats, true) });
            fixture.detectChanges();
            await fixture.whenStable();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(mockEchartsService.setOption).toHaveBeenCalled();
            const optionArg = mockEchartsService.setOption.mock.calls.at(-1)?.[1];
            expect(optionArg.series[0].data).toEqual([0, 0, 0]);
        });
    });

    describe('Cloud Tasks Queue Breakdown', () => {
        it('should render workout, activity sync, route delivery sync, sleep sync, event reparse, route reparse, and derived queue pending values', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 65,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 42 },
                        activitySync: { queueId: 'processActivitySyncTask', pending: 4 },
                        routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 9 },
                        routeSync: { queueId: 'processRouteSyncTask', pending: 7 },
                        sleepSync: { queueId: 'processSleepSyncTask', pending: 3 },
                        sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 8 },
                        sportsLibReparseHeavy: { queueId: 'processSportsLibReparseHeavyTask', pending: 2 },
                        sportsLibRouteReparse: { queueId: 'processSportsLibRouteReparseTask', pending: 5 },
                        derivedMetricsIngress: { queueId: 'processDerivedMetricsIngressTask', pending: 5 },
                        derivedMetrics: { queueId: 'processDerivedMetricsTask', pending: 6 }
                    }
                },
                derivedMetrics: {
                    coordinators: { idle: 2, queued: 1, processing: 1, staleQueued: 0, staleProcessing: 0, failed: 1, total: 5 },
                    recentFailures: []
                },
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Cloud Tasks (Workout)');
            expect(host.textContent).toContain('Cloud Tasks (Activity Sync)');
            expect(host.textContent).toContain('Cloud Tasks (Route Delivery)');
            expect(host.textContent).toContain('Cloud Tasks (Route Sync)');
            expect(host.textContent).toContain('Cloud Tasks (Sleep & Health Sync)');
            expect(host.textContent).toContain('Cloud Tasks (Reparse Normal)');
            expect(host.textContent).toContain('Cloud Tasks (Reparse Heavy)');
            expect(host.textContent).toContain('Cloud Tasks (Route Reparse)');
            expect(host.textContent).toContain('Cloud Tasks (Derived Ingress)');
            expect(host.textContent).toContain('Cloud Tasks (Derived Workers)');
            expect(host.textContent).not.toContain('Cloud Tasks (All Queues)');
            expect(host.textContent).toContain('42');
            expect(host.textContent).toContain('4');
            expect(host.textContent).toContain('9');
            expect(host.textContent).toContain('7');
            expect(host.textContent).toContain('3');
            expect(host.textContent).toContain('8');
            expect(host.textContent).toContain('2');
            expect(host.textContent).toContain('5');
            expect(host.textContent).toContain('6');
        });

        it('should render zero for missing queue breakdown data', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 7
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).not.toContain('Cloud Tasks (All Queues)');

            const cards = Array.from(host.querySelectorAll('.app-stat-card')) as HTMLElement[];

            const readCardValue = (label: string): string | undefined => {
                const card = cards.find((node) =>
                    node.querySelector('.app-stat-header span')?.textContent?.trim() === label
                );

                return card?.querySelector('.app-stat-value')?.textContent?.trim();
            };

            expect(readCardValue('Cloud Tasks (Workout)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Activity Sync)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Route Delivery)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Route Sync)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Sleep & Health Sync)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Reparse Normal)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Reparse Heavy)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Route Reparse)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Derived Ingress)')).toBe('0');
            expect(readCardValue('Cloud Tasks (Derived Workers)')).toBe('0');
        });
    });

    describe('Queue View Filtering', () => {
        it('should hide workout section in reparse-only view', () => {
            component.loading = false;
            component.queueView = 'reparse';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: { pending: 0 },
                reparse: {
                    queuePending: 0,
                    targetSportsLibVersion: '9.1.5',
                    jobs: { total: 0, pending: 0, processing: 0, completed: 0, failed: 0 },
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
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should hide reparse section in workout-only view', () => {
            component.loading = false;
            component.queueView = 'workout';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: { pending: 0 },
                advanced: {
                    throughput: 0,
                    maxLagMs: 0,
                    retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 },
                    topErrors: []
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should show only derived section in derived-only view', () => {
            component.loading = false;
            component.queueView = 'derived';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 6,
                    queues: {
                        derivedMetrics: { queueId: 'processDerivedMetricsTask', pending: 6 }
                    }
                },
                derivedMetrics: {
                    coordinators: { idle: 1, queued: 2, processing: 0, staleQueued: 0, staleProcessing: 0, failed: 1, total: 4 },
                    recentFailures: []
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Derived Metrics');
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
        });

        it('should show only activity sync section in activity-sync-only view', () => {
            component.loading = false;
            component.queueView = 'activity-sync';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 4,
                    queues: {
                        activitySync: { queueId: 'processActivitySyncTask', pending: 4 }
                    }
                },
                activitySync: {
                    pending: 3,
                    succeeded: 11,
                    stuck: 1,
                    dead: 2,
                    breakdowns: {
                        historical: { pending: 3, succeeded: 5, stuck: 1, manualReconciliationRequired: 0, dead: 2 },
                        manualUploads: { pending: 1, succeeded: 2, stuck: 0, manualReconciliationRequired: null, dead: 0 },
                    },
                    dlqByContext: [{ context: 'NO_TOKEN_FOUND', count: 2 }],
                    advanced: {
                        throughput: 7,
                        maxLagMs: 12000,
                        retryHistogram: { '0-3': 2, '4-7': 1, '8-9': 0 },
                        topErrors: [{ error: 'Token missing', count: 2 }]
                    }
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Activity Sync');
            expect(host.textContent).toContain('Cloud Tasks (Activity Sync)');
            expect(host.textContent).toContain('Pending (DB)');
            expect(host.textContent).toContain('Succeeded (Sync)');
            expect(host.textContent).toContain('Stuck (Sync)');
            expect(host.textContent).toContain('Dead Letter Queue (Sync)');
            expect(host.textContent).toContain('Throughput (1h)');
            expect(host.textContent).toContain('Retry Distribution (Pending Items)');
            const breakdown = host.querySelector<HTMLElement>('.activity-sync-breakdown');
            expect(breakdown?.textContent).toContain('Historical sends');
            expect(breakdown?.textContent).toContain('Manual uploads');
            expect(breakdown?.textContent).toContain('Manual uploads include retained QS originals and private temporary files');
            expect(breakdown?.querySelectorAll('dd')).toHaveLength(15);
            expect(Array.from(breakdown?.querySelectorAll('dd') || []).map(item => item.textContent?.trim()))
                .toEqual(['3', '5', '1', '0', '2', '1', '2', '0', 'N/A', '0', 'N/A', 'N/A', 'N/A', 'N/A', 'N/A']);
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should show only route sync section in route-sync-only view', () => {
            component.loading = false;
            component.queueView = 'route-sync';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 2,
                    queues: {
                        routeSync: { queueId: 'processRouteSyncTask', pending: 2 }
                    }
                },
                routeSync: {
                    pending: 4,
                    succeeded: 10,
                    skipped: 3,
                    stuck: 1,
                    dead: 2,
                    dlqByContext: [{ context: 'ROUTE_PARSE_FAILED', count: 2 }],
                    advanced: {
                        throughput: 8,
                        maxLagMs: 18000,
                        retryHistogram: { '0-3': 2, '4-7': 1, '8-9': 0 },
                        topErrors: [{ error: 'Malformed GPX', count: 2 }]
                    }
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Route Sync');
            expect(host.textContent).toContain('Cloud Tasks (Route Sync)');
            expect(host.textContent).toContain('Skipped (Routes)');
            expect(host.textContent).toContain('Dead Letter Queue (Route Sync)');
            expect(host.textContent).toContain('Recent Route Sync Failures');
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Activity Sync');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should show only route delivery sync section in route-delivery-sync-only view', () => {
            component.loading = false;
            component.queueView = 'route-delivery-sync';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 2,
                    queues: {
                        routeDeliverySync: { queueId: 'processRouteDeliverySyncTask', pending: 2 }
                    }
                },
                routeDeliverySync: {
                    pending: 4,
                    succeeded: 10,
                    skipped: 3,
                    stuck: 1,
                    dead: 2,
                    dlqByContext: [{ context: 'ROUTE_DELIVERY_PARSE_FAILED', count: 2 }],
                    advanced: {
                        throughput: 8,
                        maxLagMs: 18000,
                        retryHistogram: { '0-3': 0, '4-7': 0, '8-9': 0 },
                        topErrors: [{ error: 'Malformed GPX', count: 2 }]
                    }
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Route Delivery Sync');
            expect(host.textContent).toContain('Cloud Tasks (Route Delivery)');
            expect(host.textContent).toContain('Skipped (Delivery)');
            expect(host.textContent).toContain('Dead Letter Queue (Route Delivery)');
            expect(host.textContent).toContain('Retry Distribution (Pending Items)');
            expect(host.textContent).toContain('No pending retries right now');
            expect(host.textContent).toContain('Recent Route Delivery Sync Failures');
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Activity Sync');
            expect(host.textContent).not.toContain('Sleep Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should show only sleep sync section in sleep-sync-only view', () => {
            component.loading = false;
            component.queueView = 'sleep-sync';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 3,
                    queues: {
                        sleepSync: { queueId: 'processSleepSyncTask', pending: 3 }
                    }
                },
                sleepSync: {
                    pending: 5,
                    succeeded: 12,
                    providerDisabled: 4,
                    stuck: 1,
                    dead: 2,
                    disabledProviders: ['Garmin', 'COROS'],
                    providers: [
                        { provider: 'Garmin', pending: 0, succeeded: 0, providerDisabled: 3, stuck: 0, dead: 0 },
                        { provider: 'Suunto', pending: 5, succeeded: 12, providerDisabled: 0, stuck: 1, dead: 2 },
                    ],
                    dlqByContext: [{ context: 'NO_TOKEN_FOUND', count: 2 }],
                    advanced: {
                        throughput: 6,
                        maxLagMs: 45000,
                        retryHistogram: { '0-3': 4, '4-7': 1, '8-9': 0 },
                        topErrors: [{ error: 'Token missing', count: 2 }]
                    }
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Sleep & Health Sync');
            expect(host.textContent).toContain('Cloud Tasks (Sleep & Health Sync)');
            expect(host.textContent).toContain('Provider Disabled');
            expect(host.textContent).toContain('Garmin, COROS');
            expect(host.textContent).toContain('Provider Queue Status (Sleep)');
            expect(host.textContent).toContain('Recent Sleep & Health Sync Failures');
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Activity Sync');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Route Reparse');
            expect(host.textContent).not.toContain('Derived Metrics');
        });
    });

    describe('Reparse Section', () => {
        it('should render reparse job and checkpoint cards', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 3,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 1 },
                        sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 2 },
                        sportsLibReparseHeavy: { queueId: 'processSportsLibReparseHeavyTask', pending: 1 }
                    }
                },
                reparse: {
                    queuePending: 2,
                    targetSportsLibVersion: '9.1.4',
                    jobs: {
                        total: 10,
                        pending: 3,
                        processing: 2,
                        completed: 4,
                        failed: 1
                    },
                    checkpoint: {
                        cursorEventPath: null,
                        lastScanAt: new Date('2026-02-20T14:00:00Z'),
                        lastPassStartedAt: new Date('2026-02-20T13:50:00Z'),
                        lastPassCompletedAt: new Date('2026-02-20T13:59:00Z'),
                        lastScanCount: 200,
                        lastEnqueuedCount: 100,
                        overrideUsersInProgress: 1
                    },
                    recentFailures: []
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Event Reparse');
            expect(host.textContent).toContain('Cloud Tasks (Reparse Normal)');
            expect(host.textContent).toContain('Cloud Tasks (Reparse Heavy)');
            expect(host.textContent).toContain('Reparse Jobs (Pending)');
            expect(host.textContent).toContain('Reparse Jobs (Processing)');
            expect(host.textContent).toContain('Reparse Jobs (Completed)');
            expect(host.textContent).toContain('Current Target Failures');
            expect(host.textContent).toContain('Historical Failures');
            expect(host.textContent).toContain('Superseded Jobs');

            const historicalCard = Array.from(host.querySelectorAll<HTMLElement>('mat-card'))
                .find(card => card.textContent?.includes('Historical Failures'));

            const supersededCard = Array.from(host.querySelectorAll<HTMLElement>('mat-card'))
                .find(card => card.textContent?.includes('Superseded Jobs'));

            expect(historicalCard?.textContent).toContain('N/A');
            expect(supersededCard?.textContent).toContain('N/A');
            expect(host.textContent).toContain('9.1.4');
            expect(host.textContent).toContain('200');
            expect(host.textContent).toContain('100');
        });

        it('should render reparse failures table rows when failures are present', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 2,
                    queues: {
                        workout: { queueId: 'processWorkoutTask', pending: 1 },
                        sportsLibReparse: { queueId: 'processSportsLibReparseTask', pending: 1 },
                        sportsLibReparseHeavy: { queueId: 'processSportsLibReparseHeavyTask', pending: 0 }
                    }
                },
                reparse: {
                    queuePending: 1,
                    targetSportsLibVersion: '9.1.4',
                    jobs: {
                        total: 1,
                        pending: 0,
                        processing: 0,
                        completed: 0,
                        failed: 1
                    },
                    checkpoint: {
                        cursorEventPath: null,
                        lastScanAt: null,
                        lastPassStartedAt: null,
                        lastPassCompletedAt: null,
                        lastScanCount: 0,
                        lastEnqueuedCount: 0,
                        overrideUsersInProgress: 0
                    },
                    recentFailures: [
                        {
                            jobId: 'job1',
                            uid: 'uid-1',
                            eventId: 'event-1',
                            attemptCount: 2,
                            lastError: 'Parse failed',
                            updatedAt: new Date('2026-02-20T14:30:00Z'),
                            targetSportsLibVersion: '9.1.4',
                            processingTier: 'heavy',
                            heavyReason: 'duration_gt_32h',
                            eventDurationMs: 33 * 60 * 60 * 1000
                        }
                    ]
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Event Reparse Attention & History');
            expect(host.textContent).toContain('Active failure');
            expect(host.textContent).toContain('uid-1');
            expect(host.textContent).toContain('event-1');
            expect(host.textContent).toContain('Heavy');
            expect(host.textContent).toContain('Duration > 32h');
            expect(host.textContent).toContain('Event Duration');
            expect(host.textContent).toContain('33h 0m');
            expect(host.textContent).toContain('Parse failed');
        });

        it('should label resolved old-target outcomes and prevent retrying them', () => {
            component.loading = false;
            component.stats = {
                pending: 0,
                succeeded: 0,
                stuck: 0,
                providers: [],
                cloudTasks: { pending: 0 },
                reparse: {
                    queuePending: 0,
                    targetSportsLibVersion: '17.1.2',
                    jobs: {
                        total: 2,
                        pending: 0,
                        processing: 0,
                        completed: 0,
                        failed: 1,
                        currentTargetFailed: 0,
                        historicalFailed: 1,
                        superseded: 1,
                    },
                    checkpoint: {
                        cursorEventPath: null,
                        lastScanAt: null,
                        lastPassStartedAt: null,
                        lastPassCompletedAt: null,
                        lastScanCount: 0,
                        lastEnqueuedCount: 0,
                        overrideUsersInProgress: 0,
                    },
                    recentFailures: [
                        {
                            jobId: 'historical-job',
                            uid: 'uid-old',
                            eventId: 'event-old',
                            attemptCount: 1,
                            lastError: 'Old rollout mismatch',
                            updatedAt: null,
                            targetSportsLibVersion: '17.1.1',
                            outcome: 'historical_failure',
                            processingTier: 'normal',
                            eventDurationMs: null,
                        },
                        {
                            jobId: 'superseded-job',
                            uid: 'uid-superseded',
                            eventId: 'event-superseded',
                            attemptCount: 0,
                            lastError: '',
                            updatedAt: null,
                            targetSportsLibVersion: '17.1.1',
                            outcome: 'superseded',
                            supersededBySportsLibVersion: '17.1.2',
                            processingTier: 'normal',
                            eventDurationMs: null,
                        },
                    ],
                },
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Historical (17.1.1)');
            expect(host.textContent).toContain('Superseded by 17.1.2');

            const resolvedButtons = Array.from(
                host.querySelectorAll<HTMLButtonElement>('button[aria-label="Resolved reparse outcome cannot be retried"]'),
            );

            expect(resolvedButtons).toHaveLength(2);
            expect(resolvedButtons.every(button => button.disabled)).toBe(true);

            component.retryHeavy(component.stats.reparse!.recentFailures[0]);
            expect(mockAdminService.retrySportsLibReparseHeavyJob).not.toHaveBeenCalled();
        });

        it('should retry a failed reparse job on the heavy queue', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: { pending: 0 },
                reparse: {
                    queuePending: 0,
                    targetSportsLibVersion: '9.1.4',
                    jobs: {
                        total: 1,
                        pending: 0,
                        processing: 0,
                        completed: 0,
                        failed: 1
                    },
                    checkpoint: {
                        cursorEventPath: null,
                        lastScanAt: null,
                        lastPassStartedAt: null,
                        lastPassCompletedAt: null,
                        lastScanCount: 0,
                        lastEnqueuedCount: 0,
                        overrideUsersInProgress: 0
                    },
                    recentFailures: [
                        {
                            jobId: 'job1',
                            uid: 'uid-1',
                            eventId: 'event-1',
                            attemptCount: 2,
                            lastError: 'Parse failed',
                            updatedAt: null,
                            targetSportsLibVersion: '9.1.4',
                            processingTier: 'normal',
                            eventDurationMs: null
                        }
                    ]
                }
            };
            const emitSpy = vi.fn();
            component.retryHeavyCompleted.subscribe(emitSpy);

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            const retryButton = requireTestElement(host.querySelector('button[aria-label="Retry failed reparse job on heavy queue"]'), HTMLButtonElement);
            retryButton.click();
            fixture.detectChanges();

            expect(mockAdminService.retrySportsLibReparseHeavyJob).toHaveBeenCalledWith('job1');
            expect(emitSpy).toHaveBeenCalled();
        });
    });

    describe('Route Reparse Section', () => {
        it('should render route reparse job and checkpoint cards in route-only view', () => {
            component.loading = false;
            component.queueView = 'route-reparse';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 4,
                    queues: {
                        sportsLibRouteReparse: { queueId: 'processSportsLibRouteReparseTask', pending: 4 }
                    }
                },
                routeReparse: {
                    queuePending: 4,
                    targetSportsLibVersion: '16.0.2',
                    jobs: {
                        total: 12,
                        pending: 5,
                        processing: 2,
                        completed: 4,
                        skipped: 1,
                        failed: 1
                    },
                    checkpoint: {
                        cursorProcessingDocPath: 'users/u1/routes/r1/metaData/processing',
                        cursorProcessingVersionCode: 16_000_001,
                        lastScanAt: new Date('2026-02-20T15:00:00Z'),
                        lastPassStartedAt: new Date('2026-02-20T14:45:00Z'),
                        lastPassCompletedAt: new Date('2026-02-20T14:58:00Z'),
                        lastScanCount: 320,
                        lastEnqueuedCount: 160,
                        overrideUsersInProgress: 2
                    },
                    recentFailures: []
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Route Reparse');
            expect(host.textContent).toContain('Cloud Tasks (Route Reparse)');
            expect(host.textContent).toContain('Route Jobs (Pending)');
            expect(host.textContent).toContain('Route Jobs (Processing)');
            expect(host.textContent).toContain('Route Jobs (Completed)');
            expect(host.textContent).toContain('Route Jobs (Skipped)');
            expect(host.textContent).toContain('Route Jobs (Failed)');
            expect(host.textContent).toContain('16.0.2');
            expect(host.textContent).toContain('320');
            expect(host.textContent).toContain('160');
            expect(host.textContent).not.toContain('Event Reparse');
            expect(host.textContent).not.toContain('Workout Ingestion');
            expect(host.textContent).not.toContain('Derived Metrics');
        });

        it('should render route reparse failures table rows when failures are present', () => {
            component.loading = false;
            component.queueView = 'route-reparse';
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 1,
                    queues: {
                        sportsLibRouteReparse: { queueId: 'processSportsLibRouteReparseTask', pending: 1 }
                    }
                },
                routeReparse: {
                    queuePending: 1,
                    targetSportsLibVersion: '16.0.2',
                    jobs: {
                        total: 1,
                        pending: 0,
                        processing: 0,
                        completed: 0,
                        skipped: 0,
                        failed: 1
                    },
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
                    recentFailures: [
                        {
                            jobId: 'route-job-1',
                            uid: 'uid-route',
                            routeId: 'route-1',
                            attemptCount: 3,
                            lastError: 'Route parse failed',
                            updatedAt: new Date('2026-02-20T14:30:00Z'),
                            targetSportsLibVersion: '16.0.2'
                        }
                    ]
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Recent Route Reparse Failures');
            expect(host.textContent).toContain('uid-route');
            expect(host.textContent).toContain('route-1');
            expect(host.textContent).toContain('3');
            expect(host.textContent).toContain('Route parse failed');
        });
    });

    describe('Training Delivery Section', () => {
        it('distinguishes transient jobs from workout outcomes and isolates the view', () => {
            component.loading = false;
            component.queueView = 'training-delivery';
            component.stats = {
                pending: 0, succeeded: 0, stuck: 0, providers: [],
                cloudTasks: { pending: 2, queues: { trainingDelivery: { queueId: 'processTrainingDeliveryTask', pending: 2, state: 'RUNNING' } } },
                trainingDelivery: {
                    jobsAvailable: true,
                    jobs: { total: 10, due: 3, reconcile: 4, delivery: 5, verification: 1, oldestDueLagMs: 90_000 },
                    statusCountsAvailable: true,
                    outcomes: { delivered: 6, retrying: 1, failed: 2, needsAttention: 1 },
                    providers: [{ provider: 'garmin', queued: 3, delivered: 5, retrying: 0, failed: 1, needsAttention: 0 }],
                },
            };
            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Jobs in Firestore');
            expect(host.textContent).toContain('Due now');
            expect(host.textContent).toContain('Oldest overdue 1m 30s');
            expect(host.textContent).toContain('Remote checks: 1');
            expect(host.textContent).toContain('Garmin');
            expect(host.textContent).toContain('3 queued');
            expect(host.textContent).not.toContain('Workout Ingestion');
        });

        it('shows an unavailable state rather than zero outcomes for an older backend or missing index', () => {
            component.loading = false;
            component.queueView = 'training-delivery';
            component.stats = { pending: 0, succeeded: 0, stuck: 0, providers: [], cloudTasks: {
                pending: 2, queues: { trainingDelivery: { queueId: 'processTrainingDeliveryTask', pending: 2, state: 'UNKNOWN' } },
            } };
            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Training delivery job counts are unavailable');
            expect(host.textContent).toContain('Current workout delivery counts are unavailable');
            expect(host.textContent).toContain('Cloud Tasks');

            const cloudTasksCard = [...host.querySelectorAll('.app-stat-card')]
                .find(card => card.textContent?.includes('Cloud Tasks'));

            expect(cloudTasksCard?.querySelector('.app-stat-value')?.textContent?.trim()).toBe('—');
            expect(host.textContent).not.toContain('0 delivered');
            component.queueView = 'all';
            fixture.detectChanges();
            expect(host.textContent).not.toContain('Training delivery job counts are unavailable');
        });
    });

    describe('Derived Section', () => {
        it('should render coordinator cards and derived failures table', () => {
            component.loading = false;
            component.stats = {
                pending: 1,
                succeeded: 1,
                stuck: 0,
                providers: [],
                cloudTasks: {
                    pending: 9,
                    queues: {
                        derivedMetricsIngress: { queueId: 'processDerivedMetricsIngressTask', pending: 2 },
                        derivedMetrics: { queueId: 'processDerivedMetricsTask', pending: 7 }
                    }
                },
                derivedMetrics: {
                    coordinators: {
                        idle: 2,
                        queued: 3,
                        processing: 1,
                        staleQueued: 1,
                        staleProcessing: 0,
                        failed: 1,
                        total: 7,
                    },
                    recentFailures: [
                        {
                            uid: 'uid-derived',
                            generation: 8,
                            dirtyMetricKinds: ['form', 'recovery_now'],
                            lastError: 'Worker timeout',
                            updatedAtMs: 1700000000000
                        }
                    ]
                }
            };

            fixture.detectChanges();
            const host: HTMLElement = fixture.nativeElement;
            expect(host.textContent).toContain('Cloud Tasks (Derived Ingress)');
            expect(host.textContent).toContain('Cloud Tasks (Derived Workers)');
            const derivedCards = Array.from(host.querySelectorAll('.app-stat-card')) as HTMLElement[];

            const readDerivedCardValue = (label: string): string | undefined => derivedCards.find((card) =>
                card.querySelector('.app-stat-header span')?.textContent?.trim() === label
            )?.querySelector('.app-stat-value')?.textContent?.trim();

            expect(readDerivedCardValue('Cloud Tasks (Derived Ingress)')).toBe('2');
            expect(readDerivedCardValue('Cloud Tasks (Derived Workers)')).toBe('7');
            expect(host.textContent).toContain('Coordinators (Queued)');
            expect(host.textContent).toContain('Coordinators (Processing)');
            expect(host.textContent).toContain('Coordinators (Stale Queued)');
            expect(host.textContent).toContain('Coordinators (Stale Processing)');
            expect(host.textContent).toContain('Coordinators (Failed)');
            expect(host.textContent).toContain('Coordinators (Idle)');
            expect(host.textContent).toContain('Coordinators (Total)');
            expect(host.textContent).toContain('Recent Derived Metrics Failures');
            expect(host.textContent).toContain('uid-derived');
            expect(host.textContent).toContain('Worker timeout');
        });
    });
});
