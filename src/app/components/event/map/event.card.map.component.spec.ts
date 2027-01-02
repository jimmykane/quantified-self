import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EventCardMapComponent } from './event.card.map.component';
import { ChangeDetectorRef, CUSTOM_ELEMENTS_SCHEMA, NgZone, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { LoggerService } from '../../../services/logger.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppActivityCursorService } from '../../../services/activity-cursor/app-activity-cursor.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppThemes, DataJumpEvent, DynamicDataLoader, LapTypes } from '@sports-alliance/sports-lib';
import { AppUserSettingsQueryService } from '../../../services/app.user-settings-query.service';
import { MarkerFactoryService } from '../../../services/map/marker-factory.service';
import { MapboxLoaderService } from '../../../services/mapbox-loader.service';
import { MapStyleService } from '../../../services/map-style.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { BackDismissDirective } from '../../../directives/back-dismiss.directive';
import { handleAndroidBackOverlay } from '../../../helpers/android-webview.helper';
import { requireTestElement } from '../../../test-support/dom-elements';

describe('EventCardMapComponent', () => {
  let component: EventCardMapComponent;
  let fixture: ComponentFixture<EventCardMapComponent>;
  let mockMap: any;
  let mockMapboxLoader: any;
  let mockMapStyleService: any;
  let mockSettingsQuery: any;
  let mockActivityCursorService: { cursors: Subject<any[]> };
  const mockHaptics = { selection: vi.fn(), error: vi.fn() };

  const makeStat = (value: string, unit = '') => ({
    getDisplayValue: () => value,
    getDisplayUnit: () => unit,
  });

  const makeActivity = (id: string, name: string, endLatitude = 40.2) => ({
    creator: { name },
    getID: () => id,
    startDate: new Date(0),
    hasPositionData: () => true,
    getSquashedPositionData: () => [
      { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
      { latitudeDegrees: endLatitude, longitudeDegrees: 22.2 },
    ],
    generateTimeStream: vi.fn(() => ({ getData: () => [0, 1] })),
    getLaps: () => [],
    getAllEvents: () => [],
  });

  beforeEach(async () => {
    mockMap = {
      addControl: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      remove: vi.fn(),
      resize: vi.fn(),
      panTo: vi.fn(),
      getSource: vi.fn().mockReturnValue(null),
      addSource: vi.fn(),
      getLayer: vi.fn().mockReturnValue(null),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn(),
      fitBounds: vi.fn(),
      project: vi.fn().mockReturnValue({ x: 100, y: 100 }),
      setStyle: vi.fn(),
      setPaintProperty: vi.fn(),
      setLayoutProperty: vi.fn(),
    };

    mockMapboxLoader = {
      createMap: vi.fn().mockResolvedValue(mockMap),
      loadMapbox: vi.fn().mockResolvedValue({
        Marker: class {
          setLngLat() { return this; }
          addTo() { return this; }
          remove() { return this; }
        },
        NavigationControl: class { },
        ScaleControl: class { },
        LngLatBounds: class {
          extend = vi.fn();
        }
      })
    };

    mockMapStyleService = {
      resolve: vi.fn().mockReturnValue({ styleUrl: 'mapbox://styles/mapbox/standard', preset: 'day' }),
      isStandard: vi.fn().mockReturnValue(true),
      createSynchronizer: vi.fn().mockReturnValue({ update: vi.fn() }),
      adjustColorForTheme: vi.fn((color: string) => color)
    };

    mockSettingsQuery = {
      mapSettings: signal({ mapType: 'roadmap' }),
      chartSettings: signal({}),
      unitSettings: signal({}),
      updateMapSettings: vi.fn()
    };

    mockActivityCursorService = {
      cursors: new Subject<any[]>(),
    };
    mockHaptics.selection.mockClear();
    mockHaptics.error.mockClear();

    await TestBed.configureTestingModule({
      imports: [BackDismissDirective, MatButtonModule, MatIconModule, MatMenuModule, MatTooltipModule, MatProgressSpinnerModule, NoopAnimationsModule],
      declarations: [EventCardMapComponent],
      providers: [
        { provide: MapboxLoaderService, useValue: mockMapboxLoader },
        { provide: MapStyleService, useValue: mockMapStyleService },
        {
          provide: AppEventColorService,
          useValue: {
            getActivityColor: vi.fn().mockReturnValue('#ff0000')
          }
        },
        {
          provide: LoggerService,
          useValue: {
            error: vi.fn(),
            warn: vi.fn(),
            log: vi.fn(),
            info: vi.fn(),
          }
        },
        { provide: AppUserService, useValue: { updateUserProperties: vi.fn() } },
        { provide: AppActivityCursorService, useValue: mockActivityCursorService },
        { provide: AppHapticsService, useValue: mockHaptics },
        {
          provide: AppThemeService,
          useValue: {
            appTheme: signal(AppThemes.Normal)
          }
        },
        { provide: AppUserSettingsQueryService, useValue: mockSettingsQuery },
        {
          provide: MarkerFactoryService,
          useValue: {
            createHomeMarker: vi.fn().mockReturnValue(document.createElement('div')),
            createFlagMarker: vi.fn().mockReturnValue(document.createElement('div')),
            createLapMarker: vi.fn().mockReturnValue(document.createElement('div')),
            createCursorMarker: vi.fn().mockReturnValue(document.createElement('div')),
            createJumpMarker: vi.fn().mockReturnValue(document.createElement('div')),
          }
        },
        { provide: NgZone, useValue: new NgZone({ enableLongStackTrace: false }) },
        ChangeDetectorRef
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA]
    }).compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(EventCardMapComponent);
    component = fixture.componentInstance;

    component.user = { uid: 'test' } as any;
    component.targetUserID = 'target-user';
    component.event = {
      getActivities: () => []
    } as any;
    component.selectedActivities = [];

    fixture.detectChanges();
    await fixture.whenStable();
  });

  const emitMapEvent = (eventName: string, payload?: any) => {
    const handlers = mockMap.on.mock.calls
      .filter((call: any[]) => call[0] === eventName)
      .map((call: any[]) => call[1]);

    handlers.forEach((handler: any) => handler(payload));
  };

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  function showMapWithTrack(): HTMLElement {
    const activities = [makeActivity('a', 'Synthetic recording')];
    fixture.componentRef.setInput('event', { getID: () => 'fullscreen-event', getActivities: () => activities });
    fixture.componentRef.setInput('selectedActivities', activities);
    fixture.detectChanges();
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
    emitMapEvent('style.load');
    fixture.detectChanges();

    return fixture.nativeElement;
  }

  it('expands the existing map when native fullscreen is unavailable and restores it on Escape', async () => {
    const host = showMapWithTrack();
    const map = host.querySelector('.mapbox-map');
    const wrapper = host.querySelector('.map-component-wrapper');
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Open map fullscreen"]')!;
    const parent = wrapper.parentElement;
    const initializations = mockMapboxLoader.createMap.mock.calls.length;
    button.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBe(wrapper);
    expect(wrapper.querySelector('.mapbox-map')).toBe(map);
    expect(button.getAttribute('aria-label')).toBe('Exit map fullscreen');
    expect(mockMapboxLoader.createMap).toHaveBeenCalledTimes(initializations);
    expect(mockMap.remove).not.toHaveBeenCalled();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(mockMap.resize).toHaveBeenCalled();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();
    expect(wrapper.parentElement).toBe(parent);
    expect(host.querySelector('.mapbox-map')).toBe(map);
    expect(button.getAttribute('aria-label')).toBe('Open map fullscreen');
    expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
    expect(mockHaptics.selection).toHaveBeenCalledTimes(2);
  });

  it('dismisses the jump marker before leaving the expanded map on Android Back', async () => {
    const host = showMapWithTrack();
    host.querySelector<HTMLButtonElement>('[aria-label="Open map fullscreen"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();

    component['openJumpMarkerInfoWindow'](new DataJumpEvent(15, { distance: 3.2, score: 8.2 }), 40.1, 22.1);
    fixture.detectChanges();
    expect(document.querySelector('[role="dialog"] app-jump-marker-popup')).toBeTruthy();

    const back = () => handleAndroidBackOverlay(document, new Event('qs-android-back', { cancelable: true }));
    expect(back()).toBe(true);
    fixture.detectChanges();
    expect(document.querySelector('app-jump-marker-popup')).toBeNull();
    expect(document.querySelector('[role="dialog"] .mapbox-map')).toBeTruthy();

    expect(back()).toBe(true);
    fixture.detectChanges();
    expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
    expect(host.querySelector('.mapbox-map')).toBeTruthy();
  });

  it.each([false, true])('uses native fullscreen and exits the same map (WebKit: %s)', async legacy => {
    const host = showMapWithTrack();
    const wrapper = host.querySelector<HTMLElement>('.map-component-wrapper')!;
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Open map fullscreen"]')!;
    const descriptors = new Map<string, PropertyDescriptor | undefined>();
    let fullscreenElement: Element | null = null;

    const define = (name: string, value: PropertyDescriptor) => {
      descriptors.set(name, Object.getOwnPropertyDescriptor(document, name));
      Object.defineProperty(document, name, { configurable: true, ...value });
    };

    const changeFullscreen = (element: Element | null) => {
      fullscreenElement = element;
      document.dispatchEvent(new Event(legacy ? 'webkitfullscreenchange' : 'fullscreenchange'));
    };

    // Legacy WebKit returns void and changes document state on a later event.
    const request = legacy ? vi.fn() : vi.fn(async () => changeFullscreen(wrapper));
    const exit = legacy ? vi.fn() : vi.fn(async () => changeFullscreen(null));
    define('fullscreenEnabled', { value: !legacy });
    define('fullscreenElement', { get: () => legacy ? null : fullscreenElement });
    define('exitFullscreen', { value: legacy ? undefined : exit });
    define('webkitFullscreenEnabled', { value: legacy });
    define('webkitFullscreenElement', { get: () => legacy ? fullscreenElement : null });
    define('webkitExitFullscreen', { value: legacy ? exit : undefined });
    Object.defineProperty(wrapper, 'requestFullscreen', { configurable: true, value: legacy ? undefined : request });
    Object.defineProperty(wrapper, 'webkitRequestFullscreen', { configurable: true, value: legacy ? request : undefined });

    try {
      button.click();
      fixture.detectChanges();
      expect(request).toHaveBeenCalledOnce();

      if (legacy) {
        expect(button.getAttribute('aria-busy')).toBe('true');
        expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
        changeFullscreen(wrapper);
      }

      await fixture.whenStable();
      fixture.detectChanges();
      expect(fullscreenElement).toBe(wrapper);
      expect(wrapper.classList.contains('map-component-wrapper--fullscreen')).toBe(true);
      expect(button.getAttribute('aria-label')).toBe('Exit map fullscreen');
      expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
      button.click();
      fixture.detectChanges();
      expect(exit).toHaveBeenCalledOnce();

      if (legacy) {
        expect(button.getAttribute('aria-busy')).toBe('true');
        changeFullscreen(null);
      }

      await fixture.whenStable();
      fixture.detectChanges();
      expect(fullscreenElement).toBeNull();
      expect(wrapper.classList.contains('map-component-wrapper--fullscreen')).toBe(false);
      expect(button.getAttribute('aria-label')).toBe('Open map fullscreen');
      expect(host.querySelector('.mapbox-map')).toBe(wrapper.querySelector('.mapbox-map'));
      expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(document, name, descriptor);
        else Reflect.deleteProperty(document, name);
      }
    }
  });

  it.each([false, true])('falls back after native fullscreen fails and disposes the overlay on destruction (WebKit: %s)', async legacy => {
    const host = showMapWithTrack();
    const wrapper = host.querySelector<HTMLElement>('.map-component-wrapper')!;
    const descriptors = new Map<string, PropertyDescriptor | undefined>();

    const define = (name: string, value: PropertyDescriptor) => {
      descriptors.set(name, Object.getOwnPropertyDescriptor(document, name));
      Object.defineProperty(document, name, { configurable: true, ...value });
    };

    const request = legacy ? vi.fn() : vi.fn().mockRejectedValue(new Error('WebView denied fullscreen'));
    define('fullscreenEnabled', { value: !legacy });
    define('exitFullscreen', { value: legacy ? undefined : vi.fn() });
    define('webkitFullscreenEnabled', { value: legacy });
    define('webkitExitFullscreen', { value: legacy ? vi.fn() : undefined });
    Object.defineProperty(wrapper, 'requestFullscreen', { configurable: true, value: legacy ? undefined : request });
    Object.defineProperty(wrapper, 'webkitRequestFullscreen', { configurable: true, value: legacy ? request : undefined });

    try {
      host.querySelector<HTMLButtonElement>('[aria-label="Open map fullscreen"]')!.click();
      expect(request).toHaveBeenCalledOnce();

      if (legacy) {
        expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
        document.dispatchEvent(new Event('webkitfullscreenerror'));
      }

      await fixture.whenStable();
      fixture.detectChanges();
      expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBe(wrapper);
      fixture.destroy();
      expect(document.querySelector('.cdk-overlay-pane [role="dialog"]')).toBeNull();
      expect(mockMap.remove).toHaveBeenCalledOnce();
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(document, name, descriptor);
        else Reflect.deleteProperty(document, name);
      }
    }
  });

  it('uses the toolbar menu to toggle only mapped tracks and keeps at least one visible', () => {
    const activities = [
      makeActivity('a', 'Coros PACE 4'),
      makeActivity('b', 'Suunto Run'),
      makeActivity('c', 'Invalid track', 120),
    ];

    const event = { getID: () => 'comparison', getActivities: () => activities };
    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', activities);
    fixture.detectChanges();
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
    emitMapEvent('style.load');
    fixture.detectChanges();

    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const trigger = host.querySelector<HTMLButtonElement>('app-event-section-header .map-tracks-trigger');
    expect(host.querySelector('app-event-section-header .map-tracks-trigger ~ app-map-layers-actions')).not.toBeNull();
    expect(trigger?.getAttribute('aria-label')).toBe('Tracks, 2 visible');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(mockHaptics.selection).not.toHaveBeenCalled();
    const render = vi.spyOn(component['mapManager'], 'renderActivities');
    const streamReads = activities.map(activity => activity.generateTimeStream.mock.calls.length);
    const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')];

    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(items()).toHaveLength(2);
    const [coros, suunto] = items();
    expect(suunto.textContent).toContain('Suunto Run');
    mockMap.isStyleLoaded.mockReturnValue(false);
    suunto.click();
    fixture.detectChanges();

    expect(suunto.getAttribute('aria-checked')).toBe('false');
    expect(coros.disabled).toBe(true);
    expect(trigger.getAttribute('aria-label')).toBe('Tracks, 1 visible');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(render.mock.lastCall[0].map(track => track.activityId)).toEqual(['a', 'c']);
    mockMap.isStyleLoaded.mockReturnValue(true);
    emitMapEvent('style.load');
    expect(activities.map(activity => activity.generateTimeStream.mock.calls.length)).toEqual(streamReads);
    expect(component.selectedActivities).toBe(activities);
    expect(mockSettingsQuery.updateMapSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).toHaveBeenCalledTimes(2);

    mockActivityCursorService.cursors.next([{ activityID: 'b', time: 1_000, byChart: true }]);
    expect(mockMap.panTo).not.toHaveBeenCalled();
    fixture.componentRef.setInput('selectedActivities', [activities[1]]);
    fixture.detectChanges();
    expect(host.querySelector('.map-tracks-trigger')).toBeNull();
    expect(render.mock.lastCall[0].map(track => track.activityId)).toEqual(['b']);

    fixture.componentRef.setInput('selectedActivities', activities);
    fixture.detectChanges();
    expect(host.querySelector('.map-tracks-trigger')?.getAttribute('aria-label')).toBe('Tracks, 1 visible');
    expect(render.mock.lastCall[0].map(track => track.activityId)).toEqual(['a', 'c']);

    fixture.componentRef.setInput('event', { ...event, getID: () => 'another-event' });
    fixture.detectChanges();
    expect(host.querySelector('.map-tracks-trigger')?.getAttribute('aria-label')).toBe('Tracks, 2 visible');
    expect(render.mock.lastCall[0].map(track => track.activityId)).toEqual(['a', 'b', 'c']);
    expect(mockHaptics.selection).toHaveBeenCalledTimes(2);
  });

  it('refreshes the Tracks menu when new GPS data arrives for the same recording IDs', () => {
    const coros = makeActivity('a', 'Coros PACE 4');
    const original = [coros, makeActivity('b', 'Suunto Run', 120)];
    const event = { getID: () => 'comparison', getActivities: () => original };
    fixture.componentRef.setInput('event', event);
    fixture.componentRef.setInput('selectedActivities', original);
    fixture.detectChanges();
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
    emitMapEvent('style.load');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.map-tracks-trigger')).toBeNull();

    const restored = [coros, makeActivity('b', 'Suunto Run', 41.3)];
    fixture.componentRef.setInput('event', { ...event, getActivities: () => restored });
    fixture.componentRef.setInput('selectedActivities', restored);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.map-tracks-trigger')?.getAttribute('aria-label')).toBe('Tracks, 2 visible');
    expect(component.activitiesMapData[1].positions[1].latitudeDegrees).toBe(41.3);
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('leaves style resource removal to Mapbox when destroyed', () => {
    const clearAllSpy = vi.spyOn(component['mapManager'], 'clearAll');

    component.ngOnDestroy();

    expect(clearAllSpy).toHaveBeenCalledWith({ mapWillBeRemoved: true });
    expect(mockMap.remove).toHaveBeenCalledTimes(1);
  });

  it('should initialize mapbox on view init', async () => {
    await component.ngAfterViewInit();
    expect(mockMapboxLoader.createMap).toHaveBeenCalled();
    expect(mockMapboxLoader.loadMapbox).toHaveBeenCalled();
    expect(mockMapStyleService.createSynchronizer).toHaveBeenCalledWith(mockMap, expect.objectContaining({
      styleUrl: 'mapbox://styles/mapbox/standard',
      preset: 'day',
    }));
  });

  it('should flush deferred map activities once style becomes ready', async () => {
    await component.ngAfterViewInit();
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
    emitMapEvent('style.load');

    const mapActivitiesSpy = vi.spyOn(component as any, 'mapActivities');
    mapActivitiesSpy.mockClear();

    component['mapReady'] = false;
    component['requestMapActivities'](true, 'test-style-loading');
    expect(mapActivitiesSpy).not.toHaveBeenCalled();

    mockMap.isStyleLoaded.mockReturnValue(true);
    emitMapEvent('style.load');
    expect(mapActivitiesSpy).toHaveBeenCalledTimes(1);
  });

  it('flushes deferred map activities only after styledata returns and cancels on destruction', async () => {
    await component.ngAfterViewInit();
    // SAFETY: The initialized component owns this private method; observe when it flushes activity data.
    const flush = vi.spyOn(component as any, 'flushDeferredMapActivities');
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);

    emitMapEvent('styledata');
    expect(flush).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(flush).toHaveBeenCalledWith('styleReady:styledata');

    flush.mockClear();
    emitMapEvent('styledata');
    fixture.destroy();
    await Promise.resolve();
    expect(flush).not.toHaveBeenCalled();
  });

  it('should skip and defer renderMapData when style is not ready', async () => {
    await component.ngAfterViewInit();
    mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
    emitMapEvent('styledata');
    await Promise.resolve();

    (component as any).activitiesMapData = [{
      activity: { getID: () => 'activity-1' },
      positions: [
        { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
        { latitudeDegrees: 40.2, longitudeDegrees: 22.2 },
      ],
      strokeColor: '#ff0000',
      laps: [],
      jumps: [],
    }];
    const renderActivitiesSpy = vi.spyOn(component['mapManager'], 'renderActivities');

    mockMap.isStyleLoaded.mockReturnValue(false);
    component['renderMapData'](false);

    expect(renderActivitiesSpy).not.toHaveBeenCalled();
    expect(component['mapReady']).toBe(false);
    expect(component['deferredMapActivities']).toEqual(expect.objectContaining({
      lastReason: 'renderMapData:style-not-ready'
    }));
  });

  it('should call fitBoundsToTracks after initial render path with bounds', async () => {
    vi.useFakeTimers();

    try {
      await component.ngAfterViewInit();
      mockMap.isStyleLoaded = vi.fn().mockReturnValue(true);
      emitMapEvent('style.load');

      (component as any).activitiesMapData = [{
        activity: { getID: () => 'activity-1' },
        positions: [
          { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
          { latitudeDegrees: 40.2, longitudeDegrees: 22.2 },
        ],
        strokeColor: '#ff0000',
        laps: [],
        jumps: [],
      }];

      const fitBoundsSpy = vi
        .spyOn(component['mapManager'], 'fitBoundsToTracks')
        .mockReturnValue(true);

      component['renderMapData'](true);

      expect(fitBoundsSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(251);
      expect(fitBoundsSpy).toHaveBeenCalledTimes(1);
      expect(fitBoundsSpy).toHaveBeenCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should not persist default mapStyle during init when missing', async () => {
    vi.clearAllMocks();
    await component.ngOnInit();
    expect(mockSettingsQuery.updateMapSettings).not.toHaveBeenCalledWith({ mapStyle: 'default' });
  });

  it('should update mapStyle through user settings service', async () => {
    await component.onMapStyleChange('satellite');
    expect(mockSettingsQuery.updateMapSettings).toHaveBeenCalledWith({ mapStyle: 'satellite' });
  });

  it('should update 3d setting through user settings service and manager', async () => {
    const toggleSpy = vi.spyOn(component['mapManager'], 'toggleTerrain');
    component.onShow3DChange(true);
    expect(mockSettingsQuery.updateMapSettings).toHaveBeenCalledWith({ is3D: true });
    expect(toggleSpy).toHaveBeenCalledWith(true, true);
  });

  it('should ignore non-chart cursor updates and sync chart-driven cursors to the map', async () => {
    component.activitiesMapData = [{
      activity: { getID: () => 'activity-1' },
      positions: [
        { time: 1_000, latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
        { time: 2_000, latitudeDegrees: 40.2, longitudeDegrees: 22.2 },
      ],
      strokeColor: '#ff0000',
      laps: [],
      jumps: [],
    }] as any;

    await component.ngAfterViewInit();

    mockActivityCursorService.cursors.next([{ activityID: 'activity-1', time: 2_000, byMap: true }]);

    expect(component.activitiesCursors.size).toBe(0);
    expect(mockMap.panTo).not.toHaveBeenCalled();

    mockActivityCursorService.cursors.next([{ activityID: 'activity-1', time: 1_900, byChart: true }]);
    await new Promise((resolve) => setTimeout(resolve, 1_050));

    expect(component.activitiesCursors.get('activity-1')).toEqual({
      latitudeDegrees: 40.2,
      longitudeDegrees: 22.2,
    });
    expect(mockMap.panTo).toHaveBeenCalledWith([22.2, 40.2], {
      animate: true,
      duration: 250,
      essential: true,
    });
  });

  it('should use safe fallback stroke color when activity color is missing', () => {
    const colorService = TestBed.inject(AppEventColorService) as any;
    colorService.getActivityColor.mockReturnValue(undefined);

    const resolved = (component as any).resolveActivityStrokeColor({} as any);

    expect(resolved).toBe('#2ca3ff');
  });

  it('should use smallest jump marker bucket when hang time is missing', () => {
    const jump = {
      jumpData: {
        distance: makeStat('1', 'm'),
        score: makeStat('1'),
      }
    } as any;

    component['jumpHangTimeMin'] = 1;
    component['jumpHangTimeMax'] = 2;

    const options = component.getJumpMarkerOptions(jump, '#ff0000');

    expect(options.title).toContain('Jump Stats:');
  });

  it('should use middle jump marker bucket when all hang times are identical', () => {
    const markerFactory = TestBed.inject(MarkerFactoryService);

    const jump = {
      jumpData: {
        hang_time: { getValue: () => 1.5, getDisplayValue: () => '01.5s' },
        distance: makeStat('1', 'm'),
        score: makeStat('1'),
      }
    } as any;

    component['jumpHangTimeMin'] = 1.5;
    component['jumpHangTimeMax'] = 1.5;

    component.getJumpMarkerOptions(jump, '#00ff00');

    expect(markerFactory.createJumpMarker).toHaveBeenCalledWith(
      '#00ff00',
      EventCardMapComponent.JUMP_MARKER_SIZE_BUCKETS[2]
    );
  });

  it('should use largest jump marker bucket for max hang time', () => {
    const markerFactory = TestBed.inject(MarkerFactoryService);

    const jump = {
      jumpData: {
        hang_time: { getValue: () => 5, getDisplayValue: () => '05.0s' },
        distance: makeStat('1', 'm'),
        score: makeStat('1'),
      }
    } as any;

    component['jumpHangTimeMin'] = 1;
    component['jumpHangTimeMax'] = 5;

    component.getJumpMarkerOptions(jump, '#0000ff');

    expect(markerFactory.createJumpMarker).toHaveBeenCalledWith(
      '#0000ff',
      EventCardMapComponent.JUMP_MARKER_SIZE_BUCKETS[4]
    );
  });

  it('should format hang time in marker title using display formatter with milliseconds', () => {
    const getDisplayValue = vi.fn().mockReturnValue('01.3s');

    const jump = {
      jumpData: {
        hang_time: {
          getValue: () => 1.3,
          getDisplayValue
        },
        distance: makeStat('3.2', 'm'),
        score: makeStat('8.7'),
        speed: makeStat('12.3', 'km/h'),
        rotations: makeStat('1.1')
      }
    } as any;

    const options = component.getJumpMarkerOptions(jump, '#111111');

    expect(getDisplayValue).toHaveBeenCalledWith(false, true, true);
    expect(options.title).toContain('Hang Time: 01.3s');
  });

  it('should format speed in marker title using unit-based conversion', () => {
    const conversionSpy = vi.spyOn(DynamicDataLoader, 'getUnitBasedDataFromDataInstance').mockReturnValue([{
      getDisplayValue: () => '15.4',
      getDisplayUnit: () => 'km/h'
    }] as any);

    const jump = {
      jumpData: {
        hang_time: { getValue: () => 1.3, getDisplayValue: () => '01.3s' },
        distance: makeStat('3.2', 'm'),
        score: makeStat('8.7'),
        speed: { getDisplayValue: () => '9.6', getDisplayUnit: () => 'm/s' },
        rotations: makeStat('1.1')
      }
    } as any;

    const options = component.getJumpMarkerOptions(jump, '#222222');

    expect(options.title).toContain('Speed: 15.4 km/h');
    conversionSpy.mockRestore();
  });

  it('should normalize configured lap types the same way as chart filtering', () => {
    component.selectedActivities = [{
      startDate: new Date('2025-01-01T10:00:00Z'),
      hasPositionData: () => true,
      getSquashedPositionData: (start?: Date, end?: Date) => {
        if (start && end) {
          return [{ latitudeDegrees: 40.2, longitudeDegrees: 22.2 }];
        }
        return [
          { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
          { latitudeDegrees: 40.2, longitudeDegrees: 22.2 },
        ];
      },
      generateTimeStream: () => ({
        getData: () => [0, 60],
      }),
      getLaps: () => [
        {
          type: 'auto',
          startDate: new Date('2025-01-01T10:00:00Z'),
          endDate: new Date('2025-01-01T10:01:00Z'),
        },
      ],
      getAllEvents: () => [],
    }] as any;
    component.lapTypes = [LapTypes.AutoLap];
    component.showLaps = true;
    component['processSequence'] = 1;

    component['mapActivities'](1, false);

    expect(component.activitiesMapData).toHaveLength(1);
    expect(component.activitiesMapData[0].laps).toHaveLength(1);
  });

  it('should filter session end laps from the map even when configured', () => {
    component.selectedActivities = [{
      startDate: new Date('2025-01-01T10:00:00Z'),
      hasPositionData: () => true,
      getSquashedPositionData: (start?: Date, end?: Date) => {
        if (start && end) {
          return [{ latitudeDegrees: 40.2, longitudeDegrees: 22.2 }];
        }
        return [
          { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
          { latitudeDegrees: 40.2, longitudeDegrees: 22.2 },
        ];
      },
      generateTimeStream: () => ({
        getData: () => [0, 60],
      }),
      getLaps: () => [
        {
          type: LapTypes.session_end,
          startDate: new Date('2025-01-01T10:00:00Z'),
          endDate: new Date('2025-01-01T10:01:00Z'),
        },
      ],
      getAllEvents: () => [],
    }] as any;
    component.lapTypes = [LapTypes.session_end];
    component.showLaps = true;
    component['processSequence'] = 1;

    component['mapActivities'](1, false);

    expect(component.activitiesMapData).toHaveLength(1);
    expect(component.activitiesMapData[0].laps).toEqual([]);
  });

  it('does not clamp a cross-leg endpoint onto the earlier leg final GPS position', () => {
    const origin = Date.parse('2025-01-01T10:00:00Z');
    const lap = { type: LapTypes.Manual, startDate: new Date(origin), endDate: new Date(origin + 180_000) };
    component.selectedActivities = [0, 120].map(offset => ({
      startDate: new Date(origin + offset * 1000), endDate: new Date(origin + (offset + 120) * 1000),
      hasPositionData: () => true,
      getPositionData: () => [{ latitudeDegrees: 40.1 + offset, longitudeDegrees: 22.1 }],
      getSquashedPositionData: () => [{ latitudeDegrees: 40.1 + offset, longitudeDegrees: 22.1 }],
      generateTimeStream: () => ({ getData: () => [0] }),
      getLaps: () => [lap], getAllEvents: () => [],
    })) as never;
    component.lapTypes = [LapTypes.Manual]; component.showLaps = true;
    component['processSequence'] = 1;
    component['mapActivities'](1, false);
    expect(component.activitiesMapData.map(a => a.laps.length)).toEqual([0, 1]);
  });

  it('should place map laps using lap end index when lap dates collapse to activity start', () => {
    component.selectedActivities = [{
      startDate: new Date('2025-01-01T10:00:00Z'),
      endDate: new Date('2025-01-01T10:01:30Z'),
      hasPositionData: () => true,
      getPositionData: () => [
        { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
        null,
        { latitudeDegrees: 40.3, longitudeDegrees: 22.3 },
        { latitudeDegrees: 40.4, longitudeDegrees: 22.4 },
      ],
      getSquashedPositionData: (start?: Date, end?: Date) => {
        if (start && end) {
          return [{ latitudeDegrees: 40.1, longitudeDegrees: 22.1 }];
        }
        return [
          { latitudeDegrees: 40.1, longitudeDegrees: 22.1 },
          { latitudeDegrees: 40.3, longitudeDegrees: 22.3 },
          { latitudeDegrees: 40.4, longitudeDegrees: 22.4 },
        ];
      },
      generateTimeStream: () => ({
        getData: () => [0, 30, 60, 90],
      }),
      getLaps: () => [
        {
          type: LapTypes.Manual,
          startDate: new Date('2025-01-01T10:00:00Z'),
          endDate: new Date('2025-01-01T10:00:00Z'),
          getEndIndex: () => 2,
        },
      ],
      getAllEvents: () => [],
    }] as any;
    component.lapTypes = [LapTypes.Manual];
    component.showLaps = true;
    component['processSequence'] = 1;

    component['mapActivities'](1, false);

    expect(component.activitiesMapData).toHaveLength(1);
    expect(component.activitiesMapData[0].laps).toEqual([
      expect.objectContaining({
        lapPosition: { latitudeDegrees: 40.3, longitudeDegrees: 22.3 },
      }),
    ]);
  });
});
