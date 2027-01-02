import { map } from 'rxjs/operators';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MyTracksProgressComponent } from './progress/tracks.progress';
import { TracksComponent } from './tracks.component';
import { ChangeDetectorRef, NO_ERRORS_SCHEMA, PLATFORM_ID, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AppAuthService } from '../../authentication/app.auth.service';
import { Router } from '@angular/router';
import { AppEventService } from '../../services/app.event.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppFileService } from '../../services/app.file.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppUserService } from '../../services/app.user.service';
import { MapboxLoaderService } from '../../services/mapbox-loader.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { BrowserCompatibilityService } from '../../services/browser.compatibility.service';
import { LoggerService } from '../../services/logger.service';
import { MapStyleService } from '../../services/map-style.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { PolylineSimplificationService } from '../../services/polyline-simplification.service';
import { of, Subject } from 'rxjs';
import { ActivityTypes, AppThemes, DataPaceAvg, DataSpeedAvg, DataStartPosition, DateRanges } from '@sports-alliance/sports-lib';
import { CompatibleTrainingActivityTypes } from '@shared/activity-type-compatibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MaterialModule } from '../../modules/material.module';
import { MyTracksTripDetectionService } from '../../services/my-tracks-trip-detection.service';
import { MyTracksPolylineCacheService } from '../../services/my-tracks-polyline-cache.service';
import { TripLocationLabelService } from '../../services/trip-location-label.service';
import { PeekPanelComponent } from '../shared/peek-panel/peek-panel.component';
import { MyTracksTripsPanelComponent } from '../shared/my-tracks-trips-panel/my-tracks-trips-panel.component';
import { MapboxAutoResizeService } from '../../services/map/mapbox-auto-resize.service';
import { MapboxLayersControlService } from '../../services/map/mapbox-layers-control.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { By } from '@angular/platform-browser';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

const waitForAsyncWork = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const createStat = (value: number) => ({
  getValue: () => value
});

const buildActivityIdentitySignature = (activities: any[]) => (
  (activities || []).map((activity: any, activityIndex: number) => {
    const activityId = activity?.getID?.();

    if (activityId) {
      return `id:${activityId}`;
    }

    const activityType = typeof activity?.type === 'string' && activity.type.trim().length > 0
      ? activity.type
      : 'unknown';

    return `idx:${activityIndex}:type:${activityType}`;
  })
);

const createCompleteCachedTrackActivity = (overrides: Record<string, unknown> = {}) => ({
  activityId: 'activity-1',
  activityIndex: 0,
  coordinates: [[22.94, 40.64], [22.95, 40.65]],
  activityTypeValue: ActivityTypes.Running,
  activityTypeLabel: 'Running',
  durationValue: 3600,
  distanceValue: 10000,
  durationLabel: '01:00:00',
  distanceLabel: '10.0 km',
  effortLabel: 'Pace',
  effortDisplayLabel: '5:10 min/km',
  effortStatType: DataPaceAvg.type,
  jumpHeatPoints: [],
  ...overrides,
});

const createCachedEventPolylines = (
  trackActivities: any[],
  overrides: Record<string, unknown> = {},
) => ({
  activityCount: trackActivities.length,
  activityIdentitySignature: trackActivities.map((trackActivity: any, index: number) => (
    trackActivity.activityId
      ? `id:${trackActivity.activityId}`
      : `idx:${index}:type:${trackActivity.activityTypeValue ?? 'unknown'}`
  )),
  trackActivities,
  ...overrides,
});

const isCompleteCachedTrackActivity = (activity: any) => (
  !!activity
  && typeof activity.activityId === 'string'
  && activity.activityId.length > 0
  && Array.isArray(activity.coordinates)
  && activity.coordinates.length > 1
  && activity.coordinates.every((coordinate: number[]) =>
    Array.isArray(coordinate)
    && coordinate.length >= 2
    && Number.isFinite(coordinate[0])
    && Number.isFinite(coordinate[1])
  )
  && (typeof activity.activityTypeValue === 'string' || typeof activity.activityTypeValue === 'number')
  && typeof activity.activityTypeLabel === 'string'
  && typeof activity.durationLabel === 'string'
  && typeof activity.distanceLabel === 'string'
  && typeof activity.effortLabel === 'string'
  && typeof activity.effortDisplayLabel === 'string'
  && typeof activity.effortStatType === 'string'
  && Array.isArray(activity.jumpHeatPoints)
);

const createMockEvent = (eventId: string, startDateIso: string, latitudeDegrees: number, longitudeDegrees: number, activityType = ActivityTypes.Running) => {
  const startPositionStat = {
    getValue: () => ({ latitudeDegrees, longitudeDegrees })
  };

  const activity = {
    type: activityType,
    hasPositionData: () => true,
    getPositionData: () => [
      { latitudeDegrees, longitudeDegrees },
      { latitudeDegrees: latitudeDegrees + 0.01, longitudeDegrees: longitudeDegrees + 0.01 }
    ]
  };

  return {
    isMerge: false,
    startDate: Date.parse(startDateIso),
    getID: () => eventId,
    getStat: (type: string) => (type === DataStartPosition.type ? startPositionStat : undefined),
    addActivities: vi.fn(),
    getActivities: () => [activity],
  };
};

const createDetectedTrip = (overrides: Record<string, unknown> = {}) => ({
  tripId: 'trip-id',
  destinationId: 'destination-nepal',
  destinationVisitIndex: 1,
  destinationVisitCount: 1,
  isRevisit: false,
  eventIds: [],
  locationLabel: 'Nepal',
  startDate: new Date('2022-11-08T00:00:00Z'),
  endDate: new Date('2022-11-16T00:00:00Z'),
  activityCount: 7,
  centroidLat: 27.7172,
  centroidLng: 85.3240,
  bounds: {
    west: 84.9,
    east: 85.6,
    south: 27.5,
    north: 28.0,
  },
  ...overrides
});

const createTripDetectionResult = (overrides: {
  trips?: any[];
  homeArea?: any | null;
} = {}) => ({
  trips: overrides.trips || [],
  homeArea: overrides.homeArea ?? null,
});

const stubMediaQueryMatch = (matches: boolean): (() => void) => {
  const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches })),
  });

  return () => {
    if (matchMediaDescriptor) {
      Object.defineProperty(window, 'matchMedia', matchMediaDescriptor);
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }
  };
};

describe('TracksComponent', () => {
  let component: TracksComponent;
  let fixture: ComponentFixture<TracksComponent>;
  let mockAuthService: any;
  let mockUserService: any;
  let mockMapboxLoader: any;
  let mockThemeService: any;
  let mockEventService: any;
  let mockMap: any;
  let mockMapContainer: HTMLDivElement;
  let mockMapCanvas: HTMLCanvasElement;
  let mockMapNavigationControl: HTMLButtonElement;
  let mockMapStyleService: any;
  let mockUserSettingsQuery: any;
  let mockTripDetectionService: any;
  let mockTripLocationLabelService: any;
  let mockPolylineSimplificationService: any;
  let mockMyTracksPolylineCacheService: any;
  let mockMapboxLayersControlService: any;
  let mockMapLayersControlHandle: any;
  let mockHapticsService: any;

  const mockUser = {
    uid: 'user-1',
    settings: {
      myTracksSettings: {
        dateRange: DateRanges.thisWeek,
        activityTypes: []
      },
      mapSettings: {
        mapStyle: 'default',
        is3D: true,
      },
      unitSettings: {
        startOfTheWeek: 1
      }
    }
  };

  beforeEach(async () => {
    mockMapContainer = document.createElement('div');
    mockMapCanvas = document.createElement('canvas');
    mockMapNavigationControl = document.createElement('button');
    mockMapContainer.append(mockMapCanvas, mockMapNavigationControl);
    mockMap = {
      addControl: vi.fn(),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      getSource: vi.fn().mockReturnValue(null),
      getLayer: vi.fn().mockReturnValue(null),
      flyTo: vi.fn(),
      setStyle: vi.fn(),
      once: vi.fn().mockImplementation((event, cb) => {
        if (event === 'style.load') cb();
      }),
      isStyleLoaded: vi.fn().mockReturnValue(true),
      getTerrain: vi.fn().mockReturnValue(null),
      setTerrain: vi.fn(),
      easeTo: vi.fn(),
      setPitch: vi.fn(),
      remove: vi.fn(),
      off: vi.fn(),
      on: vi.fn(),
      queryRenderedFeatures: vi.fn().mockReturnValue([]),
      getContainer: vi.fn().mockReturnValue(mockMapContainer),
      getCanvas: vi.fn().mockReturnValue(mockMapCanvas),
      project: vi.fn().mockReturnValue({ x: 100, y: 120 }),
      getPitch: vi.fn().mockReturnValue(0),
      getBearing: vi.fn().mockReturnValue(0),
      fitBounds: vi.fn(),
      panTo: vi.fn(),
    };

    mockAuthService = {
      user$: of(mockUser)
    };

    mockUserService = {
      updateUserProperties: vi.fn().mockResolvedValue({})
    };

    mockMapboxLoader = {
      createMap: vi.fn().mockResolvedValue(mockMap),
      loadMapbox: vi.fn().mockResolvedValue({
        FullscreenControl: class { },
        NavigationControl: class { },
        ScaleControl: class { },
        LngLatBounds: class {
          extend = vi.fn();
        }
      })
    };

    mockThemeService = {
      getAppTheme: vi.fn().mockReturnValue(of(AppThemes.Dark)),
      appTheme: signal(AppThemes.Dark)
    };

    mockEventService = {
      getEventsBy: vi.fn().mockReturnValue(of([])),
      getEventDocumentsOnceBy: vi.fn().mockImplementation((...args: any[]) => mockEventService.getEventsBy(...args).pipe(map((events: any[]) => events.map(event => ({
        id: event.getID(), startDate: event.startDate, isMerge: event.isMerge,
        stats: { [DataStartPosition.type]: event.getStat?.(DataStartPosition.type)?.getValue() },
      }))))),
      getEventsOnceBy: vi.fn().mockImplementation((...args: any[]) => mockEventService.getEventsBy(...args)),
      getActivities: vi.fn().mockReturnValue(of([])),
      getActivitiesOnceByEvent: vi.fn().mockImplementation((...args: any[]) => mockEventService.getActivities(...args)),
      getActivitiesOnceByEventWithOptions: vi.fn().mockImplementation((...args: any[]) => mockEventService.getActivities(...args)),
      attachStreamsToEventWithActivities: vi.fn().mockImplementation((_user: unknown, event: any) => of(event))
    };

    mockMapStyleService = {
      resolve: vi.fn().mockReturnValue({ styleUrl: 'mapbox://styles/mapbox/standard', preset: 'day' }),
      isStandard: vi.fn().mockReturnValue(true),
      applyStandardPreset: vi.fn(),
      enforcePresetOnStyleEvents: vi.fn(),
      getSupportedStyleOptions: vi.fn().mockReturnValue([
        { value: 'default', label: 'Default' },
        { value: 'satellite', label: 'Satellite' },
        { value: 'outdoors', label: 'Outdoors' },
      ]),
      normalizeStyle: vi.fn().mockImplementation((value: string) => value || 'default'),
      adjustColorForTheme: vi.fn().mockReturnValue('#ffffff'),
      createSynchronizer: vi.fn().mockReturnValue({
        update: vi.fn()
      })
    };

    mockUserSettingsQuery = {
      myTracksSettings: signal({
        dateRange: DateRanges.thisWeek,
        activityTypes: []
      }),
      mapSettings: signal({
        mapStyle: 'default',
        is3D: true,
      }),
      updateMyTracksSettings: vi.fn(),
      updateMapSettings: vi.fn()
    };

    mockTripDetectionService = {
      detectTrips: vi.fn().mockReturnValue([]),
      detectTripsWithContext: vi.fn().mockReturnValue(createTripDetectionResult())
    };

    mockTripLocationLabelService = {
      resolveTripLocation: vi.fn().mockResolvedValue(null),
      resolveTripLocationFromCandidates: vi.fn().mockResolvedValue(null),
      resolveCountryName: vi.fn().mockResolvedValue(null),
    };

    mockPolylineSimplificationService = {
      simplifyVisvalingamWhyatt: vi.fn().mockImplementation((coordinates: number[][]) => ({
        coordinates,
        inputPointCount: coordinates?.length || 0,
        outputPointCount: coordinates?.length || 0,
        simplified: false
      }))
    };

    mockMyTracksPolylineCacheService = {
      resolveEventCacheKey: vi.fn().mockResolvedValue(null),
      getEventPolylines: vi.fn().mockResolvedValue(undefined),
      setEventPolylines: vi.fn().mockResolvedValue(undefined),
      deleteEventPolylines: vi.fn().mockResolvedValue(undefined),
      hasMatchingActivityIdentity: vi.fn().mockImplementation((activities: any[], cached: any, allowUnknownIdentity = false) => {
        if (!cached) {
          return false;
        }

        const signature = buildActivityIdentitySignature(activities || []);

        if (allowUnknownIdentity && signature.length === 0 && cached.activityCount > 0) {
          return true;
        }

        return cached.activityCount === signature.length
          && Array.isArray(cached.activityIdentitySignature)
          && cached.activityIdentitySignature.length === signature.length
          && cached.activityIdentitySignature.every((entry: string, index: number) => entry === signature[index]);
      }),
      hasCompleteTrackMetadata: vi.fn().mockImplementation((cached: any) => (
        Array.isArray(cached?.trackActivities)
        && Array.isArray(cached?.activityIdentitySignature)
        && cached.activityIdentitySignature.length === cached.activityCount
        && cached.trackActivities.every((trackActivity: any) => isCompleteCachedTrackActivity(trackActivity))
      )),
      extractTrackPolylines: vi.fn().mockImplementation((activities: any[]) => ({
        activityCount: activities?.length || 0,
        activityIdentitySignature: buildActivityIdentitySignature(activities || []),
        trackActivities: (activities || []).reduce((acc: any[], activity: any, activityIndex: number) => {
          if (!activity?.hasPositionData?.()) {
            return acc;
          }

          const coordinates = (activity.getPositionData?.() || []).map((position: any) => [
            position.longitudeDegrees,
            position.latitudeDegrees,
          ]);

          if (coordinates.length <= 1) {
            return acc;
          }

          acc.push({
            activityId: activity.getID?.() || null,
            activityIndex,
            coordinates,
            activityTypeValue: activity?.type ?? null,
            activityTypeLabel: typeof activity?.type === 'string' ? activity.type : 'Activity',
            durationValue: null,
            distanceValue: null,
            durationLabel: '-',
            distanceLabel: '-',
            effortLabel: null,
            effortDisplayLabel: '-',
            effortStatType: null,
            jumpHeatPoints: [],
          });

          return acc;
        }, []),
      })),
      resolveTrackPolylinesFromCache: vi.fn().mockImplementation((cached: any) => (
        (cached?.trackActivities || []).map((trackActivity: any) => ({
          activity: {
            getID: () => trackActivity.activityId,
            type: trackActivity.activityTypeValue,
          },
          activityIndex: trackActivity.activityIndex,
          coordinates: trackActivity.coordinates,
          cachedActivity: trackActivity,
        }))
      )),
      resolveTrackPolylines: vi.fn().mockImplementation((activities: any[], cached: any) => {
        const normalizedActivities = activities || [];

        return (cached?.trackActivities || []).map((trackActivity: any) => {
          const matchedActivityIndex = normalizedActivities.findIndex((activity: any) => activity?.getID?.() === trackActivity.activityId);
          const resolvedActivityIndex = matchedActivityIndex >= 0 ? matchedActivityIndex : trackActivity.activityIndex;

          return {
            activity: normalizedActivities[resolvedActivityIndex] || {
              getID: () => trackActivity.activityId,
              type: trackActivity.activityTypeValue,
            },
            activityIndex: resolvedActivityIndex,
            coordinates: trackActivity.coordinates,
            cachedActivity: trackActivity,
          };
        });
      }),
    };

    mockMapLayersControlHandle = {
      control: { onAdd: vi.fn(), onRemove: vi.fn() },
      instance: {},
      updateInputs: vi.fn(),
      destroy: vi.fn(),
    };

    mockMapboxLayersControlService = {
      create: vi.fn().mockReturnValue(mockMapLayersControlHandle),
    };
    mockHapticsService = {
      selection: vi.fn(),
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    await TestBed.configureTestingModule({
      declarations: [TracksComponent, MyTracksProgressComponent, PeekPanelComponent, MyTracksTripsPanelComponent],
      imports: [CommonModule, MaterialModule],
      providers: [
        { provide: AppAuthService, useValue: mockAuthService },
        { provide: AppUserService, useValue: mockUserService },
        { provide: MapboxLoaderService, useValue: mockMapboxLoader },
        { provide: AppThemeService, useValue: mockThemeService },
        { provide: AppEventService, useValue: mockEventService },
        { provide: AppEventColorService, useValue: { getTrackColor: vi.fn() } },
        { provide: AppAnalyticsService, useValue: { logEvent: vi.fn() } },
        { provide: AppHapticsService, useValue: mockHapticsService },
        { provide: BrowserCompatibilityService, useValue: { checkCompressionSupport: vi.fn().mockReturnValue(true) } },
        { provide: LoggerService, useValue: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } },
        { provide: AppFileService, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: 'MatDialog', useValue: {} },
        { provide: MapStyleService, useValue: mockMapStyleService },
        { provide: AppUserSettingsQueryService, useValue: mockUserSettingsQuery },
        { provide: MyTracksTripDetectionService, useValue: mockTripDetectionService },
        { provide: TripLocationLabelService, useValue: mockTripLocationLabelService },
        { provide: PolylineSimplificationService, useValue: mockPolylineSimplificationService },
        { provide: MyTracksPolylineCacheService, useValue: mockMyTracksPolylineCacheService },
        { provide: MapboxAutoResizeService, useValue: { bind: vi.fn(), unbind: vi.fn() } },
        { provide: MapboxLayersControlService, useValue: mockMapboxLayersControlService },
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();

    fixture = TestBed.createComponent(TracksComponent);
    component = fixture.componentInstance;
  });

  it('shows passive progress inside the map without trapping Back in a bottom sheet', () => {
    fixture.detectChanges();
    component.totalProgress.set(38);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=status]')?.textContent).toContain('Getting your activities');
    expect(document.querySelector('mat-bottom-sheet-container')).toBeNull();
    component.bufferProgress.set(100);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-my-tracks-progress-info').textContent).toContain('Loading your tracks');
    component.totalProgress.set(100);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-my-tracks-progress-info')).toBeNull();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should add the map layers control through the mapbox control api', async () => {
    await component.ngOnInit();

    expect(mockMapboxLayersControlService.create).toHaveBeenCalledTimes(1);
    expect(mockMap.addControl).toHaveBeenCalledWith(mockMapLayersControlHandle.control, 'bottom-right');
  });

  it('should not bind transient pan-performance listeners during map initialization', async () => {
    await component.ngOnInit();

    const registeredEvents = mockMap.on.mock.calls.map((call: any[]) => call[0]);

    expect(registeredEvents).not.toContain('zoomstart');
    expect(registeredEvents).not.toContain('moveend');
    expect(registeredEvents).not.toContain('zoomend');
    expect(registeredEvents).not.toContain('rotatestart');
    expect(registeredEvents).not.toContain('rotateend');
    expect(registeredEvents).not.toContain('pitchstart');
    expect(registeredEvents).not.toContain('pitchend');
  });

  it('marks canvas and map-control input without adding a duplicate map focus target', async () => {
    await component.ngOnInit();

    mockMapCanvas.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(component['shouldPreserveMapViewForCurrentLoad']).toBe(true);
    expect(fixture.nativeElement.querySelector('#map')?.hasAttribute('tabindex')).toBe(false);

    component['shouldPreserveMapViewForCurrentLoad'] = false;
    mockMapNavigationControl.addEventListener('pointerdown', (event) => event.stopPropagation());
    mockMapNavigationControl.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(component['shouldPreserveMapViewForCurrentLoad']).toBe(true);
  });

  it('removes direct map canvas input listeners during destruction', async () => {
    await component.ngOnInit();
    component.ngOnDestroy();
    component['shouldPreserveMapViewForCurrentLoad'] = false;

    mockMapCanvas.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(component['shouldPreserveMapViewForCurrentLoad']).toBe(false);
  });

  it('removes a shared map that finishes initializing after the workspace is destroyed', async () => {
    let resolveMapbox!: (value: any) => void;
    mockMapboxLoader.loadMapbox.mockReturnValueOnce(new Promise((resolve) => {
      resolveMapbox = resolve;
    }));
    const initialization = component.ngOnInit();
    await Promise.resolve();
    await Promise.resolve();

    component.ngOnDestroy();
    resolveMapbox({
      FullscreenControl: class {},
      NavigationControl: class {},
      ScaleControl: class {},
      LngLatBounds: class { extend = vi.fn(); },
    });
    await initialization;

    expect(mockMap.remove).toHaveBeenCalledTimes(1);
    expect(mockMapboxLayersControlService.create).not.toHaveBeenCalled();
  });

  describe('Initialization robustness', () => {
    it('should tolerate getLayer throwing while waiting for the start layer during style transitions', async () => {
      const trackManager = component['tracksMapManager'];
      vi.spyOn(trackManager, 'getMap').mockReturnValue(mockMap);
      mockMap.isStyleLoaded.mockReturnValue(true);
      mockMap.getLayer.mockImplementation(() => {
        throw new TypeError('undefined is not an object (evaluating "this.style.getOwnLayer")');
      });

      await expect(component['waitForStartPointLayerReady'](0)).resolves.toBeUndefined();
    });

    it('should skip geolocation flyTo when track bounds were already applied', () => {
      const originalGeolocation = navigator.geolocation;
      let successCallback: ((position: any) => void) | undefined;

      try {
        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: {
            getCurrentPosition: vi.fn().mockImplementation((success: (position: any) => void) => {
              successCallback = success;
            })
          }
        });

        component['centerMapToStartingLocation'](mockMap);
        component['hasTrackBoundsBeenApplied'] = true;
        successCallback?.({
          coords: {
            longitude: 10,
            latitude: 20
          }
        });

        expect(mockMap.flyTo).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(navigator, 'geolocation', {
          configurable: true,
          value: originalGeolocation
        });
      }
    });

    it('should wait for authenticated user before loading tracks', async () => {
      const logger = TestBed.inject(LoggerService);
      await component['loadTracksMapForUserByDateRange'](undefined, DateRanges.thisWeek, []);

      expect(mockEventService.getEventsOnceBy).not.toHaveBeenCalled();
      expect(mockEventService.getEventsBy).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('[TracksComponent] Skipping track load because user is undefined.');
    });

    it('should use one-hour metadata cache TTL when hydrating streams for myTracks', async () => {
      const event = createMockEvent('hydration-cache-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledWith(
        mockUser,
        'hydration-cache-event',
        { preferCache: true, warmServer: false },
      );
      expect(mockMyTracksPolylineCacheService.resolveEventCacheKey).toHaveBeenCalledWith(
        expect.anything(),
        { metadataCacheTtlMs: 60 * 60 * 1000 },
      );
      expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledWith(
        mockUser,
        expect.anything(),
        [expect.any(String), expect.any(String)],
        true,
        false,
        'attach_source_data',
        { metadataCacheTtlMs: 60 * 60 * 1000 },
      );
    });

    it('should reuse cached track polylines and skip stream hydration on cache hit', async () => {
      const cachedActivity = {
        getID: () => 'activity-1',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
      };

      const event = createMockEvent('cached-track-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [cachedActivity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivities.mockReturnValue(of([cachedActivity]));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-1',
          activityIndex: 0,
          coordinates: [[22.94, 40.64], [22.95, 40.65]],
          activityTypeValue: ActivityTypes.Running,
        }),
      ]));
      mockMyTracksPolylineCacheService.resolveTrackPolylines.mockReturnValue([
        {
          activity: cachedActivity,
          activityIndex: 0,
          coordinates: [[22.94, 40.64], [22.95, 40.65]],
          cachedActivity: createCompleteCachedTrackActivity({
            activityId: 'activity-1',
            activityIndex: 0,
            coordinates: [[22.94, 40.64], [22.95, 40.65]],
            activityTypeValue: ActivityTypes.Running,
          }),
        },
      ]);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.attachStreamsToEventWithActivities).not.toHaveBeenCalled();
      expect(mockPolylineSimplificationService.simplifyVisvalingamWhyatt).toHaveBeenCalledWith(
        [[22.94, 40.64], [22.95, 40.65]],
        expect.anything(),
      );
    });

    it('should persist derived track polylines after hydrating a cache miss', async () => {
      const hydratedActivity = {
        getID: () => 'hydrated-activity-1',
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const sourceActivity = {
        getID: () => 'hydrated-activity-1',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
      };

      const event = createMockEvent('cache-miss-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [sourceActivity];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivities.mockReturnValue(of([sourceActivity]));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(of(hydratedEvent));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(undefined);
      mockMyTracksPolylineCacheService.extractTrackPolylines.mockReturnValue({
        activityCount: 1,
        activityIdentitySignature: ['id:hydrated-activity-1'],
        trackActivities: [
          {
            activityId: 'hydrated-activity-1',
            activityIndex: 0,
            coordinates: [[22.94, 40.64], [22.95, 40.65]],
            activityTypeValue: hydratedActivity.type,
            activityTypeLabel: 'Running',
            durationValue: null,
            distanceValue: null,
            durationLabel: '-',
            distanceLabel: '-',
            effortLabel: null,
            effortDisplayLabel: '-',
            effortStatType: null,
            jumpHeatPoints: [],
          },
        ],
      });
      mockMyTracksPolylineCacheService.resolveTrackPolylines.mockReturnValue([
        {
          activity: hydratedActivity,
          activityIndex: 0,
          coordinates: [[22.94, 40.64], [22.95, 40.65]],
        },
      ]);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledTimes(1);
      expect(mockMyTracksPolylineCacheService.extractTrackPolylines).toHaveBeenCalledWith([hydratedActivity]);
      expect(mockMyTracksPolylineCacheService.setEventPolylines).toHaveBeenCalledWith('event-cache-key', {
        activityCount: 1,
        activityIdentitySignature: ['id:hydrated-activity-1'],
        trackActivities: [
          expect.objectContaining({
            activityId: 'hydrated-activity-1',
            activityIndex: 0,
            coordinates: [[22.94, 40.64], [22.95, 40.65]],
            activityTypeLabel: 'Running',
            activityTypeValue: hydratedActivity.type,
            effortLabel: 'Pace',
            effortDisplayLabel: '-',
            effortStatType: DataPaceAvg.type,
            jumpHeatPoints: [],
          }),
        ],
      });
    });

    it('should ignore cached track polylines when activity identities changed with the same count', async () => {
      const currentActivity = {
        getID: () => 'activity-current',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
      };

      const hydratedActivity = {
        getID: () => 'activity-current',
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const event = createMockEvent('stale-cache-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [currentActivity];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivities.mockReturnValue(of([currentActivity]));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(of(hydratedEvent));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-stale',
          activityIndex: 0,
          coordinates: [[22.9, 40.6], [22.95, 40.65]],
          activityTypeValue: ActivityTypes.Running,
        }),
      ], {
        activityIdentitySignature: ['id:activity-stale'],
      }));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockMyTracksPolylineCacheService.hasMatchingActivityIdentity).toHaveBeenCalledWith(
        [currentActivity],
        expect.objectContaining({
          activityIdentitySignature: ['id:activity-stale'],
        }),
        false,
      );
      expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledTimes(1);
      expect(mockMyTracksPolylineCacheService.setEventPolylines).toHaveBeenCalledWith('event-cache-key', expect.objectContaining({
        activityIdentitySignature: ['id:activity-current'],
      }));
    });

    it('should skip blocking activity fetch when a complete cache hit exists without embedded activities', async () => {
      const event = createMockEvent('cache-first-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const cachedPolylines = createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-cache-hit',
          activityTypeValue: ActivityTypes.Running,
        }),
      ], {
        activityIdentitySignature: ['id:activity-cache-hit'],
      });

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, _eventId: string, options: any) => {
        if (options?.preferCache === false) {
          return of([{ getID: () => 'activity-cache-hit', type: ActivityTypes.Running }]);
        }

        return of([]);
      });
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(cachedPolylines);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).not.toHaveBeenCalledWith(
        mockUser,
        'cache-first-event',
        { preferCache: true, warmServer: false },
      );
      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledWith(
        mockUser,
        'cache-first-event',
        { preferCache: false },
      );
      expect(mockMyTracksPolylineCacheService.resolveTrackPolylinesFromCache).toHaveBeenCalledWith(cachedPolylines);
      expect(mockEventService.attachStreamsToEventWithActivities).not.toHaveBeenCalled();
    });

    it('should fall back to the miss path for metadata-incomplete cached entries', async () => {
      const sourceActivity = {
        getID: () => 'activity-incomplete-cache',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
      };

      const hydratedActivity = {
        getID: () => 'activity-incomplete-cache',
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({ getDisplayValue: () => '00:50:00' }),
        getDistance: () => ({ getDisplayValue: () => '8.0', getDisplayUnit: () => 'km' }),
        getStat: (type: string) => type === DataPaceAvg.type
          ? {
            getDisplayValue: () => '6:15',
            getDisplayUnit: () => 'min/km',
            getType: () => DataPaceAvg.type,
          }
          : null,
        getAllEvents: () => [],
      };

      const event = createMockEvent('legacy-cache-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      const incompleteCachedPolylines = createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-incomplete-cache',
          effortLabel: null,
        }),
      ], {
        activityIdentitySignature: ['id:activity-incomplete-cache'],
      });

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, _eventId: string, options: any) => (
        options?.preferCache === true
          ? of([sourceActivity])
          : of([])
      ));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(of(hydratedEvent));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(incompleteCachedPolylines);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledWith(
        mockUser,
        'legacy-cache-event',
        { preferCache: true, warmServer: false },
      );
      expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledTimes(1);
      expect(mockMyTracksPolylineCacheService.setEventPolylines).toHaveBeenCalledWith('event-cache-key', expect.objectContaining({
        activityIdentitySignature: ['id:activity-incomplete-cache'],
      }));
    });

    it('should refresh cached metadata in the background without blocking map commit', async () => {
      const trackManager = component['tracksMapManager'];
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const refreshSubject = new Subject<any[]>();
      const event = createMockEvent('background-refresh-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const cachedPolylines = createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-background-refresh',
          coordinates: [[22.94, 40.64], [22.95, 40.65]],
          durationLabel: '01:00:00',
          distanceLabel: '10.0 km',
        }),
      ], {
        activityIdentitySignature: ['id:activity-background-refresh'],
      });

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, _eventId: string, options: any) => (
        options?.preferCache === false ? refreshSubject.asObservable() : of([])
      ));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(cachedPolylines);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setTracksFromPreparedSpy).toHaveBeenCalled();
      expect(mockMyTracksPolylineCacheService.setEventPolylines).not.toHaveBeenCalled();

      refreshSubject.next([{
        getID: () => 'activity-background-refresh',
        type: ActivityTypes.Running,
        getDuration: () => ({ getValue: () => 2520, getDisplayValue: () => '00:42:00' }),
        getDistance: () => ({ getValue: () => 7100, getDisplayValue: () => '7.1', getDisplayUnit: () => 'km' }),
        getStat: (type: string) => type === DataPaceAvg.type
          ? {
            getDisplayValue: () => '5:55',
            getDisplayUnit: () => 'min/km',
            getType: () => DataPaceAvg.type,
          }
          : null,
        getAllEvents: () => [],
      }]);
      refreshSubject.complete();
      await waitForAsyncWork();

      expect(mockMyTracksPolylineCacheService.setEventPolylines).toHaveBeenCalledWith('event-cache-key', expect.objectContaining({
        trackActivities: [
          expect.objectContaining({
            coordinates: [[22.94, 40.64], [22.95, 40.65]],
            durationLabel: '00:42:00',
            distanceLabel: '7.1 km',
            effortDisplayLabel: '5:55 min/km',
          }),
        ],
      }));
    });

    it('should invalidate cached tracks when background refresh identities change', async () => {
      const event = createMockEvent('background-invalidate-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];
      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, _eventId: string, options: any) => (
        options?.preferCache === false
          ? of([{ getID: () => 'activity-background-changed', type: ActivityTypes.Running }])
          : of([])
      ));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('event-cache-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-background-original',
        }),
      ], {
        activityIdentitySignature: ['id:activity-background-original'],
      }));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockMyTracksPolylineCacheService.deleteEventPolylines).toHaveBeenCalledWith('event-cache-key');
    });

    it('should dedupe background refresh requests by event id within the load cycle', async () => {
      const refreshSubject = new Subject<any[]>();
      mockEventService.getActivitiesOnceByEventWithOptions.mockReturnValue(refreshSubject.asObservable());

      const cachedPolylines = createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-dedupe',
        }),
      ], {
        activityIdentitySignature: ['id:activity-dedupe'],
      });

      (component as any).enqueueBackgroundActivityRefresh(mockUser, 'dedupe-event', 'cache-key', cachedPolylines);
      (component as any).enqueueBackgroundActivityRefresh(mockUser, 'dedupe-event', 'cache-key', cachedPolylines);
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledTimes(1);

      refreshSubject.next([{ getID: () => 'activity-dedupe', type: ActivityTypes.Running }]);
      refreshSubject.complete();
      await waitForAsyncWork();
    });

    it('should cap background refresh concurrency at four', async () => {
      const refreshSubjects = new Map<string, Subject<any[]>>();
      let activeRefreshes = 0;
      let maxActiveRefreshes = 0;

      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, eventId: string) => {
        activeRefreshes++;
        maxActiveRefreshes = Math.max(maxActiveRefreshes, activeRefreshes);
        const subject = new Subject<any[]>();
        refreshSubjects.set(eventId, subject);
        subject.subscribe({
          complete: () => {
            activeRefreshes--;
          },
        });

        return subject.asObservable();
      });

      for (let index = 0; index < 5; index++) {
        (component as any).enqueueBackgroundActivityRefresh(
          mockUser,
          `concurrency-event-${index}`,
          `cache-key-${index}`,
          createCachedEventPolylines([
            createCompleteCachedTrackActivity({
              activityId: `activity-concurrency-${index}`,
            }),
          ], {
            activityIdentitySignature: [`id:activity-concurrency-${index}`],
          }),
        );
      }

      await waitForAsyncWork();

      expect(maxActiveRefreshes).toBe(4);
      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledTimes(4);

      refreshSubjects.get('concurrency-event-0')?.next([{ getID: () => 'activity-concurrency-0', type: ActivityTypes.Running }]);
      refreshSubjects.get('concurrency-event-0')?.complete();
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledTimes(5);

      Array.from(refreshSubjects.values()).forEach((subject, index) => {
        if (index === 0) {
          return;
        }

        subject.next([{ getID: () => `activity-concurrency-${index}`, type: ActivityTypes.Running }]);
        subject.complete();
      });
      await waitForAsyncWork();
    });

    it('should add mapbox-dem source before setting terrain', async () => {
      mockMap.isStyleLoaded.mockReturnValue(true);
      fixture.detectChanges();
      await waitForAsyncWork();
      fixture.detectChanges();

      expect(mockMap.addSource).toHaveBeenCalledWith('mapbox-dem', expect.anything());
      expect(mockMap.setTerrain).toHaveBeenCalled();
    });

    it('should not add mapbox-dem source if it already exists', async () => {
      mockMap.isStyleLoaded.mockReturnValue(true);
      mockMap.getSource.mockReturnValue({});

      fixture.detectChanges();
      await waitForAsyncWork();
      fixture.detectChanges();

      expect(mockMap.addSource).not.toHaveBeenCalledWith('mapbox-dem', expect.anything());
    });

    it('should initialize map synchronizer on init', async () => {
      fixture.detectChanges();
      await waitForAsyncWork();
      fixture.detectChanges();

      expect(mockMapStyleService.createSynchronizer).toHaveBeenCalledWith(mockMap, expect.objectContaining({
        styleUrl: 'mapbox://styles/mapbox/standard',
        preset: 'day',
      }));

      const synchronizer = mockMapStyleService.createSynchronizer.mock.results[0].value;
      expect(synchronizer.update).toHaveBeenCalled();
    });

    it('should update map style without reloading track data', async () => {
      const loadTracksSpy = vi
        .spyOn(component as any, 'loadTracksMapForUserByDateRange')
        .mockResolvedValue(undefined);

      fixture.detectChanges();
      await waitForAsyncWork();
      fixture.detectChanges();

      const loadCallsBefore = loadTracksSpy.mock.calls.length;
      expect(loadCallsBefore).toBeGreaterThan(0);

      mockUserSettingsQuery.mapSettings.set({
        ...mockUserSettingsQuery.mapSettings(),
        mapStyle: 'satellite'
      });
      await waitForAsyncWork();

      expect(loadTracksSpy.mock.calls.length).toBe(loadCallsBefore);
    });

    it('should persist map style under mapSettings', () => {
      component.setMapStyle('satellite');

      expect(mockUserSettingsQuery.updateMapSettings).toHaveBeenCalledWith({ mapStyle: 'satellite' });
    });

    it('should persist 3d toggle under mapSettings', async () => {
      component.onMyTracks3DToggle(true);
      expect(mockUserSettingsQuery.updateMapSettings).toHaveBeenCalledWith({ is3D: true });
    });

    it('should persist jump heatmap setting when toggled', () => {
      component.onShowJumpHeatmapToggle(false);

      expect(mockUserSettingsQuery.updateMyTracksSettings).toHaveBeenCalledWith({ showJumpHeatmap: false });
    });

    it('should persist custom MyTracks date boundaries from search', async () => {
      const startDate = new Date('2025-02-01T00:00:00.000Z');
      const endDate = new Date('2025-02-10T23:59:59.999Z');

      await component.search({
        dateRange: DateRanges.custom,
        startDate,
        endDate,
        activityTypes: [ActivityTypes.Running],
      });

      expect(mockUserSettingsQuery.updateMyTracksSettings).toHaveBeenCalledWith({
        dateRange: DateRanges.custom,
        startDate: startDate.getTime(),
        endDate: endDate.getTime(),
        activityTypes: [ActivityTypes.Running],
      });
    });

    it('should clear custom MyTracks date boundaries for preset searches', async () => {
      await component.search({
        dateRange: DateRanges.lastThirtyDays,
        startDate: new Date('2025-02-01T00:00:00.000Z'),
        endDate: new Date('2025-02-10T23:59:59.999Z'),
        activityTypes: [ActivityTypes.Cycling],
      });

      expect(mockUserSettingsQuery.updateMyTracksSettings).toHaveBeenCalledWith({
        dateRange: DateRanges.lastThirtyDays,
        startDate: null,
        endDate: null,
        activityTypes: [ActivityTypes.Cycling],
      });
    });

    it('should always expose jump heatmap toggle in map layers control updates', async () => {
      await component.ngOnInit();
      mockMapLayersControlHandle.updateInputs.mockClear();

      component.hasDetectedJumps.set(false);
      component['syncMapLayersControlInputs']();

      expect(mockMapLayersControlHandle.updateInputs).toHaveBeenLastCalledWith(expect.objectContaining({
        enableJumpHeatmapToggle: true,
      }));

      component.hasDetectedJumps.set(true);
      component['syncMapLayersControlInputs']();

      expect(mockMapLayersControlHandle.updateInputs).toHaveBeenLastCalledWith(expect.objectContaining({
        enableJumpHeatmapToggle: true,
      }));
    });

    it('should collect jump heat points from loaded activities', async () => {
      const trackManager = component['tracksMapManager'];
      const setJumpHeatPointsSpy = vi.spyOn(trackManager, 'setJumpHeatPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');

      const activity = {
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getAllEvents: () => [{
          jumpData: {
            position_lat: createStat(40.645),
            position_long: createStat(22.945),
            hang_time: createStat(1.7),
            distance: createStat(4.2),
          }
        }]
      };

      const event = createMockEvent('jump-event-1', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];

      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).toHaveBeenCalledTimes(2);
      expect(setJumpHeatPointsSpy).toHaveBeenNthCalledWith(1, [
        expect.objectContaining({
          lng: 22.945,
          lat: 40.645,
          hangTime: 1.7,
          distance: 4.2
        })
      ]);
      expect(setJumpHeatPointsSpy).toHaveBeenLastCalledWith([
        expect.objectContaining({
          lng: 22.945,
          lat: 40.645,
          hangTime: 1.7,
          distance: 4.2
        })
      ]);
      expect(setJumpHeatPointsSpy.mock.invocationCallOrder[0]).toBeLessThan(setTracksFromPreparedSpy.mock.invocationCallOrder[0]);
    });

    it('should collect activity start points from loaded activities', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-start-1',
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({
          getDisplayValue: () => '01:00:00'
        }),
        getDistance: () => ({
          getDisplayValue: () => '10.5',
          getDisplayUnit: () => 'km'
        }),
        getStat: (type: string) => {
          if (type === DataPaceAvg.type) {
            return {
              getDisplayValue: () => '5:10',
              getDisplayUnit: () => 'min/km',
              getType: () => DataPaceAvg.type
            };
          }

          return null;
        },
        getAllEvents: () => []
      };

      const event = createMockEvent('start-event-1', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).toHaveBeenCalled();
      expect(setActivityStartPointsSpy).toHaveBeenLastCalledWith([
        expect.objectContaining({
          eventId: 'start-event-1',
          activityId: 'activity-start-1',
          durationLabel: '01:00:00',
          distanceLabel: '10.5 km',
          effortLabel: 'Pace',
          effortDisplayLabel: '5:10 min/km',
          lng: 22.94,
          lat: 40.64
        })
      ]);
    });

    it('should query MyTracks events by custom date boundaries', async () => {
      const startDate = new Date('2025-02-01T00:00:00.000Z');
      const endDate = new Date('2025-02-10T23:59:59.999Z');

      await (component as any).loadTracksMapForUserByDateRange(
        mockUser,
        DateRanges.custom,
        [ActivityTypes.Running],
        startDate.getTime(),
        endDate.getTime(),
      );

      expect(mockEventService.getEventsOnceBy).toHaveBeenCalledWith(
        mockUser,
        [
          { fieldPath: 'startDate', opStr: '>=', value: startDate.getTime() },
          { fieldPath: 'startDate', opStr: '<=', value: endDate.getTime() },
        ],
        'startDate',
        true,
        0,
        { preferCache: false },
      );
    });

    it('should show cache-backed activity start points before committing polylines', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const event = createMockEvent('cache-start-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const cachedPolylines = createCachedEventPolylines([
        createCompleteCachedTrackActivity({
          activityId: 'activity-cache-start',
          coordinates: [[22.94, 40.64], [22.95, 40.65]],
          activityTypeValue: ActivityTypes.Running,
        }),
      ], {
        activityIdentitySignature: ['id:activity-cache-start'],
      });

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, _eventId: string, options: any) => (
        options?.preferCache === false ? of([]) : of([])
      ));
      mockMyTracksPolylineCacheService.resolveEventCacheKey.mockResolvedValue('cache-start-key');
      mockMyTracksPolylineCacheService.getEventPolylines.mockResolvedValue(cachedPolylines);

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).toHaveBeenCalledTimes(2);
      expect(setActivityStartPointsSpy).toHaveBeenNthCalledWith(1, [
        expect.objectContaining({
          eventId: 'cache-start-event',
          activityId: 'activity-cache-start',
          lng: 22.94,
          lat: 40.64,
        })
      ]);
      expect(setActivityStartPointsSpy.mock.invocationCallOrder[0]).toBeLessThan(setTracksFromPreparedSpy.mock.invocationCallOrder[0]);
    });

    it('should avoid approximate early start points until exact coordinates are available', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const hydrationSubject = new Subject<any>();

      const lightweightActivity = {
        getID: () => 'activity-exact-only',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
        getDuration: () => ({ getDisplayValue: () => '00:40:00' }),
        getDistance: () => ({ getDisplayValue: () => '7.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => [],
      };

      const hydratedActivity = {
        ...lightweightActivity,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const event = createMockEvent('exact-only-event', '2024-11-08T08:00:00Z', 10, 20);
      event.getActivities = () => [];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockReturnValue(of([lightweightActivity]));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(hydrationSubject.asObservable());

      const loadPromise = (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).not.toHaveBeenCalled();
      expect(setTracksFromPreparedSpy).not.toHaveBeenCalled();

      hydrationSubject.next(hydratedEvent);
      hydrationSubject.complete();
      await loadPromise;
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).toHaveBeenCalledTimes(1);
      const committedStartPoints = setActivityStartPointsSpy.mock.calls[0]?.[0] || [];
      expect(committedStartPoints).toHaveLength(1);
      expect(committedStartPoints[0]).toEqual(expect.objectContaining({
        eventId: 'exact-only-event',
        activityId: 'activity-exact-only',
        lng: 22.94,
        lat: 40.64,
      }));
      expect(committedStartPoints[0]?.lng).not.toBe(20);
      expect(committedStartPoints[0]?.lat).not.toBe(10);
    });

    it('should stage lightweight jump heat before the final polyline commit', async () => {
      const trackManager = component['tracksMapManager'];
      const setJumpHeatPointsSpy = vi.spyOn(trackManager, 'setJumpHeatPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const hydrationSubject = new Subject<any>();

      const lightweightActivity = {
        getID: () => 'activity-lightweight-jump',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
        getDuration: () => ({ getDisplayValue: () => '00:35:00' }),
        getDistance: () => ({ getDisplayValue: () => '6.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => [{
          jumpData: {
            position_lat: createStat(40.645),
            position_long: createStat(22.945),
            hang_time: createStat(1.7),
            distance: createStat(4.2),
          }
        }],
      };

      const hydratedActivity = {
        ...lightweightActivity,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const event = createMockEvent('lightweight-jump-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockReturnValue(of([lightweightActivity]));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(hydrationSubject.asObservable());

      const loadPromise = (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).toHaveBeenCalledTimes(1);
      expect(setTracksFromPreparedSpy).not.toHaveBeenCalled();

      hydrationSubject.next(hydratedEvent);
      hydrationSubject.complete();
      await loadPromise;
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).toHaveBeenCalledTimes(2);
      expect(setTracksFromPreparedSpy).toHaveBeenCalled();
      expect(setJumpHeatPointsSpy.mock.invocationCallOrder[0]).toBeLessThan(setTracksFromPreparedSpy.mock.invocationCallOrder[0]);
    });

    it('should reuse phase-two activity fetch results when phase three still needs hydration', async () => {
      const lightweightActivity = {
        getID: () => 'activity-phase-two-reuse',
        type: ActivityTypes.Running,
        hasPositionData: () => false,
        getPositionData: () => [],
        getDuration: () => ({ getDisplayValue: () => '00:45:00' }),
        getDistance: () => ({ getDisplayValue: () => '8.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => [],
      };

      const hydratedActivity = {
        ...lightweightActivity,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const event = createMockEvent('phase-two-reuse-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];

      const hydratedEvent = {
        ...event,
        getActivities: () => [hydratedActivity],
      };

      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockEventService.getActivitiesOnceByEventWithOptions.mockReturnValue(of([lightweightActivity]));
      mockEventService.attachStreamsToEventWithActivities.mockReturnValue(of(hydratedEvent));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.getActivitiesOnceByEventWithOptions).toHaveBeenCalledTimes(1);
      expect(mockEventService.attachStreamsToEventWithActivities).toHaveBeenCalledTimes(1);
      expect(event.addActivities).toHaveBeenCalledWith([lightweightActivity]);
    });

    it('should use simplified coordinates for track rendering when simplification service returns reduced output', async () => {
      const trackManager = component['tracksMapManager'];
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const eventId = 'simplify-render-event-1';

      const rawCoordinates: [number, number][] = [
        [22.94, 40.64],
        [22.941, 40.641],
        [22.942, 40.642],
        [22.943, 40.643],
        [22.944, 40.644],
        [22.945, 40.645],
      ];

      const simplifiedCoordinates: [number, number][] = [
        rawCoordinates[0],
        rawCoordinates[2],
        rawCoordinates[5],
      ];

      mockPolylineSimplificationService.simplifyVisvalingamWhyatt.mockReturnValue({
        coordinates: simplifiedCoordinates,
        inputPointCount: rawCoordinates.length,
        outputPointCount: simplifiedCoordinates.length,
        simplified: true
      });

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-simplify-render-1',
        hasPositionData: () => true,
        getPositionData: () => rawCoordinates.map(([longitudeDegrees, latitudeDegrees]) => ({
          longitudeDegrees,
          latitudeDegrees,
        })),
        getDuration: () => ({ getDisplayValue: () => '00:30:00' }),
        getDistance: () => ({ getDisplayValue: () => '5.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => []
      };

      const event = createMockEvent(eventId, '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockPolylineSimplificationService.simplifyVisvalingamWhyatt).toHaveBeenCalled();
      expect(setTracksFromPreparedSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          activity,
          coordinates: simplifiedCoordinates,
        })
      ]);
    });

    it('should store simplified coordinates for event-based fit-bounds paths', async () => {
      const eventId = 'simplify-bounds-event-1';

      const rawCoordinates: [number, number][] = [
        [22.95, 40.65],
        [22.951, 40.651],
        [22.952, 40.652],
        [22.953, 40.653],
      ];

      const simplifiedCoordinates: [number, number][] = [
        rawCoordinates[0],
        rawCoordinates[3],
      ];

      mockPolylineSimplificationService.simplifyVisvalingamWhyatt.mockReturnValue({
        coordinates: simplifiedCoordinates,
        inputPointCount: rawCoordinates.length,
        outputPointCount: simplifiedCoordinates.length,
        simplified: true
      });

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-simplify-bounds-1',
        hasPositionData: () => true,
        getPositionData: () => rawCoordinates.map(([longitudeDegrees, latitudeDegrees]) => ({
          longitudeDegrees,
          latitudeDegrees,
        })),
        getDuration: () => ({ getDisplayValue: () => '00:30:00' }),
        getDistance: () => ({ getDisplayValue: () => '5.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => []
      };

      const event = createMockEvent(eventId, '2024-11-09T08:00:00Z', 40.65, 22.95);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(component['trackCoordinatesByEventId'].get(eventId)).toEqual(simplifiedCoordinates);
    });

    it('should fall back to original coordinates when simplification result is unsimplified', async () => {
      const trackManager = component['tracksMapManager'];
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const eventId = 'simplify-fallback-event-1';

      const rawCoordinates: [number, number][] = [
        [22.96, 40.66],
        [22.961, 40.661],
        [22.962, 40.662],
      ];

      mockPolylineSimplificationService.simplifyVisvalingamWhyatt.mockReturnValue({
        coordinates: rawCoordinates,
        inputPointCount: rawCoordinates.length,
        outputPointCount: rawCoordinates.length,
        simplified: false
      });

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-simplify-fallback-1',
        hasPositionData: () => true,
        getPositionData: () => rawCoordinates.map(([longitudeDegrees, latitudeDegrees]) => ({
          longitudeDegrees,
          latitudeDegrees,
        })),
        getDuration: () => ({ getDisplayValue: () => '00:30:00' }),
        getDistance: () => ({ getDisplayValue: () => '5.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => []
      };

      const event = createMockEvent(eventId, '2024-11-10T08:00:00Z', 40.66, 22.96);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setTracksFromPreparedSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          activity,
          coordinates: rawCoordinates,
        })
      ]);
      expect(component['trackCoordinatesByEventId'].get(eventId)).toEqual(rawCoordinates);
    });

    it('should resolve pace metric for trail running start points', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');

      const activity = {
        type: ActivityTypes.TrailRunning,
        getID: () => 'activity-trail-1',
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({ getDisplayValue: () => '00:50:00' }),
        getDistance: () => ({ getDisplayValue: () => '8.0', getDisplayUnit: () => 'km' }),
        getStat: (type: string) => {
          if (type === DataPaceAvg.type) {
            return {
              getDisplayValue: () => '6:01',
              getDisplayUnit: () => 'min/km',
              getType: () => DataPaceAvg.type
            };
          }

          return null;
        },
        getAllEvents: () => []
      };

      const event = createMockEvent('trail-event-1', '2024-11-08T08:00:00Z', 40.64, 22.94, ActivityTypes.TrailRunning);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.TrailRunning]);
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          activityId: 'activity-trail-1',
          effortLabel: 'Pace',
          effortDisplayLabel: '6:01 min/km'
        })
      ]);
    });

    it('should resolve speed metric for cycling start points', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');

      const activity = {
        type: ActivityTypes.Cycling,
        getID: () => 'activity-bike-1',
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({ getDisplayValue: () => '00:45:00' }),
        getDistance: () => ({ getDisplayValue: () => '20.0', getDisplayUnit: () => 'km' }),
        getStat: (type: string) => {
          if (type === DataSpeedAvg.type) {
            return {
              getDisplayValue: () => '26.7',
              getDisplayUnit: () => 'km/h',
              getType: () => DataSpeedAvg.type
            };
          }

          return null;
        },
        getAllEvents: () => []
      };

      const event = createMockEvent('bike-event-1', '2024-11-08T08:00:00Z', 40.64, 22.94, ActivityTypes.Cycling);
      event.getActivities = () => [activity];
      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Cycling]);
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          activityId: 'activity-bike-1',
          effortLabel: 'Speed',
          effortDisplayLabel: '26.7 km/h'
        })
      ]);
    });

    it('should clear jump heatmap when no valid jump points are found', async () => {
      const trackManager = component['tracksMapManager'];
      const setJumpHeatPointsSpy = vi.spyOn(trackManager, 'setJumpHeatPoints');
      const clearJumpHeatmapSpy = vi.spyOn(trackManager, 'clearJumpHeatmap');

      const activity = {
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getAllEvents: () => [{
          jumpData: {
            position_lat: createStat(200),
            position_long: createStat(22.945),
            hang_time: createStat(1.2),
          }
        }]
      };

      const event = createMockEvent('jump-event-empty', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];

      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).not.toHaveBeenCalled();
      expect(clearJumpHeatmapSpy).toHaveBeenCalled();
    });

    it('should treat missing position streams as requiring hydration instead of throwing', () => {
      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-missing-position-streams',
        hasPositionData: () => false,
        getPositionData: () => {
          throw new Error('No stream found with type Latitude');
        },
      };

      expect(() => component['shouldHydrateTrackDataForActivities'](
        [activity],
        [ActivityTypes.Running],
      )).not.toThrow();
      expect(component['shouldHydrateTrackDataForActivities'](
        [activity],
        [ActivityTypes.Running],
      )).toBe(true);
    });

    it('should block stale lightweight overlay commits when a newer load starts before metadata resolves', async () => {
      const trackManager = component['tracksMapManager'];
      const setActivityStartPointsSpy = vi.spyOn(trackManager, 'setActivityStartPoints');
      const setJumpHeatPointsSpy = vi.spyOn(trackManager, 'setJumpHeatPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const slowActivitiesSubject = new Subject<any[]>();

      const delayedActivity = {
        getID: () => 'delayed-activity-a',
        type: ActivityTypes.Running,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getAllEvents: () => [{
          jumpData: {
            position_lat: createStat(40.645),
            position_long: createStat(22.945),
            hang_time: createStat(1.7),
            distance: createStat(4.2),
          }
        }],
        getDuration: () => ({ getDisplayValue: () => '00:40:00' }),
        getDistance: () => ({ getDisplayValue: () => '7.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
      };

      const eventA = createMockEvent('stale-metadata-event-a', '2024-11-08T08:00:00Z', 40.64, 22.94);
      eventA.getActivities = () => [];
      const eventB = createMockEvent('stale-metadata-event-b', '2024-11-09T08:00:00Z', 40.66, 22.96);
      eventB.getActivities = () => [];

      let eventsCallCount = 0;
      mockEventService.getEventsBy.mockImplementation(() => {
        eventsCallCount += 1;

        return of(eventsCallCount === 1 ? [eventA] : [eventB]);
      });
      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: unknown, eventId: string, options: any) => {
        if (eventId === 'stale-metadata-event-a' && options?.preferCache === true) {
          return slowActivitiesSubject.asObservable();
        }

        return of([]);
      });

      const firstLoad = (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.lastMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      slowActivitiesSubject.next([delayedActivity]);
      slowActivitiesSubject.complete();
      await firstLoad;
      await waitForAsyncWork();

      expect(setActivityStartPointsSpy).not.toHaveBeenCalled();
      expect(setJumpHeatPointsSpy).not.toHaveBeenCalled();
      expect(setTracksFromPreparedSpy).not.toHaveBeenCalled();
    });

    it('should not apply stale jump heatmap or polyline commits when hydration finishes after a newer load starts', async () => {
      const trackManager = component['tracksMapManager'];
      const setJumpHeatPointsSpy = vi.spyOn(trackManager, 'setJumpHeatPoints');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');

      const slowHydrationSubject = new Subject<any>();

      const eventAActivity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-a',
        hasPositionData: () => false,
        getPositionData: () => [],
        getAllEvents: () => [{
          jumpData: {
            position_lat: createStat(40.645),
            position_long: createStat(22.945),
            hang_time: createStat(1.7),
            distance: createStat(4.2),
          }
        }],
        getDuration: () => ({ getDisplayValue: () => '00:40:00' }),
        getDistance: () => ({ getDisplayValue: () => '7.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
      };

      const hydratedEventAActivity = {
        ...eventAActivity,
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
      };

      const eventA = createMockEvent('event-a', '2024-11-08T08:00:00Z', 40.64, 22.94);
      eventA.getActivities = () => [];

      const hydratedEventA = {
        ...eventA,
        getActivities: () => [hydratedEventAActivity],
      };

      const eventB = createMockEvent('event-b', '2024-11-09T08:00:00Z', 40.66, 22.96);
      eventB.getActivities = () => [];

      let eventsCallCount = 0;
      mockEventService.getEventsBy.mockImplementation(() => {
        eventsCallCount += 1;

        if (eventsCallCount === 1) {
          return of([eventA]);
        }

        return of([eventB]);
      });

      mockEventService.getActivitiesOnceByEventWithOptions.mockImplementation((_user: any, eventId: string, options: any) => {
        if (eventId === 'event-a' && options?.preferCache === true) return of([eventAActivity]);

        return of([]);
      });

      mockEventService.attachStreamsToEventWithActivities.mockImplementation((_user: any, event: any) => {
        if (event.getID?.() === 'event-a') {
          return slowHydrationSubject.asObservable();
        }

        return of(eventB);
      });

      const firstLoad = (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).toHaveBeenCalledTimes(1);
      expect(setTracksFromPreparedSpy).not.toHaveBeenCalled();

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.lastMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      slowHydrationSubject.next(hydratedEventA);
      slowHydrationSubject.complete();
      await firstLoad;
      await waitForAsyncWork();

      expect(setJumpHeatPointsSpy).toHaveBeenCalledTimes(1);
      expect(setTracksFromPreparedSpy).not.toHaveBeenCalled();
    });

    it('should fit bounds only after the final polyline commit', async () => {
      const trackManager = component['tracksMapManager'];
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const fitBoundsSpy = vi.spyOn(component as any, 'fitBoundsToTracks');

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-fit-bounds',
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({ getDisplayValue: () => '00:30:00' }),
        getDistance: () => ({ getDisplayValue: () => '5.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => [],
      };

      const event = createMockEvent('fit-bounds-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];

      mockEventService.getEventsBy.mockReturnValue(of([event]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setTracksFromPreparedSpy).toHaveBeenCalled();
      expect(fitBoundsSpy).toHaveBeenCalledWith([
        [22.94, 40.64],
        [22.95, 40.65],
      ]);
      expect(setTracksFromPreparedSpy.mock.invocationCallOrder[0]).toBeLessThan(fitBoundsSpy.mock.invocationCallOrder[0]);
    });

    it('should preserve a selected trip viewport when tracks finish loading', async () => {
      const fitBoundsSpy = vi.spyOn(component as any, 'fitBoundsToTracks');
      let resolveMapRenderTick!: () => void;

      const mapRenderTickStarted = new Promise<void>((resolve) => {
        vi.spyOn(component as any, 'waitForMapRenderTick').mockImplementation(() => {
          resolve();

          return new Promise<void>((release) => {
            resolveMapRenderTick = release;
          });
        });
      });

      const activity = {
        type: ActivityTypes.Running,
        getID: () => 'activity-preserve-selected-trip',
        hasPositionData: () => true,
        getPositionData: () => [
          { latitudeDegrees: 40.64, longitudeDegrees: 22.94 },
          { latitudeDegrees: 40.65, longitudeDegrees: 22.95 },
        ],
        getDuration: () => ({ getDisplayValue: () => '00:30:00' }),
        getDistance: () => ({ getDisplayValue: () => '5.0', getDisplayUnit: () => 'km' }),
        getStat: () => null,
        getAllEvents: () => [],
      };

      const event = createMockEvent('preserve-selected-trip-event', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [activity];

      const otherActivity = {
        ...activity,
        getID: () => 'activity-preserve-other-trip',
        getPositionData: () => [
          { latitudeDegrees: 60.16, longitudeDegrees: 24.93 },
          { latitudeDegrees: 60.17, longitudeDegrees: 24.94 },
        ],
      };

      const otherEvent = createMockEvent('preserve-other-trip-event', '2024-11-09T08:00:00Z', 60.16, 24.93);
      otherEvent.getActivities = () => [otherActivity];
      mockEventService.getEventsBy.mockReturnValue(of([event, otherEvent]));

      const load = (component as any).loadTracksMapForUserByDateRange(
        mockUser,
        DateRanges.thisMonth,
        [ActivityTypes.Running],
      );

      await mapRenderTickStarted;

      component.onDetectedTripSelected(createDetectedTrip({
        eventIds: ['preserve-selected-trip-event'],
      }));
      resolveMapRenderTick();
      await load;

      expect(fitBoundsSpy).toHaveBeenCalledTimes(1);
      expect(fitBoundsSpy).toHaveBeenCalledWith([[22.94, 40.64], [22.95, 40.65]]);
    });

    it('should update popup state from start marker selection handler', async () => {
      await component.ngOnInit();
      fixture.detectChanges();
      await waitForAsyncWork();

      const manager = (component as any).tracksMapManager as any;
      const selectionHandler = manager.startSelectionHandler as ((selection: any) => void);
      expect(typeof selectionHandler).toBe('function');

      component.searchPeekExpanded.set(true);
      component.detectedTripsPanelExpanded.set(true);

      selectionHandler({
        eventId: 'event-1',
        activityId: 'activity-1',
        activityType: 'Running',
        startDate: 1731062400000,
        durationLabel: '01:00:00',
        distanceLabel: '10 km',
        lng: 10,
        lat: 20
      });

      expect(component.selectedStartPoint()).toEqual(expect.objectContaining({
        eventId: 'event-1',
        activityId: 'activity-1'
      }));
      expect(component.selectedStartPointScreen()).toEqual({ x: 100, y: 120 });
      expect(component.searchPeekExpanded()).toBe(false);
      expect(component.detectedTripsPanelExpanded()).toBe(false);
      expect(mockMap.easeTo).toHaveBeenCalledWith(expect.objectContaining({
        center: [10, 20],
        essential: true,
        animate: true
      }));

      selectionHandler(null);
      expect(component.selectedStartPoint()).toBeNull();
      expect(component.selectedStartPointScreen()).toBeNull();
    });

    it('should navigate to event when opening selected start marker activity', async () => {
      component.user = mockUser as any;
      component.selectedStartPoint.set({
        eventId: 'event-42',
        activityId: 'activity-42',
        activityType: 'Running',
        startDate: 1731062400000,
        durationLabel: '00:40:00',
        distanceLabel: '7 km',
        lng: 10,
        lat: 20
      });
      component.selectedStartPointScreen.set({ x: 120, y: 140 });

      component.openSelectedStartPointEvent();

      const router = TestBed.inject(Router);
      expect(router.navigate).toHaveBeenCalledWith(['/user', 'user-1', 'event', 'event-42']);
      expect(component.selectedStartPoint()).toBeNull();
      expect(component.selectedStartPointScreen()).toBeNull();
    });

    it('should build start-point popup content from shared popup service using event data', () => {
      const event = createMockEvent('event-1', '2024-11-08T08:00:00Z', 40.64, 22.94);
      event.getActivities = () => [];
      (event as any).getDuration = () => ({ getType: () => 'DataDuration', getDisplayValue: (..._args: any[]) => '00:45:00', getDisplayUnit: () => '' });
      (event as any).getDistance = () => ({ getType: () => 'DataDistance', getDisplayValue: () => '8.5', getDisplayUnit: () => 'km' });
      (event as any).getStat = (type: string) => {
        if (type === DataPaceAvg.type) {
          return {
            getDisplayValue: () => '5:20',
            getDisplayUnit: () => 'min/km',
            getType: () => DataPaceAvg.type
          };
        }

        return null;
      };

      (event as any).getActivityTypesAsArray = () => [ActivityTypes.Running];
      (event as any).getActivityTypesAsString = () => 'Running';
      component['eventsById'].set('event-1', event);

      const popupContent = component.getStartPointPopupContent({
        eventId: 'event-1',
      } as any);

      expect(popupContent?.metrics).toEqual([
        expect.objectContaining({ value: '00:45:00', label: 'Duration' }),
        { value: '8.5', label: 'km' },
        { value: '5:20', label: 'min/km' },
      ]);
      expect(popupContent?.iconEventType).toBe('Running');
    });
  });

  describe('Trip detection suggestions', () => {
    it('renders both peek panels when user has detected trips', () => {
      component.user = mockUser as any;
      component.detectedTrips.set([createDetectedTrip()]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const searchPanel = fixture.nativeElement.querySelector('app-peek-panel.tracks-search-peek');
      const tripsPanel = fixture.nativeElement.querySelector('app-peek-panel.tracks-trips-peek');
      expect(searchPanel).not.toBeNull();
      expect(tripsPanel).not.toBeNull();
    });

    it('uses the shared compact event search layout for the tracks search panel', () => {
      component.user = mockUser as any;
      fixture.detectChanges();

      const eventSearchDebug = fixture.debugElement.query(By.css(
        'app-peek-panel.tracks-search-peek app-event-search.compact-filter-layout'
      ));

      const eventSearch = optionalTestElement(fixture.nativeElement.querySelector(
        'app-peek-panel.tracks-search-peek app-event-search.compact-filter-layout'
      ), HTMLElement);

      expect(eventSearch).not.toBeNull();
      expect(eventSearchDebug.properties['showDatePicker']).toBe(true);
      expect(eventSearchDebug.properties['showActivityTypePicker']).toBe(true);
      expect(eventSearchDebug.properties['dateRangesToShow']).toContain(DateRanges.custom);
    });

    it('hides trips peek panel when no trips and no home area are detected', () => {
      component.user = mockUser as any;
      component.detectedTrips.set([]);
      component.detectedHomeArea.set(null);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripsPanel = fixture.nativeElement.querySelector('app-peek-panel.tracks-trips-peek');
      expect(tripsPanel).toBeNull();
    });

    it('renders trips peek panel when only a home area is detected', () => {
      component.user = mockUser as any;
      component.detectedTrips.set([]);
      component.detectedHomeArea.set({
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      });
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripsPanel = fixture.nativeElement.querySelector('app-peek-panel.tracks-trips-peek');
      const tripButtons = fixture.nativeElement.querySelectorAll('.detected-trip-button') as NodeListOf<HTMLButtonElement>;
      expect(tripsPanel).not.toBeNull();
      expect(tripButtons.length).toBe(1);
      expect(tripButtons[0]?.textContent).toContain('Home');
    });

    it('expands the trips panel when detection finds only a home area', async () => {
      const restoreMediaQuery = stubMediaQueryMatch(true);

      const homeArea = {
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      };

      component['promiseTime'] = 1;
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({ homeArea }));

      try {
        await component['updateDetectedTripsForCurrentLoad']([], [], 1);

        expect(component.detectedTrips()).toEqual([]);
        expect(component.detectedHomeArea()).toEqual(homeArea);
        expect(component.detectedTripsPanelExpanded()).toBe(true);
      } finally {
        restoreMediaQuery();
      }
    });

    it('keeps Home first while sorting trips newest-first by default and persists sort changes', () => {
      vi.spyOn(component, 'ngOnInit').mockResolvedValue();
      component.detectedTrips.set([
        createDetectedTrip({
          tripId: 'trip-oldest',
          locationLabel: 'Oldest trip',
          startDate: new Date('2022-11-08T00:00:00Z'),
          endDate: new Date('2022-11-16T00:00:00Z'),
        }),
        createDetectedTrip({
          tripId: 'trip-newest',
          locationLabel: 'Newest trip',
          startDate: new Date('2024-11-08T00:00:00Z'),
          endDate: new Date('2024-11-16T00:00:00Z'),
        }),
      ]);
      component.detectedHomeArea.set({
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      });
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripLocations = () => Array.from(
        fixture.nativeElement.querySelectorAll('.trip-location') as NodeListOf<HTMLElement>,
      ).map((element) => element.textContent?.trim());

      const sortButton = optionalTestElement(fixture.nativeElement.querySelector(
        'button[aria-label="Showing newest trips first. Show oldest trips first."]',
      ), HTMLButtonElement);

      expect(tripLocations()).toEqual(['Home', 'Newest trip', 'Oldest trip']);
      expect(sortButton).not.toBeNull();

      sortButton?.click();

      expect(mockUserSettingsQuery.updateMyTracksSettings).toHaveBeenLastCalledWith({
        tripSortDirection: 'asc',
      });

      mockUserSettingsQuery.myTracksSettings.set({
        ...mockUserSettingsQuery.myTracksSettings(),
        tripSortDirection: 'asc',
      });

      expect(component.displayedDetectedTrips().map((trip) => trip.locationLabel)).toEqual([
        'Oldest trip',
        'Newest trip',
      ]);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector(
        'button[aria-label="Showing oldest trips first. Show newest trips first."]',
      )).not.toBeNull();
    });

    it('toggles detected-trips panel state without changing settings', () => {
      component.hasEvaluatedTripDetection.set(true);
      component.detectedTrips.set([createDetectedTrip()]);
      component.detectedTripsPanelExpanded.set(true);
      fixture.detectChanges();

      const beforeCalls = mockUserSettingsQuery.updateMyTracksSettings.mock.calls.length;
      const toggle = requireTestElement(fixture.nativeElement.querySelector('.tracks-trips-peek .peek-toggle'), HTMLButtonElement);
      toggle.click();
      fixture.detectChanges();

      expect(component.detectedTripsPanelExpanded()).toBe(false);
      expect(mockUserSettingsQuery.updateMyTracksSettings.mock.calls.length).toBe(beforeCalls);
    });

    it('should generate suggestions from activities in the selected range', async () => {
      const restoreMediaQuery = stubMediaQueryMatch(true);
      const event = createMockEvent('trip-nepal-1', '2024-11-08T08:00:00Z', 27.7172, 85.3240);
      const homeEvent = createMockEvent('home-athens-1', '2024-08-08T08:00:00Z', 37.9838, 23.7275);
      const setHomeAreaSpy = vi.spyOn(component['tracksMapManager'], 'setHomeArea');
      mockEventService.getEventsBy
        .mockReturnValueOnce(of([event]))
        .mockReturnValueOnce(of([homeEvent]));
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({
        trips: [{
          tripId: 'trip-nepal',
          destinationId: 'destination-nepal',
          destinationVisitIndex: 1,
          destinationVisitCount: 1,
          isRevisit: false,
          eventIds: ['trip-nepal-1'],
          startDate: new Date('2024-11-08T08:00:00Z'),
          endDate: new Date('2024-11-16T08:00:00Z'),
          activityCount: 3,
          centroidLat: 27.7172,
          centroidLng: 85.3240,
          bounds: {
            west: 85.20,
            east: 85.40,
            south: 27.60,
            north: 27.80,
          },
        }],
        homeArea: {
          destinationId: 'destination-home',
          pointCount: 5,
          pointShare: 0.62,
          centroidLat: 37.9838,
          centroidLng: 23.7275,
          bounds: {
            west: 23.71,
            east: 23.74,
            south: 37.97,
            north: 38.0,
          },
          radiusKm: 3.2,
        },
      }));
      mockTripLocationLabelService.resolveTripLocationFromCandidates.mockResolvedValue({
        city: 'Kathmandu',
        country: 'Nepal',
        label: 'Kathmandu, Nepal',
      });

      try {
        await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
        await waitForAsyncWork();

        expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledTimes(1);
        expect(mockTripDetectionService.detectTripsWithContext.mock.calls[0][0]).toEqual([
          expect.objectContaining({ eventId: 'trip-nepal-1' })
        ]);
        expect(mockTripDetectionService.detectTripsWithContext.mock.calls[0][1]).toEqual({
          homeInferenceInputs: [
            expect.objectContaining({ eventId: 'home-athens-1' })
          ]
        });
        expect(mockTripLocationLabelService.resolveTripLocationFromCandidates).toHaveBeenCalledWith([
          { latitudeDegrees: 27.7172, longitudeDegrees: 85.3240 }
        ]);
        expect(mockTripLocationLabelService.resolveTripLocation).not.toHaveBeenCalled();
        expect(setHomeAreaSpy).toHaveBeenCalledWith(expect.objectContaining({
          destinationId: 'destination-home',
          radiusKm: 3.2,
        }));
        expect(component.detectedTrips().length).toBe(1);
        expect(component.detectedTripsPanelExpanded()).toBe(true);
        expect(component.detectedTrips()[0].locationLabel).toBe('Kathmandu, Nepal');
        expect(component.hasEvaluatedTripDetection()).toBe(true);
      } finally {
        restoreMediaQuery();
      }
    });

    it('keeps the detected-trips panel collapsed after the initial mobile detection', async () => {
      const restoreMediaQuery = stubMediaQueryMatch(false);
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({
        trips: [createDetectedTrip()],
      }));

      try {
        await component['updateDetectedTripsForCurrentLoad']([], [], 0);

        expect(component.detectedTripsPanelExpanded()).toBe(false);
      } finally {
        restoreMediaQuery();
      }
    });

    it('should detect and commit trips before the final polyline render', async () => {
      const trackManager = component['tracksMapManager'];
      const setHomeAreaSpy = vi.spyOn(trackManager, 'setHomeArea');
      const setTracksFromPreparedSpy = vi.spyOn(trackManager, 'setTracksFromPrepared');
      const event = createMockEvent('trip-stage-event', '2024-11-08T08:00:00Z', 27.7172, 85.3240);
      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({
        trips: [{
          tripId: 'trip-stage',
          destinationId: 'destination-stage',
          destinationVisitIndex: 1,
          destinationVisitCount: 1,
          isRevisit: false,
          eventIds: ['trip-stage-event'],
          startDate: new Date('2024-11-08T08:00:00Z'),
          endDate: new Date('2024-11-09T08:00:00Z'),
          activityCount: 1,
          centroidLat: 27.7172,
          centroidLng: 85.3240,
          bounds: {
            west: 85.20,
            east: 85.40,
            south: 27.60,
            north: 27.80,
          },
        }],
        homeArea: {
          destinationId: 'destination-home',
          pointCount: 3,
          pointShare: 0.5,
          centroidLat: 37.9838,
          centroidLng: 23.7275,
          bounds: {
            west: 23.71,
            east: 23.74,
            south: 37.97,
            north: 38.0,
          },
          radiusKm: 3.2,
        },
      }));
      mockTripLocationLabelService.resolveTripLocationFromCandidates.mockResolvedValue({
        city: 'Kathmandu',
        country: 'Nepal',
        label: 'Kathmandu, Nepal',
      });

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.all, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(setHomeAreaSpy).toHaveBeenCalled();
      expect(setTracksFromPreparedSpy).toHaveBeenCalled();
      expect(setHomeAreaSpy.mock.invocationCallOrder[0]).toBeLessThan(setTracksFromPreparedSpy.mock.invocationCallOrder[0]);
    });

    it('should apply requested activity-type filters during the early trip detection phase', async () => {
      const runningEvent = createMockEvent('trip-running-event', '2024-11-08T08:00:00Z', 40.64, 22.94, ActivityTypes.Running);
      const cyclingEvent = createMockEvent('trip-cycling-event', '2024-11-09T08:00:00Z', 40.66, 22.96, ActivityTypes.Cycling);
      mockEventService.getEventsBy.mockReturnValue(of([runningEvent, cyclingEvent]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.all, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledTimes(1);
      expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledWith([
        expect.objectContaining({ eventId: 'trip-running-event' })
      ], {
        homeInferenceInputs: [
          expect.objectContaining({ eventId: 'trip-running-event' })
        ]
      });
    });

    it('derives activity filter options from trackable events in the selected date range', async () => {
      const runningEvent = createMockEvent('filter-running-event', '2024-11-08T08:00:00Z', 40.64, 22.94, ActivityTypes.Running);
      const cyclingEvent = createMockEvent('filter-cycling-event', '2024-11-09T08:00:00Z', 40.66, 22.96, ActivityTypes.Cycling);

      const nonTrackableSwimmingEvent = {
        ...createMockEvent('filter-swimming-event', '2024-11-10T08:00:00Z', 40.68, 22.98, ActivityTypes.Swimming),
        getStat: () => undefined,
      };

      mockEventService.getEventsBy.mockReturnValue(of([
        runningEvent,
        cyclingEvent,
        nonTrackableSwimmingEvent,
      ]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.all, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(component.availableMyTracksActivityTypes()).toEqual([
        ActivityTypes.Running,
        ActivityTypes.Cycling,
      ]);
    });

    it('keeps a saved specific sport visible in Tracks without changing exact matching', async () => {
      const savedType = CompatibleTrainingActivityTypes.RoadRunning;
      const roadRunning = createMockEvent('filter-road-running', '2024-11-08T08:00:00Z', 40.64, 22.94, savedType);
      const broadRunning = createMockEvent('filter-broad-running', '2024-11-09T08:00:00Z', 40.66, 22.96, ActivityTypes.Running);
      mockEventService.getEventsBy.mockReturnValue(of([roadRunning, broadRunning]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.all, [savedType]);
      await waitForAsyncWork();

      expect(component.availableMyTracksActivityTypes()).toEqual([savedType, ActivityTypes.Running]);
      expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledWith([
        expect.objectContaining({ eventId: 'filter-road-running' }),
      ], {
        homeInferenceInputs: [expect.objectContaining({ eventId: 'filter-road-running' })],
      });
    });

    it('resolves location labels per trip for revisits that share a destination id', async () => {
      const firstVisitEvent = createMockEvent('trip-nepal-visit-1', '2024-11-08T08:00:00Z', 27.7172, 85.3240);
      const secondVisitEvent = createMockEvent('trip-nepal-visit-2', '2024-11-16T08:00:00Z', 27.7201, 85.3301);
      mockEventService.getEventsBy.mockReturnValue(of([firstVisitEvent, secondVisitEvent]));
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({
        trips: [
          {
            tripId: 'trip-nepal-1',
            destinationId: 'destination-nepal',
            destinationVisitIndex: 1,
            destinationVisitCount: 2,
            isRevisit: false,
            eventIds: ['trip-nepal-visit-1'],
            startDate: new Date('2024-11-08T08:00:00Z'),
            endDate: new Date('2024-11-09T10:00:00Z'),
            activityCount: 2,
            centroidLat: 27.7172,
            centroidLng: 85.3240,
            bounds: {
              west: 85.20,
              east: 85.40,
              south: 27.60,
              north: 27.80,
            },
          },
          {
            tripId: 'trip-nepal-2',
            destinationId: 'destination-nepal',
            destinationVisitIndex: 2,
            destinationVisitCount: 2,
            isRevisit: true,
            eventIds: ['trip-nepal-visit-2'],
            startDate: new Date('2024-11-16T08:00:00Z'),
            endDate: new Date('2024-11-17T10:00:00Z'),
            activityCount: 2,
            centroidLat: 27.7201,
            centroidLng: 85.3301,
            bounds: {
              west: 85.22,
              east: 85.45,
              south: 27.61,
              north: 27.82,
            },
          },
        ],
      }));
      mockTripLocationLabelService.resolveTripLocationFromCandidates
        .mockResolvedValueOnce({
          city: 'Ano Chora',
          country: 'Greece',
          label: 'Ano Chora, Greece',
        })
        .mockResolvedValueOnce({
          city: 'Patras',
          country: 'Greece',
          label: 'Patras, Greece',
        });

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockTripLocationLabelService.resolveTripLocationFromCandidates).toHaveBeenCalledTimes(2);
      expect(mockTripLocationLabelService.resolveTripLocationFromCandidates).toHaveBeenNthCalledWith(1, [
        { latitudeDegrees: 27.7172, longitudeDegrees: 85.3240 },
      ]);
      expect(mockTripLocationLabelService.resolveTripLocationFromCandidates).toHaveBeenNthCalledWith(2, [
        { latitudeDegrees: 27.7201, longitudeDegrees: 85.3301 },
      ]);
      expect(mockTripLocationLabelService.resolveTripLocation).not.toHaveBeenCalled();
      expect(component.detectedTrips().map((trip) => trip.locationLabel)).toEqual(['Ano Chora, Greece', 'Patras, Greece']);
    });

    it('falls back to "Trip" when location label resolution returns null', () => {
      component.detectedTrips.set([createDetectedTrip({ locationLabel: null })]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const locationLabel = optionalTestElement(fixture.nativeElement.querySelector('.trip-location'), HTMLElement);
      expect(locationLabel?.textContent?.trim()).toBe('Trip');
    });

    it('should recompute suggestions when date range changes', async () => {
      const rangeAEvent = createMockEvent('range-a-event', '2024-02-01T08:00:00Z', 40.6401, 22.9444);
      const rangeBEvent = createMockEvent('range-b-event', '2024-04-13T08:00:00Z', 38.4237, 27.1428);

      mockEventService.getEventsBy
        .mockReturnValueOnce(of([rangeAEvent]))
        .mockReturnValueOnce(of([createMockEvent('range-a-home', '2024-01-20T08:00:00Z', 37.98, 23.72)]))
        .mockReturnValueOnce(of([rangeBEvent]))
        .mockReturnValueOnce(of([createMockEvent('range-b-home', '2024-03-20T08:00:00Z', 37.98, 23.72)]));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.thisWeek, [ActivityTypes.Running]);
      await waitForAsyncWork();

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.lastMonth, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledTimes(2);
      expect(mockTripDetectionService.detectTripsWithContext.mock.calls[0][0]).toEqual([
        expect.objectContaining({ eventId: 'range-a-event' })
      ]);
      expect(mockTripDetectionService.detectTripsWithContext.mock.calls[0][1]).toEqual({
        homeInferenceInputs: [
          expect.objectContaining({ eventId: 'range-a-home' })
        ]
      });
      expect(mockTripDetectionService.detectTripsWithContext.mock.calls[1][0]).toEqual([
        expect.objectContaining({ eventId: 'range-b-event' })
      ]);
      expect(mockTripDetectionService.detectTripsWithContext.mock.calls[1][1]).toEqual({
        homeInferenceInputs: [
          expect.objectContaining({ eventId: 'range-b-home' })
        ]
      });
    });

    it('should reuse current candidates for home inference on DateRanges.all without an extra history query', async () => {
      const event = createMockEvent('trip-all-1', '2024-11-08T08:00:00Z', 27.7172, 85.3240);
      mockEventService.getEventsBy.mockReturnValue(of([event]));
      mockTripDetectionService.detectTripsWithContext.mockReturnValue(createTripDetectionResult({
        trips: [
          {
            tripId: 'trip-all',
            destinationId: 'destination-all',
            destinationVisitIndex: 1,
            destinationVisitCount: 1,
            isRevisit: false,
            eventIds: ['trip-all-1'],
            startDate: new Date('2024-11-08T08:00:00Z'),
            endDate: new Date('2024-11-16T08:00:00Z'),
            activityCount: 3,
            centroidLat: 27.7172,
            centroidLng: 85.3240,
            bounds: {
              west: 85.20,
              east: 85.40,
              south: 27.60,
              north: 27.80,
            },
          }
        ],
      }));

      await (component as any).loadTracksMapForUserByDateRange(mockUser, DateRanges.all, [ActivityTypes.Running]);
      await waitForAsyncWork();

      expect(mockEventService.getEventsOnceBy).toHaveBeenCalledTimes(1);
      expect(mockTripDetectionService.detectTripsWithContext).toHaveBeenCalledWith([
        expect.objectContaining({ eventId: 'trip-all-1' })
      ], {
        homeInferenceInputs: [
          expect.objectContaining({ eventId: 'trip-all-1' })
        ]
      });
    });

    it('should fit bounds when a detected trip is clicked without changing settings', () => {
      const fitBoundsSpy = vi.spyOn(component as any, 'fitBoundsToTracks');
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([createDetectedTrip()]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const beforeCalls = mockUserSettingsQuery.updateMyTracksSettings.mock.calls.length;
      const tripButton = optionalTestElement(fixture.nativeElement.querySelector('.detected-trip-button'), HTMLButtonElement);
      tripButton?.click();

      expect(fitBoundsSpy).toHaveBeenCalledWith([[84.9, 27.5], [85.6, 28]]);
      expect(setTripAreaSpy).toHaveBeenCalledWith(expect.objectContaining({
        tripId: 'trip-id',
      }));
      expect(component.selectedDetectedTripId()).toBe('trip-id');
      expect(mockUserSettingsQuery.updateMyTracksSettings.mock.calls.length).toBe(beforeCalls);
    });

    it('should fit bounds using trip event track coordinates when available', () => {
      const fitBoundsSpy = vi.spyOn(component as any, 'fitBoundsToTracks');
      component['trackCoordinatesByEventId'].set('event-1', [[85, 27.7], [85.2, 27.8]]);
      component['trackCoordinatesByEventId'].set('event-2', [[85.3, 27.81], [85.5, 27.9]]);
      component.detectedTrips.set([createDetectedTrip({ eventIds: ['event-1', 'event-2'] })]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButton = optionalTestElement(fixture.nativeElement.querySelector('.detected-trip-button'), HTMLButtonElement);
      tripButton?.click();

      expect(fitBoundsSpy).toHaveBeenCalledWith([
        [85, 27.7],
        [85.2, 27.8],
        [85.3, 27.81],
        [85.5, 27.9],
      ]);
    });

    it('should render a home entry above the trip list when a home area exists', () => {
      component.detectedTrips.set([createDetectedTrip()]);
      component.detectedHomeArea.set({
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      });
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButtons = fixture.nativeElement.querySelectorAll('.detected-trip-button') as NodeListOf<HTMLButtonElement>;
      expect(tripButtons[0]?.textContent).toContain('Home');
      expect(tripButtons[1]?.textContent).toContain('Nepal');
    });

    it('should select home from the peek card and clear the trip area overlay', () => {
      const fitBoundsSpy = vi.spyOn(component as any, 'fitBoundsToTracks');
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([createDetectedTrip()]);
      component.detectedHomeArea.set({
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      });
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButtons = fixture.debugElement.queryAll(By.css('.detected-trip-button'));
      tripButtons[1]?.triggerEventHandler('click');
      tripButtons[0]?.triggerEventHandler('click');
      fixture.detectChanges();
      const updatedTripButtons = fixture.nativeElement.querySelectorAll('.detected-trip-button') as NodeListOf<HTMLButtonElement>;

      expect(fitBoundsSpy).toHaveBeenLastCalledWith([
        [23.71, 37.97],
        [23.74, 38.0],
      ]);
      expect(setTripAreaSpy).toHaveBeenLastCalledWith(null);
      expect(component.isHomeEntrySelected()).toBe(true);
      expect(updatedTripButtons[0]?.classList.contains('is-selected')).toBe(true);
      expect(updatedTripButtons[1]?.classList.contains('is-selected')).toBe(false);
    });

    it('should temporarily clear the selected trip overlay when the home entry is hovered', () => {
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([createDetectedTrip()]);
      component.detectedHomeArea.set({
        destinationId: 'destination-home',
        pointCount: 5,
        pointShare: 0.6,
        centroidLat: 37.9838,
        centroidLng: 23.7275,
        bounds: {
          west: 23.71,
          east: 23.74,
          south: 37.97,
          north: 38.0,
        },
        radiusKm: 3.2,
      });
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButtons = fixture.nativeElement.querySelectorAll('.detected-trip-button') as NodeListOf<HTMLButtonElement>;
      tripButtons[1]?.click();
      tripButtons[0]?.dispatchEvent(new Event('pointerenter'));
      expect(setTripAreaSpy).toHaveBeenLastCalledWith(null);

      tripButtons[0]?.dispatchEvent(new Event('pointerleave'));
      expect(setTripAreaSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        tripId: 'trip-id',
      }));
    });

    it('should highlight the hovered detected trip area from the peek card', () => {
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([createDetectedTrip()]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButton = optionalTestElement(fixture.nativeElement.querySelector('.detected-trip-button'), HTMLButtonElement);
      tripButton?.dispatchEvent(new Event('pointerenter'));

      expect(component.hoveredDetectedTripId()).toBe('trip-id');
      expect(setTripAreaSpy).toHaveBeenCalledWith(expect.objectContaining({
        tripId: 'trip-id',
        centroidLat: 27.7172,
        centroidLng: 85.324,
      }));
    });

    it('should clear the trip area highlight when hover ends and no trip is selected', () => {
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([createDetectedTrip()]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButton = optionalTestElement(fixture.nativeElement.querySelector('.detected-trip-button'), HTMLButtonElement);
      tripButton?.dispatchEvent(new Event('pointerenter'));
      tripButton?.dispatchEvent(new Event('pointerleave'));

      expect(component.hoveredDetectedTripId()).toBeNull();
      expect(setTripAreaSpy).toHaveBeenLastCalledWith(null);
    });

    it('should keep the selected trip area visible after hover ends', () => {
      const setTripAreaSpy = vi.spyOn(component['tracksMapManager'], 'setTripArea');
      component.detectedTrips.set([
        createDetectedTrip({
          tripId: 'trip-selected',
          destinationId: 'destination-selected',
          locationLabel: 'Selected trip',
          centroidLat: 27.7172,
          centroidLng: 85.3240,
          bounds: {
            west: 85.20,
            east: 85.40,
            south: 27.60,
            north: 27.80,
          },
        }),
        createDetectedTrip({
          tripId: 'trip-hovered',
          destinationId: 'destination-hovered',
          locationLabel: 'Hovered trip',
          centroidLat: 48.8566,
          centroidLng: 2.3522,
          bounds: {
            west: 2.10,
            east: 2.60,
            south: 48.75,
            north: 48.95,
          },
        }),
      ]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButtons = Array.from(
        fixture.nativeElement.querySelectorAll('.detected-trip-button') as NodeListOf<HTMLButtonElement>,
      );

      const selectedTripButton = tripButtons.find((button) => button.textContent?.includes('Selected trip'));
      const hoveredTripButton = tripButtons.find((button) => button.textContent?.includes('Hovered trip'));
      selectedTripButton?.click();
      hoveredTripButton?.dispatchEvent(new Event('pointerenter'));
      hoveredTripButton?.dispatchEvent(new Event('pointerleave'));

      expect(component.selectedDetectedTripId()).toBe('trip-selected');
      expect(component.hoveredDetectedTripId()).toBeNull();
      expect(setTripAreaSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        tripId: 'trip-selected',
        centroidLat: 27.7172,
        centroidLng: 85.324,
      }));
    });

    it('should mark the selected detected trip button', () => {
      component.detectedTrips.set([createDetectedTrip()]);
      component.hasEvaluatedTripDetection.set(true);
      fixture.detectChanges();

      const tripButton = fixture.debugElement.query(By.css('.detected-trip-button'));
      tripButton.triggerEventHandler('click');
      fixture.detectChanges();

      expect(tripButton.nativeElement.classList.contains('is-selected')).toBe(true);
      expect(tripButton.attributes['aria-pressed']).toBe('true');
    });
  });
});
