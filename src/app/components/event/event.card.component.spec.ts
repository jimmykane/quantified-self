import { AppAnalyticsService } from '../../services/app.analytics.service';
import { RouteProgressService } from '../../services/route-progress.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import * as androidWebView from '../../helpers/android-webview.helper';
import { getUserChartDataTypesToUse } from '../../helpers/app-chart-data-types.helper';
import { createSwimIntervalFixture } from '../../helpers/event-swim-interval.test-fixtures';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EventCardComponent } from './event.card.component';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppUserService } from '../../services/app.user.service';
import { AppActivitySelectionService } from '../../services/activity-selection-service/app-activity-selection.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppThemeService } from '../../services/app.theme.service';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import {
    ActivityTypes,
    EventImporterJSON,
    DataLatitudeDegrees,
    DataLongitudeDegrees,
    EventInterface,
    User,
    ActivityInterface,
    AppThemes,
    XAxisTypes,
    DataPotentialStamina,
    DataDepth,
    DataDepthFeet,
    DataHeartRate,
    DataIBI,
    DataSpeed,
    DataDuration,
    DataRRRMSSD,
    IBIStream,
    DataStamina,
    LapTypes,
    ActivityTypeGroups,
    DataPowerCurve,
    DataTemperature,
    DataNextStopDepth,
    DataNextStopTime,
    DataTimeToSurface,
    DataNoDecompressionLimit,
    DataCNSLoad,
    DataN2Load,
    DataAirTimeRemaining,
    DataPressureSAC,
    DataVolumeSAC,
    DataRMV,
    DataPO2,
    DataDiveAscentRate,
    Stream,
} from '@sports-alliance/sports-lib';
import { LoggerService } from '../../services/logger.service';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { shouldRenderIntensityZonesChart } from '../../helpers/intensity-zones-chart-data-helper';
import { AppHapticsService } from '../../services/app.haptics.service';
import { DetailLoadStatusComponent } from '../loading/detail-load-status.component';
import { AppEventService } from '../../services/app.event.service';
import { PerformanceCurveDataService } from '../../services/performance-curve-data.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { TrainingImpactService, type TrainingImpactSnapshotState } from '../../services/training-impact.service';
import type { AppEventInterface, BenchmarkResult } from '@shared/app-event.interface';

vi.mock('../../helpers/intensity-zones-chart-data-helper', () => ({
    shouldRenderIntensityZonesChart: vi.fn(),
}));

vi.mock('../../helpers/app-chart-data-types.helper', importOriginal => importOriginal<typeof import('../../helpers/app-chart-data-types.helper')>().then(actual => Object.assign({}, actual, { getUserChartDataTypesToUse: vi.fn() })));

describe('EventCardComponent', () => {
    let component: EventCardComponent;
    let fixture: ComponentFixture<EventCardComponent>;

    let mockActivatedRoute: any;
    let mockAuthService: any;
    let mockUserService: any;
    let mockActivitySelectionService: any;
    let mockSnackBar: any;
    let mockThemeService: any;
    let mockRouter: any;
    let mockLoggerService: any;
    let mockBottomSheet: any;
    let mockEventService: any;
    let mockPerformanceCurveDataService: any;
    let mockBenchmarkFlowService: any;
    let mockTrainingImpactService: any;
    let routeData$: BehaviorSubject<{ event: EventInterface }>;
    let routeUserID: string;
    let routeEventID: string;
    let routeBenchmarkQuery: string | null;
    let liveEventDetailsByRouteKey: Map<string, Subject<EventInterface | null>>;
    const mockedShouldRenderIntensityZonesChart = vi.mocked(shouldRenderIntensityZonesChart);

    const mockUser = new User('testUser');
    mockUser.settings = {
        unitSettings: {},
        chartSettings: {
            xAxisType: XAxisTypes.Duration,
            chartCursorBehaviour: 'Zoom',
            downSamplingLevel: 1,
            gainAndLossThreshold: 1,
            showAllData: false,
            useAnimations: false,
            disableGrouping: false,
            showLaps: true,
            showGrid: true,
            stackYAxes: true,
            hideAllSeriesOnInit: false,
            lapTypes: [],
            strokeWidth: 2,
            strokeOpacity: 1,
            fillOpacity: 0.2,
            extraMaxForPower: 0,
            extraMaxForPace: 0
        },
        mapSettings: {
            showLaps: true,

            showArrows: true,
            strokeWidth: 3,
            lapTypes: []
        }
    } as any;

    const createActivity = (id: string, hasData = false): ActivityInterface => {
        let diveSourceRecords: ReturnType<ActivityInterface['getDiveSourceRecords']> = {
            gases: [],
            tankSummaries: [],
            tankUpdates: [],
        };

        return {
            startDate: new Date('2024-01-01T00:00:00.000Z'),
            endDate: new Date('2024-01-01T01:00:00.000Z'),
            type: 'Running',
            getID: () => id,
            getLaps: () => hasData ? [{ type: 'Manual' }] as any : [],
            getAllEvents: () => hasData ? [{ timestamp: 90, jumpData: { distance: { getDisplayValue: () => '10', getDisplayUnit: () => 'm' } } }] as any : [],
            intensityZones: hasData ? [{ zone: 1 }] as any : [],
            creator: hasData
                ? { devices: [{ name: 'HRM' }], name: `Device ${id}`, swInfo: '' }
                : { devices: [], name: `Device ${id}`, swInfo: '' },
            hasPositionData: () => hasData,
            getStreams: () => [],
            getAllStreams: () => [],
            getStream: () => null,
            getStat: () => null,
            clearStreams: vi.fn(),
            addStreams: vi.fn(),
            getDiveSourceRecords: () => diveSourceRecords,
            setDiveSourceRecords: vi.fn((records: ReturnType<ActivityInterface['getDiveSourceRecords']>) => {
                diveSourceRecords = records;
            }),
        } as unknown as ActivityInterface;
    };

    const createEvent = (id: string, activities: ActivityInterface[], name = 'Event'): EventInterface => ({
        name,
        getActivities: () => activities,
        getID: () => id,
        isMerge: false
    } as unknown as EventInterface);

    const mockActivity = createActivity('act1');
    const mockEvent = createEvent('evt1', [mockActivity], 'Initial Event');

    beforeEach(async () => {
        mockUser.settings.chartSettings.showAllData = false;
        mockedShouldRenderIntensityZonesChart.mockReturnValue(false);
        routeData$ = new BehaviorSubject({ event: mockEvent });
        routeUserID = 'testUser';
        routeEventID = 'evt1';
        routeBenchmarkQuery = null;
        liveEventDetailsByRouteKey = new Map();

        mockActivatedRoute = {
            data: routeData$,
            snapshot: {
                paramMap: {
                    get: (key: string) => {
                        if (key === 'userID') return routeUserID;

                        if (key === 'eventID') return routeEventID;

                        return null;
                    }
                },
                queryParamMap: {
                    get: (key: string) => {
                        if (key === 'benchmark') return routeBenchmarkQuery;

                        return null;
                    }
                }
            }
        };

        mockAuthService = {
            user$: of(mockUser)
        };

        mockUserService = {
            getUserChartDataTypesToUse: vi.fn().mockReturnValue(['speed'])
        };

        mockActivitySelectionService = {
            selectedActivities: {
                clear: vi.fn(),
                select: vi.fn(),
                isSelected: vi.fn().mockReturnValue(true),
                deselect: vi.fn(),
                changed: {
                    asObservable: () => of({ source: { selected: [] } }),
                    pipe: () => of({ source: { selected: [] } })
                }
            }
        };

        mockSnackBar = { open: vi.fn() };
        mockBottomSheet = { open: vi.fn() };
        mockEventService = {
            getEventDetailsLive: vi.fn((_user: User, eventID: string) => {
                const routeKey = `${_user.uid}:${eventID}`;

                if (!liveEventDetailsByRouteKey.has(routeKey)) {
                    liveEventDetailsByRouteKey.set(routeKey, new Subject<EventInterface | null>());
                }

                return liveEventDetailsByRouteKey.get(routeKey)!.asObservable();
            }),
            getEventActivitiesAndSomeStreams: vi.fn(() => of(mockEvent)),
        };

        mockThemeService = {
            appTheme: signal(AppThemes.Normal),
            getAppTheme: () => of(AppThemes.Normal),

        };

        mockRouter = { navigate: vi.fn().mockResolvedValue(true) };
        mockLoggerService = { log: vi.fn(), error: vi.fn() };
        mockPerformanceCurveDataService = {
            getAvailability: vi.fn().mockReturnValue({
                hasPowerCurve: false,
                hasDurability: false,
                durabilityOutputUnavailable: false,
                hasCadencePower: false,
                hasAny: false,
            }),
        };
        mockBenchmarkFlowService = {
            openBenchmarkEntry: vi.fn().mockResolvedValue(undefined),
            openBenchmarkReport: vi.fn().mockResolvedValue(undefined),
        };

        mockTrainingImpactService = {
            watch: vi.fn(() => of({ status: 'ready', formPoints: [] })),
        };

        await TestBed.configureTestingModule({
            imports: [DetailLoadStatusComponent],
            declarations: [EventCardComponent],
            providers: [
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: AppAuthService, useValue: mockAuthService },
                { provide: AppAnalyticsService, useValue: { logOwnedResultView: vi.fn().mockReturnValue(true) } },
                { provide: AppUserService, useValue: mockUserService },
                { provide: AppActivitySelectionService, useValue: mockActivitySelectionService },
                { provide: MatSnackBar, useValue: mockSnackBar },
                { provide: MatBottomSheet, useValue: mockBottomSheet },
                { provide: AppThemeService, useValue: mockThemeService },
                { provide: Router, useValue: mockRouter },
                { provide: LoggerService, useValue: mockLoggerService },
                { provide: AppEventService, useValue: mockEventService },
                { provide: ShellNavigationEffectsService, useFactory: () => ({
                    isRestoringWorkspaceDetail: vi.fn().mockReturnValue(true), reportWorkspaceDetail: vi.fn().mockReturnValue(true),
                }) },
                { provide: AppHapticsService, useValue: { selection: vi.fn() } },
                { provide: PerformanceCurveDataService, useValue: mockPerformanceCurveDataService },
                { provide: AppBenchmarkFlowService, useValue: mockBenchmarkFlowService },
                { provide: TrainingImpactService, useValue: mockTrainingImpactService },
            ],
            schemas: [NO_ERRORS_SCHEMA]
        })
            .compileComponents();
    });

    beforeEach(() => {
        vi.mocked(getUserChartDataTypesToUse).mockImplementation(user => mockUserService.getUserChartDataTypesToUse(user));
        fixture = TestBed.createComponent(EventCardComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('asks for a verified Activity record and reports a deleted restore target without hydrating', () => {
        fixture.destroy();
        const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
        routeUserID = mockUser.uid;
        mockActivatedRoute.snapshot.data = { progressiveDetails: true };
        mockActivatedRoute.paramMap = of(convertToParamMap({ userID: routeUserID, eventID: routeEventID }));
        mockAuthService.authState$ = of(mockUser);

        try {
            mockEventService.attachStreamsToEventWithActivities = vi.fn();
            fixture = TestBed.createComponent(EventCardComponent);
            fixture.detectChanges();
            const options = mockEventService.getEventDetailsLive.mock.lastCall[2];
            expect(options.waitForServer).toBe(true);
            options.onEvent(null);
            liveEventDetailsByRouteKey.get(routeUserID + ':' + routeEventID)!.next(null);
            const workspace = TestBed.inject(ShellNavigationEffectsService);
            expect(workspace.reportWorkspaceDetail).toHaveBeenCalledExactlyOnceWith('activities', routeUserID, routeEventID, false);
            expect(mockEventService.attachStreamsToEventWithActivities).not.toHaveBeenCalled();
        } finally { native.mockRestore(); }
    });

    it('opens the private activity summary while the source loads and retries without restarting Firestore', () => {
        fixture.destroy();
        routeUserID = mockUser.uid;
        mockActivatedRoute.snapshot.data = { progressiveDetails: true };
        mockActivatedRoute.paramMap = of(convertToParamMap({ userID: routeUserID, eventID: routeEventID }));
        mockAuthService.authState$ = of(mockUser);
        const source = new Subject<EventInterface>();
        const record = Object.assign(mockEvent, { name: 'Evening run', getStat: () => null });
        mockEventService.attachStreamsToEventWithActivities = vi.fn()
            .mockReturnValueOnce(source).mockReturnValueOnce(of(record));
        fixture = TestBed.createComponent(EventCardComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();

        expect(component.privateLoadState()).toBe('record');
        const progress = TestBed.inject(RouteProgressService);
        expect(progress.waitingForDestination()).toBe(true);
        const options = mockEventService.getEventDetailsLive.mock.lastCall[2];
        options.onEvent(record);
        liveEventDetailsByRouteKey.get(routeUserID + ':' + routeEventID)!.next(record);
        fixture.detectChanges();

        expect(component.privateSummary()?.name).toBe('Evening run');
        expect(component.event()).toBeNull();
        expect(component.privateLoadState()).toBe('source');
        expect(progress.waitingForDestination()).toBe(false);
        expect(mockTrainingImpactService.watch).toHaveBeenCalledWith(mockUser.uid, [record]);
        const summary = fixture.nativeElement.querySelector('app-event-summary');
        expect(summary).not.toBeNull();
        const panel = fixture.nativeElement.querySelector('app-detail-load-status');
        expect(panel.textContent).toContain('Loading map and charts');

        source.error(new Error('File unavailable'));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-event-summary')).toBe(summary);
        expect(fixture.nativeElement.querySelector('app-detail-load-status')).toBe(panel);
        expect(panel.textContent).toContain('Could not load the activity map and charts');
        expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
        panel.querySelector('button').click();
        expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
        fixture.detectChanges();
        expect(component.privateLoadState()).toBe('ready');
        expect(fixture.nativeElement.querySelector('app-event-summary')).toBe(summary);
        expect(component.event()?.name).toBe('Evening run');
        expect(mockEventService.getEventDetailsLive).toHaveBeenCalledTimes(2);
        expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledTimes(2);
        expect(mockEventService.attachStreamsToEventWithActivities.mock.calls[1][6]).toEqual({
            metadataCacheTtlMs: 0, bypassCachedBytes: true,
        });
    });

    it.each([
        { viewOwner: 'testUser', candidateOwner: 'testUser', candidateID: 'evt1', expected: true },
        { viewOwner: 'other-owner', candidateOwner: 'other-owner', candidateID: 'evt1', expected: false },
        { viewOwner: 'testUser', candidateOwner: 'other-owner', candidateID: 'evt1', expected: false },
        { viewOwner: 'testUser', candidateOwner: 'testUser', candidateID: 'other-event', expected: false },
    ])('only previews a row from the signed-in owner and matching activity ($viewOwner, $candidateOwner, $candidateID)', ({
        viewOwner, candidateOwner, candidateID, expected,
    }) => {
        fixture.destroy();
        routeUserID = viewOwner;
        const preview = createEvent(candidateID, []);
        mockActivatedRoute.snapshot.data = { progressiveDetails: true };
        mockActivatedRoute.paramMap = of(convertToParamMap({ userID: routeUserID, eventID: routeEventID }));
        mockAuthService.authState$ = of(mockUser);
        mockRouter.currentNavigation = () => ({ extras: { info: { ownerID: candidateOwner, activityPreview: preview } } });
        fixture = TestBed.createComponent(EventCardComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();

        expect(component.summaryPreview()).toBe(expected ? preview : null);
        expect(fixture.nativeElement.querySelector('app-page-header')).toBeNull();
        liveEventDetailsByRouteKey.get(routeUserID + ':' + routeEventID)!
            .error(Object.assign(new Error('Permission denied'), { code: 'permission-denied' }));
        fixture.detectChanges();
        expect(component.summaryPreview()).toBeNull();
        expect(TestBed.inject(RouteProgressService).waitingForDestination()).toBe(false);
        expect(fixture.nativeElement.textContent).toContain('This activity is unavailable.');
    });

    it('counts a loaded owned result once per view and excludes shared or incomplete recordings', () => {
        const log = TestBed.inject(AppAnalyticsService).logOwnedResultView;
        component.currentUser.set({ ...mockUser, acceptedTrackingPolicy: true } as typeof mockUser);
        const recording = { ...mockEvent, originalFile: { path: 'original.fit' } } as AppEventInterface;
        component.isPublicShare.set(true);
        component.event.set(recording);
        fixture.detectChanges();
        expect(log).not.toHaveBeenCalled();
        component.isPublicShare.set(false);
        fixture.detectChanges();
        component.event.set({ ...recording });
        fixture.detectChanges();
        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(mockUser.uid, 'recorded_workout_opened');
        component.event.set({ ...recording, getID: () => 'other' });
        fixture.detectChanges();
        component.event.set({ ...recording, toolSource: 'tools/compare', isMerge: true });
        fixture.detectChanges();
        expect(log).toHaveBeenCalledTimes(1);
        component.event.set({ ...component.event()!, getActivities: () => [mockActivity, mockActivity] });
        fixture.detectChanges();
        expect(log).toHaveBeenCalledTimes(1);
        const report = { referenceId: 'a', testId: 'b' } as BenchmarkResult;
        component.event.set({ ...component.event()!, benchmarkResult: { ...report, requiresRegeneration: true } });
        fixture.detectChanges();
        expect(log).toHaveBeenCalledTimes(1);
        routeBenchmarkQuery = '1';
        component.event.set({ ...component.event()!, benchmarkResult: report });
        fixture.detectChanges();
        expect(log).toHaveBeenCalledTimes(1);
        routeBenchmarkQuery = null;
        component.event.set({ ...component.event()! });
        fixture.detectChanges();
        expect(log).toHaveBeenLastCalledWith(mockUser.uid, 'comparison_result_opened');
    });

    it('invalidates interval focus when watches or events change, without reviving old selections', () => {
        vi.spyOn(component, 'canFocusSwimCharts').mockReturnValue(true);
        const activity = component.event()!.getActivities()[0];
        component.selectedActivitiesInstant.set([activity]); component.selectedActivitiesDebounced.set([activity]);
        const focus = { key: '1', label: 'Interval 1', activity, startTime: 0, endTime: 1000 };
        component.onSwimIntervalFocus(focus); fixture.detectChanges();
        expect(component.swimChartFocus()).toBe(focus);
        component.onSwimIntervalFocusCleared({ ...focus });
        expect(component.swimChartFocus()).toBe(focus);
        component.selectedActivitiesInstant.set([]); fixture.detectChanges();
        expect(component.swimChartFocus()).toBeNull();
        component.selectedActivitiesInstant.set([activity]); fixture.detectChanges();
        expect(component.swimChartFocus()).toBeNull();
        component.onSwimIntervalFocus(focus); fixture.detectChanges();
        component.event.set({ ...component.event()!, getID: () => 'new-event' }); fixture.detectChanges();
        expect(component.swimChartFocus()).toBeNull();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('builds owner-only Training impact state without exposing it to public viewers', () => {
        expect(component.isOwner()).toBe(true);
        expect(component.trainingImpact()?.availability).toBe('missing-tss');
        expect(mockTrainingImpactService.watch).toHaveBeenCalledWith('testUser', [component.event()]);
        const impact = fixture.nativeElement.querySelector('app-training-impact') as HTMLElement;
        expect(impact.hasAttribute('after-summary')).toBe(true);
        expect(impact.getAttribute('variant')).toBe('strip');
        expect(impact.hasAttribute('after-stats')).toBe(false);

        component.targetUserID.set('another-user');
        fixture.detectChanges();

        expect(component.isOwner()).toBe(false);
        expect(component.trainingImpact()).toBeNull();
        expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();
    });

    it('shows updating before the owner impact stream initializes', () => {
        const initialFixture = TestBed.createComponent(EventCardComponent);
        const initialComponent = initialFixture.componentInstance;
        initialComponent.currentUser.set(mockUser);
        initialComponent.targetUserID.set(mockUser.uid);
        initialComponent.event.set(mockEvent as AppEventInterface);

        expect(initialComponent.trainingImpact()).toMatchObject({
            availability: 'updating', message: 'Updating Training impact…', impact: null,
        });
        initialFixture.destroy();
    });

    it('keeps owner hydration in updating and removes impact immediately when ownership changes', () => {
        const snapshots$ = new Subject<TrainingImpactSnapshotState>();
        mockTrainingImpactService.watch.mockReturnValueOnce(snapshots$.asObservable());
        component.event.set(createEvent('loading', []) as AppEventInterface);
        fixture.detectChanges();
        snapshots$.next({ status: 'private', formPoints: null });
        fixture.detectChanges();
        expect(component.trainingImpact()).toMatchObject({
            availability: 'updating', message: 'Updating Training impact…', impact: null,
        });
        expect(fixture.nativeElement.querySelector('app-training-impact')).not.toBeNull();

        snapshots$.next({ status: 'ready', formPoints: [] });
        fixture.detectChanges();
        expect(component.trainingImpact()?.availability).toBe('missing-tss');
        component.currentUser.set(new User('other-user'));
        expect(component.trainingImpact()).toBeNull();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();
        expect(snapshots$.observed).toBe(false);
    });

    it.each([{ isMerge: true }, { mergeType: 'benchmark', isMerge: false }])('keeps benchmark HRV and regular charts while omitting performance charts and Training impact %j', classification => {
        mockTrainingImpactService.watch.mockClear();
        mockedShouldRenderIntensityZonesChart.mockClear();
        mockedShouldRenderIntensityZonesChart.mockReturnValue(true);
        mockPerformanceCurveDataService.getAvailability.mockClear();
        mockPerformanceCurveDataService.getAvailability.mockReturnValue({
            hasPowerCurve: true,
            hasDurability: false,
            durabilityOutputUnavailable: false,
            hasCadencePower: false,
            hasAny: true,
        });

        const streams = [
            new Stream(DataHeartRate.type, [130, 135, 138]),
            new Stream(XAxisTypes.Time, [0, 10, 20]),
        ];

        const activity: ActivityInterface = {
            ...mockActivity,
            getAllStreams: () => streams,
            getStream: type => streams.find(stream => stream.type === type),
            getStat: type => type === DataRRRMSSD.type ? new DataRRRMSSD(12) : null,
        };

        component.event.set({ ...mockEvent, ...classification, getActivities: () => [activity] } as AppEventInterface);
        component.selectedActivitiesInstant.set([activity]);
        component.selectedActivitiesDebounced.set([activity]);
        fixture.detectChanges();

        expect(component.trainingImpact()).toBeNull();
        expect(component.trainingImpactState().status).toBe('private');
        expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();
        expect(mockTrainingImpactService.watch).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('app-benchmark-rr')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-event-card-chart')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-event-performance-charts')).toBeNull();
        expect(fixture.nativeElement.querySelector('.event-charts-summary-wrapper')).toBeNull();
        expect(mockedShouldRenderIntensityZonesChart).not.toHaveBeenCalled();
        expect(mockPerformanceCurveDataService.getAvailability).not.toHaveBeenCalled();
    });

    it.each([{ isMerge: false }, { isMerge: true, mergeType: 'multi' }])('shows HRV, performance charts, and Training impact for ordinary and sequential events %j', classification => {
        mockTrainingImpactService.watch.mockClear();
        component.event.set({ ...mockEvent, ...classification } as AppEventInterface);
        mockedShouldRenderIntensityZonesChart.mockReturnValue(true);
        component.selectedActivitiesInstant.set([{
            ...mockActivity, getStat: type => type === DataRRRMSSD.type ? new DataRRRMSSD(12) : null,
        }]);
        fixture.detectChanges();
        expect(component.trainingImpact()?.availability).toBe('missing-tss');
        expect(mockTrainingImpactService.watch).toHaveBeenCalledWith('testUser', [component.event()]);
        expect(fixture.nativeElement.querySelector('app-training-impact')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-event-performance-charts')).not.toBeNull();
        expect(component.hasRRDataFlag()).toBe(true);
        expect(fixture.nativeElement.querySelector('app-benchmark-rr')).not.toBeNull();
    });

    it('shows ordinary HRV charts from original intervals even without saved HRV statistics', () => {
        const stream = new IBIStream([800, 800, 800], [800, 1600, 2400]);
        const readBeats = vi.spyOn(stream, 'getStreamDataByDuration');
        component.selectedActivitiesInstant.set([{ ...mockActivity, getAllStreams: () => [stream] }]);
        fixture.detectChanges();
        expect(component.isBenchmark()).toBe(false);
        expect(component.hasRRDataFlag()).toBe(true);
        expect(fixture.nativeElement.querySelector('app-benchmark-rr')).not.toBeNull();
        expect(readBeats).not.toHaveBeenCalled();
    });

    it('does not mount an empty HRV panel when the selected activity has no HRV', () => {
        expect(component.hasRRDataFlag()).toBe(false);
        expect(fixture.nativeElement.querySelector('app-benchmark-rr')).toBeNull();
    });

    it('should initialize event from route data as signal', () => {
        expect(component.event()).toBe(mockEvent);
        expect(mockActivitySelectionService.selectedActivities.clear).toHaveBeenCalled();
        expect(mockActivitySelectionService.selectedActivities.select).toHaveBeenCalled();
        expect(mockEventService.getEventDetailsLive).toHaveBeenCalledTimes(1);
        expect(mockedShouldRenderIntensityZonesChart).toHaveBeenCalled();
        expect(mockPerformanceCurveDataService.getAvailability).toHaveBeenCalled();
    });

    it('should apply live event updates for matching activity IDs', () => {
        const liveUpdatedEvent = createEvent('evt1', [createActivity('act1')], 'Live Updated Event');

        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(liveUpdatedEvent);

        expect(component.event()).toBe(liveUpdatedEvent);
        expect(component.event()?.name).toBe('Live Updated Event');
    });

    it('keeps the map mounted when sharing changes reuse the current live activity', () => {
        const startDate = new Date('2026-01-01T10:00:00Z');
        const endDate = new Date('2026-01-01T10:00:02Z');

        const activity = EventImporterJSON.getActivityFromJSON({
            startDate: +startDate, endDate: +endDate, type: ActivityTypes.Running,
            name: '', powerMeter: false, trainer: false, creator: { name: 'Watch', devices: [] },
            stats: {}, laps: [], streams: [], intensityZones: [], events: [],
        }).setID('act1');

        activity.addStreams([
            new Stream(DataLatitudeDegrees.type, [60, 60.001, 60.002]),
            new Stream(DataLongitudeDegrees.type, [24, 24.001, 24.002]),
        ]);
        component.event.set(createEvent('evt1', [activity]) as AppEventInterface);
        component.selectedActivitiesInstant.set([activity]);
        component.selectedActivitiesDebounced.set([activity]);
        fixture.detectChanges();
        const map = fixture.nativeElement.querySelector('app-event-card-map');
        expect(map).not.toBeNull();

        for (const privacy of ['public', 'private']) {
            const liveEvent = { ...createEvent('evt1', [activity]), privacy } as AppEventInterface;
            liveEventDetailsByRouteKey.get('testUser:evt1')?.next(liveEvent);
            fixture.detectChanges();

            expect(component.event()?.privacy).toBe(privacy);
            expect(component.hasPositionsFlag()).toBe(true);
            expect(fixture.nativeElement.querySelector('app-event-card-map')).toBe(map);
            expect(component.selectedActivitiesDebounced()).toEqual([activity]);
            expect(mockEventService.getEventActivitiesAndSomeStreams).not.toHaveBeenCalled();
        }
    });

    it('should trigger one full refresh when live activity IDs mismatch', async () => {
        const liveMismatchedEvent = createEvent('evt1', [createActivity('act2')], 'Live Mismatch Event');
        const refreshedEvent = createEvent('evt1', [createActivity('act1')], 'Refreshed Event');
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValue(of(refreshedEvent));

        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(liveMismatchedEvent);
        await Promise.resolve();
        await Promise.resolve();

        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledTimes(1);
        expect(component.event()).toBe(refreshedEvent);
    });

    it.each([false, true])('keeps the latest stable-ID source update during a refresh (already fetched: %s)', async alreadyFetched => {
        const version = (generation: string, name: string) => ({
            ...createEvent('evt1', [createActivity('act1')], name),
            originalFile: { path: 'original.fit', generation, startDate: new Date(0) },
        }) as AppEventInterface;

        component.event.set(version('1', 'Old source'));
        const loading$ = new Subject<AppEventInterface>();
        const latest = version('3', 'Latest source');
        mockEventService.getEventActivitiesAndSomeStreams
            .mockReturnValueOnce(loading$).mockReturnValueOnce(of(latest));

        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(version('2', 'First update'));
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(latest);
        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledTimes(1);
        loading$.next(version(alreadyFetched ? '3' : '2', 'First refresh'));
        loading$.complete();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledTimes(alreadyFetched ? 1 : 2);
        expect(component.event()?.name).toBe('Latest source');
        expect(component.selectedActivitiesInstant().map(activity => activity.getID())).toEqual(['act1']);
    });

    it('does not apply an old account refresh after navigating to another account', async () => {
        const loading$ = new Subject<AppEventInterface>();
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValueOnce(loading$);
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(createEvent('evt1', [createActivity('act2')]));
        const otherAccountEvent = createEvent('evt1', [createActivity('act1')], 'Other account');
        routeUserID = 'otherUser';
        routeData$.next({ event: otherAccountEvent });
        loading$.next(createEvent('evt1', [createActivity('act1')], 'Old account refresh'));
        loading$.complete();
        await Promise.resolve();
        await Promise.resolve();

        expect(component.event()).toBe(otherAccountEvent);
        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledTimes(1);
    });

    it.each([{ selectedIDs: ['act2'] }, { selectedIDs: [] }])('keeps the selection changed to $selectedIDs during a source refresh', async ({ selectedIDs }) => {
        const activities = [createActivity('act1'), createActivity('act2')];

        const version = (generation: string, legs: ActivityInterface[]) => ({
            ...createEvent('evt1', legs),
            originalFile: { path: 'original.fit', generation, startDate: new Date(0) },
        }) as AppEventInterface;

        component.event.set(version('1', activities));
        component.selectedActivitiesInstant.set(activities);
        const loading$ = new Subject<AppEventInterface>();
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValueOnce(loading$);
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(version('2', activities));

        component.selectedActivitiesInstant.set(activities.filter(activity => selectedIDs.includes(activity.getID())));
        const refreshedActivities = [createActivity('act1'), createActivity('act2')];
        loading$.next(version('2', refreshedActivities));
        loading$.complete();
        await Promise.resolve();
        await Promise.resolve();

        expect(component.selectedActivitiesInstant()).toEqual(
            refreshedActivities.filter(activity => selectedIDs.includes(activity.getID())),
        );
    });

    it('requests HR on full refresh even when HR charts are disabled', async () => {
        mockUser.settings.chartSettings.showAllData = false;
        mockUserService.getUserChartDataTypesToUse.mockReturnValue([]);
        const refreshedEvent = createEvent('evt1', [createActivity('act1')], 'Refreshed Event');
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValue(of(refreshedEvent));
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(createEvent('evt1', [createActivity('act2')]));
        await Promise.resolve();
        await Promise.resolve();
        const types = mockEventService.getEventActivitiesAndSomeStreams.mock.calls[0][2];
        expect(types.filter((type: string) => type === DataHeartRate.type)).toHaveLength(1);
    });

    it('should request stamina streams during full refresh when show all chart data is enabled', async () => {
        mockUser.settings.chartSettings.showAllData = true;
        const liveMismatchedEvent = createEvent('evt1', [createActivity('act2')], 'Live Mismatch Event');
        const refreshedEvent = createEvent('evt1', [createActivity('act1')], 'Refreshed Event');
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValue(of(refreshedEvent));

        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(liveMismatchedEvent);
        await Promise.resolve();
        await Promise.resolve();

        const streamTypes = mockEventService.getEventActivitiesAndSomeStreams.mock.calls[0][2];
        expect(streamTypes).toContain(DataStamina.type);
        expect(streamTypes).toContain(DataPotentialStamina.type);
    });

    it('should preserve selected activity IDs on live updates', () => {
        const activityA = createActivity('act-a');
        const activityB = createActivity('act-b');
        const initialEvent = createEvent('evt1', [activityA, activityB], 'Initial Multi Event');
        component.event.set(initialEvent as any);
        component.selectedActivitiesInstant.set([activityB]);
        component.selectedActivitiesDebounced.set([activityB]);

        const liveUpdatedEvent = createEvent('evt1', [createActivity('act-a'), createActivity('act-b')], 'Live Multi Event');
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(liveUpdatedEvent);

        expect(component.selectedActivitiesInstant().map((activity) => activity.getID())).toEqual(['act-b']);
    });

    it('should restart live sync when route eventID changes', () => {
        const secondRouteEvent = createEvent('evt2', [createActivity('act-2')], 'Second Event');
        routeEventID = 'evt2';
        routeData$.next({ event: secondRouteEvent });

        expect(mockEventService.getEventDetailsLive).toHaveBeenCalledTimes(2);
        expect(mockEventService.getEventDetailsLive).toHaveBeenNthCalledWith(2, expect.any(User), 'evt2');

        const staleEventUpdate = createEvent('evt1', [createActivity('act-1')], 'Stale Event Update');
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(staleEventUpdate);
        expect(component.event()?.getID()).toBe('evt2');

        const liveUpdatedSecondEvent = createEvent('evt2', [createActivity('act-2')], 'Live Updated Event 2');
        liveEventDetailsByRouteKey.get('testUser:evt2')?.next(liveUpdatedSecondEvent);
        expect(component.event()).toBe(liveUpdatedSecondEvent);
    });

    it('should restart live sync when route userID changes for the same eventID', () => {
        const sameEventDifferentUser = createEvent('evt1', [createActivity('act-shared')], 'Shared Event');
        routeUserID = 'otherUser';
        routeData$.next({ event: sameEventDifferentUser });

        expect(mockEventService.getEventDetailsLive).toHaveBeenCalledTimes(2);
        expect(mockEventService.getEventDetailsLive).toHaveBeenNthCalledWith(2, expect.any(User), 'evt1');

        const staleOldUserUpdate = createEvent('evt1', [createActivity('act-legacy')], 'Old User Live Update');
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(staleOldUserUpdate);
        expect(component.event()?.name).toBe('Shared Event');

        const activeUserLiveUpdate = createEvent('evt1', [createActivity('act-shared')], 'New User Live Update');
        liveEventDetailsByRouteKey.get('otherUser:evt1')?.next(activeUserLiveUpdate);
        expect(component.event()).toBe(activeUserLiveUpdate);
    });

    it('should not restart live sync when route data re-emits for the same userID and eventID', () => {
        const duplicateEmissionEvent = createEvent('evt1', [createActivity('act1')], 'Duplicate Emission Event');
        routeData$.next({ event: duplicateEmissionEvent });

        expect(mockEventService.getEventDetailsLive).toHaveBeenCalledTimes(1);
    });

    it('should consume the benchmark query once and then open the owned report from event details', async () => {
        routeBenchmarkQuery = '1';

        const comparisonEvent = createEvent('evt1', [
            createActivity('act-a'),
            createActivity('act-b'),
        ], 'Tool Comparison');

        Object.assign(comparisonEvent, { toolSource: 'tools/compare' });

        routeData$.next({ event: comparisonEvent });
        routeData$.next({ event: comparisonEvent });

        expect(mockRouter.navigate).toHaveBeenCalledExactlyOnceWith([], {
            relativeTo: mockActivatedRoute, queryParams: { benchmark: null }, queryParamsHandling: 'merge',
            preserveFragment: true, replaceUrl: true,
        });
        expect(mockBenchmarkFlowService.openBenchmarkEntry).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(mockBenchmarkFlowService.openBenchmarkEntry).toHaveBeenCalledTimes(1));
        expect(mockBenchmarkFlowService.openBenchmarkEntry).toHaveBeenCalledWith(expect.objectContaining({
            event: comparisonEvent,
            user: mockUser,
            comparisonOwnerUid: mockUser.uid,
            hydrateStreamsForGeneration: true,
        }));
    });

    it('does not open a report when the one-shot query navigation is cancelled', async () => {
        routeBenchmarkQuery = '1';
        mockRouter.navigate.mockResolvedValueOnce(false);
        const comparisonEvent = createEvent('evt1', [createActivity('act-a'), createActivity('act-b')], 'Comparison');

        routeData$.next({ event: comparisonEvent });
        await fixture.whenStable();

        expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
        expect(mockBenchmarkFlowService.openBenchmarkEntry).not.toHaveBeenCalled();
    });

    it('should not pass a 3+ activity initial selection when auto-opening benchmark flow', async () => {
        routeBenchmarkQuery = '1';

        const comparisonEvent = createEvent('evt1', [
            createActivity('act-a'),
            createActivity('act-b'),
            createActivity('act-c'),
        ], 'Multi-activity Tool Comparison');

        routeData$.next({ event: comparisonEvent });

        await vi.waitFor(() => expect(mockBenchmarkFlowService.openBenchmarkEntry).toHaveBeenCalledTimes(1));
        const config = mockBenchmarkFlowService.openBenchmarkEntry.mock.calls[0][0];
        expect(config).not.toHaveProperty('initialSelection');
        expect(config.event).toBe(comparisonEvent);
        expect(config.hydrateStreamsForGeneration).toBe(true);
    });

    it('should auto-open an existing public comparison report without entering generation flow', () => {
        const referenceActivity = createActivity('act-a');
        const testActivity = createActivity('act-b');

        const savedResult = {
            referenceId: 'act-a',
            testId: 'act-b',
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            metrics: {
                gnss: {},
                streamMetrics: {},
            },
        };

        const comparisonEvent = {
            ...createEvent('evt1', [referenceActivity, testActivity], 'Public Tool Comparison'),
            benchmarkResults: {
                'act-a_act-b': savedResult,
            },
        } as any;

        routeData$.next({
            event: {
                event: comparisonEvent,
                user: null,
                publicShare: true,
                shareKind: 'comparison',
                openBenchmarkOnLoad: true,
            } as any,
        });

        expect(mockBenchmarkFlowService.openBenchmarkEntry).not.toHaveBeenCalled();
        expect(mockBenchmarkFlowService.openBenchmarkReport).toHaveBeenCalledWith(expect.objectContaining({
            event: comparisonEvent,
            user: undefined,
            result: savedResult,
            initialSelection: [referenceActivity, testActivity],
            allowRerun: false,
        }));
    });

    it('should omit signed-in non-owner users from public comparison reports', () => {
        const referenceActivity = createActivity('act-a');
        const testActivity = createActivity('act-b');

        const savedResult = {
            referenceId: 'act-a',
            testId: 'act-b',
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            metrics: {
                gnss: {},
                streamMetrics: {},
            },
        };

        const comparisonEvent = {
            ...createEvent('evt1', [referenceActivity, testActivity], 'Public Tool Comparison'),
            benchmarkResults: {
                'act-a_act-b': savedResult,
            },
        } as any;

        routeUserID = 'ownerUser';

        routeData$.next({
            event: {
                event: comparisonEvent,
                user: mockUser,
                publicShare: true,
                shareKind: 'comparison',
                openBenchmarkOnLoad: true,
            } as any,
        });

        expect(component.isOwner()).toBe(false);
        expect(mockBenchmarkFlowService.openBenchmarkReport).toHaveBeenCalledWith(expect.objectContaining({
            event: comparisonEvent,
            user: undefined,
            result: savedResult,
            allowRerun: false,
        }));
    });

    it('should pass the owner user into public comparison reports', () => {
        const referenceActivity = createActivity('act-a');
        const testActivity = createActivity('act-b');

        const savedResult = {
            referenceId: 'act-a',
            testId: 'act-b',
            timestamp: new Date('2026-01-01T00:00:00.000Z'),
            metrics: {
                gnss: {},
                streamMetrics: {},
            },
        };

        const comparisonEvent = {
            ...createEvent('evt1', [referenceActivity, testActivity], 'Public Tool Comparison'),
            benchmarkResults: {
                'act-a_act-b': savedResult,
            },
        } as any;

        routeUserID = 'testUser';

        routeData$.next({
            event: {
                event: comparisonEvent,
                user: mockUser,
                publicShare: true,
                shareKind: 'comparison',
                openBenchmarkOnLoad: true,
            } as any,
        });

        expect(component.isOwner()).toBe(true);
        expect(mockBenchmarkFlowService.openBenchmarkReport).toHaveBeenCalledWith(expect.objectContaining({
            event: comparisonEvent,
            user: mockUser,
            result: savedResult,
            allowRerun: false,
        }));
    });

    it('does not repopulate a revoked public Activity from an existing local live listener', () => {
        const activity = createEvent('evt1', [createActivity('act1')], 'Former public Activity');
        routeData$.next({ event: { event: activity, user: mockUser, publicShare: true, shareKind: 'event' } as any });
        routeData$.next({ event: { event: null, user: mockUser, publicShare: true, shareKind: 'event', loadError: 'unavailable' } as any });
        liveEventDetailsByRouteKey.get('testUser:evt1')?.next(activity);
        expect(component.event()).toBeNull();
        expect(component.loadError()).toBe('unavailable');
        expect(mockEventService.getEventActivitiesAndSomeStreams).not.toHaveBeenCalled();
    });

    it('should keep anonymous public shares read-only while using fallback display settings', () => {
        const publicEvent = createEvent('evt1', [createActivity('act-public')], 'Public Shared Event');
        routeUserID = 'ownerUser';

        routeData$.next({
            event: {
                event: publicEvent,
                user: null,
                publicShare: true,
                shareKind: 'event',
            } as any,
        });

        expect(component.displayUser()?.uid).toBe('ownerUser');
        expect(component.isOwner()).toBe(false);
    });

    it('should clear public share data when live sync loses access', () => {
        const publicEvent = createEvent('evt1', [createActivity('act-public')], 'Public Shared Event');
        routeUserID = 'ownerUser';

        routeData$.next({
            event: {
                event: publicEvent,
                user: null,
                publicShare: true,
                shareKind: 'event',
            } as any,
        });

        liveEventDetailsByRouteKey.get('ownerUser:evt1')?.error(new Error('permission-denied'));

        expect(component.event()).toBeNull();
        expect(component.loadError()).toBe('unavailable');
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        expect(mockSnackBar.open).not.toHaveBeenCalled();
    });

    it.each(['missing', 'permission-denied'])('does not restore a public share from a pending refresh after %s', async reason => {
        routeUserID = 'ownerUser';
        routeData$.next({ event: { event: createEvent('evt1', [createActivity('act1')]),
            user: null, publicShare: true, shareKind: 'event' } as any });
        const loading$ = new Subject<AppEventInterface>();
        mockEventService.getEventActivitiesAndSomeStreams.mockReturnValueOnce(loading$);
        const live$ = liveEventDetailsByRouteKey.get('ownerUser:evt1');
        live$?.next(createEvent('evt1', [createActivity('act2')]));
        live$?.next(createEvent('evt1', [createActivity('act3')]));

        if (reason === 'missing') live$?.next(null);
        else live$?.error(new Error(reason));
        expect(component.event()).toBeNull();

        loading$.next(createEvent('evt1', [createActivity('act2')]));
        loading$.complete();
        await Promise.resolve();
        await Promise.resolve();

        expect(component.event()).toBeNull();
        expect(component.loadError()).toBe(reason === 'missing' ? 'not_found' : 'unavailable');
        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledTimes(1);
        expect(mockEventService.getEventActivitiesAndSomeStreams).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'ownerUser' }),
            'evt1',
            expect.arrayContaining([DataIBI.type]),
            { requirePublic: true },
        );
    });

    it('should set targetUserID signal from route', () => {
        expect(component.targetUserID()).toBe('testUser');
    });

    it('should update currentUser signal from auth', () => {
        expect(component.currentUser()).toBe(mockUser);
    });

    it('should compute isOwner correctly', () => {
        // targetUserID is 'testUser' and currentUser.uid is 'testUser'
        expect(component.isOwner()).toBe(true);
    });

    it('should compute hasLapsFlag as false when no laps', () => {
        expect(component.hasLapsFlag()).toBe(false);
    });

    it('should compute hasJumpsFlag as false when no jumps', () => {
        expect(component.hasJumpsFlag()).toBe(false);
    });

    it('should compute hasSwimLengthsFlag as false when no swim lengths', () => {
        expect(component.hasSwimLengthsFlag()).toBe(false);
    });

    it('should compute hasIntensityZonesFlag as false when no zones', () => {
        expect(component.hasIntensityZonesFlag()).toBe(false);
    });

    it('should compute hasIntensityZonesFlag as false when data collapses to one zone', () => {
        mockedShouldRenderIntensityZonesChart.mockReturnValue(false);
        expect(component.hasIntensityZonesFlag()).toBe(false);
    });

    it('should compute hasPowerCurveFlag as false when no performance curve data exists', () => {
        expect(component.hasPowerCurveFlag()).toBe(false);
    });

    it('should compute hasPerformanceChartsFlag as false when intensity and power curve are both unavailable', () => {
        expect(component.hasPerformanceChartsFlag()).toBe(false);
    });

    it('exposes a dive profile only for selected diving activities with depth samples', () => {
        const depthStream = { type: DataDepth.type, getData: () => [0, 1.25, 2.5] };

        const divingActivity = {
            ...mockActivity,
            type: ActivityTypes.Mermaiding,
            getAllStreams: () => [depthStream],
        } as ActivityInterface;

        component.selectedActivitiesInstant.set([divingActivity]);
        fixture.detectChanges();

        expect(component.hasDiveProfileFlag()).toBe(true);
        expect(component.hasPerformanceChartsFlag()).toBe(false);
        expect(fixture.nativeElement.querySelector('app-event-dive-profile')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-event-performance-charts')).toBeNull();
    });

    it('pins the dive profile after performance and before ordinary Event Details charts', () => {
        mockPerformanceCurveDataService.getAvailability.mockReturnValue({
            hasPowerCurve: true,
            hasDurability: false,
            durabilityOutputUnavailable: false,
            hasCadencePower: false,
            hasAny: true,
        });
        const depthStream = { type: DataDepth.type, getData: () => [0, 1.25, 2.5] };
        const heartRateStream = { type: DataHeartRate.type, getData: () => [88, 82, 77] };
        const timeStream = { type: XAxisTypes.Time, getData: () => [0, 1, 2] };

        const divingActivity = {
            ...mockActivity,
            type: ActivityTypes.FreeDiving,
            getID: () => 'dive-1',
            getAllStreams: () => [depthStream, heartRateStream, timeStream],
            getStream: (type: string) => [depthStream, heartRateStream, timeStream]
                .find((stream) => stream.type === type),
        } as ActivityInterface;

        component.event.set({
            ...component.event(),
            isMerge: false,
            getActivities: () => [divingActivity],
        } as unknown as EventInterface);
        component.selectedActivitiesInstant.set([divingActivity]);
        component.selectedActivitiesDebounced.set([divingActivity]);

        fixture.detectChanges();

        const chartTags = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll(
            'app-event-dive-profile, app-event-performance-charts, app-event-card-chart',
        )).map((element) => element.tagName.toLowerCase());

        expect(chartTags).toEqual([
            'app-event-performance-charts',
            'app-event-dive-profile',
            'app-event-card-chart',
        ]);
    });

    it('should compute hasDurabilityFlag as false when no durability data exists', () => {
        expect(component.hasDurabilityFlag()).toBe(false);
    });

    it('does not render an empty performance area for missing durability output alone', () => {
        mockPerformanceCurveDataService.getAvailability.mockReturnValue({
            hasPowerCurve: false,
            hasDurability: false,
            durabilityOutputUnavailable: true,
            hasCadencePower: false,
            hasAny: true,
        });
        component.selectedActivitiesInstant.set([{ ...mockActivity }]);
        fixture.detectChanges();

        expect(component.hasDurabilityFlag()).toBe(false);
        expect(component.durabilityOutputUnavailableFlag()).toBe(true);
        expect(component.hasPerformanceChartsFlag()).toBe(false);
        expect(fixture.nativeElement.querySelector('app-event-performance-charts')).toBeNull();
    });

    it('should compute hasCadencePowerFlag as false when no cadence-power data exists', () => {
        expect(component.hasCadencePowerFlag()).toBe(false);
    });

    it('does not expose the performance area for historical strain evidence alone', () => {
        const threeDimensionalEvidence = {
            protocolVersion: 2,
            sourceFingerprint: 'three-dimensional-strain-v2:0000000000000001',
            activityType: ActivityTypes.Rowing,
            activityGroup: ActivityTypeGroups.WaterSportsGroup,
            eligibility: { eligible: true, reason: 'eligible' },
            input: {
                powerSampleCount: 3600,
                validPowerSampleCount: 3600,
                candidateDurationSeconds: 3600,
                recordedDurationSeconds: 3600,
                coverageRatio: 1,
                curvePointCount: 9,
                hasShortDuration: true,
                hasMediumDuration: true,
                hasLongDuration: true,
            },
            fit: {
                criticalPowerWatts: 250,
                wPrimeJoules: 20000,
                maximumPowerWatts: 1050,
                sampleCount: 9,
                rmseWatts: 4,
                normalizedRmse: 0.02,
                rSquared: 0.98,
                iterations: 24,
                converged: true,
            },
            evidence: {
                total: 12,
                criticalPower: 7,
                wPrime: 3,
                maximumPower: 2,
                endingWPrimeBalanceJoules: 15000,
                minimumWPrimeBalanceJoules: 12000,
            },
        };

        component.selectedActivitiesInstant.set([{
            ...mockActivity,
            type: ActivityTypes.Rowing,
            getStat: (type: string) => type === 'Three Dimensional Strain Evidence'
                ? { getValue: () => threeDimensionalEvidence }
                : null,
        } as ActivityInterface]);

        expect(component.hasPerformanceChartsFlag()).toBe(false);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).not.toContain('Power-system strain');
    });

    it('shows a historic power curve without promising strain reprocessing', () => {
        mockPerformanceCurveDataService.getAvailability.mockReturnValue({
            hasPowerCurve: true,
            hasDurability: false,
            hasCadencePower: false,
            hasAny: true,
        });
        component.selectedActivitiesInstant.set([{
            ...mockActivity,
            type: ActivityTypes.Rowing,
            getStat: (type: string) => type === DataPowerCurve.type
                ? { getValue: () => [{ duration: 5, power: 500 }] }
                : null,
        } as ActivityInterface]);

        expect(component.hasPowerCurveFlag()).toBe(true);
        expect(component.hasPerformanceChartsFlag()).toBe(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).not.toContain('Power-system strain');
    });

    it('should compute hasDevicesFlag as false when no devices', () => {
        expect(component.hasDevicesFlag()).toBe(false);
    });

    it('should compute hasPositionsFlag as false when no position data', () => {
        expect(component.hasPositionsFlag()).toBe(false);
    });

    it('should compute hasChartDataFlag as false when selected activities have no chartable streams', () => {
        expect(component.hasChartDataFlag()).toBe(false);
        expect(fixture.nativeElement.querySelector('app-event-card-chart')).toBeNull();
    });

    it('should get theme signals from theme service', () => {
        expect(component.darkTheme()).toBe(false);
    });

    describe('computed flags with activities that have data', () => {
        const activityWithData = {
            getID: () => 'act2',
            getStat: () => null,
            getAllStreams: () => [],
            getLaps: () => [{ type: 'Manual' }],
            getSwimLengths: () => [{
                index: 1,
                lapIndex: 1,
                startDate: new Date('2024-01-01T00:00:00.000Z'),
                endDate: new Date('2024-01-01T00:00:25.000Z'),
                type: 'active',
                distance: 25,
            }],
            getAllEvents: () => [{ timestamp: 75, jumpData: { distance: { getDisplayValue: () => '12', getDisplayUnit: () => 'm' } } }],
            intensityZones: [{ zone: 1 }],
            creator: { devices: [{ name: 'HRM' }], name: 'Device', swInfo: '' },
            hasPositionData: () => true
        } as unknown as ActivityInterface;

        const eventWithData = {
            getActivities: () => [activityWithData],
            getID: () => 'evt2',
            isMerge: false
        } as unknown as EventInterface;

        beforeEach(() => {
            mockedShouldRenderIntensityZonesChart.mockReturnValue(true);
            mockPerformanceCurveDataService.getAvailability.mockReturnValue({
                hasPowerCurve: true,
                hasDurability: true,
                hasCadencePower: true,
                hasAny: true,
            });
            routeEventID = 'evt2';
            routeData$.next({ event: eventWithData });

            // Recreate fixture with new data
            fixture = TestBed.createComponent(EventCardComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
        });

        it('should compute hasLapsFlag as true when laps exist', () => {
            expect(component.hasLapsFlag()).toBe(true);
        });

        it('should compute hasJumpsFlag as true when jumps exist', () => {
            expect(component.hasJumpsFlag()).toBe(true);
        });

        it('separates Jumps from Laps without leaving a divider when no jumps are selected', () => {
            const divider = fixture.nativeElement.querySelector('.event-jumps-divider') as HTMLElement;
            expect(divider.previousElementSibling?.tagName).toBe('APP-EVENT-CARD-LAPS');
            expect(divider.nextElementSibling?.tagName).toBe('APP-EVENT-CARD-JUMPS');

            component.selectedActivitiesInstant.set([{
                ...activityWithData,
                getID: () => 'without-jumps',
                getAllEvents: () => [],
            } as ActivityInterface]);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('.event-jumps-divider')).toBeNull();
            expect(fixture.nativeElement.querySelector('app-event-card-jumps')).toBeNull();
        });

        it('should compute hasSwimLengthsFlag as true when swim lengths exist', () => {
            expect(component.hasSwimLengthsFlag()).toBe(true);
        });

        it('should compute hasSwimLengthsFlag from selected activities only', () => {
            const activityWithoutSwimLengths = {
                ...activityWithData,
                getID: () => 'act-without-swim-lengths',
                getSwimLengths: () => [],
            } as unknown as ActivityInterface;

            component.event.set({
                ...eventWithData,
                getActivities: () => [activityWithData, activityWithoutSwimLengths],
            } as unknown as EventInterface);
            component.selectedActivitiesInstant.set([activityWithoutSwimLengths]);

            fixture.detectChanges();

            expect(component.hasSwimLengthsFlag()).toBe(false);
            expect(fixture.nativeElement.querySelector('app-event-card-swim-lengths')).toBeNull();
        });

        it('should compute hasLapsFlag from selected activities only', () => {
            const activityWithoutLaps = {
                ...activityWithData,
                getID: () => 'act-without-laps',
                getLaps: () => [],
            } as unknown as ActivityInterface;

            component.event.set({
                ...eventWithData,
                getActivities: () => [activityWithData, activityWithoutLaps],
            } as unknown as EventInterface);
            component.selectedActivitiesInstant.set([activityWithoutLaps]);

            fixture.detectChanges();

            expect(component.hasLapsFlag()).toBe(false);
            expect(fixture.nativeElement.querySelector('app-event-card-laps')).toBeNull();
        });

        it('should compute hasLapsFlag as false for a sole whole-activity duplicate', () => {
            const sessionEndOnlyActivity = {
                ...activityWithData,
                startDate: new Date(0),
                endDate: new Date(600_000),
                getDuration: () => new DataDuration(600),
                getLaps: () => [{
                    type: LapTypes.session_end,
                    startDate: new Date(0),
                    endDate: new Date(600_000),
                    getDuration: () => new DataDuration(600),
                }],
            } as unknown as ActivityInterface;

            const sessionEndOnlyEvent = {
                ...eventWithData,
                getActivities: () => [sessionEndOnlyActivity],
            } as unknown as EventInterface;

            routeData$.next({ event: sessionEndOnlyEvent });
            fixture = TestBed.createComponent(EventCardComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();

            expect(component.hasLapsFlag()).toBe(false);
        });

        it.each([
            { isMerge: true }, { hasBenchmark: true }, { benchmarkResults: { pair: {} } },
            { isMerge: false, mergeType: 'benchmark' },
        ])('keeps the comparison laps section available for whole-activity and missing laps: %j', flags => {
            const wholeActivity = {
                ...activityWithData,
                startDate: new Date(0), endDate: new Date(600_000),
                getSwimLengths: () => [],
                getDuration: () => new DataDuration(600),
                getLaps: () => [{
                    type: LapTypes.Unknown, startDate: new Date(0), endDate: new Date(600_000),
                    getDuration: () => new DataDuration(600),
                }],
            } as unknown as ActivityInterface;

            const noLaps = { ...wholeActivity, getID: () => 'no-laps', getLaps: () => [] } as ActivityInterface;
            component.event.set({ ...eventWithData, ...flags, getActivities: () => [wholeActivity, noLaps] } as EventInterface);
            component.selectedActivitiesInstant.set([wholeActivity, noLaps]);
            fixture.detectChanges();
            expect(component.hasLapsFlag()).toBe(true);
            expect(fixture.nativeElement.querySelector('app-event-card-laps')).not.toBeNull();

            component.selectedActivitiesInstant.set([noLaps]);
            expect(component.hasLapsFlag()).toBe(true);
            component.selectedActivitiesInstant.set([]);
            expect(component.hasLapsFlag()).toBe(false);
        });

        it.each(['none', 'whole-activity'])('shows swim intervals when original laps are %s', kind => {
            const activity = createSwimIntervalFixture();
            activity.getLaps().splice(0, kind === 'none' ? 2 : 1);
            component.selectedActivitiesInstant.set([activity]);
            fixture.detectChanges();
            expect(component.hasLapsFlag()).toBe(true);
            expect(fixture.nativeElement.querySelector('app-event-card-laps')).not.toBeNull();
            component.selectedActivitiesInstant.set([]);
            expect(component.hasLapsFlag()).toBe(false);
        });

        it('shows the lap section for a final session end segment with incomplete earlier lap data', () => {
            component.selectedActivitiesInstant.set([{
                ...activityWithData,
                startDate: new Date(0),
                endDate: new Date(600_000),
                getLaps: () => [{
                    type: LapTypes.session_end,
                    startDate: new Date(120_000),
                    endDate: new Date(600_000),
                }],
            } as unknown as ActivityInterface]);
            fixture.detectChanges();

            expect(component.hasLapsFlag()).toBe(true);
            expect(fixture.nativeElement.querySelector('app-event-card-laps')).not.toBeNull();
        });

        it('should compute hasIntensityZonesFlag as true when zones exist', () => {
            expect(component.hasIntensityZonesFlag()).toBe(true);
        });

        it('should compute hasDevicesFlag as true when devices exist', () => {
            expect(component.hasDevicesFlag()).toBe(true);
        });

        it('should compute hasPositionsFlag as true when position data exists', () => {
            expect(component.hasPositionsFlag()).toBe(true);
        });

        it('should render app-event-card-chart when selected activities have chartable streams', () => {
            const speedStream = {
                type: DataSpeed.type,
                getData: () => [3, 4, 5],
            };

            const timeStream = {
                type: XAxisTypes.Time,
                getData: () => [0, 10, 20],
            };

            const chartableActivity = {
                ...activityWithData,
                getID: () => 'activity-1',
                getAllStreams: () => [speedStream, timeStream],
                getStream: (type: string) => {
                    if (type === DataSpeed.type) {
                        return speedStream;
                    }
                    if (type === XAxisTypes.Time) {
                        return timeStream;
                    }
                    return null;
                },
            } as unknown as ActivityInterface;

            const chartableEvent = {
                ...eventWithData,
                getActivities: () => [chartableActivity],
            } as unknown as EventInterface;

            routeData$.next({ event: chartableEvent });
            fixture = TestBed.createComponent(EventCardComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
            component.selectedActivitiesInstant.set([chartableActivity]);
            component.selectedActivitiesDebounced.set([chartableActivity]);
            fixture.detectChanges();

            expect(component.hasChartDataFlag()).toBe(true);
            expect(fixture.nativeElement.querySelector('app-event-card-chart')).not.toBeNull();
        });

        it('keeps the normal chart visible for a diving activity with heart rate but no distance stream', () => {
            const previousXAxisType = mockUser.settings.chartSettings.xAxisType;
            mockUser.settings.chartSettings.xAxisType = XAxisTypes.Distance;

            try {
                const heartRateStream = {
                    type: DataHeartRate.type,
                    getData: () => [88, 82, 77, 72],
                };

                const timeStream = {
                    type: XAxisTypes.Time,
                    getData: () => [0, 1, 2, 3],
                };

                const divingActivity = {
                    ...activityWithData,
                    type: ActivityTypes.Diving,
                    getID: () => 'diving-activity-1',
                    getAllStreams: () => [heartRateStream, timeStream],
                    getStream: (type: string) => {
                        if (type === DataHeartRate.type) {
                            return heartRateStream;
                        }
                        if (type === XAxisTypes.Time) {
                            return timeStream;
                        }
                        return null;
                    },
                } as unknown as ActivityInterface;

                const chartableEvent = {
                    ...eventWithData,
                    getActivities: () => [divingActivity],
                } as unknown as EventInterface;

                routeData$.next({ event: chartableEvent });
                fixture = TestBed.createComponent(EventCardComponent);
                component = fixture.componentInstance;
                fixture.detectChanges();
                component.selectedActivitiesInstant.set([divingActivity]);
                component.selectedActivitiesDebounced.set([divingActivity]);
                fixture.detectChanges();

                expect(component.hasChartDataFlag()).toBe(true);
                expect(fixture.nativeElement.querySelector('app-event-card-chart')).not.toBeNull();
            } finally {
                mockUser.settings.chartSettings.xAxisType = previousXAxisType;
            }
        });

        it('marks Dive Profile time-series metrics as automatic ordinary-chart exclusions', () => {
            expect(component.diveProfileChartDataTypes).toEqual([
                DataDepth.type,
                DataDepthFeet.type,
                DataTemperature.type,
                DataHeartRate.type,
                DataNextStopDepth.type,
                DataNextStopTime.type,
                DataTimeToSurface.type,
                DataNoDecompressionLimit.type,
                DataCNSLoad.type,
                DataN2Load.type,
                DataAirTimeRemaining.type,
                DataPressureSAC.type,
                DataVolumeSAC.type,
                DataRMV.type,
                DataPO2.type,
                DataDiveAscentRate.type,
            ]);
        });

        it('should compute hasPowerCurveFlag as true when performance curve data exists', () => {
            expect(component.hasPowerCurveFlag()).toBe(true);
        });

        it('should compute hasDurabilityFlag as true when durability data exists', () => {
            expect(component.hasDurabilityFlag()).toBe(true);
        });

        it('should compute hasCadencePowerFlag as true when cadence-power data exists', () => {
            expect(component.hasCadencePowerFlag()).toBe(true);
        });

        it('should compute hasPerformanceChartsFlag as true when either chart is available', () => {
            expect(component.hasPerformanceChartsFlag()).toBe(true);
        });
    });

});
