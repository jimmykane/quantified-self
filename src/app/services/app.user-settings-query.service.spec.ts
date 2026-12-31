
import { TestBed } from '@angular/core/testing';
import { AppUserSettingsQueryService } from './app.user-settings-query.service';
import { AppAuthService } from '../authentication/app.auth.service';
import { AppUserService } from './app.user.service';
import { LoggerService } from './logger.service';
import { BehaviorSubject } from 'rxjs';
import { User, AppThemes, DataDuration, DataPaceAvg, MapTypes } from '@sports-alliance/sports-lib';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

describe('AppUserSettingsQueryService', () => {
    let service: AppUserSettingsQueryService;
    let mockUserSubject: BehaviorSubject<User | null>;
    let mockAuthService: { user$: any };
    let mockUserService: { updateUserProperties: ReturnType<typeof vi.fn> };

    const createMockUser = (overrides: any = {}): User => ({
        id: 'test-uid',
        email: 'test@example.com',
        settings: {
            chartSettings: {
                strokeWidth: 2,
                showGrid: true,
            },
            mapSettings: {
                type: MapTypes.Hybrid,
                showLaps: true,
            },
            appSettings: {
                theme: AppThemes.Dark,
            },
        },
        ...overrides
    } as unknown as User);


    beforeEach(() => {
        mockUserSubject = new BehaviorSubject<User | null>(null);
        mockAuthService = {
            user$: mockUserSubject.asObservable()
        };
        mockUserService = { updateUserProperties: vi.fn().mockResolvedValue(true) };

        TestBed.configureTestingModule({
            providers: [
                AppUserSettingsQueryService,
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: AppUserService, useValue: mockUserService },
                { provide: LoggerService, useValue: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }
            ]
        });

        service = TestBed.inject(AppUserSettingsQueryService);
    });

    afterEach(() => {
        mockUserSubject.complete();
    });

    it('should be created', () => {
        expect(service).toBeTruthy();
    });

    describe('chartSettings', () => {
        it('should emit distinct values only when chart settings deeply change', () => {
            const user1 = createMockUser();
            mockUserSubject.next(user1);
            TestBed.flushEffects();

            const firstEmission = service.chartSettings();
            expect(firstEmission.strokeWidth).toBe(2);
            expect(firstEmission.showGrid).toBe(true);

            // Emit SAME user object reference
            mockUserSubject.next(user1);
            TestBed.flushEffects();
            expect(service.chartSettings()).toBe(firstEmission); // Should be strictly equal (same ref from signal)

            // Emit NEW user object but SAME chart settings
            const user2 = createMockUser({ email: 'new@example.com' });
            mockUserSubject.next(user2);
            TestBed.flushEffects();

            // Since fast-deep-equal is used, it might emit a new object if the mapping creates a new object ref, 
            // BUT distinctUntilChanged with 'equal' should prevent downstream notification if contents identical.
            // However, toSignal returns the latest value. Let's verify content.
            const secondEmission = service.chartSettings();

            // CRITICAL: The service uses distinctUntilChanged BEFORE toSignal.
            // If distinctUntilChanged works, the internal observable won't emit.
            // However, toSignal holds the current value.
            // Let's verify deeply.
            expect(secondEmission).toEqual(firstEmission);

            // Emit NEW user object with DIFFERENT chart settings
            const user3 = createMockUser();

            if (!user3.settings) user3.settings = {};
            user3.settings.chartSettings = { strokeWidth: 4, showGrid: false } as any;

            mockUserSubject.next(user3);
            TestBed.flushEffects();

            const thirdEmission = service.chartSettings();
            expect(thirdEmission.strokeWidth).toBe(4);
            expect(thirdEmission.showGrid).toBe(false);
            expect(thirdEmission).not.toEqual(firstEmission);
        });

        it('should handle null user by returning empty object (as defined in service)', () => {
            mockUserSubject.next(null);
            TestBed.flushEffects();
            expect(service.chartSettings()).toEqual({});
        });
    });

    describe('mapSettings', () => {
        it('should emit distinct values only when map settings deeply change', () => {
            const user1 = createMockUser();
            mockUserSubject.next(user1);
            TestBed.flushEffects();

            const first = service.mapSettings();
            // Cast to any to access potentially mismatched properties
            expect((first as any).type).toBe(MapTypes.Hybrid);

            // Change unrelated setting
            const user2 = createMockUser();
            user2.settings.chartSettings = { strokeWidth: 3 } as any; // Change chart, keep map same
            mockUserSubject.next(user2);
            TestBed.flushEffects();

            const second = service.mapSettings();
            expect(second).toEqual(first); // Should match deeply

            // Change map setting
            const user3 = createMockUser();
            user3.settings.mapSettings = { type: MapTypes.RoadMap, showLaps: false } as any;
            mockUserSubject.next(user3);
            TestBed.flushEffects();

            const third = service.mapSettings();
            expect((third as any).type).toBe(MapTypes.RoadMap);
            expect(third).not.toEqual(first);
        });
    });

    describe('updateChartSettings', () => {
        it('skips an unchanged value unless a serialized caller forces the write', async () => {
            const user = createMockUser();
            mockUserSubject.next(user);
            TestBed.flushEffects();

            await service.updateChartSettings({ strokeWidth: 2 });

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();

            await service.updateChartSettings({ strokeWidth: 2 }, { force: true });

            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: {
                    chartSettings: { strokeWidth: 2 },
                },
            });
        });

        it.each([false, true])('persists a scoped pattern preference of %s without other chart settings', async (enabled) => {
            const user = createMockUser({ uid: 'original-user' });
            mockUserSubject.next(user);
            await service.updateChartSettings({ useDistinctComparisonLinePatterns: enabled }, {
                force: true, expectedUserID: 'original-user',
            });
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { chartSettings: { useDistinctComparisonLinePatterns: enabled } },
            });
        });

        it('rejects a scoped pattern save if the account changes before the write starts', async () => {
            mockUserSubject.next(createMockUser({ uid: 'original-user' }));
            const options = { force: true, expectedUserID: 'original-user' };
            const save = service.updateChartSettings({ useDistinctComparisonLinePatterns: true }, options);
            mockUserSubject.next(createMockUser({ uid: 'different-user' }));
            await expect(save).rejects.toThrow('account changed');
            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('propagates chart settings write failures to the caller', async () => {
            const user = createMockUser();
            const error = new Error('write failed');
            mockUserSubject.next(user);
            mockUserService.updateUserProperties.mockRejectedValueOnce(error);

            await expect(service.updateChartSettings({ strokeWidth: 3 })).rejects.toBe(error);
        });

        it('rejects a forced chart settings write when the user signed out', async () => {
            mockUserSubject.next(null);

            await expect(service.updateChartSettings(
                { strokeWidth: 3 },
                { force: true },
            )).rejects.toThrow('Sign in to save chart settings.');
            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });
    });

    describe('appThemeSetting', () => {
        it('should track app theme changes', () => {
            const user = createMockUser();
            user.settings.appSettings = { theme: AppThemes.Normal };
            mockUserSubject.next(user);
            TestBed.flushEffects();

            expect(service.appThemeSetting()).toBe(AppThemes.Normal);

            const user2 = createMockUser();
            user2.settings.appSettings = { theme: AppThemes.Dark };
            mockUserSubject.next(user2);
            TestBed.flushEffects();

            expect(service.appThemeSetting()).toBe(AppThemes.Dark);
        });
    });

    describe('eventDetailsSettings', () => {
        it('persists an order-only change as a sparse family write and hydrates the exact order', async () => {
            const initial = [DataDuration.type, DataPaceAvg.type];
            const reordered = [DataPaceAvg.type, DataDuration.type];

            const user = createMockUser({ settings: { eventDetailsSettings: {
                lapTableColumnsBySportFamily: { running: initial, cycling: [] },
            } } });

            mockUserSubject.next(user);
            TestBed.flushEffects();
            await service.updateLapTableColumns('running', reordered);
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { eventDetailsSettings: { lapTableColumnsBySportFamily: { running: reordered } } },
            });
            mockUserSubject.next(createMockUser({ settings: { eventDetailsSettings: {
                lapTableColumnsBySportFamily: { running: reordered, cycling: [] },
            } } }));
            TestBed.flushEffects();
            expect(service.eventDetailsSettings().lapTableColumnsBySportFamily?.running).toEqual(reordered);
            mockUserService.updateUserProperties.mockClear();
            await service.updateLapTableColumns('running', reordered);
            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('normalizes saved lap columns and persists an independent sport family choice', async () => {
            const user = createMockUser({
                settings: {
                    eventDetailsSettings: {
                        lapTableColumnsBySportFamily: {
                            running: [DataPaceAvg.type, 'invalid metric'],
                        },
                    },
                },
            });

            mockUserSubject.next(user);
            TestBed.flushEffects();

            expect(service.eventDetailsSettings().lapTableColumnsBySportFamily?.running)
                .toEqual([DataPaceAvg.type]);

            await service.updateLapTableColumns('cycling', []);

            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: {
                    eventDetailsSettings: {
                        lapTableColumnsBySportFamily: {
                            cycling: [],
                        },
                    },
                },
            });
        });

        it('rejects unsupported sport families before writing settings', async () => {
            await expect(service.updateLapTableColumns('rowing', [DataPaceAvg.type]))
                .rejects.toThrow('supported sport family');

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('saves the categorical Stroke column through the existing swimming layout preference', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);
            TestBed.flushEffects();
            await service.updateLapTableColumns('swimming', ['Stroke', DataDuration.type]);
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { eventDetailsSettings: { lapTableColumnsBySportFamily: { swimming: ['Stroke', DataDuration.type] } } },
            });
        });
    });

    describe('Health workspace preferences', () => {
        it('merges only the selected metric source without replacing other metric preferences', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);
            await service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'sleep', range: '30d', metricSources: { body_weight: 'health-series-0123456789abcdef' },
            });
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { appSettings: { healthWorkspace: {
                    metric: 'sleep', range: '30d', metricSources: { body_weight: 'health-series-0123456789abcdef' },
                } } },
            });
        });

        it('rejects malformed metric source patches before persistence', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));

            for (const metricSources of [{ sleep: '["suunto","account"]' }, { unknown: 'health-series-0123456789abcdef' }, null]) {
                await expect(service.updateHealthWorkspacePreferences('test-uid', {
                    metric: 'sleep', range: '30d', metricSources: metricSources as never,
                })).rejects.toThrow('opaque Health metric');
            }

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('merges only the chosen highlight without replaying other saved sources', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);
            await service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'sleep', range: '30d',
                highlightSources: { heart_rate: 'health-series-0123456789abcdef' },
            });
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { appSettings: { healthWorkspace: {
                    metric: 'sleep', range: '30d',
                    highlightSources: { heart_rate: 'health-series-0123456789abcdef' },
                } } },
            });
        });

        it('rejects raw or unsupported highlight preferences before persistence', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));

            for (const highlightSources of [{ heart_rate: 'raw-account-id' }, { unknown: 'health-series-0123456789abcdef' }, null]) {
                await expect(service.updateHealthWorkspacePreferences('test-uid', {
                    metric: 'sleep', range: '30d', highlightSources: highlightSources as never,
                })).rejects.toThrow('opaque Health highlight');
            }

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('writes the selected metric and range as one client-owned Health workspace setting', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);

            await service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'sleep',
                range: 'today',
            });

            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: {
                    appSettings: {
                        healthWorkspace: { metric: 'sleep', range: 'today' },
                    },
                },
            });
        });

        it('rejects unsupported selections and queued writes after an account switch', async () => {
            mockUserSubject.next(createMockUser({ uid: 'different-user' }));

            await expect(service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'not-a-metric' as never,
                range: '30d',
            })).rejects.toThrow('supported Health metric and range');
            await expect(service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'sleep',
                range: 'all' as never,
            })).rejects.toThrow('supported Health metric and range');
            await expect(service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'sleep',
                range: '30d',
            }))
                .rejects.toThrow('account changed');

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('propagates Health preference persistence failures', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));
            mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('offline'));

            await expect(service.updateHealthWorkspacePreferences('test-uid', {
                metric: 'resting_heart_rate',
                range: '1y',
            }))
                .rejects.toThrow('offline');
        });
    });

    describe('Training workspace preferences', () => {
        it('orders Plans view writes across callers and continues after a failed earlier save', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));
            let started!: () => void;
            const firstStarted = new Promise<void>(resolve => { started = resolve; });
            let failFirst!: (error: Error) => void;
            mockUserService.updateUserProperties.mockImplementationOnce(() => {
                started();

                return new Promise<void>((_resolve, reject) => { failFirst = reject; });
            });
            const first = service.updateTrainingWorkspacePreferences('test-uid', { plansView: 'standalone' });
            const firstResult = first.catch(error => error);
            await firstStarted;
            const last = service.updateTrainingWorkspacePreferences('test-uid', { plansView: 'plans' });
            expect(mockUserService.updateUserProperties).toHaveBeenCalledTimes(1);
            failFirst(new Error('offline'));
            expect(await firstResult).toBeInstanceOf(Error);
            await last;
            expect(mockUserService.updateUserProperties.mock.calls.map(call => call[1])).toEqual([
                { settings: { appSettings: { trainingWorkspace: { plansView: 'standalone' } } } },
                { settings: { appSettings: { trainingWorkspace: { plansView: 'plans' } } } },
            ]);
        });

        it('rechecks the owner before a queued Plans view reaches Firestore', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));
            let started!: () => void;
            const firstStarted = new Promise<void>(resolve => { started = resolve; });
            let finishFirst!: () => void;
            mockUserService.updateUserProperties.mockImplementationOnce(() => {
                started();

                return new Promise<void>(resolve => { finishFirst = resolve; });
            });
            const first = service.updateTrainingWorkspacePreferences('test-uid', { plansView: 'standalone' });
            await firstStarted;
            const last = service.updateTrainingWorkspacePreferences('test-uid', { plansView: 'plans' });
            const rejected = expect(last).rejects.toThrow('account changed');
            mockUserSubject.next(createMockUser({ uid: 'other-owner' }));
            finishFirst();
            await first;
            await rejected;
            expect(mockUserService.updateUserProperties).toHaveBeenCalledTimes(1);
        });

        it.each(['plans', 'standalone'] as const)('saves the %s Plans view without replaying other settings', async plansView => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);
            await service.updateTrainingWorkspacePreferences('test-uid', { plansView });
            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: { appSettings: { trainingWorkspace: { plansView } } },
            });
        });

        it('writes only the requested client-owned Training preference map', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);

            await service.updateTrainingWorkspacePreferences('test-uid', {
                preferredDestination: 'cycling',
            });

            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: {
                    appSettings: {
                        trainingWorkspace: {
                            preferredDestination: 'cycling',
                        },
                    },
                },
            });
        });

        it('canonicalizes and bounds fixed sport shortcuts before writing', async () => {
            const user = createMockUser({ uid: 'test-uid' });
            mockUserSubject.next(user);

            await service.updateTrainingWorkspacePreferences('test-uid', {
                sportShortcuts: ['paddling', 'cycling', 'running'],
            });

            expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
                settings: {
                    appSettings: {
                        trainingWorkspace: {
                            sportShortcuts: ['running', 'cycling', 'paddling'],
                        },
                    },
                },
            });
        });

        it.each([
            [{ preferredDestination: 'unknown' }, 'destination'],
            [{ plansView: 'library' }, 'Plans view'],
            [{ plansView: null }, 'Plans view'],
            [{ sportShortcuts: [] }, 'sport shortcuts'],
            [{ sportShortcuts: ['running', 'running'] }, 'sport shortcuts'],
            [{ sportShortcuts: ['running', 'cycling', 'swimming', 'rowing', 'strength'] }, 'no more than 4'],
            [{ unrelatedPreference: true }, 'not supported'],
        ])('rejects malformed client-owned Training preferences %#', async (preferences, message) => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));

            await expect(service.updateTrainingWorkspacePreferences(
                'test-uid',
                preferences as any,
            )).rejects.toThrow(message);

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('rejects a queued preference when the signed-in account changed', async () => {
            mockUserSubject.next(createMockUser({ uid: 'different-user' }));

            await expect(service.updateTrainingWorkspacePreferences('test-uid', {
                sportShortcuts: ['running'],
            })).rejects.toThrow('account changed');

            expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
        });

        it('propagates Firestore persistence failures to the caller', async () => {
            mockUserSubject.next(createMockUser({ uid: 'test-uid' }));
            mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('offline'));

            await expect(service.updateTrainingWorkspacePreferences('test-uid', {
                sportShortcuts: null,
            })).rejects.toThrow('offline');
        });
    });

});
