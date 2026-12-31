import { getUserChartDataTypesToUse } from '../../../helpers/app-chart-data-types.helper';
import { BreakpointObserver } from '@angular/cdk/layout';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ActivityTypes,
  ChartCursorBehaviours,
  DataAltitude,
  DataCadence,
  DataDepth,
  DataDistance,
  DataDistanceMiles,
  DataGNSSDistance,
  DataGNSSDistanceMiles,
  DataHeartRate,
  DataPace,
  DataPower,
  DataSpeed,
  DataStrokeRate,
  DataSpeedKilometersPerHour,
  DataSpeedMilesPerHour,
  DataStrydDistance,
  DataSwimPace,
  DataTemperature,
  XAxisTypes,
  User,
} from '@sports-alliance/sports-lib';
import { EventCardChartComponent } from './event.card.chart.component';
import { AppUserSettingsQueryService } from '../../../services/app.user-settings-query.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppActivityCursorService } from '../../../services/activity-cursor/app-activity-cursor.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppDeviceColorPreferenceService } from '../../../services/color/app-device-color-preference.service';
import { EventChartPanelWorkerService } from '../../../services/event-chart-panel-worker.service';
import { resolveDeviceChartColor } from '../../../helpers/device-chart-appearance.helper';
import { LoggerService } from '../../../services/logger.service';
import { AppChartSettingsLocalStorageService } from '../../../services/storage/app.chart.settings.local.storage.service';
import * as eventDataHelper from '../../../helpers/event-echarts-data.helper';
import { MaterialModule } from '../../../modules/material.module';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { createSwimIntervalFixture } from '../../../helpers/event-swim-interval.test-fixtures';
import { AppHapticsService } from '../../../services/app.haptics.service';

vi.mock('../../../helpers/app-chart-data-types.helper', importOriginal => importOriginal<typeof import('../../../helpers/app-chart-data-types.helper')>().then(actual => Object.assign({}, actual, { getUserChartDataTypesToUse: vi.fn() })));

describe('EventCardChartComponent', () => {
  let fixture: ComponentFixture<EventCardChartComponent>;
  let component: EventCardChartComponent;
  let authUserSubject: BehaviorSubject<User | null>;
  const mockHaptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };
  const mockSnackBar = { open: vi.fn() };

  const defaultChartSettings = {
    showAllData: false,
    showLaps: true,
    showSwimLengths: true,
    syncChartHoverToMap: false,
    lapTypes: [],
    xAxisType: XAxisTypes.Duration,
    chartCursorBehaviour: ChartCursorBehaviours.ZoomX,
    gainAndLossThreshold: 1,
    fillOpacity: 0.4,
    useAnimations: false,
    eventChartOverlayDataTypeByPrimary: {},
  } as any;

  const chartSettingsSignal = signal({
    ...defaultChartSettings,
  } as any);

  const mockUserSettingsQuery = {
    chartSettings: chartSettingsSignal,
    unitSettings: signal({}),
    updateChartSettings: vi.fn().mockResolvedValue(undefined),
  };

  const mockUserService = {
    getUserChartDataTypesToUse: vi.fn().mockReturnValue([DataPower.type]),
  };

  const mockActivityCursorService = {
    setCursor: vi.fn(),
  };

  const mockEventColorService = {
    getActivityColor: vi.fn().mockReturnValue('#ff0000'),
  };

  const deviceColors = signal<Record<string, string>>({});

  const mockChartSettingsStorage = {
    getEventChartVisibilityPreference: vi.fn().mockReturnValue({
      mode: 'automatic',
      selectionKeys: [],
    }),
    setEventChartCustomVisibilityPreference: vi.fn(),
    resetEventChartVisibilityPreference: vi.fn(),
  };

  const mockLogger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
  };

  const mockBreakpointObserver = {
    observe: vi.fn().mockReturnValue(of({ matches: false, breakpoints: {} })),
  };

  beforeEach(async () => {
    vi.mocked(getUserChartDataTypesToUse).mockImplementation(user => mockUserService.getUserChartDataTypesToUse(user));
    authUserSubject = new BehaviorSubject<User | null>({ uid: 'u1' } as User);
    Object.values(mockHaptics).forEach(mock => mock.mockClear());
    mockSnackBar.open.mockClear();
    deviceColors.set({});
    mockEventColorService.getActivityColor.mockReset();
    mockEventColorService.getActivityColor.mockReturnValue('#ff0000');
    chartSettingsSignal.set({
      ...defaultChartSettings,
    });
    mockUserSettingsQuery.unitSettings.set({});
    mockUserSettingsQuery.updateChartSettings.mockReset().mockResolvedValue(undefined);
    mockUserService.getUserChartDataTypesToUse.mockReset();
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([DataPower.type]);
    mockActivityCursorService.setCursor.mockReset();
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReset();
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'automatic',
      selectionKeys: [],
    });
    mockChartSettingsStorage.setEventChartCustomVisibilityPreference.mockReset();
    mockChartSettingsStorage.resetEventChartVisibilityPreference.mockReset();
    mockLogger.error.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.info.mockReset();
    mockLogger.log.mockReset();
    mockBreakpointObserver.observe.mockReset();
    mockBreakpointObserver.observe.mockReturnValue(of({ matches: false, breakpoints: {} }));

    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([]);
    vi.spyOn(eventDataHelper, 'buildEventLapMarkers').mockReturnValue([]);
    vi.spyOn(eventDataHelper, 'buildEventSwimLengthMarkers').mockReturnValue([]);

    await TestBed.configureTestingModule({
      imports: [MaterialModule, NoopAnimationsModule],
      declarations: [EventCardChartComponent],
      providers: [
        { provide: AppAuthService, useValue: { user$: authUserSubject.asObservable() } },
        { provide: AppHapticsService, useValue: mockHaptics },
        { provide: MatSnackBar, useValue: mockSnackBar },
        { provide: BreakpointObserver, useValue: mockBreakpointObserver },
        { provide: AppUserSettingsQueryService, useValue: mockUserSettingsQuery },
        { provide: AppUserService, useValue: mockUserService },
        { provide: AppActivityCursorService, useValue: mockActivityCursorService },
        { provide: AppEventColorService, useValue: mockEventColorService },
        { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: deviceColors } },
        { provide: AppChartSettingsLocalStorageService, useValue: mockChartSettingsStorage },
        { provide: LoggerService, useValue: mockLogger },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(EventCardChartComponent);
    component = fixture.componentInstance;
    component.darkTheme = false;

    component.user = { uid: 'u1' } as any;
    component.targetUserID = 'u1';

    const defaultActivity = {
      type: ActivityTypes.Cycling,
      getID: () => 'activity-1',
    } as any;

    component.event = {
      isMultiSport: () => false,
      getActivities: () => [defaultActivity],
      getID: () => 'event-1',
    } as any;
    component.selectedActivities = [defaultActivity];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function flushOverlayPersistQueue(): Promise<void> {
    await ((component as any).eventChartOverlayPersistQueue as Promise<void>).catch(() => undefined);
  }

  async function flushCursorBehaviourPersistQueue(): Promise<void> {
    await ((component as any).cursorBehaviourPersistQueue as Promise<void>).catch(() => undefined);
  }

  async function flushMicrotasks(iterations = 4): Promise<void> {
    for (let index = 0; index < iterations; index += 1) {
      await Promise.resolve();
    }
  }

  function setZoneActivity(): void {
    const activity = {
      getID: () => 'zone-activity',
      type: ActivityTypes.Cycling,
      intensityZones: [DataHeartRate.type, DataPower.type].map(type => ({
        type, zone2LowerLimit: 120, zone3LowerLimit: 140,
      })),
      getAllStreams: () => [DataHeartRate.type, DataPower.type].map(type => ({ type, getData: () => [100, 130, 150] })),
    } as unknown as typeof component.selectedActivities[number];

    component.selectedActivities = [activity];
    component.event = { ...component.event, getActivities: () => [activity] };
  }

  it('defaults to Continuous, follows saved continuity silently and rebuilds for a mode change', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.lineContinuity()).toEqual({ mode: 'continuous', maxGapSeconds: 10 });
    vi.mocked(eventDataHelper.buildEventChartPanels).mockClear();
    chartSettingsSignal.set({ ...defaultChartSettings, eventLineContinuity: { mode: 'detect', maxGapSeconds: 10 } });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.lineContinuity().mode).toBe('detect');
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenCalledWith(expect.objectContaining({
      lineContinuity: { mode: 'detect', maxGapSeconds: 10 },
    }));
    expect(mockHaptics.selection).not.toHaveBeenCalled();
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
  });

  it('saves continuity for the signed-in viewer once and blocks overlapping/no-op writes', async () => {
    component.targetUserID = 'event-owner';
    let finish!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = component.onLineContinuityChange({ mode: 'custom', maxGapSeconds: 20 });
    expect(component.lineContinuity()).toEqual({ mode: 'custom', maxGapSeconds: 20 });
    expect(component.isSavingLineContinuity()).toBe(true);
    await component.onLineContinuityChange({ mode: 'detect', maxGapSeconds: 20 });
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledExactlyOnceWith(
      { eventLineContinuity: { mode: 'custom', maxGapSeconds: 20 } }, { force: true, expectedUserID: 'u1' },
    );
    expect(mockHaptics.selection).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    finish(); await pending;
    await component.onLineContinuityChange({ mode: 'custom', maxGapSeconds: 20 });
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledOnce();
    expect(mockHaptics.success).toHaveBeenCalledOnce();
  });

  it('rolls continuity back after a failed save and allows retry', async () => {
    mockUserSettingsQuery.updateChartSettings.mockRejectedValueOnce(new Error('Offline'));
    await component.onLineContinuityChange({ mode: 'detect', maxGapSeconds: 10 });
    expect(component.lineContinuity().mode).toBe('continuous');
    expect(component.isSavingLineContinuity()).toBe(false);
    expect(mockHaptics.error).toHaveBeenCalledOnce();
    expect(mockSnackBar.open).toHaveBeenCalledOnce();
    await component.onLineContinuityChange({ mode: 'detect', maxGapSeconds: 10 });
    expect(component.lineContinuity().mode).toBe('detect');
    expect(mockHaptics.success).toHaveBeenCalledOnce();
  });

  it('restores the latest saved continuity after a failed concurrent edit', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    let reject!: (error: Error) => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(
      () => new Promise<void>((_, fail) => { reject = fail; }),
    );
    const pending = component.onLineContinuityChange({ mode: 'detect', maxGapSeconds: 10 });
    // Another settings surface changes the saved preference while this write is pending.
    chartSettingsSignal.set({ ...defaultChartSettings, eventLineContinuity: { mode: 'custom', maxGapSeconds: 30 } });
    fixture.detectChanges();
    await fixture.whenStable();
    reject(new Error('Save rejected'));
    await pending;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.lineContinuity()).toEqual({ mode: 'custom', maxGapSeconds: 30 });
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({
      lineContinuity: { mode: 'custom', maxGapSeconds: 30 },
    }));
    chartSettingsSignal.set({ ...defaultChartSettings, eventLineContinuity: { mode: 'custom', maxGapSeconds: 60 } });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.lineContinuity().maxGapSeconds).toBe(60);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledOnce();
    expect(mockHaptics.error).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
  });

  it.each(['sign-out', 'switch', 'destroy'] as const)('ignores a late continuity save after %s', async action => {
    let reject!: (error: Error) => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    const pending = component.onLineContinuityChange({ mode: 'detect', maxGapSeconds: 10 });

    if (action === 'destroy') fixture.destroy();
    else authUserSubject.next(action === 'sign-out' ? null : { uid: 'u2' } as User);
    reject(new Error('Offline')); await pending;
    expect(mockHaptics.error).not.toHaveBeenCalled();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    expect(mockSnackBar.open).not.toHaveBeenCalled();

    if (action !== 'destroy') expect(component.lineContinuity().mode).toBe('continuous');
  });

  it('ignores continuity edits without authentication', async () => {
    authUserSubject.next(null);
    await component.onLineContinuityChange({ mode: 'custom', maxGapSeconds: 60 });
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('defaults zone colors on and silently follows saved preferences', async () => {
    setZoneActivity();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.colorIntensityZoneLines()).toBe(true);
    expect(component.showIntensityZoneColorsToggle).toBe(true);
    chartSettingsSignal.set({ ...chartSettingsSignal(), colorIntensityZoneLines: false });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.colorIntensityZoneLines()).toBe(false);
    expect(component.showIntensityZoneColorsToggle).toBe(true);
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: false }));
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('updates chart colors immediately, saves once, and permits turning them back on before snapshot refresh', async () => {
    setZoneActivity();
    fixture.detectChanges();
    await fixture.whenStable();
    let finishSave!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const save = component.onColorIntensityZoneLinesChange(false);
    expect(component.colorIntensityZoneLines()).toBe(false);
    expect(component.isSavingZoneColors()).toBe(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: false }));
    expect(component.showIntensityZoneColorsToggle).toBe(true);
    await component.onColorIntensityZoneLinesChange(true);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledOnce();
    expect(mockHaptics.selection).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    finishSave();
    await save;
    expect(component.isSavingZoneColors()).toBe(false);
    expect(mockHaptics.success).toHaveBeenCalledOnce();
    await component.onColorIntensityZoneLinesChange(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(mockUserSettingsQuery.updateChartSettings.mock.calls).toEqual([
      [{ colorIntensityZoneLines: false }, { force: true, expectedUserID: 'u1' }],
      [{ colorIntensityZoneLines: true }, { force: true, expectedUserID: 'u1' }],
    ]);
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: true }));
  });

  it('sends the saved zone-color preference through worker snapshots', async () => {
    setZoneActivity();
    const worker = TestBed.inject(EventChartPanelWorkerService);
    vi.spyOn(worker, 'shouldUseWorker').mockReturnValue(true);
    const build = vi.spyOn(worker, 'buildPanels').mockResolvedValue([]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(build).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: true }), expect.any(Function));
    await component.onColorIntensityZoneLinesChange(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(build).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: false }), expect.any(Function));
  });

  it('restores the chart and switch and reports a failed zone-color save', async () => {
    setZoneActivity();
    fixture.detectChanges();
    await fixture.whenStable();
    mockUserSettingsQuery.updateChartSettings.mockRejectedValueOnce(new Error('offline'));
    await component.onColorIntensityZoneLinesChange(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.colorIntensityZoneLines()).toBe(true);
    expect(component.isSavingZoneColors()).toBe(false);
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: true }));
    expect(mockHaptics.error).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    expect(mockSnackBar.open).toHaveBeenCalledWith('Could not save zone colors. Please try again.', 'OK', expect.any(Object));
  });

  it.each(['save failure', 'turning colors back on'])('ignores a delayed uncolored worker result after %s', async reason => {
    setZoneActivity();

    const coloredPanels: eventDataHelper.EventChartPanelModel[] = [{
      dataType: DataPower.type, displayName: 'Power', unit: 'W', colorGroupKey: 'Power',
      minX: 0, maxX: 10,
      series: [{
        id: 'zone-activity::Power', activityID: 'zone-activity', activityName: 'Cycling',
        color: '#ff0000', streamType: DataPower.type, displayName: 'Power', unit: 'W',
        points: [{ x: 0, y: 100, time: 0 }, { x: 10, y: 150, time: 10 }],
        zoneColorPieces: [
          { zone: 'Zone 1', color: '#0099ff', lt: 120 },
          { zone: 'Zone 2', color: '#00aa00', gte: 120 },
        ],
      }],
    }];

    const uncoloredPanels = coloredPanels.map(panel => ({
      ...panel,
      series: panel.series.map(({ zoneColorPieces: _zoneColorPieces, ...series }) => series),
    }));

    const worker = TestBed.inject(EventChartPanelWorkerService);
    vi.spyOn(worker, 'shouldUseWorker').mockReturnValue(true);
    const build = vi.spyOn(worker, 'buildPanels').mockResolvedValue(coloredPanels);

    const rebuild = (source: string) => (component as unknown as {
      rebuildPanels(source: string): Promise<void>;
    }).rebuildPanels(source);

    await rebuild('initial-zone-colors');
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(component.allChartPanels).toBe(coloredPanels);

    let finishBuild!: (panels: eventDataHelper.EventChartPanelModel[]) => void;
    build.mockImplementationOnce(() => new Promise(resolve => { finishBuild = resolve; }));
    let failSave!: (error: Error) => void;

    if (reason === 'save failure') {
      mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { failSave = reject; }));
    }

    const save = component.onColorIntensityZoneLinesChange(false);
    const delayedRebuild = rebuild('disable-zone-colors');
    expect(build).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: false }), expect.any(Function));

    if (reason === 'save failure') {
      failSave(new Error('offline'));
      await save;
    } else {
      await save;
      await component.onColorIntensityZoneLinesChange(true);
    }

    await rebuild('restore-zone-colors');
    expect(component.isLoading).toBe(false);
    finishBuild(uncoloredPanels);
    await delayedRebuild;
    expect(component.colorIntensityZoneLines()).toBe(true);
    expect(component.allChartPanels).toBe(coloredPanels);
    expect(component.isLoading).toBe(false);
  });

  it.each([{ isMerge: true }, { benchmarkResults: { test: {} } }])('hides and ignores zone colors for comparisons: %j', async comparison => {
    setZoneActivity();
    component.event = { ...component.event, ...comparison };
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.showIntensityZoneColorsToggle).toBe(false);
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ colorIntensityZoneLines: false }));
    await component.onColorIntensityZoneLinesChange(false);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('silently ignores unchanged, unavailable and signed-out zone-color choices', async () => {
    await component.onColorIntensityZoneLinesChange(false);
    expect(component.showIntensityZoneColorsToggle).toBe(false);
    setZoneActivity();
    fixture.detectChanges();
    await fixture.whenStable();
    await component.onColorIntensityZoneLinesChange(true);
    authUserSubject.next(null);
    await component.onColorIntensityZoneLinesChange(false);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('discards a pending zone-color override and late feedback after an account switch', async () => {
    setZoneActivity();
    fixture.detectChanges();
    await fixture.whenStable();
    let finishSave!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const save = component.onColorIntensityZoneLinesChange(false);
    authUserSubject.next({ uid: 'u2' } as User);
    finishSave();
    await save;
    expect(component.colorIntensityZoneLines()).toBe(true);
    expect(component.isSavingZoneColors()).toBe(false);
    expect(mockHaptics.success).not.toHaveBeenCalled();
    expect(mockHaptics.error).not.toHaveBeenCalled();
    expect(mockSnackBar.open).not.toHaveBeenCalled();
  });

  it('defaults patterns off, silently follows Settings, and ignores unchanged choices', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    expect(component.useDistinctLinePatterns()).toBe(false);
    chartSettingsSignal.set({ ...chartSettingsSignal(), useDistinctComparisonLinePatterns: true });
    expect(component.useDistinctLinePatterns()).toBe(true);
    await component.onDistinctLinePatternsChange(true);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('saves patterns once, blocks pending changes, and permits turning off before the settings snapshot catches up', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    let finishSave!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const save = component.onDistinctLinePatternsChange(true);
    expect(component.useDistinctLinePatterns()).toBe(true);
    expect(component.isSavingDistinctLinePatterns()).toBe(true);
    await component.onDistinctLinePatternsChange(false);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledOnce();
    expect(mockHaptics.selection).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    finishSave();
    await save;
    expect(component.isSavingDistinctLinePatterns()).toBe(false);
    expect(mockHaptics.success).toHaveBeenCalledOnce();
    await component.onDistinctLinePatternsChange(false);
    expect(mockUserSettingsQuery.updateChartSettings.mock.calls).toEqual([
      [{ useDistinctComparisonLinePatterns: true }, { force: true, expectedUserID: 'u1' }],
      [{ useDistinctComparisonLinePatterns: false }, { force: true, expectedUserID: 'u1' }],
    ]);
    expect(component.useDistinctLinePatterns()).toBe(false);
  });

  it('rolls back a failed pattern save and reports the failure once', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    mockUserSettingsQuery.updateChartSettings.mockRejectedValueOnce(new Error('Save failed'));
    await component.onDistinctLinePatternsChange(true);
    expect(component.useDistinctLinePatterns()).toBe(false);
    expect(component.isSavingDistinctLinePatterns()).toBe(false);
    expect(mockHaptics.error).toHaveBeenCalledOnce();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    expect(mockSnackBar.open).toHaveBeenCalledOnce();
  });

  it('does not change patterns on ordinary events or for a public viewer without a signed-in account', async () => {
    await component.onDistinctLinePatternsChange(true);
    component.event = { ...component.event, isMerge: true } as any;
    authUserSubject.next(null);
    expect(component.user.uid).toBe('u1');
    expect(component.canChangeDistinctLinePatterns()).toBe(false);
    await component.onDistinctLinePatternsChange(true);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it('ignores old save completion after switching accounts', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    let finishSave!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const save = component.onDistinctLinePatternsChange(true);
    authUserSubject.next({ uid: 'u2' } as User);
    expect(component.isSavingDistinctLinePatterns()).toBe(false);
    expect(component.useDistinctLinePatterns()).toBe(false);
    finishSave();
    await save;
    expect(mockHaptics.success).not.toHaveBeenCalled();
  });

  it('ignores a previous session failure while the same account has a new pattern save pending', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    let failOldSave!: (error: Error) => void;
    let finishNewSave!: () => void;
    mockUserSettingsQuery.updateChartSettings
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { failOldSave = reject; }))
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishNewSave = resolve; }));
    const oldSave = component.onDistinctLinePatternsChange(true);
    authUserSubject.next(null);
    authUserSubject.next({ uid: 'u1' } as User);
    const newSave = component.onDistinctLinePatternsChange(true);
    failOldSave(new Error('Previous session failed'));
    await oldSave;
    expect(component.isSavingDistinctLinePatterns()).toBe(true);
    expect(component.useDistinctLinePatterns()).toBe(true);
    expect(mockHaptics.error).not.toHaveBeenCalled();
    expect(mockSnackBar.open).not.toHaveBeenCalled();
    finishNewSave();
    await newSave;
    expect(mockHaptics.success).toHaveBeenCalledOnce();
  });

  it('does not send pattern save feedback after event details are destroyed', async () => {
    component.event = { ...component.event, isMerge: true } as any;
    let finishSave!: () => void;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const save = component.onDistinctLinePatternsChange(true);
    fixture.destroy();
    finishSave();
    await save;
    expect(mockHaptics.success).not.toHaveBeenCalled();
  });

  it('should create and rebuild chart panels', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 1,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component).toBeTruthy();
    expect(buildPanelsSpy).toHaveBeenCalled();
    expect(component.sportProfile.profileID).toBe('cycling');
    expect(component.allChartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type]);
    expect((component as any).automaticDataTypeIDs).toEqual([DataPower.type]);
    expect(component.chartPanels).toHaveLength(1);
    expect(component.dataTypeLegendItems).toHaveLength(1);
    expect(component.xDomain).toEqual({ start: 0, end: 1 });
  });

  it('passes intensity-zone line coloring enabled for non-merged events', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([]);
    component.event = {
      isMerge: false,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(buildPanelsSpy).toHaveBeenCalledWith(expect.objectContaining({
      colorIntensityZoneLines: true,
    }));
  });

  it('applies device appearance to worker results and refreshes saved colors and dark-theme presentation', async () => {
    chartSettingsSignal.set({ ...chartSettingsSignal(), useDistinctComparisonLinePatterns: true });
    const activities = ['a', 'b', 'c', 'd'].map(id => ({ getID: () => id, type: ActivityTypes.Cycling }));
    component.event = { getID: () => 'comparison', isMerge: true, getActivities: () => activities } as any;
    component.selectedActivities = activities as any;
    const colors = ['#D55E00', '#0072B2', '#000000', '#CC79A7'];
    mockEventColorService.getActivityColor.mockImplementation((_all, activity) => deviceColors()[activity.getID()] || colors[activities.indexOf(activity)]);

    const panels = [{ dataType: DataPower.type, displayName: 'Power', colorGroupKey: 'Power', minX: 0, maxX: 1,
      series: activities.map(activity => ({ activityID: activity.getID(), color: '#FF0000' })) }] as any;

    const worker = TestBed.inject(EventChartPanelWorkerService);
    vi.spyOn(worker, 'shouldUseWorker').mockReturnValue(true);
    vi.spyOn(worker, 'buildPanels').mockResolvedValue(panels);
    await (component as any).rebuildPanels('comparison-test');
    expect(component.allChartPanels[0].series.map(series => series.lineStyle)).toEqual(['solid', 'dashed', 'dotted', 'dash-dot']);
    expect(component.allChartPanels[0].series[2].color).toBe('#000000');
    component.darkTheme = true;
    await (component as any).rebuildPanels('theme-test');
    expect(component.allChartPanels[0].series[2].color).not.toBe('#000000');
    deviceColors.set({ b: '#A68A5B' });
    fixture.detectChanges();
    await (component as any).rebuildPanels('preference-test');
    expect(component.allChartPanels[0].series[1].color).toBe(resolveDeviceChartColor('#A68A5B', true));
    expect(component.allChartPanels[0].series[1].lineStyle).toBe('dashed');
    expect(panels[0].series[2].color).toBe('#FF0000');
  });

  it('defaults to solid lines and enables or clears patterns on cached comparison panels', async () => {
    const activities = ['a', 'b'].map(id => ({ getID: () => id, type: ActivityTypes.Cycling }));
    component.event = { getID: () => 'comparison', isMerge: true, getActivities: () => activities } as any;
    component.selectedActivities = activities as any;
    vi.spyOn(TestBed.inject(EventChartPanelWorkerService), 'shouldUseWorker').mockReturnValue(false);

    const buildPanels = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([{
      dataType: DataPower.type, displayName: 'Power', colorGroupKey: 'Power', minX: 0, maxX: 1,
      series: activities.map(activity => ({ activityID: activity.getID(), color: '#FF0000' })),
    }] as any);

    await (component as any).rebuildPanels('initial');
    expect(component.allChartPanels[0].series.map(series => series.lineStyle)).toEqual([undefined, undefined]);
    chartSettingsSignal.set({ ...chartSettingsSignal(), useDistinctComparisonLinePatterns: true });
    await (component as any).rebuildPanels('enabled');
    expect(component.allChartPanels[0].series.map(series => series.lineStyle)).toEqual(['solid', 'dashed']);
    chartSettingsSignal.set({ ...chartSettingsSignal(), useDistinctComparisonLinePatterns: false });
    await (component as any).rebuildPanels('disabled');
    expect(component.allChartPanels[0].series.map(series => series.lineStyle)).toEqual([undefined, undefined]);
    expect(buildPanels).toHaveBeenCalledOnce();
  });

  it.each(['showLaps', 'showSwimLengths'])('refreshes cached device colors when the theme and %s change together', async (setting) => {
    const activity = {
      getID: () => 'swim-1', type: ActivityTypes.Cycling,
      getSwimLengths: () => [{ index: 1, type: 'active', startDate: new Date(0), endDate: new Date(25000) }],
    } as any;

    component.event = { getID: () => 'comparison', isMerge: true, getActivities: () => [activity] } as any;
    component.selectedActivities = [activity];
    mockEventColorService.getActivityColor.mockReturnValue('#000000');
    vi.spyOn(TestBed.inject(EventChartPanelWorkerService), 'shouldUseWorker').mockReturnValue(false);

    const buildPanels = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([{
      dataType: DataPower.type, displayName: 'Power', colorGroupKey: 'Power', minX: 0, maxX: 1,
      series: [{ activityID: activity.getID(), color: '#FF0000' }],
    }] as any);

    await (component as any).rebuildPanels('initial');
    expect(component.allChartPanels[0].series[0].color).toBe('#000000');
    component.darkTheme = true;
    chartSettingsSignal.set({ ...chartSettingsSignal(), [setting]: false });
    await (component as any).rebuildPanels('theme-and-markers');

    expect(buildPanels).toHaveBeenCalledOnce();
    expect(component.allChartPanels[0].series[0].color).toBe(resolveDeviceChartColor('#000000', true));
    expect(component.chartPanelViews[0].panel).toBe(component.allChartPanels[0]);
  });

  it('does not build swim length markers when selected activities have none', async () => {
    const buildSwimLengthMarkersSpy = vi.spyOn(eventDataHelper, 'buildEventSwimLengthMarkers').mockReturnValue([]);

    const activity = {
      getID: () => 'run-1',
      getSwimLengths: () => [],
    } as any;

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await flushMicrotasks();

    expect(component.hasSelectedSwimLengths).toBe(false);
    expect(component.swimLengthMarkers).toEqual([]);
    expect(buildSwimLengthMarkersSpy).not.toHaveBeenCalled();
  });

  it('builds swim length markers when selected activities have swim lengths', async () => {
    const marker = {
      markerType: 'swimLength',
      xValue: 25,
      label: 'Length 1',
      color: '#00aaff',
      swimLengthIndex: 1,
      swimLengthType: 'active',
      isIdle: false,
      activityID: 'swim-1',
      activityName: 'Garmin',
      tooltipTitle: 'Length 1 (Active)',
      tooltipDetails: [],
    } as any;

    const buildSwimLengthMarkersSpy = vi.spyOn(eventDataHelper, 'buildEventSwimLengthMarkers').mockReturnValue([marker]);

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      creator: { name: 'Garmin' },
      getID: () => 'swim-1',
      getSwimLengths: () => [
        {
          index: 1,
          startDate: new Date('2024-01-01T00:00:00.000Z'),
          endDate: new Date('2024-01-01T00:00:25.000Z'),
          type: 'active',
        },
      ],
    } as any;

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await flushMicrotasks();

    expect(component.hasSelectedSwimLengths).toBe(true);
    expect(component.swimLengthMarkers).toEqual([marker]);
    expect(buildSwimLengthMarkersSpy).toHaveBeenCalledWith(expect.objectContaining({
      selectedActivities: [activity],
      allActivities: [activity],
      xAxisType: XAxisTypes.Duration,
    }));
  });

  it('passes intensity-zone line coloring disabled for merged events', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([]);
    component.event = {
      isMerge: true,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(buildPanelsSpy).toHaveBeenCalledWith(expect.objectContaining({
      colorIntensityZoneLines: false,
    }));
  });

  it('rebuilds panels when intensity-zone coloring inputs change', async () => {
    const activity = {
      getID: () => 'a1',
      intensityZones: [
        {
          type: DataHeartRate.type,
          zone2LowerLimit: 120,
        },
        {
          type: DataPower.type,
          zone2LowerLimit: 180,
        }
      ],
    } as any;

    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: 'heart-rate',
        displayName: 'Heart Rate',
        unit: 'bpm',
        colorGroupKey: 'Heart Rate',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    component.selectedActivities = [activity];
    component.event = {
      isMerge: false,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(buildPanelsSpy).toHaveBeenCalledTimes(1);

    activity.intensityZones[0].zone2LowerLimit = 125;
    (component as any).rebuildPanels('heart-rate-zone-boundary-change');

    expect(buildPanelsSpy).toHaveBeenCalledTimes(2);

    activity.intensityZones[1].zone2LowerLimit = 185;
    (component as any).rebuildPanels('power-zone-boundary-change');

    expect(buildPanelsSpy).toHaveBeenCalledTimes(3);

    component.event = {
      isMerge: true,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;
    (component as any).rebuildPanels('merge-flag-change');

    expect(buildPanelsSpy).toHaveBeenCalledTimes(4);
  });

  it('shows activity names in tooltips for merge events', () => {
    component.event = {
      isMerge: true,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    expect(component.showActivityNamesInTooltip).toBe(true);
  });

  it('uses the existing merge-or-benchmark visibility flag for legend-capable events', () => {
    component.event = {
      isMerge: true,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    expect(component.showActivityNamesInTooltip).toBe(true);

    component.event = {
      isMerge: false,
      hasBenchmark: true,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    expect(component.showActivityNamesInTooltip).toBe(true);
  });

  it('shows activity names in tooltips for benchmark events', () => {
    component.event = {
      isMerge: false,
      benchmarkResults: { test: {} },
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    expect(component.showActivityNamesInTooltip).toBe(true);
  });

  it('hides activity names in tooltips for normal events', () => {
    component.event = {
      isMerge: false,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;

    expect(component.showActivityNamesInTooltip).toBe(false);
  });

  it('exposes the series menu summary from current legend visibility', async () => {
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: 'pace',
        displayName: 'Pace',
        unit: 'min/km',
        colorGroupKey: 'Pace',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: 'speed',
        displayName: 'Speed',
        unit: 'km/h',
        colorGroupKey: 'Speed',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: ['pace'],
    });

    component.user = { uid: 'u1' } as any;
    component.targetUserID = 'u1';
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [],
      getID: () => 'event-1',
    } as any;
    component.selectedActivities = [];

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.seriesMenuSummary).toBe('Visible charts: 1/2');
  });

  it('should persist showAllData changes', async () => {
    fixture.detectChanges();

    component.showAllData = true;

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ showAllData: true });
  });

  it('should persist showSwimLengths changes independently of showLaps', async () => {
    fixture.detectChanges();

    component.showSwimLengths = false;

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ showSwimLengths: false });
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalledWith({ showLaps: false });
  });

  it('should persist xAxisType changes', async () => {
    fixture.detectChanges();

    component.xAxisType = XAxisTypes.Distance;

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ xAxisType: XAxisTypes.Distance });
  });

  it('persists an accepted axis change with one haptic and ignores an immediate repeat', () => {
    component.onXAxisTypeChange(XAxisTypes.Time);
    component.onXAxisTypeChange(XAxisTypes.Time);

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledExactlyOnceWith({ xAxisType: XAxisTypes.Time });
    expect(mockHaptics.selection).toHaveBeenCalledOnce();
  });

  it.each(['signed out', 'multisport'])('ignores stale axis actions when controls are disabled: %s', (reason) => {
    if (reason === 'signed out') component.user = null;
    else component.event = { isMultiSport: () => true } as any;

    component.onXAxisTypeChange(XAxisTypes.Duration);
    component.onXAxisTypeChange(XAxisTypes.Time);

    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, XAxisTypes.Duration],
    [XAxisTypes.Distance, XAxisTypes.Duration],
    [XAxisTypes.Duration, XAxisTypes.Duration],
    [XAxisTypes.Time, XAxisTypes.Time],
  ])('renders pool swimming with saved axis %s as %s without changing preferences or haptics', async (savedAxis, expectedAxis) => {
    chartSettingsSignal.set({ ...defaultChartSettings, xAxisType: savedAxis });

    const streams = [
      { type: DataHeartRate.type, getData: () => [100, 110, 105] },
      { type: DataDistance.type, getData: () => [0, 25, 50] },
      { type: XAxisTypes.Time, getData: () => [0, 30, 60] },
    ];

    const activity = {
      type: ActivityTypes.Swimming,
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      getID: () => 'pool-swim',
      getAllStreams: () => streams,
      getStream: (type: string) => streams.find(stream => stream.type === type),
    } as any;

    fixture.componentRef.setInput('event', {
      isMultiSport: () => false,
      getActivities: () => [activity],
      getID: () => 'swim-event',
    });
    fixture.componentRef.setInput('selectedActivities', [activity]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.renderedXAxisType).toBe(expectedAxis);
    expect(component.displayedXAxisType).toBe(expectedAxis);
    expect(component.canSelectDistanceXAxis).toBe(false);
    expect(eventDataHelper.buildEventChartPanels).toHaveBeenLastCalledWith(expect.objectContaining({ xAxisType: expectedAxis }));
    expect(eventDataHelper.buildEventLapMarkers).toHaveBeenLastCalledWith(expect.objectContaining({ xAxisType: expectedAxis }));
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(mockHaptics.selection).not.toHaveBeenCalled();

    // Selecting the displayed fallback is a no-op, and a stale Distance action is still blocked.
    component.onXAxisTypeChange(expectedAxis);
    component.onXAxisTypeChange(XAxisTypes.Distance);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(component.xAxisType).toBe(savedAxis ?? XAxisTypes.Duration);

    // Browsing another sport restores the original preference, not the swim fallback.
    if (savedAxis === XAxisTypes.Distance) {
      const openWaterSwim = { ...activity, type: ActivityTypes.OpenWaterSwimming, getID: () => 'open-water-swim' };
      fixture.componentRef.setInput('selectedActivities', [openWaterSwim]);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.renderedXAxisType).toBe(XAxisTypes.Distance);
      expect(component.canSelectDistanceXAxis).toBe(true);
      expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    }
  });

  it('falls back to duration axis when a selected diving activity has heart rate but no distance stream', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      xAxisType: XAxisTypes.Distance,
    });

    const heartRateStream = { type: DataHeartRate.type, getData: () => [88, 82, 77, 72] };
    const timeStream = { type: XAxisTypes.Time, getData: () => [0, 1, 2, 3] };

    const activity = {
      type: ActivityTypes.Diving,
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      getID: () => 'dive-a1',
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
    } as any;

    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataHeartRate.type,
        displayName: 'Heart Rate',
        unit: 'bpm',
        colorGroupKey: DataHeartRate.type,
        minX: 0,
        maxX: 3,
        series: [],
      },
    ] as any);

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.renderedXAxisType).toBe(XAxisTypes.Duration);
    expect(component.displayedXAxisType).toBe(XAxisTypes.Duration);
    expect(component.canSelectDistanceXAxis).toBe(false);
    expect(buildPanelsSpy).toHaveBeenCalledWith(expect.objectContaining({ xAxisType: XAxisTypes.Duration }));
  });

  it('keeps distance axis selectable when selected indoor activity has finite distance stream data', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      xAxisType: XAxisTypes.Distance,
    });

    const speedStream = { type: DataSpeed.type, getData: () => [3, 4, 5] };
    const timeStream = { type: XAxisTypes.Time, getData: () => [0, 10, 20] };
    const distanceStream = { type: DataDistance.type, getData: () => [0, 25, 50] };

    const activity = {
      type: ActivityTypes.IndoorCycling,
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      getID: () => 'indoor-a1',
      getAllStreams: () => [speedStream, timeStream, distanceStream],
      getStream: (type: string) => {
        if (type === DataSpeed.type) {
          return speedStream;
        }
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        if (type === DataDistance.type) {
          return distanceStream;
        }
        return null;
      },
    } as any;

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
      getID: () => 'event-1',
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.canSelectDistanceXAxis).toBe(true);
    expect(component.displayedXAxisType).toBe(XAxisTypes.Distance);
  });

  it('should persist cursorBehaviour changes and keep selection when returning to zoom mode', async () => {
    fixture.detectChanges();
    component.previewSelectedRange = { start: 10, end: 20 };
    component.selectedRange = { start: 10, end: 20 };

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await flushCursorBehaviourPersistQueue();
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith(
      { chartCursorBehaviour: ChartCursorBehaviours.SelectX },
      { force: true },
    );

    vi.clearAllMocks();
    component.previewSelectedRange = { start: 10, end: 20 };
    component.selectedRange = { start: 10, end: 20 };
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
    await flushCursorBehaviourPersistQueue();

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith(
      { chartCursorBehaviour: ChartCursorBehaviours.ZoomX },
      { force: true },
    );
    expect(component.previewSelectedRange).toEqual({ start: 10, end: 20 });
    expect(component.selectedRange).toEqual({ start: 10, end: 20 });
  });

  it('keeps the optimistic cursor mode until matching settings confirm the completed write', async () => {
    let resolvePersist: (() => void) | null = null;
    mockUserSettingsQuery.updateChartSettings.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolvePersist = resolve;
    }));
    fixture.detectChanges();

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await flushMicrotasks();

    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.SelectX);

    resolvePersist?.();
    await flushCursorBehaviourPersistQueue();

    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.SelectX);
    expect((component as any).cursorBehaviourOverride).toBe(ChartCursorBehaviours.SelectX);

    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      chartCursorBehaviour: ChartCursorBehaviours.SelectX,
    });
    TestBed.flushEffects();

    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.SelectX);
    expect((component as any).cursorBehaviourOverride).toBeNull();
  });

  it('serializes rapid cursor mode changes so the latest button state wins', async () => {
    const writeOrder: ChartCursorBehaviours[] = [];
    let resolveFirst: (() => void) | null = null;
    mockUserSettingsQuery.updateChartSettings
      .mockImplementationOnce((settings: any) => {
        writeOrder.push(settings.chartCursorBehaviour);

        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((settings: any) => {
        writeOrder.push(settings.chartCursorBehaviour);

        return Promise.resolve();
      });
    fixture.detectChanges();

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
    await flushMicrotasks();

    expect(writeOrder).toEqual([ChartCursorBehaviours.SelectX]);
    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.ZoomX);

    resolveFirst?.();
    await flushCursorBehaviourPersistQueue();

    expect(writeOrder).toEqual([
      ChartCursorBehaviours.SelectX,
      ChartCursorBehaviours.ZoomX,
    ]);
    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.ZoomX);
  });

  it('reverts the optimistic cursor mode when the latest settings write fails', async () => {
    const error = new Error('write failed');
    mockUserSettingsQuery.updateChartSettings.mockRejectedValueOnce(error);
    fixture.detectChanges();

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.SelectX);

    await flushCursorBehaviourPersistQueue();

    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.ZoomX);
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[EventCardChart] Failed to persist chartCursorBehaviour setting',
      error,
    );
  });

  it('keeps the latest cursor mode when an older queued write fails', async () => {
    const firstError = new Error('first write failed');
    let rejectFirst: ((error: Error) => void) | null = null;
    mockUserSettingsQuery.updateChartSettings
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejectFirst = reject;
      }))
      .mockResolvedValueOnce(undefined);
    fixture.detectChanges();

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
    await flushMicrotasks();

    rejectFirst?.(firstError);
    await flushCursorBehaviourPersistQueue();

    expect(component.cursorBehaviour).toBe(ChartCursorBehaviours.ZoomX);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenLastCalledWith(
      { chartCursorBehaviour: ChartCursorBehaviours.ZoomX },
      { force: true },
    );
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[EventCardChart] Failed to persist chartCursorBehaviour setting',
      firstError,
    );
  });

  it('should persist syncChartHoverToMap changes', async () => {
    fixture.detectChanges();

    component.syncChartHoverToMap = true;

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ syncChartHoverToMap: true });
  });

  it('defaults altitude grade coloring on and persists toggle changes', async () => {
    fixture.detectChanges();

    expect(component.colorAltitudeByGrade).toBe(true);

    component.colorAltitudeByGrade = false;

    expect(component.colorAltitudeByGrade).toBe(false);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ colorAltitudeByGrade: false });
  });

  it('exposes altitude grade color availability from loaded panel series', () => {
    component.allChartPanels = [
      {
        dataType: DataAltitude.type,
        displayName: 'Altitude',
        unit: 'm',
        colorGroupKey: 'Altitude',
        minX: 0,
        maxX: 10,
        series: [
          {
            id: 'a1::Altitude',
            activityID: 'a1',
            activityName: 'Activity',
            color: '#00aa00',
            streamType: DataAltitude.type,
            displayName: 'Altitude',
            unit: 'm',
            points: [{ x: 0, y: 100, time: 0 }],
            gradeColorValues: new Float64Array([4]),
            gradeColorSourceType: 'Grade Smooth',
          }
        ],
      }
    ] as any;

    expect(component.hasAltitudeGradeColorData).toBe(true);
  });

  it('debounces fill opacity persistence while exposing the local override immediately', async () => {
    vi.useFakeTimers();
    fixture.detectChanges();

    component.fillOpacity = 0.55;

    expect(component.fillOpacity).toBe(0.55);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalledWith({ fillOpacity: 0.55 });

    vi.advanceTimersByTime(180);
    await Promise.resolve();

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({ fillOpacity: 0.55, fillOpacityVersion: 1 });
  });

  it('ignores legacy saved fill opacity until the new version marker exists', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      fillOpacity: 0.6,
      fillOpacityVersion: undefined,
    });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.fillOpacity).toBe(0);
  });

  it.each([
    { label: 'dense distance', stryd: undefined, distance: [0, 100, 200], time: [0, 10, 20], target: 120, seconds: 10 },
    { label: 'leading distance gaps', stryd: undefined, distance: [null, null, 0, 10], time: [0, 1, 2, 3], target: 0, seconds: 2 },
    { label: 'missing paired time', stryd: undefined, distance: [0, 100, 200], time: [0, null, 20], target: 110, seconds: 20 },
    { label: 'no valid distance-time pair', stryd: undefined, distance: [null, 100], time: [0, null], target: 100, seconds: null },
    { label: 'empty primary with Stryd', distance: [], stryd: [0, 100, 200], time: [0, 10, 20], target: 120, seconds: 10 },
    { label: 'missing primary with Stryd', distance: [null, null, null], stryd: [0, 100, 200], time: [0, 10, 20], target: 120, seconds: 10 },
    { label: 'sparse primary with Stryd', distance: [0, null, 200], stryd: [0, 110, 220], time: [0, 10, 20], target: 110, seconds: 20 },
    { label: 'zero primary with Stryd', distance: [0, null, null], stryd: [0, 100, 200], time: [0, 10, 20], target: 120, seconds: 0 },
  ])('syncs $label to the map using only recorded pairs', async ({ distance, stryd, time, target, seconds }) => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      xAxisType: XAxisTypes.Distance,
    });

    const distanceStream = { getData: () => distance };
    const timeStream = { getData: () => time };

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      getID: () => 'a1',
      getStream: (type: string) => {
        if (type === DataDistance.type) {
          return distanceStream;
        }
        if (type === DataStrydDistance.type) {
          return { getData: () => stryd ?? distance };
        }
        if (type === XAxisTypes.Time) {
          return timeStream;
        }
        return null;
      },
    } as any;

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelCursorPositionChange(target);
    await new Promise((resolve) => setTimeout(resolve, 300));

    if (seconds === null) {
      expect(mockActivityCursorService.setCursor).not.toHaveBeenCalled();
    } else {
      expect(mockActivityCursorService.setCursor).toHaveBeenCalledExactlyOnceWith({
        activityID: 'a1',
        time: activity.startDate.getTime() + seconds * 1000,
        byChart: true,
      });
    }

    expect(mockHaptics.selection).not.toHaveBeenCalled();
    expect(mockHaptics.success).not.toHaveBeenCalled();
    expect(mockHaptics.error).not.toHaveBeenCalled();
  });

  it('falls back to Stryd distance when Distance lookup throws while syncing cursor to map', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      xAxisType: XAxisTypes.Distance,
    });

    const strydDistanceStream = { type: DataStrydDistance.type, getData: () => [0, 100, 200] };
    const timeStream = { type: XAxisTypes.Time, getData: () => [0, 10, 20] };

    const getStream = vi.fn((type: string) => {
      if (type === DataDistance.type) {
        throw new Error(`No stream found with type ${DataDistance.type}`);
      }

      if (type === DataStrydDistance.type) {
        return strydDistanceStream;
      }

      if (type === XAxisTypes.Time) {
        return timeStream;
      }

      return null;
    });

    const activity = {
      startDate: new Date('2024-01-01T00:00:00.000Z'),
      getID: () => 'a1',
      getAllStreams: () => [strydDistanceStream, timeStream],
      getStream,
    } as any;

    component.selectedActivities = [activity];
    component.event = {
      isMultiSport: () => false,
      getActivities: () => [activity],
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelCursorPositionChange(120);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(getStream).toHaveBeenCalledWith(DataDistance.type);
    expect(getStream).toHaveBeenCalledWith(DataStrydDistance.type);
    expect(mockActivityCursorService.setCursor).toHaveBeenCalledWith({
      activityID: 'a1',
      time: activity.startDate.getTime() + 10 * 1000,
      byChart: true,
    });
  });

  it('restores persisted datatype visibility when ids are valid', async () => {
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: [DataSpeed.type],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: DataSpeed.type,
        displayName: 'Speed',
        unit: 'km/h',
        colorGroupKey: 'Speed',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataSpeed.type]);
    expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference).not.toHaveBeenCalled();
  });

  it('preserves custom visibility while its selected metric is unavailable', async () => {
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: [DataTemperature.type],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockImplementation((input) => (
      input.showAllData
        ? [chartPanel(DataTemperature.type)]
        : []
    ) as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels).toEqual([]);

    chartSettingsSignal.set({...chartSettingsSignal(), showAllData: true});
    fixture.detectChanges();
    await fixture.whenStable();
    await flushMicrotasks();

    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataTemperature.type]);
  });

  it('lists extra recorded metrics without showing them by default', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      showAllData: true,
    });
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([DataPower.type]);

    const panels = [
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: 'Temperature',
        displayName: 'Temperature',
        unit: '°C',
        colorGroupKey: 'Temperature',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any;

    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue(panels);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type]);
    expect(component.dataTypeLegendItems).toEqual([
      expect.objectContaining({ dataType: DataPower.type, visible: true }),
      expect.objectContaining({ dataType: 'Temperature', visible: false }),
    ]);
  });

  it.each([
    {activityType: ActivityTypes.Running, primaryDataTypes: [DataHeartRate.type, DataPace.type, DataPower.type], additionalDataType: DataAltitude.type},
    {activityType: ActivityTypes.Walking, primaryDataTypes: [DataHeartRate.type, DataPace.type, DataCadence.type], additionalDataType: DataAltitude.type},
    {activityType: ActivityTypes.Cycling, primaryDataTypes: [DataHeartRate.type, DataPower.type, DataSpeed.type], additionalDataType: DataAltitude.type},
    {activityType: ActivityTypes.TrailRunning, primaryDataTypes: [DataPace.type, DataPower.type, DataAltitude.type], additionalDataType: DataHeartRate.type},
  ].flatMap(example => [false, true].map(isComparison => ({...example, isComparison}))))(
    'shows primary charts and $additionalDataType for $activityType (comparison: $isComparison)', async ({activityType, primaryDataTypes, additionalDataType, isComparison}) => {
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([...primaryDataTypes, additionalDataType]);
    const activities = Array.from({length: isComparison ? 2 : 1}, (_, index) => ({type: activityType, getID: () => `activity-${index}`}));
    component.selectedActivities = activities as any;
    component.event = {
      hasBenchmark: isComparison,
      getID: () => 'event-sport-defaults',
      getActivities: () => activities,
      isMultiSport: () => false,
    } as any;
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataTemperature.type),
      chartPanel(additionalDataType),
      ...[...primaryDataTypes].reverse().map(chartPanel),
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.visibilityMode).toBe('automatic');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([...primaryDataTypes, additionalDataType]);
    expect(component.recommendedDataTypeLegendItems.map((item) => item.dataType)).toEqual([
      ...primaryDataTypes, additionalDataType, DataTemperature.type,
    ]);
    expect(component.allRecordedMetricsForced).toBe(isComparison);
    expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference).not.toHaveBeenCalled();
  });

  it.each([{selectionKeys: []}, {selectionKeys: [DataPace.type, DataPower.type, DataAltitude.type]}])(
    'preserves the saved trail selection $selectionKeys until an explicit reset', async ({selectionKeys}) => {
      const dataTypes = [DataPace.type, DataPower.type, DataAltitude.type, DataHeartRate.type];
      mockUserService.getUserChartDataTypesToUse.mockReturnValue(dataTypes);
      mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({ mode: 'custom', selectionKeys });
      const activity = {type: ActivityTypes.TrailRunning, getID: () => 'trail-source'};
      component.selectedActivities = [activity] as any;
      component.event = {
        getID: () => 'event-trail-custom', getActivities: () => [activity], isMultiSport: () => false,
      } as any;
      vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue(dataTypes.map(chartPanel) as any);

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component.visibilityMode).toBe('custom');
      expect(component.chartPanels.map(panel => panel.dataType)).toEqual(selectionKeys);
      expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference).not.toHaveBeenCalled();
      component.onResetToSportDefaults();
      expect(component.chartPanels.map(panel => panel.dataType)).toEqual(dataTypes);
      expect(component.visibilityMode).toBe('automatic');
      expect(component.visibilityAnnouncement()).toContain('Reset to Trail Running defaults');
      expect(mockChartSettingsStorage.resetEventChartVisibilityPreference).toHaveBeenCalledWith(
        component.event, component.sportProfile.signature,
      );
    },
  );

  it('treats the global Pace preference as Swim Pace for swimming defaults', async () => {
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([
      DataHeartRate.type,
      DataPace.type,
    ]);
    const swimmingActivity = {type: ActivityTypes.Swimming, getID: () => 'swim-1'} as any;
    component.selectedActivities = [swimmingActivity];
    component.event = {
      getID: () => 'event-swimming',
      getActivities: () => [swimmingActivity],
      isMultiSport: () => false,
    } as any;
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataSwimPace.type),
      chartPanel(DataHeartRate.type),
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.sportProfile.profileID).toBe('pool-swimming');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataHeartRate.type,
      DataSwimPace.type,
    ]);
  });

  it('selects recorded Stroke Rate automatically for open-water swimming', async () => {
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([
      DataHeartRate.type,
      DataSwimPace.type,
      DataStrokeRate.type,
    ]);
    const swimmingActivity = {type: ActivityTypes.OpenWaterSwimming, getID: () => 'swim-1'} as any;
    component.selectedActivities = [swimmingActivity];
    component.event = {
      getID: () => 'event-open-water-swimming',
      getActivities: () => [swimmingActivity],
      isMultiSport: () => false,
    } as any;
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataStrokeRate.type),
      chartPanel(DataSwimPace.type),
      chartPanel(DataHeartRate.type),
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.sportProfile.profileID).toBe('open-water-swimming');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataHeartRate.type,
      DataSwimPace.type,
      DataStrokeRate.type,
    ]);
  });

  it('switches automatic defaults when the selected sport signature changes', async () => {
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([
      DataHeartRate.type,
      DataPace.type,
      DataPower.type,
      DataCadence.type,
    ]);
    let selectedActivity = {type: ActivityTypes.Running, getID: () => 'run-1'} as any;
    component.selectedActivities = [selectedActivity];
    component.event = {
      getID: () => 'event-sport-switch',
      getActivities: () => [selectedActivity],
      isMultiSport: () => false,
    } as any;
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataCadence.type),
      chartPanel(DataPower.type),
      chartPanel(DataPace.type),
      chartPanel(DataHeartRate.type),
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataHeartRate.type,
      DataPace.type,
      DataPower.type,
    ]);

    selectedActivity = {type: ActivityTypes.IndoorCycling, getID: () => 'bike-1'} as any;
    component.selectedActivities = [selectedActivity];
    component.ngOnChanges({selectedActivities: {} as any});
    await fixture.whenStable();

    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataHeartRate.type,
      DataPower.type,
      DataCadence.type,
    ]);
  });

  it('resets only custom visibility for the current sport signature', async () => {
    const dataTypes = [DataHeartRate.type, DataPower.type, DataSpeed.type, DataAltitude.type];
    mockUserService.getUserChartDataTypesToUse.mockReturnValue(dataTypes);
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom', selectionKeys: [DataPower.type, DataSpeed.type],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      ...dataTypes.map(chartPanel),
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type, DataSpeed.type]);
    expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference).not.toHaveBeenCalled();

    component.onResetToSportDefaults();

    expect(mockChartSettingsStorage.resetEventChartVisibilityPreference).toHaveBeenCalledWith(
      component.event,
      component.sportProfile.signature,
    );
    expect(component.visibilityMode).toBe('automatic');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual(dataTypes);
    expect(component.visibilityAnnouncement()).toContain('Reset to Cycling defaults');
  });

  it('preserves an intentionally empty custom visibility selection', async () => {
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: [],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([chartPanel(DataPower.type)] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels).toEqual([]);
    expect(component.dataTypeLegendItems).toEqual([
      expect.objectContaining({dataType: DataPower.type, visible: false}),
    ]);
  });

  it('preserves custom visibility when unit changes replace the rendered data type', async () => {
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: [DataSpeed.type],
    });

    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels')
      .mockReturnValueOnce([chartPanel(DataSpeedKilometersPerHour.type)] as any)
      .mockReturnValue([chartPanel(DataSpeedMilesPerHour.type)] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataSpeedKilometersPerHour.type,
    ]);

    mockUserSettingsQuery.unitSettings.set({speed: 'mph'} as any);
    fixture.detectChanges();
    await fixture.whenStable();
    await flushMicrotasks();

    expect(buildPanelsSpy).toHaveBeenCalledTimes(2);
    expect(component.visibilityMode).toBe('custom');
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataSpeedMilesPerHour.type,
    ]);
  });

  it('makes every recorded chart selectable for benchmarks without changing the global setting', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataPower.type),
      chartPanel(DataTemperature.type),
    ] as any);

    component.event = {
      hasBenchmark: true,
      getID: () => 'event-benchmark',
      getActivities: () => component.selectedActivities,
      isMultiSport: () => false,
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(buildPanelsSpy).toHaveBeenCalledWith(expect.objectContaining({showAllData: true}));
    expect(component.allRecordedMetricsForced).toBe(true);
    expect(component.dataTypeLegendItems.map((item) => item.dataType)).toEqual([
      DataPower.type,
      DataTemperature.type,
    ]);
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type]);

    component.onShowAllDataTypes();
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([
      DataPower.type,
      DataTemperature.type,
    ]);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalledWith({showAllData: true});
  });

  it('makes every recorded chart selectable for a merge-only event', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(DataPower.type),
    ] as any);

    component.event = {
      isMerge: true,
      getID: () => 'event-merge',
      getActivities: () => component.selectedActivities,
      isMultiSport: () => false,
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(buildPanelsSpy).toHaveBeenCalledWith(expect.objectContaining({showAllData: true}));
    expect(component.allRecordedMetricsForced).toBe(true);
  });

  it('keeps pinned dive-profile metrics selectable but excludes them from the automatic stack', async () => {
    const depthPanel = {
      dataType: DataDepth.type,
      displayName: 'Depth',
      unit: 'm',
      colorGroupKey: DataDepth.type,
      minX: 0,
      maxX: 20,
      series: [],
    };

    const heartRatePanel = {
      dataType: DataHeartRate.type,
      displayName: 'Heart Rate',
      unit: 'bpm',
      colorGroupKey: DataHeartRate.type,
      minX: 0,
      maxX: 20,
      series: [],
    };

    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      depthPanel,
      heartRatePanel,
    ] as any);

    mockUserService.getUserChartDataTypesToUse.mockReturnValue([DataDepth.type, DataHeartRate.type]);
    component.automaticExcludedDataTypes = [DataDepth.type, DataHeartRate.type];
    component.selectedActivities = [{ type: ActivityTypes.Diving, getID: () => 'dive-1' } as any];
    component.event = {
      getID: () => 'event-1',
      getActivities: () => component.selectedActivities,
      isMultiSport: () => false,
    } as any;

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.allChartPanels.map((panel) => panel.dataType)).toEqual([DataDepth.type, DataHeartRate.type]);
    expect(component.chartPanels).toEqual([]);
    expect(component.dataTypeLegendItems.map((item) => item.dataType)).toEqual([DataDepth.type, DataHeartRate.type]);
  });

  it('updates visible panels and persists when datatype selection changes', async () => {
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: DataSpeed.type,
        displayName: 'Speed',
        unit: 'km/h',
        colorGroupKey: 'Speed',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    component.onDataTypeLegendSelectionChange(DataSpeed.type, true);

    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type, DataSpeed.type]);
    expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference).toHaveBeenCalledWith(
      component.event,
      expect.stringContaining('Cycling'),
      [DataPower.type, DataSpeed.type],
    );
  });

  it('builds panel overlay views from all available metrics including hidden panels', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      eventChartOverlayDataTypeByPrimary: {
        power: 'speed',
      },
    });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom',
      selectionKeys: ['power'],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: 'power',
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: 'speed',
        displayName: 'Speed',
        unit: 'km/h',
        colorGroupKey: 'Speed',
        minX: 0,
        maxX: 100,
        series: [],
      },
      {
        dataType: 'heart-rate',
        displayName: 'Heart Rate',
        unit: 'bpm',
        colorGroupKey: 'Heart Rate',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual(['power']);
    expect(component.chartPanelViews).toHaveLength(1);
    expect(component.chartPanelViews[0].overlayOptions.map((option) => option.dataType)).toEqual(['speed', 'heart-rate']);
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBe('speed');
    expect(component.chartPanelViews[0].overlayPanel?.dataType).toBe('speed');
  });

  it('ignores unavailable saved overlays without deleting the global setting', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      eventChartOverlayDataTypeByPrimary: {
        [DataPower.type]: DataAltitude.type,
      },
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.chartPanelViews[0].overlayPanel).toBeNull();
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBeNull();
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalledWith(expect.objectContaining({
      eventChartOverlayDataTypeByPrimary: expect.anything(),
    }));
  });

  it.each([
    { saved: DataDistance.type, rendered: DataDistanceMiles.type },
    { saved: DataDistanceMiles.type, rendered: DataDistance.type },
    { saved: DataGNSSDistance.type, rendered: DataGNSSDistanceMiles.type },
    { saved: DataGNSSDistanceMiles.type, rendered: DataGNSSDistance.type },
    { saved: 'Speed in kilometers per hour', rendered: 'Speed in miles per hour' },
    { saved: 'Pace', rendered: 'Pace in minutes per mile' },
    { saved: 'Depth', rendered: 'Depth in feet' },
    { saved: 'Estimated Sustainable Distance', rendered: 'Estimated Sustainable Distance in miles' },
  ])('restores saved $saved visibility and overlays on $rendered without writing settings', async ({ saved, rendered }) => {
    const overlays = { [saved]: DataHeartRate.type, [DataPower.type]: saved };
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: overlays });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom', selectionKeys: [saved, DataPower.type],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(rendered), chartPanel(DataPower.type), chartPanel(DataHeartRate.type),
    ] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanels.map(panel => panel.dataType)).toEqual([rendered, DataPower.type]);
    expect(component.chartPanelViews.map(view => [view.panel.dataType, view.selectedOverlayDataType]))
      .toEqual([[rendered, DataHeartRate.type], [DataPower.type, rendered]]);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(chartSettingsSignal().eventChartOverlayDataTypeByPrimary).toEqual(overlays);
  });

  it.each([
    { canonical: DataDistance.type, miles: DataDistanceMiles.type, other: DataGNSSDistance.type },
    { canonical: DataGNSSDistance.type, miles: DataGNSSDistanceMiles.type, other: DataDistance.type },
  ])('clears obsolete $canonical overlay aliases when No overlay is selected', async ({ canonical, miles, other }) => {
    mockUserSettingsQuery.unitSettings.set({ distanceUnits: DataDistanceMiles.type });
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: {
      [canonical]: DataHeartRate.type, [miles]: DataPower.type,
      [other]: DataHeartRate.type,
      [DataTemperature.type]: DataHeartRate.type,
    } });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom', selectionKeys: [canonical],
    });

    const build = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(miles), chartPanel(DataPower.type), chartPanel(DataHeartRate.type),
    ] as any);

    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBe(DataPower.type);
    component.onPanelOverlayDataTypeChange(miles, null);
    await flushOverlayPersistQueue();
    const retained = { [other]: DataHeartRate.type, [DataTemperature.type]: DataHeartRate.type };
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledExactlyOnceWith({
      eventChartOverlayDataTypeByPrimary: retained,
    }, { force: true });
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBeNull();
    build.mockReturnValue([chartPanel(canonical), chartPanel(DataHeartRate.type)] as any);
    mockUserSettingsQuery.unitSettings.set({ distanceUnits: DataDistance.type } as any);
    fixture.detectChanges(); await fixture.whenStable(); await flushMicrotasks();
    expect(component.chartPanelViews[0].panel.dataType).toBe(canonical);
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBeNull();
  });

  it.each([
    { primary: DataDistance.type, overlay: DataGNSSDistance.type,
      renderedPrimary: DataDistanceMiles.type, renderedOverlay: DataGNSSDistanceMiles.type },
    { primary: DataGNSSDistance.type, overlay: DataDistance.type,
      renderedPrimary: DataGNSSDistanceMiles.type, renderedOverlay: DataDistanceMiles.type },
  ])('keeps $primary and $overlay distinct when restoring overlays in miles', async ({
    primary, overlay, renderedPrimary, renderedOverlay,
  }) => {
    const overlays = { [primary]: overlay };
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: overlays });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom', selectionKeys: [primary],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(renderedPrimary), chartPanel(renderedOverlay),
    ] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews).toHaveLength(1);
    expect(component.chartPanelViews[0].panel.dataType).toBe(renderedPrimary);
    expect(component.chartPanelViews[0].overlayPanel?.dataType).toBe(renderedOverlay);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(chartSettingsSignal().eventChartOverlayDataTypeByPrimary).toEqual(overlays);
  });

  it('preserves independent overlays for multiple displayed speed units', async () => {
    const metric = 'Speed';
    const imperial = 'Speed in miles per hour';
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: {
      [metric]: DataHeartRate.type, [imperial]: DataPower.type,
    } });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({ mode: 'custom', selectionKeys: [metric] });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel(metric), chartPanel(imperial), chartPanel(DataHeartRate.type), chartPanel(DataPower.type),
    ] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews.map(view => view.selectedOverlayDataType)).toEqual([DataHeartRate.type, DataPower.type]);
    component.onPanelOverlayDataTypeChange(metric, null);
    await flushOverlayPersistQueue();
    expect(component.chartPanelViews.map(view => view.selectedOverlayDataType)).toEqual([null, DataPower.type]);
    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenLastCalledWith({
      eventChartOverlayDataTypeByPrimary: { [imperial]: DataPower.type },
    }, { force: true });
    // Two deliberately displayed units are distinct panels, so they can overlay one another.
    component.onPanelOverlayDataTypeChange(metric, imperial);
    await flushOverlayPersistQueue();
    expect(component.chartPanelViews.map(view => view.selectedOverlayDataType)).toEqual([imperial, DataPower.type]);
  });

  it('does not guess between multiple current unit variants for an obsolete saved overlay', async () => {
    const old = 'Speed in kilometers per hour';
    const overlays = { [old]: DataHeartRate.type, [DataPower.type]: old };
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: overlays });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({ mode: 'custom', selectionKeys: ['Speed', DataPower.type] });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel('Speed'), chartPanel('Speed in miles per hour'), chartPanel(DataHeartRate.type), chartPanel(DataPower.type),
    ] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews).toHaveLength(3);
    expect(component.chartPanelViews.every(view => view.overlayPanel === null)).toBe(true);
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(chartSettingsSignal().eventChartOverlayDataTypeByPrimary).toEqual(overlays);
  });

  it.each([false, true])('does not pick between conflicting obsolete overlay preferences (reversed=%s)', async reverse => {
    const entries = [['Speed', DataHeartRate.type], ['Speed in kilometers per hour', DataPower.type]];
    const overlays = Object.fromEntries(reverse ? entries.reverse() : entries);
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: overlays });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({ mode: 'custom', selectionKeys: ['Speed'] });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      chartPanel('Speed in miles per hour'), chartPanel(DataHeartRate.type), chartPanel(DataPower.type),
    ] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews).toHaveLength(1);
    expect(component.chartPanelViews[0].overlayPanel).toBeNull();
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(chartSettingsSignal().eventChartOverlayDataTypeByPrimary).toEqual(overlays);
  });

  it('does not overlay Distance onto itself when an obsolete unit alias resolves to the same panel', async () => {
    const overlays = { [DataDistance.type]: DataDistanceMiles.type };
    chartSettingsSignal.set({ ...chartSettingsSignal(), eventChartOverlayDataTypeByPrimary: overlays });
    mockChartSettingsStorage.getEventChartVisibilityPreference.mockReturnValue({
      mode: 'custom', selectionKeys: [DataDistance.type],
    });
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([chartPanel(DataDistanceMiles.type)] as any);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.chartPanelViews[0].overlayPanel).toBeNull();
    expect(component.chartPanelViews[0].selectedOverlayDataType).toBeNull();
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    expect(chartSettingsSignal().eventChartOverlayDataTypeByPrimary).toEqual(overlays);
  });

  it('persists directional overlay choices and preserves other primary mappings', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      eventChartOverlayDataTypeByPrimary: {
        speed: 'power',
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelOverlayDataTypeChange('power', 'speed');
    await flushOverlayPersistQueue();

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({
      eventChartOverlayDataTypeByPrimary: {
        speed: 'power',
        power: 'speed',
      },
    }, { force: true });
    expect((component as any).eventChartOverlayDataTypeByPrimaryOverride).toEqual({
      speed: 'power',
      power: 'speed',
    });
  });

  it('removes one directional overlay mapping when No overlay is selected', async () => {
    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      eventChartOverlayDataTypeByPrimary: {
        power: 'speed',
        speed: 'power',
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelOverlayDataTypeChange('power', null);
    await flushOverlayPersistQueue();

    expect(mockUserSettingsQuery.updateChartSettings).toHaveBeenCalledWith({
      eventChartOverlayDataTypeByPrimary: {
        speed: 'power',
      },
    }, { force: true });
  });

  it('keeps the latest optimistic overlay choice when an older persist request fails later', async () => {
    const firstError = new Error('first failed');
    let rejectFirst: ((error: Error) => void) | null = null;
    mockUserSettingsQuery.updateChartSettings
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectFirst = reject;
      }))
      .mockResolvedValueOnce(undefined);

    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelOverlayDataTypeChange('power', 'speed');
    component.onPanelOverlayDataTypeChange('power', 'heart-rate');
    await flushMicrotasks();
    rejectFirst?.(firstError);
    await flushOverlayPersistQueue();

    expect((component as any).eventChartOverlayDataTypeByPrimaryOverride).toEqual({
      power: 'heart-rate',
    });
    expect(mockLogger.error).toHaveBeenCalledWith('[EventCardChart] Failed to persist event chart overlay setting', firstError);
  });

  it('serializes overlay persistence so rapid changes are written in user order', async () => {
    const writeOrder: Array<Record<string, string>> = [];
    let resolveFirst: (() => void) | null = null;
    mockUserSettingsQuery.updateChartSettings
      .mockImplementationOnce((settings: any) => {
        writeOrder.push(settings.eventChartOverlayDataTypeByPrimary);

        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((settings: any) => {
        writeOrder.push(settings.eventChartOverlayDataTypeByPrimary);

        return Promise.resolve();
      });

    fixture.detectChanges();
    await fixture.whenStable();

    component.onPanelOverlayDataTypeChange('power', 'speed');
    component.onPanelOverlayDataTypeChange('power', 'heart-rate');
    await flushMicrotasks();

    expect(writeOrder).toHaveLength(1);
    expect(writeOrder[0]).toEqual({ power: 'speed' });

    resolveFirst?.();
    await flushOverlayPersistQueue();

    expect(writeOrder).toHaveLength(2);
    expect(writeOrder[1]).toEqual({ power: 'heart-rate' });
  });

  it('skips panel rebuild when non-material settings change', async () => {
    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(buildPanelsSpy).toHaveBeenCalledTimes(1);

    chartSettingsSignal.set({
      ...chartSettingsSignal(),
      useAnimations: !chartSettingsSignal().useAnimations,
    } as any);
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(buildPanelsSpy).toHaveBeenCalledTimes(1);
  });

  it('persists visible datatype ids only when the selection actually changes', async () => {
    vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockReturnValue([
      {
        dataType: DataPower.type,
        displayName: 'Power',
        unit: 'W',
        colorGroupKey: 'Power',
        minX: 0,
        maxX: 100,
        series: [],
      },
    ] as any);

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const baselineWrites = mockChartSettingsStorage.setEventChartCustomVisibilityPreference.mock.calls.length;
    component.onDataTypeLegendSelectionChange(DataPower.type, true);

    expect(mockChartSettingsStorage.setEventChartCustomVisibilityPreference.mock.calls.length).toBe(baselineWrites);
  });

  it('does not rebuild panels when datatype input order changes but enabled set stays the same', async () => {
    let preferredDataTypes = [DataPower.type, DataSpeed.type];
    mockUserService.getUserChartDataTypesToUse.mockImplementation(() => [...preferredDataTypes]);

    const buildPanelsSpy = vi.spyOn(eventDataHelper, 'buildEventChartPanels').mockImplementation((input: any) => {
      return (input.dataTypesToUse || []).map((dataType: string, index: number) => ({
        dataType,
        displayName: dataType,
        unit: '',
        colorGroupKey: dataType,
        minX: 0,
        maxX: index + 1,
        series: [
          {
            id: `${dataType}-series`,
            activityID: 'a1',
            activityName: 'Activity',
            color: '#ff0000',
            streamType: dataType,
            displayName: dataType,
            unit: '',
            points: [{ x: 0, y: 1, time: 0 }],
          }
        ],
      })) as any;
    });

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(buildPanelsSpy).toHaveBeenCalledTimes(1);
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type, DataSpeed.type]);

    preferredDataTypes = [DataSpeed.type, DataPower.type];
    (component as any).rebuildPanels('order-change');

    expect(buildPanelsSpy).toHaveBeenCalledTimes(1);
    expect(component.chartPanels.map((panel) => panel.dataType)).toEqual([DataPower.type, DataSpeed.type]);
  });

  it('applies a swim focus after rebuilding, propagates shared zoom, and clears it on manual zoom without changing preferences', async () => {
    const activity = createSwimIntervalFixture();
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([DataHeartRate.type]);
    component.selectedActivities = [activity];
    component.event = { ...component.event, getActivities: () => [activity] };
    vi.mocked(eventDataHelper.buildEventChartPanels).mockReturnValue([{ dataType: DataHeartRate.type, unit: 'bpm',
      minX: 0, maxX: 300, series: [{ activityID: 'swim', dataType: DataHeartRate.type, color: '#123456',
        points: [{ x: 0, y: 120, time: 0 }, { x: 300, y: 130, time: 300000 }] }] }] as any);
    const focus = { key: 'interval-2', label: 'Watch · Interval 2 · Rest', activity, startTime: 120000, endTime: 180000 };
    fixture.componentRef.setInput('swimIntervalFocus', focus);
    fixture.detectChanges(); await fixture.whenStable();
    fixture.detectChanges();
    expect(component.zoomRange).toEqual({ start: 120, end: 180 });
    expect(component.swimIntervalFocusLabel()).toBe(focus.label);
    const panels = fixture.nativeElement.querySelectorAll('app-event-card-chart-panel');
    expect(panels.length).toBeGreaterThan(0);
    expect([...panels].every((panel: any) => panel.sharedZoomRange === component.zoomRange)).toBe(true);
    expect(fixture.nativeElement.querySelector('.swim-interval-focus').textContent).toContain('All intervals');
    expect(mockHaptics.selection).not.toHaveBeenCalled();
    expect(mockUserSettingsQuery.updateChartSettings).not.toHaveBeenCalled();
    const cleared = vi.spyOn(component.swimIntervalFocusCleared, 'emit');
    component.onZoomRangeChange({ start: 120, end: 180 });
    expect(cleared).not.toHaveBeenCalled();
    component.onZoomRangeChange({ start: 130, end: 160 });
    expect(cleared).toHaveBeenCalledWith(focus);
    expect(component.swimIntervalFocusLabel()).toBe('');
    fixture.componentRef.setInput('swimIntervalFocus', null);
    fixture.detectChanges(); await fixture.whenStable();
    expect(component.zoomRange).toEqual({ start: 130, end: 160 });
    // Reapplying via a new action works, even after a cached panel rebuild.
    fixture.componentRef.setInput('swimIntervalFocus', { ...focus });
    fixture.detectChanges(); await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.swim-interval-focus button').click();
    fixture.detectChanges();
    expect(component.zoomRange).toBeNull();
    expect(component.swimIntervalFocusLabel()).toBe('');
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
    component.resetSwimIntervalFocus();
    expect(mockHaptics.selection).toHaveBeenCalledTimes(1);
  });

  it('does not retain a focused window when its activity or axis is unavailable', () => {
    const activity = createSwimIntervalFixture();
    const focus = { key: '1', label: 'Interval 1', activity, startTime: 0, endTime: 120000 };
    component.swimIntervalFocus = focus;
    component.xDomain = { start: 0, end: 300 };
    const cleared = vi.spyOn(component.swimIntervalFocusCleared, 'emit');
    component['applySwimIntervalFocus']();
    expect(cleared).toHaveBeenCalledWith(focus);
    expect(component.zoomRange).toBeNull();
    component.selectedActivities = [activity]; component.swimIntervalFocus = { ...focus };
    component.renderedXAxisType = XAxisTypes.Distance;
    component['applySwimIntervalFocus']();
    expect(component.swimIntervalFocusLabel()).toBe('');
    expect(cleared).toHaveBeenCalledTimes(2);
  });

  it('normalizes full-domain zoom updates to null', () => {
    component.xDomain = { start: 0, end: 100 };

    component.onZoomRangeChange({ start: 0, end: 100 });

    expect(component.zoomRange).toBeNull();
  });

  it('stores clamped shared zoom range updates', () => {
    component.xDomain = { start: 0, end: 100 };

    component.onZoomRangeChange({ start: -10, end: 40 });

    expect(component.zoomRange).toEqual({ start: 0, end: 40 });
  });

  it('steps back through completed zooms from the toolbar and updates every linked panel', async () => {
    mockUserService.getUserChartDataTypesToUse.mockReturnValue([DataPower.type, DataHeartRate.type]);
    vi.mocked(eventDataHelper.buildEventChartPanels).mockReturnValue([chartPanel(DataPower.type), chartPanel(DataHeartRate.type)]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const panels = fixture.debugElement.queryAll(By.css('app-event-card-chart-panel'));
    expect(panels).toHaveLength(3);
    const [, metricPanel] = panels;
    const actions = fixture.debugElement.query(By.css('app-event-card-chart-actions'));
    const wide = { start: 10, end: 90 };
    const narrow = { start: 30, end: 60 };
    component.selectedRange = { start: 35, end: 45 };
    const version = component.zoomHistoryVersion;

    metricPanel.triggerEventHandler('zoomRangeChange', wide);
    expect(component.hasPreviousZoom).toBe(false);
    metricPanel.triggerEventHandler('zoomGestureEnd', { previousRange: null, range: wide, version });
    metricPanel.triggerEventHandler('zoomRangeChange', narrow);
    metricPanel.triggerEventHandler('zoomGestureEnd', { previousRange: wide, range: narrow, version });

    actions.triggerEventHandler('previousZoom');
    fixture.detectChanges();
    expect(component.zoomRange).toEqual(wide);
    expect(panels.map(panel => panel.properties['sharedZoomRange'])).toEqual([wide, wide, wide]);
    actions.triggerEventHandler('previousZoom');
    fixture.detectChanges();
    expect(component.zoomRange).toBeNull();
    expect(panels.map(panel => panel.properties['sharedZoomRange'])).toEqual([null, null, null]);
    expect(component.selectedRange).toEqual({ start: 35, end: 45 });
    expect(component.hasPreviousZoom).toBe(false);
    actions.triggerEventHandler('previousZoom');
    expect(mockHaptics.selection).toHaveBeenCalledTimes(2);
  });

  it('clears history on reset and rejects a late gesture from before the reset', () => {
    component.xDomain = { start: 0, end: 100 };
    const range = { start: 10, end: 90 };
    const version = component.zoomHistoryVersion;
    component.onZoomRangeChange(range);
    component.onZoomGestureEnd({ previousRange: null, range, version });

    component.onResetChartStateRequested();
    component.onZoomGestureEnd({ previousRange: range, range: null, version });

    expect(component.zoomRange).toBeNull();
    expect(component.hasPreviousZoom).toBe(false);
  });

  it('exposes active zoom state only when a non-null zoom range exists', () => {
    component.zoomRange = null;
    expect(component.hasActiveZoomRange).toBe(false);

    component.zoomRange = { start: 10, end: 50 };
    expect(component.hasActiveZoomRange).toBe(true);
  });

  it('exposes resettable chart state for either zoom or selection', () => {
    component.zoomRange = null;
    component.previewSelectedRange = null;
    component.selectedRange = null;
    expect(component.hasResettableChartState).toBe(false);

    component.selectedRange = { start: 15, end: 30 };
    expect(component.hasActiveSelectionRange).toBe(true);
    expect(component.hasResettableChartState).toBe(true);
  });

  it('clears active zoom and selected range when reset is requested', () => {
    component.zoomRange = { start: 10, end: 50 };
    component.previewSelectedRange = { start: 20, end: 40 };
    component.selectedRange = { start: 20, end: 40 };

    component.onResetChartStateRequested();

    expect(component.zoomRange).toBeNull();
    expect(component.previewSelectedRange).toBeNull();
    expect(component.selectedRange).toBeNull();
  });

  it('exposes branded watermark text when provided', () => {
    component.waterMark = 'Dimitrios';

    expect(component.hasWaterMark).toBe(true);
    expect(component.waterMarkText).toBe('Dimitrios');
  });

  it('treats blank watermark text as absent', () => {
    component.waterMark = '   ';

    expect(component.hasWaterMark).toBe(false);
    expect(component.waterMarkText).toBe('');
  });

  function chartPanel(dataType: string) {
    return {
      dataType,
      displayName: dataType,
      unit: '',
      colorGroupKey: dataType,
      minX: 0,
      maxX: 100,
      series: [],
    };
  }
});
