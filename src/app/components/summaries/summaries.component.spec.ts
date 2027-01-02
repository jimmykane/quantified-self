import * as SpecialCharts from '../../helpers/dashboard-special-chart-types';
import { defaultDashboardTodaySettings } from '../../helpers/dashboard-today-settings.helper';
import { DailyWorkoutSuggestionComponent } from './daily-workout-suggestion/daily-workout-suggestion.component';
import { DashboardTodayComponent } from './today/dashboard-today.component';
import { DashboardTodayDataService } from '../../services/dashboard-today-data.service';
import {
  getDashboardChartCatalog,
} from '../../helpers/dashboard-chart-catalog.helper';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter, Router, RouterModule } from '@angular/router';
import { TimelineNotesWorkspaceComponent } from '../timeline-notes/timeline-notes-workspace.component';
import { ActiveSicknessNoteComponent } from '../timeline-notes/active-sickness-note.component';
import { CurrentPlanRestDayComponent } from '../plans/current-plan-rest-day.component';
import { AppTimelineNotesService } from '../../services/app.timeline-notes.service';
import { By } from '@angular/platform-browser';
import { dashboardHrvWindows, type DashboardHrvContext } from '../../helpers/dashboard-hrv-context.helper';
import { DashboardHrvService } from '../../services/dashboard-hrv.service';
import { buildDashboardExamplePreview } from '../../helpers/dashboard-chart-preview.helper';

import * as readinessInsights from '../../helpers/dashboard-training-insights.helper';
import { buildDashboardGlanceSignals } from '../../helpers/dashboard-glance.helper';
import type { DashboardChartTileViewModel } from '../../helpers/dashboard-tile-view-model.helper';
import {
  EMPTY,
  Observable,
  of,
  Subject,
  Subscription,
} from 'rxjs';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AppChartSharedModule } from '../../modules/app-chart-shared.module';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DashboardConfigurationService } from '../../services/dashboard-configuration.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { CalendarDayDetailsNavigationService } from '../../services/calendar-day-details-navigation.service';
import { LOCALE_ID, NO_ERRORS_SCHEMA, signal, type WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

import type { EventInterface } from '@sports-alliance/sports-lib';
import type { AppDashboardChartTileSettingsInterface, AppUserInterface } from '../../models/app-user.interface';
import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ActivityTypes,
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  ChartTypes,
  DataAscent,
  DataDistance,
  DataDuration,
  DistanceUnits,
  AppThemes,
  TileTypes,
  TimeIntervals,
} from '@sports-alliance/sports-lib';
import { AppThemeService } from '../../services/app.theme.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import { AppUserService } from '../../services/app.user.service';
import { createDashboardDerivedMetricsMissingState, DashboardDerivedMetricsService, type DashboardDerivedMetricsState } from '../../services/dashboard-derived-metrics.service';
import { DashboardRefresh } from '../dashboard/dashboard-refresh';
import type { SleepSession } from '@shared/sleep';
import { AppSleepService } from '../../services/app.sleep.service';
import { AppEventService } from '../../services/app.event.service';
import { AppRouteService } from '../../services/app.route.service';
import { SectionComponent } from '../shared/section/section.component';
import { PageHeaderComponent } from '../shared/page-header/page-header.component';
import * as dashboardTileViewModelHelper from '../../helpers/dashboard-tile-view-model.helper';
import {
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
  DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
  DASHBOARD_FORM_CHART_TYPE,
  DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
  DASHBOARD_POWER_CURVE_CHART_TYPE,
  DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_NOW_CHART_TYPE,
  DASHBOARD_SLEEP_TREND_CHART_TYPE,
} from '../../helpers/dashboard-special-chart-types';
import { getDashboardPowerCurveActivityTypes } from '../../helpers/dashboard-power-curve-scope.helper';
import { SummariesComponent } from './summaries.component';
import { DashboardTileBoardComponent } from './dashboard-tile-board/dashboard-tile-board.component';
import { DashboardTileCellComponent } from './dashboard-tile-cell/dashboard-tile-cell.component';
import { CalendarMonthPickerBottomSheetComponent } from '../calendar/calendar-month-picker-bottom-sheet/calendar-month-picker-bottom-sheet.component';
import { MetricIndicatorComponent } from '../shared/metric-indicator/metric-indicator.component';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { DashboardDailyBriefingComponent } from './dashboard-daily-briefing/dashboard-daily-briefing.component';
import { ActivityCalendarService } from '../../services/activity-calendar.service';
import { TrainingPlansService } from '../../services/training-plans.service';
import { requireTestElement, optionalTestElement } from '../../test-support/dom-elements';

describe('SummariesComponent', () => {
  let component: SummariesComponent;
  let fixture: ComponentFixture<SummariesComponent>;
  let mockThemeService: { getAppTheme: ReturnType<typeof vi.fn> };
  let mockUserService: { user: WritableSignal<any>; updateUserProperties: ReturnType<typeof vi.fn>; isProSignal: WritableSignal<boolean> };

  let mockDashboardDerivedMetricsService: {
    watch: ReturnType<typeof vi.fn>;
    ensureForDashboard: ReturnType<typeof vi.fn>;
  };

  let mockSleepService: { watchForDashboard: ReturnType<typeof vi.fn> };
  let mockEventService: { getEventSummariesBy: ReturnType<typeof vi.fn>; getEventSummariesOnceByWithMeta: ReturnType<typeof vi.fn> };
  let mockRouteService: { watchRecentRoutePreviews: ReturnType<typeof vi.fn> };
  let mockLogger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; log: ReturnType<typeof vi.fn> };
  let mockDialog: { open: ReturnType<typeof vi.fn> };
  let mockBottomSheet: { open: ReturnType<typeof vi.fn> };
  let buildDashboardTileViewModelsSpy: ReturnType<typeof vi.spyOn>;
  let originalMatchMedia: typeof window.matchMedia | undefined;

  const flushDashboardFrame = async () => {
    if (vi.isFakeTimers()) vi.advanceTimersToNextFrame();
    else await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  };

  const expectDashboardSettingsWrite = (user: any, dashboardSettingsPatch: Record<string, unknown>): void => {
    expect(mockUserService.updateUserProperties).toHaveBeenCalledWith(user, {
      settings: {
        dashboardSettings: dashboardSettingsPatch,
      },
    });
    const settingsPayload = mockUserService.updateUserProperties.mock.calls.at(-1)?.[1]?.settings;
    expect(settingsPayload.appSettings).toBeUndefined();
    expect(settingsPayload.unitSettings).toBeUndefined();
  };

  const localDashboardDate = (hour: number, minute = 0, second = 0, millisecond = 0): Date => (
    new Date(2026, 7, 14, hour, minute, second, millisecond)
  );

  beforeEach(async () => {
    vi.restoreAllMocks();
    mockThemeService = {
      getAppTheme: vi.fn().mockReturnValue(of('light')),
    };
    mockUserService = {
      user: signal(null), isProSignal: signal(true),
      updateUserProperties: vi.fn().mockResolvedValue(true),
    };
    mockDashboardDerivedMetricsService = {
      watch: vi.fn().mockReturnValue(of({
        formPoints: null,
        recoveryNow: null,
        acwr: null,
        rampRate: null,
        monotonyStrain: null,
        formNow: null,
        formPlus7d: null,
        easyPercent: null,
        hardPercent: null,
        efficiencyDelta4w: null,
        freshnessForecast: null,
        intensityDistribution: null,
        efficiencyTrend: null,
        trainingCapacity: null,
        trainingDurability: null,
        formStatus: 'ready',
        recoveryNowStatus: 'ready',
        acwrStatus: 'ready',
        rampRateStatus: 'ready',
        monotonyStrainStatus: 'ready',
        formNowStatus: 'ready',
        formPlus7dStatus: 'ready',
        easyPercentStatus: 'ready',
        hardPercentStatus: 'ready',
        efficiencyDelta4wStatus: 'ready',
        freshnessForecastStatus: 'ready',
        intensityDistributionStatus: 'ready',
        efficiencyTrendStatus: 'ready',
        trainingCapacityStatus: 'ready',
        trainingDurabilityStatus: 'ready',
      })),
      ensureForDashboard: vi.fn(),
    };
    mockSleepService = {
      watchForDashboard: vi.fn().mockReturnValue(of([])),
    };
    mockEventService = {
      getEventSummariesBy: vi.fn().mockReturnValue(of([])),
      getEventSummariesOnceByWithMeta: vi.fn(),
    };
    mockRouteService = {
      watchRecentRoutePreviews: vi.fn().mockReturnValue(of([])),
    };
    mockLogger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
    mockDialog = {
      open: vi.fn().mockReturnValue({
        afterClosed: () => of({ saved: false }),
      }),
    };
    mockBottomSheet = { open: vi.fn() };
    buildDashboardTileViewModelsSpy = vi.spyOn(dashboardTileViewModelHelper, 'buildDashboardTileViewModels');
    originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    await TestBed.configureTestingModule({
      declarations: [SummariesComponent, DashboardTileBoardComponent, DashboardTileCellComponent],
      imports: [DashboardTodayComponent, AppChartSharedModule, TimelineNotesWorkspaceComponent, ActiveSicknessNoteComponent, CurrentPlanRestDayComponent, PageHeaderComponent, SectionComponent, MetricIndicatorComponent, DashboardDailyBriefingComponent, MatMenuModule, MatProgressSpinnerModule, NoopAnimationsModule, RouterModule],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [provideRouter([]),
        { provide: ActivityCalendarService, useValue: { watchSummaryEvents: vi.fn(() => of({ events: [], complete: true })) } },
        { provide: TrainingPlansService, useValue: {
          watchActivePlan: vi.fn(() => of(null)),
          watchCalendarRestDay: vi.fn(() => of(null)),
          watchCalendarSchedule: vi.fn(() => of({ state: { activePlanId: null }, workouts: [], plans: [], workoutsComplete: true })),
          watchWorkoutCompletionsForWorkouts: vi.fn(() => of([])),
        } },
        { provide: AppTimelineNotesService, useValue: {
          uid: signal('owner-user'), showOnCharts: signal(true), changes$: new Subject<void>(),
          loadRange: vi.fn().mockResolvedValue({ notes: [], incomplete: null }), cachedRange: vi.fn(() => null), invalidate: vi.fn(), isOwner: (uid: string) => uid === 'owner-user',
        } },
        { provide: DashboardConfigurationService, useValue: { save: (_uid, _expected, patch) => mockUserService.updateUserProperties(component.user, { settings: { dashboardSettings: patch } }) } },
        { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn() } },
        { provide: AppThemeService, useValue: mockThemeService },
        { provide: AppUserService, useValue: mockUserService },
        { provide: DashboardDerivedMetricsService, useValue: mockDashboardDerivedMetricsService },
        { provide: AppSleepService, useValue: mockSleepService },
        { provide: DashboardHrvService, useValue: { watch: vi.fn(() => EMPTY) } },
        { provide: AppEventService, useValue: mockEventService },
        { provide: AppRouteService, useValue: mockRouteService },

        { provide: EChartsLoaderService, useValue: { init: vi.fn().mockResolvedValue(null), dispose: vi.fn() } },
        { provide: LoggerService, useValue: mockLogger },
        { provide: MatDialog, useValue: mockDialog },
        { provide: MatBottomSheet, useValue: mockBottomSheet },
        { provide: LOCALE_ID, useValue: 'en-US' },
      ],
    }).compileComponents();

    TestBed.overrideComponent(DashboardTodayComponent, { remove: { imports: [DailyWorkoutSuggestionComponent] }, add: { schemas: [NO_ERRORS_SCHEMA], providers: [{ provide: DashboardTodayDataService, useValue: { connect: vi.fn(), metrics: signal({}) } }] } });
    fixture = TestBed.createComponent(SummariesComponent);
    component = fixture.componentInstance;
    component.showActions = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('batches mixed metric, Sleep, activity and route updates, and cancels obsolete renders', async () => {
    vi.useFakeTimers();
    const metrics = new Subject<DashboardDerivedMetricsState>();
    const sleep = new Subject<SleepSession[]>();
    const events = new Subject<never[]>();
    const routes = new Subject<never[]>();
    mockDashboardDerivedMetricsService.watch.mockReturnValue(metrics);
    mockSleepService.watchForDashboard.mockReturnValue(sleep);
    mockEventService.getEventSummariesBy.mockReturnValue(events);
    mockRouteService.watchRecentRoutePreviews.mockReturnValue(routes);
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = { uid: 'batch-owner', settings: { dashboardSettings: { tiles: [
      { type: TileTypes.Chart, order: 0, chartType: ChartTypes.ColumnsVertical,
        dataType: DataDuration.type, dataCategoryType: ChartDataCategoryTypes.ActivityType,
        dataValueType: ChartDataValueTypes.Total, timeInterval: TimeIntervals.Weekly, size: { columns: 1, rows: 1 } },
      { type: TileTypes.Map, order: 1, mapSource: 'routes', size: { columns: 1, rows: 1 } },
    ] } } } as SummariesComponent['user'];
    await component['unsubscribeAndCreateCharts']();
    expect(metrics.observed && sleep.observed && events.observed && routes.observed).toBe(true);
    buildDashboardTileViewModelsSpy.mockClear();
    const refreshToday = vi.spyOn(component as any, 'refreshDashboardTodaySignals');

    metrics.next({ ...createDashboardDerivedMetricsMissingState(), formPoints: [], formStatus: 'ready' });
    sleep.next([]); events.next([]); routes.next([]);
    expect(refreshToday).not.toHaveBeenCalled();
    expect(buildDashboardTileViewModelsSpy).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledOnce();
    expect(refreshToday).toHaveBeenCalledOnce();
    expect(buildDashboardTileViewModelsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      previewMetricStatuses: expect.objectContaining({ form: 'ready' }),
      sleepSessions: [], tileEventsByOrder: { 0: [] }, routePreviews: [],
    }));

    // An immediate settings/layout update absorbs the queued background work.
    buildDashboardTileViewModelsSpy.mockClear();
    events.next([]);
    await component['rebuildTilesFromCurrentState']();
    vi.advanceTimersToNextFrame();
    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledOnce();

    // Nothing can render after leaving the dashboard.
    buildDashboardTileViewModelsSpy.mockClear();
    events.next([]); routes.error(new Error('offline'));
    fixture.destroy(); vi.advanceTimersToNextFrame();
    expect(buildDashboardTileViewModelsSpy).not.toHaveBeenCalled();
    expect(metrics.observed || sleep.observed || events.observed || routes.observed).toBe(false);
  });

  it('shows an Undo conflict after moving or adding a chart without hiding the saved layout', async () => {
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    const message = 'Your dashboard changed. Close the editor and try again with the current layout.';
    vi.spyOn(component.library, 'undo').mockImplementation(async () => { component.library.error.set(message); });
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    await component.undoDashboardChange();
    expect(notice).toHaveBeenCalledWith(message, 'Dismiss', { duration: 6000 });
    expect(component.user.settings.dashboardSettings.tiles).toEqual([]);
  });

  it.each([false, true])('saves performance context once, retains the existing plot while pending and handles failure=%s', async fails => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-critical-power')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    let settle!: () => void;

    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockImplementation(() => new Promise((resolve, reject) => {
      settle = () => fails ? reject(new Error('offline')) : resolve();
    }));

    const changing = component.onTilePerformanceContextChange(0, 'Mountain Biking');
    expect(component.performanceSavingOrders.has(0)).toBe(true);
    expect(component.user.settings.dashboardSettings.tiles[0]['displaySettings']).toBeUndefined();
    await component.onTilePerformanceContextChange(0, 'Running');
    expect(save).toHaveBeenCalledOnce();
    settle(); await changing;
    expect(component.performanceSavingOrders.size).toBe(0);
    expect(component.user.settings.dashboardSettings.tiles[0]['displaySettings']?.performanceContext).toBe(fails ? undefined : 'Mountain Biking');
    expect(TestBed.inject(AppHapticsService)[fails ? 'error' : 'success']).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
  });

  it('does not apply a performance save result to a different owner', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-durability')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    let settle!: () => void;
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockImplementation(() => new Promise(resolve => settle = resolve));
    const changing = component.onTilePerformanceContextChange(0, 'cycling|power|W|-|-');
    component.user = { uid: 'different-owner', settings: { dashboardSettings: { tiles: [] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    settle(); await changing;
    expect(component.user.settings.dashboardSettings.tiles).toEqual([]);
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
  });

  it('does not emit performance save feedback after the owner changes during the chart refresh', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-critical-power')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockResolvedValue();
    const internals = component as unknown as { rebuildTilesFromCurrentState(): Promise<void> };
    let finishRefresh!: () => void;
    const rebuild = vi.spyOn(internals, 'rebuildTilesFromCurrentState').mockImplementation(() => new Promise(resolve => finishRefresh = resolve));
    const changing = component.onTilePerformanceContextChange(0, 'Mountain Biking');
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledOnce());
    component.user = { uid: 'different-owner', settings: { dashboardSettings: { tiles: [] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    finishRefresh(); await changing;
    expect(component.user.settings.dashboardSettings.tiles).toEqual([]);
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
    expect(TestBed.inject(AppHapticsService).error).not.toHaveBeenCalled();
  });

  it('distinguishes a saved performance context from a failed chart refresh without retrying the write', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-critical-power')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockResolvedValue();
    const refreshError = new Error('chart could not render');
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open').mockReturnValue(null);
    buildDashboardTileViewModelsSpy.mockImplementationOnce(() => { throw refreshError; });
    await component.onTilePerformanceContextChange(0, 'Mountain Biking');
    expect(save).toHaveBeenCalledOnce();
    expect(component.user.settings.dashboardSettings.tiles[0]['displaySettings']).toEqual({ performanceContext: 'Mountain Biking' });
    expect(component.performanceSavingOrders.size).toBe(0);
    expect(notice).toHaveBeenCalledWith(
      'Chart context saved, but the chart could not refresh. Reload the dashboard to see it.', 'Dismiss', { duration: 6000 });
    expect(mockLogger.error).toHaveBeenCalledWith('[SummariesComponent] Could not refresh the saved performance chart context.', refreshError);
    expect(TestBed.inject(AppHapticsService).error).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
  });

  it.each([false, true])('ignores a late performance save completion after teardown during refresh=%s', async duringRefresh => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-critical-power')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => finish = resolve);
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockImplementation(() => duringRefresh ? Promise.resolve() : pending);
    const internals = component as unknown as { rebuildTilesFromCurrentState(): Promise<void> };
    const rebuild = vi.spyOn(internals, 'rebuildTilesFromCurrentState').mockImplementation(() => duringRefresh ? pending : Promise.resolve());
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open').mockReturnValue(null);
    const changing = component.onTilePerformanceContextChange(0, 'Mountain Biking');

    if (duringRefresh) await vi.waitFor(() => expect(rebuild).toHaveBeenCalledOnce());
    fixture.destroy();
    finish(); await changing;
    expect(rebuild).toHaveBeenCalledTimes(duringRefresh ? 1 : 0);
    expect(component.performanceSavingOrders.size).toBe(0);
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
    expect(TestBed.inject(AppHapticsService).error).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });

  it('restores Health selectors after a failed save and keeps other tiles unchanged', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    const previous = { ...tile } as never;
    component.tiles = [previous];
    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save');
    let reject!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const change = { settings: { metric: 'steps' as const, range: '14d' as const, sourceKey: 'reading' }, initial: false };
    const pending = component.onHealthMetricChange(0, change);
    expect(component.tiles[0]['healthMetric']).toEqual(change.settings);
    expect(component.mainGridSections.find(section => section.id === 'health')?.cells[0].tile['healthMetric']).toEqual(change.settings);
    expect(component.healthSavingOrders.has(0)).toBe(true);
    await component.onHealthMetricChange(0, change);
    expect(save).toHaveBeenCalledTimes(1);
    reject(new Error('offline')); await pending;
    expect(component.tiles[0]).toBe(previous);
    expect(component.user.settings.dashboardSettings.tiles).toEqual([tile]);
    expect(component.healthSavingOrders.size).toBe(0);
    expect(TestBed.inject(AppHapticsService).error).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
  });

  it('ignores initial Health source hydration and saves explicit settings only to that tile', async () => {
    const tile = structuredClone(getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile);
    tile.order = 0;
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockResolvedValue(undefined);
    vi.spyOn(component, 'rebuildTilesFromCurrentState' as never).mockResolvedValue(undefined as never);
    const settings = { metric: 'steps' as const, range: '14d' as const, sourceKey: 'reading' };
    await component.onHealthMetricChange(0, { settings, initial: true });
    expect(save).not.toHaveBeenCalled();
    await component.onHealthMetricChange(0, { settings, initial: false });
    expect(save).toHaveBeenCalledTimes(1);
    expect(component.user.settings.dashboardSettings.tiles[0]['healthMetric']).toEqual(settings);
    expect(TestBed.inject(AppHapticsService).success).toHaveBeenCalledTimes(1);
  });

  it('cancels obsolete HRV windows and clears prior account data before loading another owner', async () => {
    const first = new Subject<DashboardHrvContext>();
    const second = new Subject<DashboardHrvContext>();
    const service = TestBed.inject(DashboardHrvService);
    vi.mocked(service.watch).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const rebuild = vi.spyOn(component, 'rebuildTilesFromCurrentState' as never).mockResolvedValue(undefined as never);
    const endMs = new Date(2026, 8, 10, 12).getTime();
    const context = { charts: [], window: dashboardHrvWindows('14d', endMs).visible, loading: false, error: false };
    component.user = { uid: 'first-owner', settings: { dashboardSettings: { tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_HRV_TREND_CHART_TYPE }] } } } as any;
    component['syncHrvSubscription']();
    first.next(context);
    expect(component['hrvTrend']).toBe(context);
    component.user = { uid: 'second-owner', settings: { dashboardSettings: { tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_HRV_TREND_CHART_TYPE }] } } } as any;
    component['syncHrvSubscription']();
    expect(first.observed).toBe(false);
    expect(component['hrvTrend']).toMatchObject({ charts: [], loading: true });
    first.next(context);
    expect(component['hrvTrend']?.loading).toBe(true);
    second.error(new Error('offline'));
    expect(component['hrvTrend']).toMatchObject({ charts: [], loading: false, error: true });
    component['unsubscribeHrv']();
    expect(component['hrvTrend']).toBeNull();
    await flushDashboardFrame();
    expect(rebuild).toHaveBeenCalled();
  });

  it('shares one private notes workspace with tiles and the calendar, and removes it on another profile', async () => {
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-hrv')!.tile] } } } as SummariesComponent['user'];
    component.eventUser = component.user;
    fixture.detectChanges(); await Promise.resolve(); fixture.detectChanges();
    const workspace = fixture.debugElement.query(By.directive(TimelineNotesWorkspaceComponent)).componentInstance as TimelineNotesWorkspaceComponent;
    const source = component.timelineNotes;
    expect(source()).toBe(workspace.context());
    expect(source()?.ownerUid).toBe('owner-user');
    const charts = fixture.debugElement.queryAll(By.css('app-tile-chart'));
    expect(charts.length).toBeGreaterThan(0);
    expect(charts.every(chart => chart.properties.timelineNotes === source)).toBe(true);
    component.openDashboardCalendar();
    expect(mockBottomSheet.open.mock.calls.at(-1)?.[1].data.timelineNotes).toBe(source);
    fixture.componentRef.setInput('eventUser', { uid: 'other-profile' });
    fixture.componentRef.setInput('showActions', false);
    fixture.detectChanges(); await Promise.resolve(); fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(TimelineNotesWorkspaceComponent))).toBeNull();
    expect(source()).toBeNull();
    workspace.open();
    expect(mockDialog.open).not.toHaveBeenCalled();
  });

  it.each([true, false])('focuses Readiness for this visit with saved Today visibility %s', showTodaySummary => {
    const today = { version: 1, readiness: false, trainingState: false, suggestion: true, metrics: [] };
    const dashboardSettings = { tiles: [], showTodaySummary, today };

    const owner = { uid: 'owner-user', settings: {
      dashboardSettings, appSettings: { dailyWorkoutSuggestion: { enabled: true } },
    } };

    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', owner);
    fixture.detectChanges();
    component.todayDetailsExpanded.set(false);
    fixture.detectChanges();
    const root = requireTestElement(fixture.nativeElement, HTMLElement);

    expect(root.querySelector('[aria-label="Readiness"]')).toBeNull();
    expect(!!root.querySelector('app-daily-workout-suggestion')).toBe(showTodaySummary);

    fixture.componentRef.setInput('focusReadiness', true);
    fixture.ngZone!.run(() => TestBed.tick());
    const readiness = root.querySelector<HTMLElement>('[aria-label="Readiness"]');
    expect(readiness?.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(readiness);
    expect(root.querySelector('#dashboard-today-details')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector('app-daily-workout-suggestion')).toBeNull();
    expect(mockDashboardDerivedMetricsService.watch.mock.lastCall?.[1].metricKinds)
      .not.toContain('training_summary');
    expect(mockSleepService.watchForDashboard).toHaveBeenCalledWith('owner-user', expect.any(Number), expect.any(Number), { heartRateScope: 'readiness', onNativeSessions: expect.any(Function) });
    expect(owner.settings.dashboardSettings).toBe(dashboardSettings);
    expect(dashboardSettings).toEqual({ tiles: [], showTodaySummary, today: { ...today, readiness: false, suggestion: true } });
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();

    fixture.componentRef.setInput('focusReadiness', false);
    fixture.detectChanges();
    expect(component.todayDetailsExpanded()).toBe(false);

    if (showTodaySummary) expect(root.querySelector('#dashboard-today-details')?.hasAttribute('hidden')).toBe(true);
    expect(root.querySelector('[aria-label="Readiness"]')).toBeNull();
    expect(!!root.querySelector('app-daily-workout-suggestion')).toBe(showTodaySummary);
  });

  it.each([false, true])('offers the saved Today visibility action during a Readiness visit (%s)', async showTodaySummary => {
    const dashboardSettings = { tiles: [], showTodaySummary };
    const owner = { uid: 'owner-user', settings: { dashboardSettings } };
    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', owner);
    fixture.componentRef.setInput('focusReadiness', true);
    fixture.detectChanges();

    const root = requireTestElement(fixture.nativeElement, HTMLElement);
    root.querySelector<HTMLButtonElement>('[aria-label="Dashboard options"]')!.click();
    fixture.detectChanges();
    const menu = document.body.querySelector('[role="menu"]')!;
    const visibilityAction = showTodaySummary ? 'Hide Today summary by default' : 'Show Today summary by default';

    const item = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.querySelector('span')?.textContent?.trim() === visibilityAction);

    expect(item).toBeDefined();
    const bulk = vi.spyOn(component.library, 'bulk');
    item!.click();
    await bulk.mock.results[0].value;
    fixture.detectChanges();

    expectDashboardSettingsWrite(owner, { tiles: [], showTodaySummary: !showTodaySummary });
    expect(mockUserService.updateUserProperties).toHaveBeenCalledOnce();
    expect(root.querySelector('[aria-label="Readiness"]')).not.toBeNull();
    expect(root.querySelector('app-daily-workout-suggestion')).toBeNull();
  });

  it('does not reveal Readiness on another profile from a notification link', () => {
    const owner = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [], showTodaySummary: false } } };
    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', { uid: 'different-user' });
    fixture.componentRef.setInput('focusReadiness', true);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('app-dashboard-today')).toBeNull();
    expect(mockSleepService.watchForDashboard).not.toHaveBeenCalled();
  });

  it('reopens the selected Today-sheet day after returning from its full-day page', () => {
    const restoration = { sourceUrl: '/', dateKey: '2026-08-03', surface: 'today-sheet' as const,
      calendarReturn: { view: 'month' as const, anchor: '2026-08-01' } };

    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    const restorationFor = vi.spyOn(navigation, 'restorationFor').mockReturnValue(restoration);

    const consume = vi.spyOn(navigation, 'consumeRestoration').mockImplementation(() => {
      restorationFor.mockReturnValue(null);

      return true;
    });

    const owner = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [] } } };
    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', owner);
    fixture.detectChanges();

    expect(consume).toHaveBeenCalledWith(restoration);
    expect(mockBottomSheet.open).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({ initialDateKey: '2026-08-03', privateHealthEnabled: true,
        initialPeriodContext: restoration.calendarReturn }),
    }));
    expect(mockBottomSheet.open).toHaveBeenCalledOnce();
  });

  it('does not restore a private Today sheet on another profile', () => {
    const restoration = { sourceUrl: '/', dateKey: '2026-08-03', surface: 'today-sheet' as const };
    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    vi.spyOn(navigation, 'restorationFor').mockReturnValue(restoration);
    const consume = vi.spyOn(navigation, 'consumeRestoration');
    const owner = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [] } } };
    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', { uid: 'different-user' });
    fixture.detectChanges();

    expect(consume).not.toHaveBeenCalled();
    expect(mockBottomSheet.open).not.toHaveBeenCalled();
  });

  it('restores the Today sheet when browser navigation finishes after the dashboard is mounted', async () => {
    const router = TestBed.inject(Router);
    router.resetConfig([{ path: 'dashboard', children: [] }]);
    const restoration = { sourceUrl: '/dashboard', dateKey: '2026-08-03', surface: 'today-sheet' as const };
    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    vi.spyOn(navigation, 'restorationFor').mockImplementation(url => url === '/dashboard' ? restoration : null);
    vi.spyOn(navigation, 'consumeRestoration').mockReturnValue(true);
    const owner = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [] } } };
    fixture.componentRef.setInput('user', owner);
    fixture.componentRef.setInput('eventUser', owner);
    fixture.detectChanges();
    expect(mockBottomSheet.open).not.toHaveBeenCalled();

    await router.navigateByUrl('/dashboard');
    expect(mockBottomSheet.open).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({ initialDateKey: '2026-08-03' }),
    }));
  });

  it('keeps the dashboard layout stable during address-bar height changes but updates column breakpoints', () => {
    const columns = vi.spyOn(component, 'getNumberOfColumns' as never).mockReturnValue(1 as never);
    vi.spyOn(component, 'getRowHeight' as never).mockReturnValue('40vh' as never);
    const layout = vi.spyOn(component, 'refreshMainGridSectionLayout' as never);
    component.numberOfCols = 1; component.rowHeight = '40vh';
    component.resizeOROrientationChange(); component.resizeOROrientationChange();
    expect(layout).not.toHaveBeenCalled();
    columns.mockReturnValue(2 as never);
    component.resizeOROrientationChange();
    expect(layout).toHaveBeenCalledOnce();
    expect(component.numberOfCols).toBe(2);
  });

  it('uses the same Dashboard row height in both landscape directions', () => {
    const screen = vi.spyOn(window, 'screen', 'get');

    try {
      for (const [angle, rowHeight] of [[0, '40vh'], [90, '40vw'], [270, '40vw'], [180, '40vh'], [-90, '40vw']] as const) {
        screen.mockReturnValue({ orientation: { angle } } as Screen);
        component.resizeOROrientationChange();
        expect(component.rowHeight).toBe(rowHeight);
      }
    } finally {
      screen.mockRestore();
    }
  });

  it('retains the last complete HRV window through rapid paging and failed refreshes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 10, 12));
    const first$ = new Subject<DashboardHrvContext>();
    const second$ = new Subject<DashboardHrvContext>();
    const third$ = new Subject<DashboardHrvContext>();
    const service = TestBed.inject(DashboardHrvService);
    vi.mocked(service.watch).mockReturnValueOnce(first$).mockReturnValueOnce(second$).mockReturnValueOnce(third$);
    vi.spyOn(component, 'rebuildTilesFromCurrentState' as never).mockResolvedValue(undefined as never);
    const tile = getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-hrv')!.tile;
    const context = (buildDashboardExamplePreview(tile).tile as DashboardChartTileViewModel).hrvTrend!;
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_HRV_TREND_CHART_TYPE }] } } } as SummariesComponent['user'];
    component['syncHrvSubscription'](); first$.next(context);
    component.onHrvTrendNavigate('older');
    expect(first$.observed).toBe(false);
    expect(component['hrvTrend']).toMatchObject({ charts: context.charts, window: context.window, loading: true });
    expect(component['hrvTrend']?.requestedWindow).not.toEqual(context.window);
    const pendingWindow = component['hrvTrend']?.requestedWindow;
    component.onHrvTrendNavigate('older');
    expect(second$.observed).toBe(false);
    expect(component['hrvTrend']?.requestedWindow).not.toEqual(pendingWindow);
    third$.next({ ...context, window: component['hrvTrend']!.requestedWindow! });
    const latest = component['hrvTrend'];
    third$.error(new Error('refresh failed'));
    expect(component['hrvTrend']).toMatchObject({ charts: latest!.charts, window: latest!.window, loading: false, error: true });
    expect(component['hrvTrend']?.requestedWindow).toEqual(latest!.window);
  });

  it('keeps HRV range, navigation and persistence independent of Sleep in both directions', async () => {
    vi.useFakeTimers();
    const nowMs = new Date(2026, 8, 10, 12).getTime();
    vi.setSystemTime(nowMs);
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = { uid: 'user-1', settings: { dashboardSettings: {
      tiles: [{ type: TileTypes.Chart, chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE }, { type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_HRV_TREND_CHART_TYPE }], sleepTrend: { range: '14d' }, hrvTrend: { range: '30d' },
    } } } as any;
    component['syncSleepSubscription'](); component['syncHrvSubscription']();
    const hrv = TestBed.inject(DashboardHrvService);
    mockSleepService.watchForDashboard.mockClear(); vi.mocked(hrv.watch).mockClear();
    await component.onHrvTrendRangeChange('90d');
    expect(component.hrvTrendRange).toBe('90d');
    expect(component.sleepTrendRange).toBe('14d');
    expectDashboardSettingsWrite(component.user, { hrvTrend: { range: '90d' } });
    expect(hrv.watch).toHaveBeenLastCalledWith('user-1', '90d', nowMs, undefined);
    component.onHrvTrendNavigate('older');
    expect(component.hrvTrendCanNavigateNewer).toBe(true);
    expect(component.sleepTrendCanNavigateNewer).toBe(false);
    expect(mockSleepService.watchForDashboard).not.toHaveBeenCalled();
    const hrvWindow = component['hrvTrend']!.window;
    vi.mocked(hrv.watch).mockClear();
    await component.onSleepTrendRangeChange('1y'); component.onSleepTrendNavigate('older');
    expect(hrv.watch).not.toHaveBeenCalled();
    expect(component.hrvTrendRange).toBe('90d');
    expect(component['hrvTrend']!.window).toBe(hrvWindow);
    expect(component.user.settings.dashboardSettings.hrvTrend.range).toBe('90d');
    vi.setSystemTime(nowMs + 30_000);
    component.onHrvTrendNavigate('newer');
    expect(component.hrvTrendCanNavigateNewer).toBe(false);
    expect(component.sleepTrendCanNavigateNewer).toBe(true);
  });

  it('restores only HRV settings when saving its range fails', async () => {
    component.user = { uid: 'user-1', settings: { dashboardSettings: {
      tiles: [{ type: TileTypes.Chart, chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE }, { type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_HRV_TREND_CHART_TYPE }], sleepTrend: { range: '1y' }, hrvTrend: { range: '30d' },
    } } } as any;
    component['syncSleepSubscription'](); component['syncHrvSubscription']();
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockRejectedValueOnce(new Error('offline'));
    await component.onHrvTrendRangeChange('90d');
    expect(component.hrvTrendRange).toBe('30d');
    expect(component.user.settings.dashboardSettings.hrvTrend.range).toBe('30d');
    expect(component.sleepTrendRange).toBe('1y');
  });

  it('reveals a saved chart only after the picker closes and the dashboard refresh completes', async () => {
    let refresh!: () => void;
    vi.spyOn(component as any, 'unsubscribeAndCreateCharts').mockReturnValue(new Promise<void>(resolve => refresh = resolve));
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { callback(0);

      return 0; });
    const tile = document.createElement('button');
    tile.dataset.dashboardTileOrder = '4'; tile.scrollIntoView = vi.fn(); document.body.append(tile);

    try {
      component.ngOnInit(); component.library.changed$.next(4);
      expect(document.activeElement).not.toBe(tile);
      const closing = component.onChartPickerClosed();
      expect(tile.scrollIntoView).not.toHaveBeenCalled();
      refresh(); await closing;
      expect(document.activeElement).toBe(tile);
      expect(tile.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    } finally { tile.remove(); }
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('marks only the dedicated Calendar board for the mobile calendar row height', () => {
    const activityCalendarTile = {
      type: TileTypes.Chart,
      order: 0,
      chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      dataType: DataDuration.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    } as any;

    const mapTile = {
      type: TileTypes.Map,
      order: 1,
      events: [],
      mapStyle: 'default',
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    } as any;

    component.user = { uid: 'user-1', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = false;
    component.tiles = [activityCalendarTile, mapTile];
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const calendarSection = component.mainGridSections.find(section => section.id === 'calendar');
    const routesSection = component.mainGridSections.find(section => section.id === 'routesMaps');
    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);

    const calendarBoard = nativeElement.querySelector(
      '[aria-labelledby="dashboard-section-calendar"] app-dashboard-tile-board',
    );

    const routesBoard = nativeElement.querySelector(
      '[aria-labelledby="dashboard-section-routesMaps"] app-dashboard-tile-board',
    );

    expect(calendarSection?.hasActivityCalendar).toBe(true);
    expect(routesSection?.hasActivityCalendar).toBe(false);
    expect(calendarBoard?.classList.contains('dashboard-tile-board--activity-calendar')).toBe(true);
    expect(routesBoard?.classList.contains('dashboard-tile-board--activity-calendar')).toBe(false);
  });

  it('places Calendar after Today and before KPIs, with a route action instead of Add chart', () => {
    const calendar = {
      type: TileTypes.Chart, order: 2, chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      size: { columns: 4, rows: 1 }, data: [],
    } as any;

    const kpi = {
      type: TileTypes.Chart, order: 0, chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
      size: { columns: 1, rows: 1 }, data: [],
    } as any;

    const activity = {
      type: TileTypes.Chart, order: 1, chartType: ChartTypes.ColumnsVertical,
      dataType: DataDuration.type, size: { columns: 1, rows: 1 }, data: [],
    } as any;

    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [kpi, activity, calendar] } } } as any;
    component.showActions = true;
    component.tiles = [kpi, activity, calendar];
    (component as any).refreshTileLanes();
    fixture.detectChanges();

    const root = requireTestElement(fixture.nativeElement, HTMLElement);
    const children = Array.from(root.querySelector('.pie')!.children);
    const todayIndex = children.findIndex(child => child.classList.contains('dashboard-current-state-row'));
    const calendarIndex = children.findIndex(child => child.classList.contains('dashboard-calendar-section'));
    const kpiIndex = children.findIndex(child => child.classList.contains('dashboard-kpi-section'));
    expect(todayIndex).toBeLessThan(calendarIndex);
    expect(calendarIndex).toBeLessThan(kpiIndex);
    const calendarSection = root.querySelector('[aria-labelledby="dashboard-section-calendar"]');
    expect(calendarSection?.getAttribute('data-emphasis')).toBe('primary');
    expect(root.querySelectorAll('app-section[data-emphasis="primary"]')).toHaveLength(1);
    expect(root.querySelector('.dashboard-kpi-section')?.getAttribute('data-emphasis')).toBe('secondary');
    expect(calendarSection?.querySelector('.qs-section-body--flush app-dashboard-tile-board')).not.toBeNull();
    expect(calendarSection?.querySelector('h2')?.textContent?.trim()).toBe('Calendar');
    expect(calendarSection?.querySelector('a[routerLink="/calendar"] span')?.textContent).toBe('Open');
    expect(calendarSection?.querySelector('app-dashboard-chart-library')).toBeNull();

    fixture.debugElement.query(By.css('.dashboard-calendar-section app-tile-chart'))
      .triggerEventHandler('calendarDateChange', '2026-09-09');
    fixture.detectChanges();
    expect(calendarSection?.querySelector('a[routerLink="/calendar"]')?.getAttribute('href'))
      .toBe('/calendar?view=month&date=2026-09-09');

    fixture.debugElement.query(By.css('.dashboard-calendar-section app-tile-chart'))
      .triggerEventHandler('calendarStateChange', { view: '30d', date: '2026-09-09', anchor: '2026-10-01' });
    fixture.detectChanges();
    expect(calendarSection?.querySelector('a[routerLink="/calendar"]')?.getAttribute('href'))
      .toBe('/calendar?view=30d&date=2026-09-09&anchor=2026-10-01');

    component.user.settings.dashboardSettings.tiles = [kpi, activity];
    component.tiles = [kpi, activity];
    (component as any).refreshTileLanes();
    fixture.detectChanges();
    expect(root.querySelector('.dashboard-calendar-section [aria-label="Calendar options"]')).not.toBeNull();
    expect(root.querySelector('.dashboard-calendar-section app-dashboard-tile-board')).toBeNull();
  });

  it('migrates an owner calendar once and preserves a later manual resize', async () => {
    const calendar = { type: TileTypes.Chart, order: 1, chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      size: { columns: 1, rows: 1 } };

    const other = { type: TileTypes.Map, order: 0, size: { columns: 2, rows: 2 } };
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [other, calendar] } } } as any;
    component.eventUser = { uid: 'owner-user' } as any;
    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockResolvedValue(undefined);
    await component.ngOnChanges({ user: { currentValue: component.user, previousValue: null,
      firstChange: true, isFirstChange: () => true } });
    expect(component.user.settings.dashboardSettings.tiles).toEqual([other, { ...calendar, size: { columns: 4, rows: 1 } }]);
    expect(component.user.settings.dashboardSettings.calendarDayContextLayoutVersion).toBe(1);
    expect(save).toHaveBeenCalledWith('owner-user', expect.any(Object), {
      tiles: [other, { ...calendar, size: { columns: 4, rows: 1 } }], calendarDayContextLayoutVersion: 1,
    });
    component.user.settings.dashboardSettings.tiles[1].size = { columns: 2, rows: 1 };
    await component.ngOnChanges({ user: { currentValue: component.user, previousValue: component.user,
      firstChange: false, isFirstChange: () => false } });
    expect(component.user.settings.dashboardSettings.tiles[1].size).toEqual({ columns: 2, rows: 1 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('restores an unsaved calendar width without changing other settings', async () => {
    const calendar = { type: TileTypes.Chart, order: 0, chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
      size: { columns: 1, rows: 1 } };

    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [calendar], showTodaySummary: true } } } as any;
    component.eventUser = { uid: 'owner-user' } as any;
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockRejectedValueOnce(new Error('offline'));
    const notice = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    await component.ngOnChanges({ user: { currentValue: component.user, previousValue: null,
      firstChange: true, isFirstChange: () => true } });
    await Promise.resolve();
    expect(component.user.settings.dashboardSettings.tiles[0].size).toEqual({ columns: 1, rows: 1 });
    expect(component.user.settings.dashboardSettings.calendarDayContextLayoutVersion).toBeUndefined();
    expect(component.user.settings.dashboardSettings.showTodaySummary).toBe(true);
    expect(notice).toHaveBeenCalledWith('offline', 'Dismiss', { duration: 6000 });
  });

  it('renders the owner greeting from the first display-name part', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(9));
    component.user = {
      uid: 'owner-user',
      displayName: '  Dimitrios Kanellopoulos  ',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.eventUser = { uid: 'owner-user' } as any;
    component.showActions = false;

    mockUserService.user.set(component.user);
    fixture.detectChanges();

    expect(component.isOwnerDashboard).toBe(true);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.pie')?.getAttribute('data-chart-preload'))
      .toBe('background');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')?.textContent?.trim())
      .toBe('Good morning,\nDimitrios');
  });

  it('renders a generic owner greeting without deriving a name from email', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(13));
    component.user = {
      uid: 'owner-user',
      email: 'morgan@example.com',
      displayName: '   ',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;

    mockUserService.user.set(component.user);
    fixture.detectChanges();

    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')?.textContent?.trim())
      .toBe('Good afternoon');
  });

  it('hides the greeting for non-owners, disabled Today summaries, and derived-status headers', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(9));
    component.user = {
      uid: 'owner-user',
      displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [], showTodaySummary: true } },
    } as any;
    component.eventUser = { uid: 'owner-user' } as any;
    component.showActions = true;
    component.derivedMetricsBanner = {
      type: 'pending',
      title: 'Preparing your dashboard…',
      description: 'Some dashboard insights are still being prepared.',
      showRetry: false,
    };

    fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')).toBeNull();

    component.derivedMetricsBanner = null;
    component.user.settings.dashboardSettings.showTodaySummary = false;
    fixture.detectChanges();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')).toBeNull();

    component.user.settings.dashboardSettings.showTodaySummary = true;
    fixture.componentRef.setInput('eventUser', { uid: 'other-user' });
    fixture.componentRef.setInput('showActions', true);
    fixture.detectChanges();
    expect(component.isOwnerDashboard).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')).toBeNull();
  });

  it.each([true, false])('retains the header and status line through updates with Today enabled=%s', showToday => {
    const updates$ = new Subject<DashboardDerivedMetricsState>();
    mockDashboardDerivedMetricsService.watch.mockReturnValue(updates$);
    const formTile = getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-form')!.tile;
    component.user = {
      uid: 'owner-user', displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [formTile], showTodaySummary: showToday } },
    } as unknown as SummariesComponent['user'];
    component.eventUser = { uid: 'owner-user' } as SummariesComponent['eventUser'];
    mockUserService.user.set(component.user);
    fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const header = host.querySelector('.dashboard-summary-header');
    const status = host.querySelector('.dashboard-summary-status');
    const calendar = host.querySelector(`[aria-label="Today, open this month's activity calendar"]`);
    const date = host.querySelector('#dashboard-today-date')?.textContent;
    const calendarOpen = vi.spyOn(component, 'openDashboardCalendar').mockImplementation(() => undefined);
    const retry = vi.spyOn(component, 'retryDerivedMetricsRebuild').mockImplementation(() => undefined);

    for (const [formStatus, banner] of [
      ['missing', { type: 'pending', title: 'Preparing your dashboard…', showRetry: false }],
      ['stale', { type: 'pending', title: 'Updating your dashboard…', showRetry: false }],
      ['failed', { type: 'warning', title: 'Couldn’t update your dashboard', showRetry: true }],
      ['ready', null],
    ] as const) {
      updates$.next({ ...createDashboardDerivedMetricsMissingState(), formStatus, formNowStatus: 'ready', rampRateStatus: 'ready' });
      fixture.detectChanges();

      const effectiveBanner = banner?.type === 'pending' && showToday && !component.dashboardTodayReadiness.loading
        ? null
        : banner;

      expect(host.querySelector('.dashboard-summary-header')).toBe(header);
      expect(host.querySelector('.dashboard-summary-status')).toBe(status);
      expect(host.querySelector('#dashboard-today-date')?.textContent).toBe(date);
      expect(status?.getAttribute('role')).toBe(effectiveBanner ? (effectiveBanner.type === 'warning' ? 'alert' : 'status') : null);
      expect(!!status?.querySelector('mat-spinner')).toBe(effectiveBanner?.type === 'pending');

      if (showToday) {
        expect(host.querySelector('#dashboard-today-title')?.textContent).toBe('Today');
        expect(host.querySelector(`[aria-label="Today, open this month's activity calendar"]`)).toBe(calendar);
      }

      if (effectiveBanner) expect(status?.textContent).toContain(effectiveBanner.title);

      if (banner?.type === 'pending' && showToday) (calendar as HTMLButtonElement).click();

      if (banner?.showRetry) host.querySelector<HTMLButtonElement>('[aria-label="Retry dashboard update"]')!.click();
    }

    expect(calendarOpen).toHaveBeenCalledTimes(showToday ? 2 : 0);
    expect(retry).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledTimes(showToday ? 3 : 1);
    expect(!!host.querySelector('.dashboard-today-greeting')).toBe(showToday);
  });

  it('refreshes the greeting when the signed-in user input changes with the same uid', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(9));

    const previousUser = {
      uid: 'owner-user',
      displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [] } },
    };

    fixture.componentRef.setInput('user', previousUser);
    fixture.componentRef.setInput('eventUser', previousUser);
    fixture.componentRef.setInput('showActions', true);
    mockUserService.user.set(previousUser);
    fixture.detectChanges();

    const currentUser = {
      ...previousUser,
      displayName: 'Taylor Lee',
    } as any;

    fixture.componentRef.setInput('user', currentUser);
    fixture.componentRef.setInput('eventUser', currentUser);
    fixture.detectChanges();

    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-today-greeting')?.textContent?.trim())
      .toBe('Good morning,\nTaylor');
  });

  it('refreshes at the noon and evening local-time boundaries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(11, 59, 59));
    component.user = {
      uid: 'owner-user',
      displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;
    fixture.detectChanges();

    expect(component.todayGreeting).toBe('Good morning, Morgan');

    vi.advanceTimersByTime(1_000);
    fixture.detectChanges();
    expect(component.todayGreeting).toBe('Good afternoon, Morgan');

    vi.advanceTimersByTime(6 * 60 * 60 * 1_000);
    fixture.detectChanges();
    expect(component.todayGreeting).toBe('Good evening, Morgan');
  });

  it('refreshes the localized date and greeting after local midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(23, 59, 59));
    component.user = {
      uid: 'owner-user',
      displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;
    fixture.detectChanges();
    const previousDateSubtitle = component.todayDateSubtitle;
    const previousShortDate = component.todayShortDate;

    vi.advanceTimersByTime(1_000);
    fixture.detectChanges();

    expect(component.todayGreeting).toBe('Good morning, Morgan');
    expect(component.todayDateSubtitle).not.toBe(previousDateSubtitle);
    expect(component.todayShortDate).not.toBe(previousShortDate);
    expect(component.todayShortDate).toBe(new Intl.DateTimeFormat('en-US', {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
    }).format(new Date()));
    expect(component.todayDateSubtitle).toBe(new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date()));
  });

  it('pauses while hidden, then catches up and reschedules when visible again', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(8));
    component.user = {
      uid: 'owner-user',
      displayName: 'Morgan Lee',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;
    fixture.detectChanges();
    expect(component.todayGreeting).toBe('Good morning, Morgan');

    vi.setSystemTime(localDashboardDate(19));
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(vi.getTimerCount()).toBe(0);

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      fixture.detectChanges();

      expect(component.todayGreeting).toBe('Good evening, Morgan');
      expect(vi.getTimerCount()).toBe(2); // Greeting boundary and visible sickness-context clock.
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
      } else {
        delete (document as Document & { visibilityState?: DocumentVisibilityState }).visibilityState;
      }
    }
  });

  it('does not schedule a greeting boundary timer when initialized in a hidden document', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(8));
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      component.user = {
        uid: 'owner-user',
        settings: { dashboardSettings: { tiles: [] } },
      } as any;
      component.showActions = true;

      fixture.detectChanges();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
      } else {
        delete (document as Document & { visibilityState?: DocumentVisibilityState }).visibilityState;
      }
    }
  });

  it('clears the boundary timer and visibility listener when destroyed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDashboardDate(8));
    const removeEventListenerSpy = vi.spyOn(document, 'removeEventListener');
    component.user = {
      uid: 'owner-user',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(2); // Both Today clocks are disposed below.

    fixture.destroy();

    expect(removeEventListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    // Clearing the shared notes context notifies Angular's one-shot render scheduler. Let that
    // cleanup settle; a leaked greeting boundary would run and schedule another timer here.
    vi.runOnlyPendingTimers();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['free', 'basic', 'pro'])('keeps dashboard options but removes workspace shortcuts for a %s user', stripeRole => {
    component.user = {
      uid: 'user-1',
      stripeRole,
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.showActions = true;

    fixture.detectChanges();
    const header = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-summary-header')!;
    expect(header.querySelector('[routerLink="/training"]')).toBeNull();
    expect(header.querySelector('[routerLink="/health"]')).toBeNull();
    expect(header.querySelector('.dashboard-calendar-link')).toBeNull();
    expect(header.querySelector('[aria-label="Dashboard options"]')).not.toBeNull();
    expect(header.textContent).not.toContain('Dashboard manager');
  });

  it('keeps inline chart discovery and options hidden on a shared dashboard', () => {
    component.user = {
      uid: 'user-1',
      settings: { dashboardSettings: { tiles: [] } },
    } as any;
    component.eventUser = { uid: 'shared-user' } as any;
    component.showActions = false;
    fixture.detectChanges();

    expect(component.isOwnerDashboard).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.pie')?.hasAttribute('data-chart-preload')).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-dashboard-chart-library')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('[aria-label="Dashboard options"]')).toBeNull();
  });

  it('groups existing custom charts together on read-only shared dashboards', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = false;
    component.tiles = [DataDistance.type, 'Power', 'DeviceName'].map((dataType, order) => ({
      type: TileTypes.Chart, chartType: ChartTypes.ColumnsVertical, dataType, order,
      dataCategoryType: ChartDataCategoryTypes.DateType, dataValueType: ChartDataValueTypes.Total,
      data: [], timeInterval: TimeIntervals.Daily, size: { columns: 1, rows: 1 },
    } as any));
    (component as any).refreshTileLanes();
    fixture.detectChanges();
    expect(component.mainGridSections.map(section => section.id)).toEqual(['activityOverview']);
    expect(component.mainGridSections[0].tiles.map(tile => tile.order)).toEqual([0, 1, 2]);
    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile')).toHaveLength(3);
    expect(nativeElement.querySelector('app-dashboard-chart-library')).toBeNull();
  });

  it('renders the Today dashboard header separately from KPI and main-grid tiles', () => {
    const kpiTile = {
      type: TileTypes.Chart,
      order: 0,
      chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    } as any;

    const mainGridTile = {
      type: TileTypes.Chart,
      order: 1,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    } as any;

    const mainMapTile = {
      type: TileTypes.Map,
      order: 2,
      events: [],
      mapStyle: 'default',
      clusterMarkers: true,
      size: { columns: 1, rows: 1 },
    } as any;

    component.user = { uid: 'user-1', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = true;
    component.tiles = [kpiTile, mainGridTile, mainMapTile];
    component.kpiLaneTiles = [kpiTile];
    component.mainGridTiles = [mainGridTile, mainMapTile];
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const dashboardHeader = nativeElement.querySelector('.dashboard-summary-header');
    expect(dashboardHeader).not.toBeNull();
    const todayCalendarButton = optionalTestElement(dashboardHeader?.querySelector('.dashboard-today-calendar-button'), HTMLButtonElement);
    expect(todayCalendarButton?.getAttribute('aria-label')).toBe("Today, open this month's activity calendar");
    expect(todayCalendarButton?.querySelector('.dashboard-today-label mat-icon')?.getAttribute('aria-hidden')).toBe('true');
    todayCalendarButton?.click();
    expect(mockBottomSheet.open).toHaveBeenCalledWith(CalendarMonthPickerBottomSheetComponent, {
      data: { user: component.user, timelineNotes: component.timelineNotes, privateHealthEnabled: component.showActions && component.isOwnerDashboard },
      panelClass: ['qs-bottom-sheet-container', 'qs-calendar-month-picker-sheet'],
    });
    expect(dashboardHeader?.querySelector('#dashboard-today-title')?.textContent?.trim()).toBe('Today');
    expect(todayCalendarButton?.querySelector('time')?.getAttribute('datetime')).toBe(component.todayRestDate);
    expect(todayCalendarButton?.querySelector('.date-full')?.textContent?.trim()).toBe(component.todayDateSubtitle);
    expect(todayCalendarButton?.querySelector('.date-short')?.textContent?.trim()).toBe(component.todayShortDate);
    expect(dashboardHeader?.querySelector('.qs-page-header__actions .dashboard-section-actions')).not.toBeNull();
    expect(dashboardHeader?.querySelector('.dashboard-section-actions')).not.toBeNull();
    expect(dashboardHeader?.querySelector('[aria-label="Dashboard options"]')).not.toBeNull();
    const customize = vi.spyOn(component, 'customizeToday').mockResolvedValue();
    dashboardHeader?.querySelector<HTMLButtonElement>('.dashboard-today-customize')?.click();
    expect(customize).toHaveBeenCalledOnce();
    expect(dashboardHeader?.textContent).not.toContain('Dashboard manager');
    expect(dashboardHeader?.querySelector('.dashboard-kpi-lane')).toBeNull();
    const kpiSection = nativeElement.querySelector('.dashboard-kpi-section');
    expect(kpiSection).not.toBeNull();
    const kpiLane = optionalTestElement(kpiSection?.querySelector('.dashboard-kpi-lane'), HTMLElement);
    expect(kpiLane).not.toBeNull();
    expect(kpiLane?.classList.contains('qs-glass-card-panel')).toBe(true);
    expect(kpiSection?.querySelectorAll('.dashboard-kpi-tile')).toHaveLength(1);
    expect(kpiLane?.querySelector('app-tile-chart')?.classList.contains('qs-glass-card-panel')).toBe(false);
    expect(nativeElement.querySelectorAll('.dashboard-section-divider')).toHaveLength(0);
    expect(nativeElement.querySelector('.dashboard-main-sections')).not.toBeNull();
    expect(nativeElement.querySelector('.dashboard-empty-section-guidance')).toBeNull();

    const sectionHeadings = Array.from(nativeElement.querySelectorAll('.dashboard-main-section h2'))
      .map(heading => heading.textContent?.trim());

    expect(sectionHeadings).toEqual(['Calendar', 'Activity Overview', 'Routes & Maps']);
    const sectionTitleBlocks = nativeElement.querySelectorAll('.dashboard-main-section .qs-page-header__title-row');
    expect(sectionTitleBlocks).toHaveLength(3);
    expect(dashboardHeader?.querySelector('app-dashboard-chart-library')).not.toBeNull();
    expect(nativeElement.querySelectorAll('app-dashboard-chart-library')).toHaveLength(1);
    expect(nativeElement.querySelectorAll('.dashboard-main-section > app-dashboard-chart-library')).toHaveLength(0);
    sectionTitleBlocks.forEach(block => {
      expect(block.querySelector(':scope > mat-icon')?.getAttribute('aria-hidden')).toBe('true');
      expect(block.querySelector(':scope > h2')).not.toBeNull();
    });
    const boards = nativeElement.querySelectorAll('app-dashboard-tile-board');
    expect(boards).toHaveLength(2);
    const board = boards[0] as HTMLElement | null;
    expect(board?.classList.contains('qs-glass-card-panel')).toBe(true);
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('1');
    expect(nativeElement.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile:not(.dashboard-grid-placeholder)')).toHaveLength(2);
    expect(nativeElement.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-placeholder')).toHaveLength(0);
    expect(component.mainGridSections.every(section => section.trailingPlaceholders.length === 0)).toBe(true);
    expect(component.mainGridSections.every(section => section.columns === 1)).toBe(true);
    expect(component.mainGridSections.filter(section => section.tiles.length).every(section => section.cells[0]?.columns === 1)).toBe(true);
    const singletonCells = nativeElement.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile:not(.dashboard-grid-placeholder)');
    singletonCells.forEach((cell) => {
      expect((cell as HTMLElement).style.gridColumn).toBe('span 1');
    });
    expect(mainGridTile.size.columns).toBe(1);
    expect(mainMapTile.size.columns).toBe(1);
    const mainChart = optionalTestElement(board?.querySelector('app-tile-chart'), HTMLElement);
    expect(mainChart).not.toBeNull();
    expect(mainChart?.classList.contains('qs-glass-card-panel')).toBe(false);
    const mainMap = optionalTestElement(boards[1]?.querySelector('app-tile-map'), HTMLElement);
    expect(mainMap).not.toBeNull();
    expect(mainMap?.classList.contains('qs-glass-card-panel')).toBe(false);
  });

  it('squares loading shades inside the KPI lane surface', () => {
    const stylePath = resolve(process.cwd(), 'src/app/components/summaries/summaries.component.css');
    const styles = readFileSync(stylePath, 'utf8');

    expect(styles).toContain('.dashboard-kpi-lane {');
    expect(styles).toContain('--loading-shade-border-radius: 0;');
  });

  it('passes training insight contexts through the compact KPI lane', () => {
    const aerobicCapacity = {
      value: 55.9,
      discipline: 'cycling',
      sourceKey: 'garmin edge mtb',
      sourceLabel: 'Garmin Edge MTB',
      observationCount: 7,
      changePct: 1.2,
      lastSeenAtMs: Date.UTC(2026, 6, 11),
      trend: [],
    };

    const tiles = [
      {
        type: TileTypes.Chart,
        order: 0,
        chartType: DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
        aerobicCapacity,
        size: { columns: 1, rows: 1 },
      },
    ] as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.tiles = tiles;
    component.kpiLaneTiles = tiles;

    fixture.detectChanges();

    const charts = requireTestElement(fixture.nativeElement, HTMLElement).querySelectorAll('app-tile-chart');
    expect(charts).toHaveLength(1);
    expect((charts[0] as any).aerobicCapacity).toBe(aerobicCapacity);
  });

  it('keeps narrow derived-status actions compact and accessibly named', () => {
    const templatePath = resolve(process.cwd(), 'src/app/components/summaries/summaries.component.html');
    const stylePath = resolve(process.cwd(), 'src/app/components/summaries/summaries.component.css');
    const template = readFileSync(templatePath, 'utf8');
    const styles = readFileSync(stylePath, 'utf8');

    expect(template).toContain('aria-label="Retry dashboard update"');
    expect(template).toContain('class="dashboard-derived-metrics-retry-label"');
    expect(template).not.toContain('dashboard-training-link');
    expect(template).not.toContain('dashboard-health-link');
    expect(template).toContain('class="dashboard-today-calendar-button"');
    expect(template).toContain('class="dashboard-summary-heading"');
    expect(template).toContain('[greeting]="todayGreeting"');
    expect(template).not.toContain('class="dashboard-calendar-link"');
    expect(styles).toContain('@media (max-width: 600px)');
    expect(styles).toContain('.dashboard-derived-metrics-retry-label');
    expect(styles).not.toContain('.dashboard-training-link');
    expect(styles).not.toContain('.dashboard-health-link');
    expect(styles).toContain('.dashboard-today-calendar-button');
    expect(styles).toContain('font: var(--mat-sys-body-medium);');
    expect(styles).toContain('color: var(--mat-sys-on-surface-variant);');
    expect(styles).toContain('margin: var(--space-1) 0 0;');
    expect(styles).not.toContain('margin: -0.35rem 0 0.75rem;');
    expect(styles).not.toContain('.dashboard-calendar-link');
  });

  it('keeps the calendar cue visible without motion', () => {
    const styles = readFileSync(resolve(process.cwd(), 'src/app/components/summaries/summaries.component.css'), 'utf8');
    expect(styles).toContain('.dashboard-today-label mat-icon');
    expect(styles).not.toContain('dashboard-today-calendar-pulse');
    expect(styles).toMatch(/\.dashboard-today-calendar-button\s*\{[^}]*min-height: var\(--qs-tap-min\)/);
  });

  it('does not mutate dashboard tile arrays during live drag sorting', () => {
    const templatePath = resolve(process.cwd(), 'src/app/components/summaries/summaries.component.html');
    const template = readFileSync(templatePath, 'utf8');

    expect(template).not.toContain('cdkDropListSorted');
    expect(template).toContain('(cdkDropListDropped)="onKpiTilesDrop($event)"');
    expect(template).toContain('(cdkDropListDropped)="onTilesDrop($event, section.id)"');
  });

  it('uses compact section columns instead of placeholders for sparse single-row sections', () => {
    const mainGridTiles = [0, 1, 2].map(order => ({
      type: TileTypes.Chart,
      order,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    })) as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);
    expect(board).not.toBeNull();
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('3');
    expect(component.mainGridSections[0]?.columns).toBe(3);
    expect(component.mainGridSections[0]?.trailingPlaceholders).toEqual([]);
    expect(board?.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile')).toHaveLength(3);
    expect(board?.querySelector('app-dashboard-tile-cell.dashboard-grid-placeholder')).toBeNull();
  });

  it('packs mixed-width charts without leaving empty grid columns', () => {
    const mainGridTiles = [
      {
        type: TileTypes.Chart,
        order: 0,
        name: 'Efficiency Trend',
        chartType: DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
        data: [],
        size: { columns: 1, rows: 1 },
      },
      {
        type: TileTypes.Chart,
        order: 1,
        name: 'Cycling Power Curve',
        chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
        data: [],
        size: { columns: 2, rows: 1 },
      },
      {
        type: TileTypes.Chart,
        order: 2,
        name: 'Running Power Curve',
        chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
        data: [],
        size: { columns: 2, rows: 1 },
      },
    ] as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const performanceSection = component.mainGridSections.find(section => section.id === 'performancePower');
    expect(performanceSection?.columns).toBe(3);
    expect(performanceSection?.cells.map(cell => cell.columns)).toEqual([1, 2, 3]);
    expect(performanceSection?.trailingPlaceholders).toEqual([]);

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);

    const cells = Array.from(
      board?.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile:not(.dashboard-grid-placeholder)') || [],
    ) as HTMLElement[];

    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('3');
    expect(cells.map(cell => cell.style.gridColumn)).toEqual(['span 1', 'span 2', 'span 3']);
  });

  it('balances sparse map sections so one route map does not consume all leftover columns', () => {
    const mainGridTiles = [
      {
        type: TileTypes.Map,
        order: 0,
        name: 'Clustered HeatMap',
        mapSource: 'events',
        events: [],
        size: { columns: 1, rows: 1 },
      },
      {
        type: TileTypes.Map,
        order: 1,
        name: 'Routes',
        mapSource: 'routes',
        routePreviews: [],
        size: { columns: 3, rows: 1 },
      },
    ] as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const routesSection = component.mainGridSections.find(section => section.id === 'routesMaps');
    expect(routesSection?.columns).toBe(4);
    expect(routesSection?.cells.map(cell => cell.columns)).toEqual([2, 2]);
    expect(routesSection?.trailingPlaceholders).toEqual([]);

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);
    const cells = Array.from(board?.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile:not(.dashboard-grid-placeholder)') || []) as HTMLElement[];
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('4');
    expect(cells.map(cell => cell.style.gridColumn)).toEqual(['span 2', 'span 2']);
  });

  it('balances one-column section grids to avoid a lonely final row tile', () => {
    const mainGridTiles = [0, 1, 2, 3, 4].map(order => ({
      type: TileTypes.Chart,
      order,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    })) as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);
    expect(board).not.toBeNull();
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('3');
    expect(component.mainGridSections[0]?.columns).toBe(3);
    expect(component.mainGridSections[0]?.trailingPlaceholders).toEqual([0]);
    expect(board?.querySelectorAll('app-dashboard-tile-cell.dashboard-grid-tile')).toHaveLength(6);
  });

  it('balances six one-column section tiles as two full rows of three', () => {
    const mainGridTiles = [0, 1, 2, 3, 4, 5].map(order => ({
      type: TileTypes.Chart,
      order,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    })) as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);
    expect(board).not.toBeNull();
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('3');
    expect(component.mainGridSections[0]?.columns).toBe(3);
    expect(component.mainGridSections[0]?.trailingPlaceholders).toEqual([]);
  });

  it('keeps larger one-column sections at the normal grid width', () => {
    const mainGridTiles = [0, 1, 2, 3, 4, 5, 6, 7].map(order => ({
      type: TileTypes.Chart,
      order,
      chartType: ChartTypes.ColumnsVertical,
      dataType: DataDistance.type,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    })) as any[];

    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.numberOfCols = 4;
    component.tiles = mainGridTiles;
    component.kpiLaneTiles = [];
    component.mainGridTiles = mainGridTiles;
    (component as any).refreshTileLanes();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const board = optionalTestElement(nativeElement.querySelector('app-dashboard-tile-board'), HTMLElement);
    expect(board).not.toBeNull();
    expect(board?.style.getPropertyValue('--dashboard-tile-board-cols')).toBe('4');
    expect(component.mainGridSections[0]?.columns).toBe(4);
    expect(component.mainGridSections[0]?.trailingPlaceholders).toEqual([]);
  });

  it('renders the dashboard header and dashboard options when there are no KPI tiles', () => {
    const mainGridTile = {
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    } as any;

    component.user = {
      uid: 'test-owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = true;
    component.tiles = [mainGridTile];
    component.kpiLaneTiles = [];
    component.mainGridTiles = [mainGridTile];

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelector('.dashboard-kpi-section')).toBeNull();
    expect(nativeElement.querySelector('.dashboard-kpi-tile')).toBeNull();
    expect(nativeElement.querySelector('.dashboard-summary-header')).not.toBeNull();
    expect(nativeElement.querySelector('#dashboard-today-title')?.textContent?.trim()).toBe('Today');
    expect(nativeElement.querySelector('[aria-label="Dashboard options"]')).not.toBeNull();
  });

  it('keeps one global picker and only Calendar restoration controls when sections are empty', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = true;
    component.tiles = [];
    component.kpiLaneTiles = [];
    component.mainGridTiles = [];

    component.isOwnerDashboard = true;
    (component as any).refreshMainGridSections();
    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelector('.dashboard-kpi-section')).toBeNull();
    expect(nativeElement.querySelector('app-dashboard-tile-board')).toBeNull();
    expect(nativeElement.querySelector('.dashboard-summary-header')).not.toBeNull();
    expect(nativeElement.querySelector('#dashboard-today-title')?.textContent?.trim()).toBe('Today');
    expect(nativeElement.querySelector('[aria-label="Dashboard options"]')).not.toBeNull();
    expect(nativeElement.querySelectorAll('app-dashboard-chart-library')).toHaveLength(1);
    expect(component.mainGridSections).toEqual([]);
    expect(nativeElement.querySelectorAll('.dashboard-main-section')).toHaveLength(1);
    expect(nativeElement.querySelector('[aria-labelledby="dashboard-section-calendar"]')).not.toBeNull();
  });

  it('hides the Today summary while preserving dashboard options on an editable dashboard', () => {
    component.user = {
      uid: 'test-owner',
      settings: {
        dashboardSettings: {
          tiles: [],
          showTodaySummary: false,
        },
      },
    } as any;
    component.showActions = true;
    component.tiles = [];
    component.kpiLaneTiles = [];
    component.mainGridTiles = [];

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const dashboardHeader = nativeElement.querySelector('.dashboard-summary-header');
    expect(component.showTodaySummary).toBe(false);
    expect(dashboardHeader).not.toBeNull();
    const sharedHeader = dashboardHeader?.querySelector('.qs-page-header');
    expect(sharedHeader?.classList.contains('qs-page-header--actions-only')).toBe(false);
    expect(sharedHeader?.querySelector('h2')?.textContent).toContain('Dashboard');
    expect(nativeElement.querySelector('#dashboard-empty-title')?.textContent).toContain('Make this dashboard yours');
    expect(nativeElement.textContent).toContain('Use starter dashboard');
    const reset = vi.spyOn(component.library, 'bulk').mockResolvedValue(undefined);
    const starter = Array.from(nativeElement.querySelectorAll('button')).find(button => button.textContent?.includes('Use starter dashboard'))!;
    starter.click();
    expect(reset).toHaveBeenCalledWith(component.user, 'reset');
    component.library.busy.set(true); fixture.detectChanges();
    expect(starter.disabled).toBe(true);
    expect(nativeElement.querySelector('#dashboard-today-title')).toBeNull();
    expect(nativeElement.querySelector('.dashboard-current-state-row')).toBeNull();
    expect(nativeElement.querySelector('[aria-label="Dashboard options"]')).not.toBeNull();
  });

  it.each([true, false])('offers saved Calendar visibility beside Open before tile rendering (visible: %s)', visible => {
    const tile = getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-activity-calendar')!.tile;
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: visible ? [tile] : [], showTodaySummary: false } } } as any;
    component.showActions = true; component.isOwnerDashboard = true;
    component.tiles = []; component.mainGridTiles = []; component.calendarGridSection = null;
    fixture.detectChanges();
    component.tiles = []; component.mainGridTiles = []; component.calendarGridSection = null;
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    const visibility = vi.spyOn(component.library, 'setSectionVisibility').mockResolvedValue(undefined);
    const root = requireTestElement(fixture.nativeElement, HTMLElement);
    const options = root.querySelector<HTMLButtonElement>('[aria-label="Calendar options"]')!;
    const open = root.querySelector('.dashboard-calendar-section a')!;
    expect(options.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root.querySelector('.dashboard-calendar-section app-tile-chart')).toBeNull();
    const selection = TestBed.inject(AppHapticsService).selection;
    vi.mocked(selection).mockClear();
    options.click();
    fixture.detectChanges();
    expect(selection).toHaveBeenCalledOnce();
    const menu = document.body.querySelector('[role="menu"]')!;
    expect(menu.textContent).not.toContain('Today');

    const calendarAction = Array.from(menu.querySelectorAll<HTMLButtonElement>('button'))
      .find(button => button.textContent?.includes(visible ? 'Hide Calendar' : 'Show Calendar'))!;

    expect(calendarAction).toBeDefined();
    calendarAction.click(); fixture.detectChanges();
    expect(visibility).toHaveBeenCalledWith(component.user, 'section:calendar', !visible);
  });

  it.each([
    ['kpi', 'KPIs', 'kpi-acwr', '.dashboard-kpi-section', '.dashboard-kpi-lane'],
    ['section:health', 'Health', 'health:steps', '[aria-labelledby="dashboard-section-health"]', 'app-dashboard-tile-board'],
    ['section:trainingState', 'Training State', 'curated-form', '[aria-labelledby="dashboard-section-trainingState"]', 'app-dashboard-tile-board'],
    ['section:performancePower', 'Performance & Power', 'curated-power-curve', '[aria-labelledby="dashboard-section-performancePower"]', 'app-dashboard-tile-board'],
    ['section:activityOverview', 'Activity Overview', 'custom', '[aria-labelledby="dashboard-section-activityOverview"]', 'app-dashboard-tile-board'],
    ['section:routesMaps', 'Routes & Maps', 'map-routes-preview', '[aria-labelledby="dashboard-section-routesMaps"]', 'app-dashboard-tile-board'],
  ])('keeps a menu and saved tiles when %s is hidden', (lane, label, catalogId, sectionSelector, boardSelector) => {
    const catalog = getDashboardChartCatalog();

    const entry = catalog.find(item => item.definition.id === catalogId
      || (catalogId === 'custom' && item.definition.category === 'custom'))!;

    expect(entry, catalogId).toBeDefined();
    const tile = { ...structuredClone(entry.tile), order: 0, data: [] } as DashboardChartTileViewModel;
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [tile], showTodaySummary: false } } } as any;
    component.eventUser = component.user;
    component.showActions = true; component.isOwnerDashboard = true; component.tiles = [tile];
    component['refreshTileLanes'](); fixture.detectChanges();
    const root = requireTestElement(fixture.nativeElement, HTMLElement);
    const section = root.querySelector(sectionSelector)!;
    expect(section.querySelector(boardSelector)).not.toBeNull();
    const visibility = vi.spyOn(component.library, 'setSectionVisibility').mockResolvedValue(undefined);
    const options = section.querySelector<HTMLButtonElement>('.dashboard-section-actions > button')!;
    expect(options.getAttribute('aria-label')).toBe(`${label} options`);
    options.click(); fixture.detectChanges();

    const hide = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find(button => button.textContent?.includes(`Hide ${label}`))!;

    hide.click(); fixture.detectChanges();
    expect(visibility).toHaveBeenLastCalledWith(component.user, lane, false);
    component.user.settings.dashboardSettings.hiddenSections = [lane as never];
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(section.querySelector(boardSelector)).toBeNull();
    expect(section.querySelector('h2')?.textContent).toContain(label);
    expect(component.user.settings.dashboardSettings.tiles).toEqual([tile]);
    options.click(); fixture.detectChanges();

    const show = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] button'))
      .find(button => button.textContent?.includes(`Show ${label}`))!;

    show.click(); fixture.detectChanges();
    expect(visibility).toHaveBeenLastCalledWith(component.user, lane, true);
  });

  it('keeps shared sections visible without exposing their owner visibility controls', () => {
    const entry = getDashboardChartCatalog().find(item => item.definition.id === 'curated-power-curve')!;
    const tile = { ...structuredClone(entry.tile), order: 0, data: [] } as DashboardChartTileViewModel;
    component.user = { uid: 'viewer', settings: { dashboardSettings: { tiles: [tile], hiddenSections: ['section:performancePower'], showTodaySummary: false } } } as any;
    component.eventUser = { uid: 'shared-owner' } as any; component.showActions = false;
    component.tiles = [tile]; component['refreshTileLanes'](); fixture.detectChanges();
    const section = fixture.nativeElement.querySelector('[aria-labelledby="dashboard-section-performancePower"]');
    expect(section.querySelector('app-dashboard-tile-board')).not.toBeNull();
    expect(section.querySelector('.dashboard-section-actions')).toBeNull();
  });

  it('re-reads Today sleep and derived evidence without requesting a derived rebuild', async () => {
    const user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } };
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('eventUser', user);
    const refresh = new DashboardRefresh();
    refresh.setOwner('owner');
    Object.assign(component, { dashboardRefresh: refresh });
    fixture.detectChanges();
    const sleep = mockSleepService.watchForDashboard.mock.calls[0];
    const metricKinds = mockDashboardDerivedMetricsService.watch.mock.calls[0][1].metricKinds;
    expect(sleep).toBeDefined();
    expect(metricKinds.length).toBeGreaterThan(0);
    mockDashboardDerivedMetricsService.ensureForDashboard.mockClear();
    await refresh.start();
    expect(mockSleepService.watchForDashboard).toHaveBeenLastCalledWith(...sleep.slice(0, 3), { heartRateScope: 'readiness', confirmFreshness: true, serverRead: true });
    expect(mockDashboardDerivedMetricsService.watch).toHaveBeenLastCalledWith(component.user, { metricKinds, waitForServer: true });
    expect(mockDashboardDerivedMetricsService.ensureForDashboard).not.toHaveBeenCalled();
    expect(refresh.state().status).toBe('fresh');
  });

  it('offers the same Dashboard refresh from a focusable Material menu item', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: false } } } as any;
    fixture.componentRef.setInput('dashboardRefreshAvailable', true);
    const request = vi.fn();
    component.refreshDashboard.subscribe(request);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Dashboard options"]').click();
    fixture.detectChanges();

    const item = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(button => button.textContent?.includes('Refresh Dashboard'));

    expect(item).toBeDefined();
    expect(item!.disabled).toBe(false);
    item!.focus();
    expect(document.activeElement).toBe(item);
    item!.click();
    expect(request).toHaveBeenCalledOnce();
  });

  it('keeps Calendar visibility out of Dashboard options', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: false } } } as any;
    component.showActions = true; component.isOwnerDashboard = true;
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Dashboard options"]').click();
    fixture.detectChanges();
    const menu = document.body.querySelector('[role="menu"]')!;
    expect(menu.textContent).toContain('Show Today summary');
    expect(menu.textContent).not.toContain('Calendar');
  });

  it('disables Calendar options while dashboard settings are saving', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = true; component.isOwnerDashboard = true;
    component.library.busy.set(true);
    fixture.detectChanges();
    const options = fixture.nativeElement.querySelector('[aria-label="Calendar options"]');
    expect(options.disabled).toBe(true);
    options.click(); fixture.detectChanges();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
  });

  it.each([[false, true], [true, false]])('does not offer hidden Calendar controls with showActions=%s and owner=%s', (showActions, owner) => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.eventUser = { uid: owner ? 'owner' : 'shared-owner' } as any;
    component.showActions = showActions; component.isOwnerDashboard = owner;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.dashboard-calendar-section')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Calendar options"]')).toBeNull();
  });

  it('does not call a saved dashboard empty while its tiles are still being prepared', () => {
    const tile = getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile;
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [tile], showTodaySummary: false } } } as any;
    component.showActions = true; component.isOwnerDashboard = true; component.tiles = [];
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.dashboard-empty')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-dashboard-chart-library')).not.toBeNull();
  });

  it('reveals a section for its first tile, hides it after removal, and restores it with the tile', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = true; component.isOwnerDashboard = true;
    const tile = getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile as DashboardChartTileViewModel;
    component.tiles = [tile]; component.mainGridTiles = [tile]; component.kpiLaneTiles = [];
    component['refreshMainGridSections'](); component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(component.mainGridSections.map(section => section.id)).toEqual(['health']);
    expect(component.mainGridSections[0].hasHealthCharts).toBe(true);
    expect(fixture.nativeElement.querySelector('app-dashboard-tile-board.dashboard-tile-board--health')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-dashboard-tile-cell.dashboard-health-cell app-tile-chart.dashboard-health-chart')).not.toBeNull();
    const picker = fixture.nativeElement.querySelector('app-dashboard-chart-library');
    component.tiles = []; component.mainGridTiles = [];
    component['refreshMainGridSections'](); component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(component.mainGridSections).toEqual([]);
    expect(fixture.nativeElement.querySelector('[aria-labelledby="dashboard-section-health"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-dashboard-chart-library')).toBe(picker);
    component.tiles = [tile]; component.mainGridTiles = [tile];
    component['refreshMainGridSections'](); component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(component.mainGridSections.map(section => section.id)).toEqual(['health']);
    expect(fixture.nativeElement.querySelector('app-dashboard-chart-library')).toBe(picker);
  });

  it('keeps public boards on their existing sizing when Health charts are absent', () => {
    const tile = getDashboardChartCatalog().find(entry => entry.definition.id === 'curated-hrv')!.tile as DashboardChartTileViewModel;
    component.user = { uid: 'public-owner', settings: { dashboardSettings: { tiles: [tile] } } } as any;
    component.eventUser = { uid: 'shared-owner' } as any;
    component.showActions = false;
    component.tiles = [tile]; component.mainGridTiles = [tile];
    component['refreshMainGridSections'](); component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(component.isOwnerDashboard).toBe(false);
    expect(component.mainGridSections.some(section => section.hasHealthCharts)).toBe(true);
    expect(fixture.nativeElement.querySelector('app-dashboard-tile-board.dashboard-tile-board--health')).toBeNull();
    expect(fixture.nativeElement.querySelector('.dashboard-health-chart')).toBeNull();
  });

  it('renders the fixed Today summary on an otherwise empty read-only dashboard', () => {
    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    component.showActions = false;
    component.tiles = [];
    component.kpiLaneTiles = [];
    component.mainGridTiles = [];

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelector('.pie')).not.toBeNull();
    expect(nativeElement.querySelector('.dashboard-summary-header')).not.toBeNull();
    expect(nativeElement.querySelector('.dashboard-current-state-row')).not.toBeNull();
    expect(nativeElement.querySelector('.dashboard-empty-section-guidance')).toBeNull();
    expect(nativeElement.querySelector('.dashboard-empty')).toBeNull();
    expect(nativeElement.querySelector('app-dashboard-chart-library')).toBeNull();
    expect(nativeElement.querySelector('app-dashboard-daily-briefing')).toBeNull();
  });

  it('shows the greeting sentence and Today details together by default and lets the owner collapse and reopen them', () => {
    const savedTiles = [getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile];
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: savedTiles } } } as SummariesComponent['user'];
    mockUserService.user.set(component.user);
    component.isOwnerDashboard = true;
    fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const panel = host.querySelector('.dashboard-current-state-row')!;
    const welcome = host.querySelector('.dashboard-today-welcome')!;
    const summary = welcome.querySelector('app-dashboard-daily-briefing')!;
    expect(welcome.querySelector('.dashboard-today-greeting')).not.toBeNull();
    expect(welcome.classList.contains('dashboard-today-surface')).toBe(true);
    expect(welcome.querySelector('.dashboard-summary-header')).toBe(host.querySelector('.dashboard-summary-header'));
    expect(welcome.querySelectorAll('.dashboard-today-calendar-button')).toHaveLength(1);
    expect(welcome.contains(panel)).toBe(true);
    expect(panel.querySelector('app-dashboard-daily-briefing')).toBeNull();
    expect(panel.hasAttribute('hidden')).toBe(false);
    const button = summary.querySelector<HTMLButtonElement>('button')!;
    expect(button.getAttribute('aria-controls')).toBe(panel.id);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.textContent).toContain('Training state');
    expect(panel.textContent).toContain('Readiness');
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    button.click(); fixture.detectChanges();
    expect(panel.hasAttribute('hidden')).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(summary.hidden).toBe(false);
    expect(summary.querySelector('[role="status"]')).not.toBeNull();
    button.click(); fixture.detectChanges();
    expect(panel.hasAttribute('hidden')).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.dashboard-current-state-row')).not.toBeNull();
    expect(TestBed.inject(ActivityCalendarService).watchSummaryEvents).not.toHaveBeenCalled();
    expect(TestBed.inject(TrainingPlansService).watchCalendarSchedule).not.toHaveBeenCalled();
    expect(component.user.settings.dashboardSettings.tiles).toBe(savedTiles);
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
  });

  it('previews the draft on the existing greeting and restores the saved scene on dismissal', async () => {
    const today = { ...defaultDashboardTodaySettings(), greetingBackground: 'contours' as const };
    const user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [], showTodaySummary: true, today } } };
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('eventUser', user);
    mockUserService.user.set(user);
    fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const horizon = host.querySelector('app-dashboard-daily-briefing app-today-horizon')!;
    expect(horizon.classList.contains('contours')).toBe(true);

    const closed = new Subject<boolean | undefined>();
    const selectedBackground = signal('contours');
    mockDialog.open.mockReturnValueOnce({ componentInstance: { user, selectedBackground }, afterClosed: () => closed });
    const editing = component.customizeToday();
    await vi.waitFor(() => expect(mockDialog.open).toHaveBeenCalledOnce());
    selectedBackground.set('ridgeline');
    fixture.detectChanges();
    expect(horizon.querySelector('.ridgeline-mesh')).not.toBeNull();
    expect(component.todaySettings.greetingBackground).toBe('contours');
    closed.next(undefined);
    await editing;
    fixture.detectChanges();
    expect(horizon.classList.contains('contours')).toBe(true);
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
  });

  it('restores visible Today details when the dashboard owner changes without feedback or persistence', async () => {
    const today = { ...defaultDashboardTodaySettings(), greetingBackground: 'contours' as const };
    const user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [], showTodaySummary: true, today } } };
    fixture.componentRef.setInput('user', user); fixture.componentRef.setInput('eventUser', user);
    mockUserService.user.set(user); fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(host.querySelector('.topography')).not.toBeNull();
    component.todayDetailsExpanded.set(false); fixture.detectChanges();
    const next = { uid: 'next-owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } };
    mockUserService.user.set(next);
    fixture.componentRef.setInput('user', next); fixture.componentRef.setInput('eventUser', next); fixture.detectChanges();
    expect(component.todayDetailsExpanded()).toBe(true);
    expect(host.querySelector('.topography')).toBeNull();
    expect(host.querySelector('.ridgeline-mesh')).not.toBeNull();
    expect(host.querySelector<HTMLElement>('.dashboard-current-state-row')?.hidden).toBe(false);
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
  });

  it('puts the assistant suggestion inside the Today card and keeps it visible when metric details are collapsed', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } } as SummariesComponent['user'];
    mockUserService.user.set(component.user);
    component.isOwnerDashboard = true;
    fixture.detectChanges();
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    const details = host.querySelector<HTMLElement>('#dashboard-today-details')!;
    const suggestion = host.querySelector<HTMLElement>('app-daily-workout-suggestion')!;
    expect(suggestion).not.toBeNull();
    expect(suggestion.parentElement).toBe(details.parentElement);
    expect(suggestion.parentElement?.classList.contains('dashboard-today-card')).toBe(true);
    expect(details.contains(suggestion)).toBe(false);
    component.todayDetailsExpanded.set(false); fixture.detectChanges();
    expect(details.hidden).toBe(true);
    expect(suggestion.closest('[hidden]')).toBeNull();
    expect(TestBed.inject(ActivityCalendarService).watchSummaryEvents).not.toHaveBeenCalled();
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
  });

  it('adds owner-only change evidence without rewriting or hiding saved Dashboard charts', () => {
    const savedTiles = [getDashboardChartCatalog().find(entry => entry.definition.id === 'health:steps')!.tile];
    const dashboardSettings = { tiles: savedTiles, showTodaySummary: true };
    component.user = { uid: 'owner', settings: { dashboardSettings } } as any;
    mockUserService.user.set(component.user);
    component.showActions = true; component.isOwnerDashboard = true;
    component.dashboardGlanceSignals = [{ id: 'hrv', label: 'HRV',
      sourceLabel: 'Suunto · Overnight average', state: 'outside-range',
      statusText: 'Below your usual range', detailText: '7-day average compared with 60 days' }];
    const host = requireTestElement(fixture.nativeElement, HTMLElement);
    fixture.detectChanges();
    const summary = host.querySelector('app-dashboard-daily-briefing')!;
    expect(summary.querySelector('[aria-label="At a glance"]')?.getAttribute('aria-label')).toBe('At a glance');
    expect(summary.querySelector('.health-change-coverage')).toBeNull();
    expect(host.querySelector('.dashboard-summary-heading')?.classList.contains('dashboard-summary-heading--with-recovery')).toBe(true);
    expect(summary.querySelectorAll('button')).toHaveLength(1);
    expect(summary.querySelector('dl')).toBeNull();
    expect(component.user.settings.dashboardSettings.tiles).toBe(savedTiles);
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    dashboardSettings.showTodaySummary = false;
    component.showTodaySummary = false;
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(host.querySelector('app-dashboard-daily-briefing')).toBeNull();
    expect(component.user.settings.dashboardSettings.tiles).toBe(savedTiles);
  });

  it('keeps all five ordinary Today assessments to one sentence without extra rows or a new score', () => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } } as any;
    mockUserService.user.set(component.user);
    component.showActions = true; component.isOwnerDashboard = true;

    const healthSignals: typeof component.dashboardGlanceSignals = [
      { id: 'hrv', label: 'HRV', sourceLabel: 'Suunto · Overnight average', state: 'within-range',
        statusText: 'Within your usual range', detailText: '7-day average compared with 60 days' },
      { id: 'sleep', label: 'Sleep', sourceLabel: 'Suunto', state: 'recorded',
        statusText: 'Latest night', detailText: 'Recorded sleep' },
    ];

    component.dashboardGlanceSignals = buildDashboardGlanceSignals({ ...component.dashboardTodayReadiness,
      loading: false, awaitingSleep: false, warningText: '', label: 'Ready', scoreText: '82/100', sleepText: '87/100',
      sleepContextText: 'Today', overnightHeartRateText: '-4%', overnightHeartRateTone: 'positive', changeSignals: healthSignals,
    }, { label: 'Balanced', caption: 'Stable load', scalePosition: 2, scaleTone: 'positive' }, 'available');
    fixture.detectChanges();
    const summary = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-dashboard-daily-briefing')!;
    expect(summary.querySelector('h2')).toBeNull();
    expect(summary.querySelector('[role="status"]')?.textContent).toBe('Training state is Balanced, readiness is Ready, and 7-day HRV is within your usual range.');
    expect(summary.querySelector('[role="status"]')?.textContent).not.toContain('/100');
    expect(summary.querySelectorAll('button')).toHaveLength(1);
    expect(summary.querySelector('.health-change-scope')).toBeNull();
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
  });

  it.each(['Mixed', 'Recover'])('keeps %s readiness to a sentence without duplicating Today’s metric evidence', label => {
    component.user = { uid: 'owner', settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } } as SummariesComponent['user'];
    mockUserService.user.set(component.user);
    component.isOwnerDashboard = true;

    const healthSignals: typeof component.dashboardGlanceSignals = [
      { id: 'hrv', label: 'HRV', sourceLabel: 'Garmin · Overnight HRV', state: 'within-range', statusText: 'Within range', detailText: '7-day average · 60-day range' },
      { id: 'sleep', label: 'Sleep', sourceLabel: 'Suunto', state: 'recorded', statusText: 'Recorded', detailText: 'Night ended 15 Oct, 08:00' },
    ];

    component.dashboardGlanceSignals = buildDashboardGlanceSignals({ ...component.dashboardTodayReadiness,
      loading: false, awaitingSleep: false, warningText: '', label, scoreText: '64/100', sleepText: '62/100',
      confidenceText: 'High confidence', evidenceText: '4/4 signals', sleepContextText: 'Today', overnightHeartRateText: '-4%',
      overnightHeartRateTone: 'positive', changeSignals: healthSignals,
    }, { label: 'Balanced', caption: 'Stable load', scalePosition: 2, scaleTone: 'positive' }, 'available');
    fixture.detectChanges();
    const summary = requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-dashboard-daily-briefing')!;
    expect(summary.querySelector('[role="status"]')?.textContent).toBe(`Training state is Balanced, readiness is ${label}, and 7-day HRV is within your usual range.`);
    expect(summary.querySelectorAll('button')).toHaveLength(1);
    expect(summary.querySelector('#dashboard-today-changes-details')).toBeNull();
    expect(summary.querySelector('dl')).toBeNull();
    expect(summary.querySelectorAll('[role=status]')).toHaveLength(1);
    expect(summary.textContent).not.toMatch(/64\/100|62\/100|Garmin|Suunto/);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.dashboard-current-state-row')).not.toBeNull();
    expect(summary.querySelector('.health-change-glance-icon')).toBeNull();
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    component['resetDerivedMetricsState'](); component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(summary.isConnected).toBe(false);
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('app-dashboard-daily-briefing')).toBeNull();
    expect(requireTestElement(fixture.nativeElement, HTMLElement).textContent).not.toContain('Training state is Balanced, readiness is');
    expect(component.dashboardGlanceSignals.every(signal => signal.state === 'loading')).toBe(true);
  });

  it('shows shared readiness drivers in Today and treats lower overnight heart rate as supportive', () => {
    component.todaySettings = { ...component.todaySettings, recovery: true };
    component.user = { settings: { dashboardSettings: { today: component.todaySettings } } } as SummariesComponent['user'];
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    (component as any).derivedFormNowContext = { value: 12, latestDayMs: nowMs };
    (component as any).derivedRampRateContext = { rampRate: 1, latestDayMs: nowMs };
    (component as any).derivedRecoveryNowContext = { totalSeconds: 7_200, endTimeMs: nowMs };
    (component as any).derivedFormNowStatus = 'ready';
    (component as any).derivedRampRateStatus = 'ready';
    (component as any).derivedRecoveryNowStatus = 'ready';
    (component as any).readinessSleepSessions = [
      ...Array.from({ length: 15 }, (_, index) => ({
        id: `baseline-${index}`,
        sleepDate: new Date(nowMs - ((index + 2) * 86_400_000)).toISOString().slice(0, 10),
        startTimeMs: nowMs - ((index + 2) * 86_400_000) - (9 * 3_600_000),
        endTimeMs: nowMs - ((index + 2) * 86_400_000) - 3_600_000,
        durationSeconds: 8 * 3_600,
        score: { value: 80 },
        vitals: { averageHrvMs: 50, averageHeartRateBpm: 52, minimumHeartRateBpm: 44 },
        source: { provider: 'GarminAPI', sourceSessionKey: `baseline-${index}` },
      })),
      {
        id: 'latest',
        sleepDate: new Date(nowMs).toISOString().slice(0, 10),
        startTimeMs: nowMs - (9 * 3_600_000),
        endTimeMs: nowMs - 3_600_000,
        durationSeconds: 8 * 3_600,
        score: { value: 90 },
        vitals: { averageHrvMs: 55, averageHeartRateBpm: 48, minimumHeartRateBpm: 40 },
        source: { provider: 'GarminAPI', sourceSessionKey: 'latest' },
      },
    ].map(session => ({
      ...session, qsCalculatedHeartRate: { average: true, minimum: true },
    }));
    component.dashboardTodayReadiness = (component as any).buildDashboardTodayReadiness();

    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(nativeElement.querySelector('.dashboard-readiness-primary-value')?.textContent).toContain('/100');
    expect(nativeElement.querySelector('.dashboard-readiness-method')?.textContent).toContain('Freshness stays TSS-only');
    expect(nativeElement.querySelector('.dashboard-readiness-imported-recovery')?.textContent)
      .toContain(`Recovery left · 02h 00m · expected by ${component.dashboardTodayReadiness.recoveryFinishText}`);
    expect(component.dashboardTodayReadiness.recoveryFinishText).toMatch(/.+ at .+/);
    expect(nativeElement.querySelector('.dashboard-readiness-recovery-indicator .metric-indicator-track')
      ?.getAttribute('aria-label')).toBe('Recovery remaining: 100 of 100');
    expect(component.dashboardTodayReadiness.recoveryFinishTimeMs).toBe(nowMs + (2 * 3_600_000));
    expect(nativeElement.querySelector('.dashboard-readiness-imported-recovery')?.textContent)
      .not.toContain('Imported recovery estimate');
    expect([...nativeElement.querySelectorAll('.dashboard-current-state-primary small')]
      .some(element => element.textContent?.includes('High confidence · 4/4 signals'))).toBe(true);
    expect(nativeElement.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('7-day average');
    expect(nativeElement.querySelector('.dashboard-hrv-status small')?.textContent).toBe('Within range');
    expect(nativeElement.querySelector('.dashboard-hrv-status .dashboard-direction-cue')?.textContent).toContain('rising');
    expect(nativeElement.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('60-day range');
    expect(nativeElement.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('Latest HRV 55 ms · Today');
    const hrvRange = nativeElement.querySelector('.dashboard-readiness-hrv .metric-indicator-range');
    expect(hrvRange?.getAttribute('aria-label')).toBe('HRV: 50.8 ms; 60-day range 49.1–51.5 ms');
    const hrvChange = component.dashboardTodayReadiness.changeSignals.find(signal => signal.id === 'hrv')!;
    expect(hrvChange.state).toBe('within-range');
    expect(hrvChange.detailText).toContain('7-day average 50.8 ms');
    expect(hrvChange.detailText).toContain('Latest HRV 55 ms');
    expect(hrvRange?.querySelector('.metric-indicator-range-band')).not.toBeNull();
    expect(hrvRange?.querySelector('.metric-indicator-range-marker')?.getAttribute('data-tone')).toBe('positive');

    const overnightHeartRate = [...nativeElement.querySelectorAll('.dashboard-current-state-row dl > div')]
      .find(element => element.querySelector('.reading-label')?.textContent === 'Overnight HR');

    expect(overnightHeartRate?.getAttribute('data-cue-tone')).toBe('positive');
    expect(overnightHeartRate?.querySelector('.dashboard-direction-cue')?.getAttribute('aria-label')).toContain('Below your usual level');
    expect(overnightHeartRate?.querySelector('dd')?.textContent).toContain('-8');
    expect(overnightHeartRate?.querySelector('.dashboard-overnight-hr-reading')?.getAttribute('aria-label'))
      .toBe('Average sleep heart rate: 48 bpm');
    expect(overnightHeartRate?.querySelector('.dashboard-overnight-hr-kind')?.textContent).toBe('avg');
    expect(overnightHeartRate?.textContent).toContain('Calculated by QS from Garmin samples');
    expect(overnightHeartRate?.querySelector('app-today-history-line')?.getAttribute('aria-label'))
      .toBe('Overnight heart rate for the latest 7 eligible nights');
    const history = component.dashboardTodayReadiness.overnightHeartRateBars;
    expect(history).toHaveLength(7);
    expect(history.at(-1)).toMatchObject({ current: true, tone: 'positive' });

    const sleep = [...nativeElement.querySelectorAll('.dashboard-current-state-row dl > div')]
      .find(element => element.querySelector('.reading-label')?.textContent === 'Sleep');

    expect(sleep?.querySelector('small')?.textContent?.trim()).toBe('Today');

    (component as any).derivedRecoveryNowContext = {
      totalSeconds: 7_200,
      endTimeMs: nowMs - 3_600_000,
    };
    component.dashboardTodayReadiness = (component as any).buildDashboardTodayReadiness();

    (component as any).changeDetector.markForCheck();
    fixture.detectChanges();

    expect(component.dashboardTodayReadiness.recoveryText).toBe('01h 00m');
    expect(nativeElement.querySelector('.dashboard-readiness-recovery-indicator .metric-indicator-track')
      ?.getAttribute('aria-label')).toBe('Recovery remaining: 50 of 100');

    (component as any).derivedRecoveryNowContext = {
      totalSeconds: 3_600,
      endTimeMs: nowMs - (2 * 3_600_000),
    };
    component.dashboardTodayReadiness = (component as any).buildDashboardTodayReadiness();

    (component as any).changeDetector.markForCheck();
    fixture.detectChanges();

    expect(component.dashboardTodayReadiness.recoveryFinishTimeMs).toBeNull();
    expect(component.dashboardTodayReadiness.recoveryText).toBe('--');
    expect(nativeElement.querySelector('.dashboard-readiness-recovery-indicator')).toBeNull();
  });

  it('shows HRV stability before today’s sleep sync and hides it when too few nights are recorded', () => {
    const nowMs = Date.UTC(2026, 10, 9, 12);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    component.user = { settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } } as SummariesComponent['user'];
    component.showTodaySummary = true;
    component['readinessSleepSessions'] = [36, 44, 36, 44].map((overnightHrvMs, index) => {
      const endTimeMs = nowMs - (index + 1) * 86_400_000;
      return {
        id: `hrv-${index}`, sleepDate: new Date(endTimeMs).toISOString().slice(0, 10),
        startTimeMs: endTimeMs - 28_800_000, endTimeMs, durationSeconds: 28_800, vitals: { overnightHrvMs },
        source: { provider: 'SuuntoApp', sourceSessionKey: `hrv-${index}`, providerUserId: 'stability-test-source' },
      };
    }) as SleepSession[];
    const host = requireTestElement(fixture.nativeElement, HTMLElement);

    const renderHrv = () => {
      component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
      component['changeDetector'].markForCheck();
      fixture.detectChanges();

      return host.querySelector('.dashboard-readiness-hrv')?.textContent;
    };

    expect(renderHrv()).toContain('7-day stability 10.0% · 4 of 7 nights');
    expect(component.dashboardTodayReadiness.awaitingSleep).toBe(true);
    expect(component.dashboardTodayReadiness.score).toBeNull();
    component['readinessSleepSessions'] = component['readinessSleepSessions'].slice(0, 2);
    expect(renderHrv()).not.toContain('stability');
    expect(component.dashboardTodayReadiness.hrvStabilityText).toBeNull();
  });

  it.each([0, 1])('shows sleep duration beside the score for a night %s days ago and clears it when unavailable', daysAgo => {
    const nowMs = Date.UTC(2026, 10, 9, 12);
    vi.useFakeTimers(); vi.setSystemTime(nowMs);
    component.showTodaySummary = true;
    const endTimeMs = nowMs - (daysAgo * 24 + 1) * 3_600_000;
    component['readinessSleepSessions'] = [{
      id: 'latest', sleepDate: new Date(endTimeMs).toISOString().slice(0, 10),
      startTimeMs: endTimeMs - 31_440_000, endTimeMs, durationSeconds: 31_440,
      score: { value: 81 }, source: { provider: 'SuuntoApp', sourceSessionKey: 'latest' },
    }] as SleepSession[];
    const host = requireTestElement(fixture.nativeElement, HTMLElement);

    for (const unitSettings of [null, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })]) {
      component.user = { settings: { unitSettings, dashboardSettings: { tiles: [], showTodaySummary: true } } } as SummariesComponent['user'];
      component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
      component['changeDetector'].markForCheck(); fixture.detectChanges();
      const sleep = host.querySelector('.dashboard-today-sleep')!;
      expect(sleep.querySelector('.dashboard-today-sleep-value > span')?.textContent).toBe('81/100');
      expect(sleep.querySelector('.dashboard-today-sleep-duration')?.getAttribute('aria-label')).toBe('Sleep duration: 08h 44m');
      expect(sleep.querySelector('.dashboard-today-sleep-duration')?.textContent).toBe('08h 44m');
      expect(sleep.querySelector('small')?.textContent).toBe(daysAgo ? 'Last available · Nov 8' : 'Today');
    }

    component['readinessSleepSessions'] = [];
    component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(host.querySelector('.dashboard-today-sleep-duration')).toBeNull();
    expect(component.dashboardTodayReadiness.sleepDurationText).toBeNull();
  });

  it.each([
    { average: 54, minimum: 42, kind: 'avg', accessible: 'Average sleep heart rate: 54 bpm' },
    { average: null, minimum: 42, kind: 'min', accessible: 'Minimum sleep heart rate: 42 bpm' },
  ])('shows the latest $kind sleep HR without a baseline, respects units and clears expired readings', scenario => {
    const nowMs = Date.UTC(2026, 10, 9, 12);
    vi.useFakeTimers(); vi.setSystemTime(nowMs);
    component.showTodaySummary = true;
    component['readinessSleepSessions'] = [{
      id: 'latest', sleepDate: '2026-11-08', startTimeMs: nowMs - 33 * 3_600_000,
      endTimeMs: nowMs - 25 * 3_600_000, durationSeconds: 28_800, score: { value: 81 },
      vitals: { averageHeartRateBpm: scenario.average, minimumHeartRateBpm: scenario.minimum },
      source: { provider: 'SuuntoApp', sourceSessionKey: 'latest' },
    }] as SleepSession[];
    const host = requireTestElement(fixture.nativeElement, HTMLElement);

    for (const unitSettings of [null, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })]) {
      component.user = { settings: { unitSettings, dashboardSettings: { tiles: [], showTodaySummary: true } } } as SummariesComponent['user'];
      component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
      component['changeDetector'].markForCheck(); fixture.detectChanges();
      expect(host.querySelector('.dashboard-overnight-hr-reading')?.getAttribute('aria-label')).toBe(scenario.accessible);
      expect(host.querySelector('.dashboard-overnight-hr-kind')?.textContent).toBe(scenario.kind);
      expect(host.querySelector('.dashboard-today-overnight-hr .dashboard-direction-cue')).toBeNull();
      expect(host.querySelector('.dashboard-today-overnight-hr small')?.textContent).toBe('Comparison unavailable');
      expect(component.dashboardTodayReadiness.overnightHeartRateContextText).toContain('Last available');
      expect(component.dashboardTodayReadiness.awaitingSleep).toBe(true);
    }

    vi.setSystemTime(nowMs + 48 * 3_600_000);
    component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(host.querySelector('.dashboard-overnight-hr-reading')).toBeNull();
    expect(component.dashboardTodayReadiness.overnightHeartRateReadingKind).toBeNull();
  });

  it.each([
    { label: 'Ready', score: 82, tone: 'positive', current: 33, rangeTone: 'positive', reason: 'within_range', trend: 'falling', ramp: 3, ratio: 0.978 },
    { label: 'Mixed', score: 61, tone: 'caution', current: 23, rangeTone: 'caution', reason: 'outside_range', trend: 'rising', ramp: -3, ratio: 1.03 },
    { label: 'Recover', score: 30, tone: 'negative', current: 15, rangeTone: 'negative', reason: 'far_outside_range', trend: 'rising', ramp: 0, ratio: 1 },
    { label: 'Ready', score: 82, tone: 'positive', current: 33, rangeTone: 'positive', reason: 'within_range', trend: 'stable', ramp: 0, ratio: 1, normalRange: { min: 33, max: 33 } },
    { label: 'Mixed', score: 61, tone: 'caution', current: 33, rangeTone: 'positive', reason: 'within_range', trend: 'falling', ramp: 3, ratio: 0.978, normalRange: { min: -1, max: 70 } },
  ] as const)('keeps $label assessment colours independent of the HRV and ramp directions', scenario => {
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    component.user = { settings: { dashboardSettings: { tiles: [], showTodaySummary: true } } } as any;
    component.showTodaySummary = true;
    component.dashboardTodayTrainingState = scenario.label === 'Recover'
      ? { label: 'Overload', caption: 'High strain', scalePosition: 5, scaleTone: 'negative' }
      : { label: 'Building', caption: 'Productive load', scalePosition: 3, scaleTone: 'positive' };
    component['readinessSleepSessions'] = Array.from({ length: 7 }, (_, index) => ({
      id: `night-${index}`, sleepDate: new Date(nowMs - index * 86_400_000).toISOString().slice(0, 10),
      startTimeMs: nowMs - index * 86_400_000 - 9 * 3_600_000,
      endTimeMs: nowMs - index * 86_400_000 - 3_600_000, durationSeconds: 28_800,
      vitals: { averageHrvMs: scenario.current + (scenario.trend === 'stable' ? 0 : scenario.trend === 'falling' ? index * 2 : -index * 2) },
      source: { provider: 'SuuntoApp', sourceSessionKey: `night-${index}`, providerUserId: 'direction-test-source' },
    })) as SleepSession[];

    const context = {
      score: scenario.score, label: scenario.label, confidence: 'high', availableSignalCount: 4, totalSignalCount: 4,
      form: -1.7, rampRate: scenario.ramp, sleepScore: 79, latestSleepAtMs: nowMs - 3_600_000,
      overnightHeartRateRatio: scenario.ratio,
      hrvPersonalRange: { tone: scenario.rangeTone, reason: scenario.reason, currentAverage: scenario.current,
        normalRange: 'normalRange' in scenario ? scenario.normalRange : { min: 28.4, max: 36.9 }, latestMs: scenario.current, latestAtMs: nowMs - 3_600_000 },
    } as readinessInsights.DashboardReadinessSignalsContext;

    const spy = vi.spyOn(readinessInsights, 'buildDashboardReadinessSignalsContext').mockReturnValue(context);
    component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
    fixture.detectChanges();
    const native = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(native.querySelector('.dashboard-readiness-primary')?.getAttribute('data-cue-tone')).toBe(scenario.tone);
    expect(native.querySelector('.dashboard-readiness-hrv')?.getAttribute('data-cue-tone')).toBe(scenario.rangeTone);
    expect(native.querySelector('.dashboard-hrv-status .dashboard-direction-cue')?.textContent).toContain(scenario.trend);
    expect(native.querySelector('.dashboard-hrv-direction')?.getAttribute('data-hrv-trend')).toBe(scenario.trend);

    if ('normalRange' in scenario) {
      // Valid assessments need not have drawable range geometry. Do not invent a band.
      expect(native.querySelector('.dashboard-readiness-hrv app-metric-indicator')).toBeNull();
    }

    expect(native.querySelector('.dashboard-today-load-value')?.textContent).toContain('-1.7 Form');
    expect(native.querySelector('.dashboard-today-load')?.getAttribute('data-cue-tone'))
      .toBe(scenario.label === 'Recover' ? 'negative' : 'positive');
    expect(native.querySelector('.dashboard-today-load-value [role=img]')?.getAttribute('aria-label')).toContain('ramp');
    expect(native.querySelector('.dashboard-ramp-direction')?.classList.contains('is-flat')).toBe(scenario.ramp === 0);
    expect(component.dashboardTodayReadiness.loadText).toBe(`-1.7 / ${scenario.ramp > 0 ? '+' : ''}${scenario.ramp}`);
    expect(native.querySelector('.dashboard-today-overnight-hr')?.getAttribute('data-cue-tone'))
      .toBe(scenario.ratio < 1 ? 'positive' : scenario.ratio > 1 ? 'negative' : 'neutral');
    expect(native.querySelector('.dashboard-today-overnight-hr small')?.textContent)
      .toBe(scenario.ratio < 1 ? 'Below your usual level' : scenario.ratio > 1 ? 'Above your usual level' : 'Near your usual level');
    expect(native.querySelectorAll('.dashboard-direction-cue button')).toHaveLength(0);
    // Insufficient range evidence and missing drivers must remove earlier colours and arrows.
    spy.mockReturnValue({ ...context, score: null, form: null, rampRate: null, hrvPersonalRange: null, overnightHeartRateRatio: null });
    component.dashboardTodayReadiness = component['buildDashboardTodayReadiness']();
    component['changeDetector'].markForCheck(); fixture.detectChanges();
    expect(native.querySelector('.dashboard-readiness-primary')?.getAttribute('data-cue-tone')).toBe('neutral');
    expect(native.querySelector('.dashboard-readiness-hrv')?.getAttribute('data-cue-tone')).toBe('neutral');
    expect(native.querySelectorAll('.dashboard-direction-cue')).toHaveLength(0);
    expect(native.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('No current HRV');
    expect(native.querySelector('.dashboard-today-overnight-hr small')?.textContent).toBe('Comparison unavailable');
  });

  describe('Today readiness initial loading', () => {
    const nowMs = Date.UTC(2026, 8, 11, 12);
    let load$: Subject<DashboardDerivedMetricsState>;
    let sleep$: Subject<SleepSession[]>;
    let loadState: DashboardDerivedMetricsState;
    let nights: SleepSession[];

    const render = () => {
      component['changeDetector'].markForCheck();
      fixture.detectChanges();

      return requireTestElement(fixture.nativeElement, HTMLElement);
    };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      load$ = new Subject();
      sleep$ = new Subject();
      mockDashboardDerivedMetricsService.watch.mockReturnValue(load$);
      mockSleepService.watchForDashboard.mockReturnValue(sleep$);
      buildDashboardTileViewModelsSpy.mockReturnValue([]);
      component.user = { uid: 'readiness-owner', settings: { dashboardSettings: { tiles: [] } } } as SummariesComponent['user'];
      loadState = {
        ...createDashboardDerivedMetricsMissingState(),
        formNow: { value: 24.9, latestDayMs: nowMs, trend8Weeks: [] },
        rampRate: { rampRate: -1.3, latestDayMs: nowMs, ctlToday: 90, ctl7DaysAgo: 91.3, trend8Weeks: [] },
        formNowStatus: 'ready',
        rampRateStatus: 'ready',
      };
      // Synthetic readings reproduce the reported 75 (load only) -> 67 (three signals; HRV range still building) transition.
      nights = Array.from({ length: 6 }, (_, index): SleepSession => ({
        id: `night-${index}`,
        userID: 'readiness-owner',
        sleepDate: new Date(nowMs - index * 86_400_000).toISOString().slice(0, 10),
        startTimeMs: nowMs - index * 86_400_000 - 9 * 3_600_000,
        endTimeMs: nowMs - index * 86_400_000 - 3_600_000,
        durationSeconds: 8 * 3_600,
        isNap: false,
        stages: [],
        stageDurationsSeconds: {},
        score: { value: index === 0 ? 68 : 80 },
        vitals: { averageHrvMs: index === 0 ? 44.95 : 50, averageHeartRateBpm: index === 0 ? 52.15 : 50 },
        source: { provider: 'SuuntoApp', sourceSessionKey: `night-${index}`, providerUserId: 'synthetic-source' },
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      }));
      component['syncDerivedMetricsSubscription']();
      component['syncReadinessSleepSubscription']();
    });

    it('uses the shared metric subscription for opted-in daily Training readiness', () => {
      component.isOwnerDashboard = true; component.showTodaySummary = true;
      component.user.settings.appSettings = { dailyWorkoutSuggestion: { enabled: true, controls: { freshnessContext: true } } } as any;
      component['syncDerivedMetricsSubscription']();
      expect(mockDashboardDerivedMetricsService.watch).toHaveBeenLastCalledWith(component.user,
        { metricKinds: expect.arrayContaining(['form', 'form_now', 'ramp_rate', 'training_summary']) });
      load$.next({ ...loadState, trainingSnapshotKey: 'building', formStatus: 'ready', trainingSummaryStatus: 'building' });
      expect(mockDashboardDerivedMetricsService.ensureForDashboard).toHaveBeenLastCalledWith(component.user,
        expect.anything(), { metricKinds: ['form', 'form_now', 'ramp_rate'] });
      expect(component['resolveDashboardDerivedMetricKinds'](false)).not.toContain('training_summary');
      expect(component.dailyWorkoutSuggestionTrainingKey).toBeNull();
      load$.next({ ...loadState, trainingSnapshotKey: 'ready-1', formStatus: 'ready', trainingSummaryStatus: 'ready' });
      expect(component.dailyWorkoutSuggestionTrainingKey).toBe(JSON.stringify(['readiness-owner', 'ready-1']));
      component.user.settings.appSettings.dailyWorkoutSuggestion.controls.freshnessContext = false;
      load$.next({ ...loadState, trainingSnapshotKey: 'ready-2', formStatus: 'missing', formNowStatus: 'missing', rampRateStatus: 'missing', trainingSummaryStatus: 'ready' });
      expect(component.dailyWorkoutSuggestionTrainingKey).toBe(JSON.stringify(['readiness-owner', 'ready-2']));
      mockUserService.isProSignal.set(false);
      expect(component['resolveDashboardDerivedMetricKinds']()).not.toContain('training_summary');
      component['resetDerivedMetricsState'](); expect(component.dailyWorkoutSuggestionTrainingKey).toBeNull();
    });

    it('observes daily-only snapshots without triggering any dashboard build', () => {
      component.isOwnerDashboard = true; component.showTodaySummary = true;
      component.user.settings.appSettings = { dailyWorkoutSuggestion: { enabled: true, controls: { freshnessContext: true } } } as any;
      component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: ['weight'] };
      mockDashboardDerivedMetricsService.ensureForDashboard.mockClear();
      component['syncDerivedMetricsSubscription']();
      load$.next(createDashboardDerivedMetricsMissingState());
      expect(mockDashboardDerivedMetricsService.watch).toHaveBeenLastCalledWith(component.user,
        { metricKinds: expect.arrayContaining(['form', 'form_now', 'ramp_rate', 'training_summary']) });
      expect(mockDashboardDerivedMetricsService.ensureForDashboard).not.toHaveBeenCalled();
      // Showing Training again changes ensure ownership even though the watched documents are the same.
      component.todaySettings = defaultDashboardTodaySettings(); component['syncDerivedMetricsSubscription']();
      load$.next(createDashboardDerivedMetricsMissingState());
      expect(mockDashboardDerivedMetricsService.ensureForDashboard).toHaveBeenLastCalledWith(component.user,
        expect.anything(), { metricKinds: ['form', 'form_now', 'ramp_rate'] });
    });

    it('leaves Recovery hidden and unsubscribed until it is selected', () => {
      expect(component.user.settings.dashboardSettings.today).toBeUndefined();
      expect(component.todaySettings.recovery).toBe(false);
      expect(component['resolveDashboardDerivedMetricKinds']()).not.toContain('recovery_now');
      load$.next({ ...loadState, recoveryNow: { totalSeconds: 7_200, endTimeMs: nowMs }, recoveryNowStatus: 'ready' });
      sleep$.next(nights); vi.advanceTimersToNextFrame();
      expect(render().querySelector('.dashboard-readiness-recovery-band')).toBeNull();
      expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    });

    it('shows Sleep in the starter Today and keeps Readiness unchanged when its sleep drivers are hidden', () => {
      load$.next(loadState); sleep$.next(nights); vi.advanceTimersToNextFrame();
      const score = component.dashboardTodayReadiness.score;
      component.user.settings.dashboardSettings.today = component.todaySettings = defaultDashboardTodaySettings();
      component['syncReadinessSleepSubscription'](); component['refreshDashboardTodaySignals']();
      const starterHost = render();
      expect(starterHost.querySelector('.dashboard-today-sleep')).not.toBeNull();
      expect(starterHost.querySelector('.dashboard-today-sleep-duration')?.textContent?.trim()).toBe('08h 00m');
      expect(component.dashboardGlanceSignals.map(signal => signal.id)).toEqual(['readiness', 'training-load', 'sleep']);
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...defaultDashboardTodaySettings(), metrics: ['load'] };
      component['syncReadinessSleepSubscription'](); component['refreshDashboardTodaySignals']();
      const host = render();
      expect(component.dashboardTodayReadiness.score).toBe(score);
      expect(score).not.toBeNull();
      expect(host.querySelector('.dashboard-training-state-primary')).not.toBeNull();
      expect(host.querySelector('.dashboard-readiness-primary')).not.toBeNull();
      expect(host.querySelector('.dashboard-today-load')).not.toBeNull();
      expect(host.querySelector('.dashboard-today-sleep')).toBeNull();
      expect(host.querySelector('.dashboard-readiness-hrv')).toBeNull();
      expect(host.querySelector('.dashboard-today-overnight-hr')).toBeNull();
      expect(host.querySelector('app-daily-workout-suggestion')).toBeNull();
      expect(component.dashboardGlanceSignals.map(signal => signal.id)).toEqual(['readiness', 'training-load']);
    });
    it('releases unused Sleep and derived subscriptions for a measurement-only Today', async () => {
      component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: ['weight', 'steps'] };
      mockDashboardDerivedMetricsService.watch.mockClear(); mockSleepService.watchForDashboard.mockClear();
      component.user.settings.dashboardSettings.today = component.todaySettings;
      await component['unsubscribeAndCreateCharts']();
      component['syncDerivedMetricsSubscription']();
      expect(load$.observed).toBe(false); expect(sleep$.observed).toBe(false);
      expect(mockDashboardDerivedMetricsService.watch).not.toHaveBeenCalled();
      expect(mockSleepService.watchForDashboard).not.toHaveBeenCalled();
      expect(component.dashboardGlanceSignals).toEqual([]);
    });
    it('keeps an independently selected Recovery block explicit while loading or failed', () => {
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, recovery: true, metrics: [] };
      component['syncDerivedMetricsSubscription'](); component['syncReadinessSleepSubscription']();
      component['refreshDashboardTodaySignals']();
      expect(render().querySelector('.dashboard-readiness-recovery-band')?.textContent).toContain('Loading…');
      load$.next({ ...createDashboardDerivedMetricsMissingState(), recoveryNowStatus: 'failed' });
      vi.advanceTimersToNextFrame();
      expect(render().querySelector('.dashboard-readiness-recovery-band')?.textContent).toContain('Recovery unavailable');
      expect(sleep$.observed).toBe(false);
    });
    it.each([
      [SpecialCharts.DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE, ['form', 'form_now', 'ramp_rate']],
      [SpecialCharts.DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE, ['form']],
      [SpecialCharts.DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE, ['form']],
      [SpecialCharts.DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE, ['form_now', 'freshness_forecast', 'form_plus_7d']],
      [SpecialCharts.DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE, ['intensity_distribution', 'easy_percent', 'hard_percent']],
    ])('retains every dependency for %s when Today needs no training data', (chartType, kinds) => {
      component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: ['weight'] };
      component.user.settings.dashboardSettings.tiles = [{ type: TileTypes.Chart, chartType }] as never;
      expect(component['resolveDashboardDerivedMetricKinds']().sort()).toEqual([...kinds].sort());
    });
    it('shows recorded sleep duration without a score, vitals or training data', () => {
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: ['sleep'] };
      component['syncDerivedMetricsSubscription'](); component['syncReadinessSleepSubscription']();
      sleep$.next([{ ...nights[0], score: undefined, vitals: {} }]);
      vi.advanceTimersToNextFrame();
      const host = render();
      expect(component.dashboardTodayReadiness.sleepDurationText).toBe('08h 00m');
      expect(host.querySelector('.dashboard-today-sleep-duration')).not.toBeNull();
      expect(host.querySelector('.dashboard-readiness-primary')).toBeNull();
      expect(component.dashboardTodayReadiness.awaitingSleep).toBe(false);
    });
    it('retains the independent Form chart dependency when Today is empty', () => {
      component.todaySettings = { ...defaultDashboardTodaySettings(), trainingState: false, readiness: false, metrics: [] };
      component.user.settings.dashboardSettings.tiles = [{ type: TileTypes.Chart, chartType: DASHBOARD_FORM_CHART_TYPE }] as never;
      expect(component['resolveDashboardDerivedMetricKinds']()).toContain('form');
    });
    it('preserves compact metric order, expands one summary and allows an empty Today', () => {
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...defaultDashboardTodaySettings(), readiness: false, metrics: ['sleep', 'load'] };
      let host = render();
      expect(Array.from(host.querySelectorAll('.dashboard-current-state-row dt .reading-label')).map(element => element.textContent.trim())).toEqual(['Sleep', 'Load']);
      expect(host.querySelector('.dashboard-current-state-top')?.classList.contains('single-summary')).toBe(true);
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...component.todaySettings, trainingState: false, metrics: [] };
      host = render();
      expect(host.querySelector('.dashboard-current-state-top')).toBeNull();
      expect(host.querySelector('.dashboard-current-state-row dl')).toBeNull();
      expect(host.querySelector('app-dashboard-today')?.textContent).toContain('Customize Today');
      expect(host.querySelector('app-dashboard-today')?.textContent).toContain('No items selected');
    });

    it.each(['load', 'sleep'])('waits for both reads when %s arrives first', (first) => {
      if (first === 'load') load$.next(loadState);
      else sleep$.next(nights);
      vi.advanceTimersToNextFrame();

      expect(component.dashboardTodayReadiness.loading).toBe(true);
      expect(component.dashboardTodayReadiness.changeSignals.every(signal => signal.state === 'loading')).toBe(true);
      expect(component.dashboardTodayReadiness.score).toBeNull();
      const element = render();
      expect(element.querySelector('.dashboard-readiness-primary-value')?.textContent).toContain('Loading readiness…');
      expect(element.querySelector('[aria-label="Loading readiness"]')).not.toBeNull();
      expect(element.querySelector('.dashboard-current-state-row')?.textContent).not.toContain('No eligible night');
      expect(element.querySelector('.dashboard-current-state-row')?.textContent).not.toContain('1/4 signals');

      if (first === 'load') sleep$.next(nights);
      else load$.next(loadState);
      vi.advanceTimersToNextFrame();

      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: 67, availableSignalCount: 3 });
      expect(component.dashboardGlanceSignals.map(signal => signal.id)).toEqual(['readiness', 'training-load', 'sleep', 'hrv', 'overnight-hr']);
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'readiness')).toMatchObject({ state: 'attention', statusText: 'Mixed · 67/100' });
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'training-load')).toMatchObject({ state: 'available', statusText: component.dashboardTodayTrainingState.label });
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'overnight-hr')).toMatchObject({ state: 'attention', statusText: 'Above baseline' });
      expect(component.dashboardTodayReadiness.changeSignals.find(signal => signal.id === 'hrv')).toMatchObject({
        state: 'insufficient', sourceLabel: 'Suunto · Sleep HRV',
      });
      expect(render().querySelector('.dashboard-readiness-primary-value')?.textContent).toContain('67/100');
      expect(element.querySelector('[aria-label="Loading readiness"]')).toBeNull();
      expect(element.querySelector('.dashboard-current-state-primary[aria-busy="false"]')).not.toBeNull();
      expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('does not direct ambiguous evidence to a separately paged Sleep chart', () => {
      load$.next(loadState);
      sleep$.next([...nights, { ...nights[0], id: 'another-provider-night', source: {
        provider: 'GarminAPI', sourceSessionKey: 'another-provider-night', providerUserId: 'another-account',
      } }]);
      vi.advanceTimersToNextFrame();
      const changes = component.dashboardTodayReadiness.changeSignals;
      expect(changes.find(signal => signal.id === 'hrv')?.sourceLabel).toBe('Multiple recorded sources · Sleep HRV');
      expect(changes.find(signal => signal.id === 'sleep')?.sourceLabel).toBe('Multiple recorded sources');
      expect(changes.some(signal => signal.sourceLabel.includes('Sleep chart'))).toBe(false);
    });

    it('attributes HRV to its own reading when multiple Sleep sources end at the same time', () => {
      load$.next(loadState);
      sleep$.next([...nights, { ...nights[0], id: 'garmin-without-hrv', vitals: { averageHeartRateBpm: 52 }, source: {
        provider: 'GarminAPI', sourceSessionKey: 'garmin-without-hrv', providerUserId: 'another-account',
      } }]);
      vi.advanceTimersToNextFrame();
      const changes = component.dashboardTodayReadiness.changeSignals;
      expect(changes.find(signal => signal.id === 'hrv')?.sourceLabel).toBe('Suunto · Sleep HRV');
      expect(changes.find(signal => signal.id === 'sleep')?.sourceLabel).toBe('Multiple recorded sources');
    });

    it('renders the native sleep tile while readiness still waits for enrichment', () => {
      component.todaySettings = { ...defaultDashboardTodaySettings(), metrics: ['sleep'] };
      load$.next(loadState);
      const options = mockSleepService.watchForDashboard.mock.lastCall?.[3];
      options.onNativeSessions(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: true, score: null, sleepScore: 68, sleepText: '68/100', sleepContextText: 'Today' });
      const native = render();
      expect(native.querySelector('.dashboard-today-sleep-value')?.textContent).toContain('68/100');
      expect(native.querySelector('[aria-label="Loading readiness"]')).not.toBeNull();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness.loading).toBe(false);
      expect(component.dashboardTodayReadiness.score).not.toBeNull();
    });

    it('awaits today’s sleep after an empty first result and shows readiness when it arrives', () => {
      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      sleep$.next([]);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness.changeSignals.every(signal => signal.state === 'insufficient')).toBe(true);
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, awaitingSleep: true, score: null, warningText: '' });
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'sleep')?.state).toBe('insufficient');
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'training-load')?.state).toBe('available');
      expect(render().querySelector('.dashboard-readiness-primary-value')?.textContent).toContain('Awaiting today’s sleep');
      expect(render().querySelector('[label="Available readiness signals"]')).toBeNull();
      // Newly imported sleep continues updating the open dashboard.
      const revision = component.dailyWorkoutSuggestionSleepRevision;
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dailyWorkoutSuggestionSleepRevision).toBe(revision + 1);
      const sleepKey = component.dailyWorkoutSuggestionSleepKey;
      expect(sleepKey).toBe(JSON.stringify(nights.map(night => [night.id ?? null, night.source.provider,
        night.startTimeMs, night.endTimeMs, night.updatedAtMs, night.isNap]).sort()));
      expect(sleepKey).not.toContain('providerUserId');
      sleep$.next(nights);
      expect(component.dailyWorkoutSuggestionSleepKey).toBe(sleepKey);
      expect(component.dailyWorkoutSuggestionSleepRevision).toBe(revision + 1);
      expect(component.dashboardTodayReadiness.score).toBe(67);
      expect(component.dashboardTodayReadiness.changeSignals.find(signal => signal.id === 'sleep')?.state).toBe('recorded');
    });

    it('keeps yesterday’s readings dated without presenting their score or confidence as today’s', () => {
      load$.next(loadState);
      sleep$.next(nights.map(night => ({
        ...night,
        startTimeMs: night.startTimeMs! - 86_400_000,
        endTimeMs: night.endTimeMs! - 86_400_000,
      })));
      vi.advanceTimersToNextFrame();
      const host = render();
      expect(component.dashboardTodayReadiness).toMatchObject({
        loading: false, awaitingSleep: true, label: 'Awaiting today’s sleep', score: null, scoreText: '',
        sleepText: '68/100', sleepContextText: 'Last available · Sep 10',
        overnightHeartRateContextText: 'Last available · Sep 10',
      });
      const primary = host.querySelector('.dashboard-readiness-primary')!;
      expect(primary.textContent).toContain('Today’s readiness will appear after sleep syncs.');
      expect(primary.textContent).not.toContain('confidence');
      expect(primary.textContent).not.toContain('/100');
      expect(primary.querySelector('app-metric-indicator')).toBeNull();
      expect(host.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('Latest HRV');
      expect(component.dashboardTodayReadiness.changeSignals.find(signal => signal.id === 'sleep')).toMatchObject({
        state: 'recorded', detailText: expect.stringContaining('Sep 10, 2026'),
      });
      expect(component.dashboardTodayReadiness.loadText).toBe('+24.9 / -1.3');
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'readiness')?.state).toBe('insufficient');
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'overnight-hr')?.state).toBe('insufficient');
      expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ awaitingSleep: false, score: 67, sleepContextText: 'Today' });
      expect(render().querySelector('[label="Available readiness signals"]')).not.toBeNull();
      expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('changes to awaiting sleep at local midnight without another source emission', async () => {
      vi.setSystemTime(new Date(2026, 8, 11, 23, 59, 59));
      load$.next(loadState);
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness.score).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1_050);
      expect(component.dashboardTodayReadiness).toMatchObject({ awaitingSleep: true, score: null });
      expect(render().textContent).toContain('Last available · Sep 11');
      expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('keeps the Today layout reservations and score slot through hydration, recovery expiry and errors', () => {
      component.user.settings.dashboardSettings.today = component.todaySettings = { ...component.todaySettings, recovery: true };
      component['syncDerivedMetricsSubscription']();
      const host = render();
      // The unit runner does not attach external component CSS. Check its stable
      // sizing contract here; real viewport geometry is verified in the browser.
      const stylesheet = document.createElement('style');
      stylesheet.textContent = readFileSync(resolve(process.cwd(), 'src/app/components/summaries/today/dashboard-today.component.css'), 'utf8');
      host.appendChild(stylesheet);
      const readiness = host.querySelector<HTMLElement>('.dashboard-readiness-primary')!;
      const scoreSlot = readiness.querySelector('.dashboard-readiness-score')!;
      const training = host.querySelector<HTMLElement>('.dashboard-training-state-primary')!;
      const drivers = [...host.querySelectorAll<HTMLElement>('.dashboard-current-state-row dl.dashboard-current-state-primary, .dashboard-today-metrics > div')];

      const reservedTopAndRecoveryHeight = () => {
        const top = host.querySelector<HTMLElement>('.dashboard-current-state-top')!;
        const recovery = host.querySelector<HTMLElement>('.dashboard-readiness-recovery-band');

        return parseFloat(getComputedStyle(top).minBlockSize)
          + (recovery ? parseFloat(getComputedStyle(recovery).minBlockSize) : 0);
      };

      const reservations = () => [training, readiness, ...drivers].map(element => ({
        minimum: getComputedStyle(element).minBlockSize,
        sizing: getComputedStyle(element).boxSizing,
      }));

      const pendingLayout = reservations();
      const pendingTopAndRecoveryHeight = reservedTopAndRecoveryHeight();
      expect(pendingLayout.every(({ minimum, sizing }) => parseFloat(minimum) > 0 && sizing === 'border-box')).toBe(true);
      expect(host.querySelector('.dashboard-readiness-recovery-band')?.textContent).toContain('Loading…');
      expect(getComputedStyle(host.querySelector<HTMLElement>('.dashboard-readiness-recovery-band')!).boxSizing).toBe('border-box');
      expect(getComputedStyle(readiness).alignContent).toBe('start');
      expect(scoreSlot.querySelector('[aria-label="Loading readiness"]')).not.toBeNull();
      expect(host.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('Loading HRV…');
      expect(host.querySelector('.dashboard-today-overnight-hr')?.textContent).toContain('Loading overnight HR…');

      load$.next({ ...loadState, recoveryNow: { totalSeconds: 7_200, endTimeMs: nowMs }, recoveryNowStatus: 'ready' });
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      render();
      expect(readiness.getAttribute('aria-busy')).toBe('false');
      expect(readiness.querySelector('.dashboard-readiness-score')).toBe(scoreSlot);
      expect(scoreSlot.querySelector('[label="Readiness"]')).not.toBeNull();
      expect(host.querySelector('.dashboard-readiness-recovery-indicator')).not.toBeNull();
      expect(host.querySelector('.dashboard-readiness-recovery-placeholder')).toBeNull();
      expect(host.querySelector('.dashboard-readiness-hrv')?.textContent).toContain('Latest HRV');
      expect(reservations()).toEqual(pendingLayout);
      expect(reservedTopAndRecoveryHeight()).toBe(pendingTopAndRecoveryHeight);

      sleep$.error(new Error('refresh failed'));
      vi.advanceTimersToNextFrame();
      render();
      expect(component.dashboardTodayReadiness.changeSignals.every(signal => signal.state === 'unavailable')).toBe(true);
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'readiness')?.state).toBe('unavailable');
      expect(component.dashboardGlanceSignals.find(signal => signal.id === 'training-load')?.state).toBe('available');
      expect(readiness.querySelector('.dashboard-readiness-method[role="status"]')?.textContent).toContain('Sleep could not be loaded');
      expect(host.querySelector('.dashboard-readiness-recovery-indicator')).not.toBeNull();
      // Confirmed missing readings compact. The reserved height stays in place through loading.
      expect(host.querySelectorAll('.dashboard-today-metrics .no-reading')).toHaveLength(2);
      expect(host.querySelector('.dashboard-current-state-top')?.classList.contains('pending')).toBe(false);
      expect(host.querySelector('.dashboard-today-metrics .dashboard-today-load + .dashboard-today-sleep')).not.toBeNull();
      const compactLayout = reservations();
      expect(compactLayout.map(item => item.sizing)).toEqual(pendingLayout.map(item => item.sizing));
      expect(compactLayout[0]).toEqual(pendingLayout[0]);

      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      render();
      expect(host.querySelector('.dashboard-readiness-recovery-indicator')).toBeNull();
      expect(reservations()).toEqual(compactLayout);
      expect(readiness.querySelector('.dashboard-readiness-score')).toBe(scoreSlot);
      expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    });

    it('settles an unchanged missing load result instead of remaining on loading', () => {
      sleep$.next([]);
      vi.advanceTimersToNextFrame();
      load$.next(createDashboardDerivedMetricsMissingState());
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: null, label: 'Awaiting today’s sleep' });
      expect(render().querySelector('[aria-label="Loading readiness"]')).toBeNull();
    });

    it('settles a failed first sleep read with explicit unavailable copy and available load', () => {
      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      sleep$.error(new Error('read failed'));
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: null, label: 'Readiness unavailable', sleepContextText: 'Sleep unavailable' });
      expect(render().querySelector('.dashboard-current-state-primary [role="status"]')?.textContent).toContain('Sleep could not be loaded');
      expect(fixture.nativeElement.textContent).not.toContain('No eligible night');
    });

    it('keeps failed evidence unavailable when no load context exists either', () => {
      load$.next(createDashboardDerivedMetricsMissingState());
      sleep$.error(new Error('read failed'));
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({
        loading: false, awaitingSleep: false, score: null, label: 'Readiness unavailable',
      });
      expect(component.dashboardTodayReadiness.changeSignals.every(signal => signal.state === 'unavailable')).toBe(true);
      expect(render().querySelector('.dashboard-readiness-primary-value')?.textContent).toContain('Readiness unavailable');
    });

    it('drops previously loaded sleep immediately after a refresh failure', () => {
      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      sleep$.error(new Error('refresh failed'));
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: null, label: 'Readiness unavailable', availableSignalCount: 1, sleepContextText: 'Sleep unavailable' });
      expect(render().querySelector('.dashboard-current-state-primary [role="status"]')?.textContent).toContain('Sleep could not be loaded');
    });

    it('clears prior evidence when Today is reopened and ignores the old listener', () => {
      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      component.showTodaySummary = false;
      component['syncReadinessSleepSubscription']();
      expect(sleep$.observed).toBe(false);
      const reopened$ = new Subject<SleepSession[]>();
      mockSleepService.watchForDashboard.mockReturnValue(reopened$);
      component.showTodaySummary = true;
      component['syncReadinessSleepSubscription']();
      component['refreshDashboardTodaySignals']();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: true, score: null });
      reopened$.next([]);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: null, awaitingSleep: true });
    });

    it('does not combine a new owner’s load with the previous owner’s sleep', () => {
      load$.next(loadState);
      vi.advanceTimersToNextFrame();
      sleep$.next(nights);
      vi.advanceTimersToNextFrame();
      const nextLoad$ = new Subject<DashboardDerivedMetricsState>();
      const nextSleep$ = new Subject<SleepSession[]>();
      mockDashboardDerivedMetricsService.watch.mockReturnValue(nextLoad$);
      mockSleepService.watchForDashboard.mockReturnValue(nextSleep$);
      component.user = { ...component.user, uid: 'next-owner' };
      component['syncDerivedMetricsSubscription']();
      nextLoad$.next(loadState);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: true, score: null });
      component['syncReadinessSleepSubscription']();
      expect(sleep$.observed).toBe(false);
      nextSleep$.next([]);
      vi.advanceTimersToNextFrame();
      expect(component.dashboardTodayReadiness).toMatchObject({ loading: false, score: null, awaitingSleep: true, availableSignalCount: 1 });
    });
  });

  it('shows the same TSS-only training state as Training above Today readiness', () => {
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    (component as any).derivedFormPoints = [{
      time: Date.UTC(2026, 6, 18),
      trainingStressScore: 0,
      ctl: 102,
      atl: 114,
      formSameDay: -12,
      formPriorDay: -10,
    }];
    (component as any).derivedFormStatus = 'ready';
    (component as any).derivedRampRateContext = {
      latestDayMs: nowMs,
      ctlToday: 102,
      ctl7DaysAgo: 100,
      rampRate: 2,
      trend8Weeks: [],
    };
    (component as any).dashboardTodayTrainingState = (component as any).buildDashboardTodayTrainingState();

    fixture.detectChanges();

    const state = requireTestElement(fixture.nativeElement.querySelector('.dashboard-training-state-primary'), HTMLElement);
    expect(state.textContent).toContain('Training state');
    expect(state.textContent).toContain('Fatigued');
    expect(state.textContent).toContain('Absorb the load');
    expect(state.textContent).toContain('TSS only');
    expect(state.querySelector('strong')?.textContent?.trim()).toBe('Fatigued');
    expect(state.querySelector('app-metric-indicator')).toBeNull();
    expect(state.querySelector('.dashboard-training-state-scale')?.getAttribute('aria-label'))
      .toBe('Training state: Fatigued');
    expect(state.querySelectorAll('.dashboard-training-state-scale > span')).toHaveLength(6);
    expect(state.querySelector('.dashboard-training-state-scale > span.active')?.getAttribute('data-tone'))
      .toBe('negative');
  });

  it('keeps active sickness discreet and owner-only, without changing the state or readiness score', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 24, 12));
    component.user = { uid: 'owner-user' } as SummariesComponent['user'];
    component.dashboardTodayTrainingState = { label: 'Fresh', caption: 'Ready to train', scalePosition: 1, scaleTone: 'positive', contextText: '' };
    const readiness = component.dashboardTodayReadiness.scoreText;
    const service = TestBed.inject(AppTimelineNotesService);
    vi.mocked(service.loadRange).mockResolvedValue({ notes: [{ id: 'a', category: 'sickness', title: 'Sore throat',
      startDate: '2026-10-21', endDate: null, timeZone: 'Europe/Helsinki', revision: 1, createdAtMs: 1, updatedAtMs: 1 }], incomplete: null });
    fixture.detectChanges(); TestBed.flushEffects();
    await Promise.resolve(); await Promise.resolve(); fixture.detectChanges();
    const state = requireTestElement(fixture.nativeElement.querySelector('.dashboard-training-state-primary'), HTMLElement);
    expect(state.textContent).toContain('Sickness noted');
    expect(state.textContent).toContain('Low training load');
    expect(state.textContent).not.toContain('Ready to train');
    expect(component.dashboardTodayTrainingState.label).toBe('Fresh');
    expect(component.dashboardTodayReadiness.scoreText).toBe(readiness);
    const haptics = TestBed.inject(AppHapticsService);
    vi.mocked(haptics.selection).mockClear();
    state.querySelector<HTMLButtonElement>('app-active-sickness-note button')!.click();
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(mockDialog.open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ uid: 'owner-user' }) }));
    component.user = { uid: 'other-user' } as SummariesComponent['user']; fixture.detectChanges();
    expect(state.querySelector('app-active-sickness-note button')).toBeNull();
  });

  it('uses the same current-day Form series as dashboard load KPIs for Today readiness', () => {
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    (component as any).derivedFormPoints = [{
      time: Date.UTC(2026, 6, 11),
      trainingStressScore: 84,
      ctl: 42,
      atl: 50,
      formSameDay: -8,
      formPriorDay: -4,
    }];
    (component as any).derivedFormStatus = 'ready';
    (component as any).derivedFormNowContext = { value: -99, latestDayMs: Date.UTC(2026, 6, 11) };
    (component as any).derivedRampRateContext = { rampRate: 99, latestDayMs: Date.UTC(2026, 6, 11) };

    const readiness = (component as any).buildDashboardTodayReadiness();

    expect(readiness.loadText).toBe('+18.5 / -6.5');

    (component as any).derivedFormStatus = 'stale';
    (component as any).derivedFormNowStatus = 'stale';
    (component as any).derivedRampRateStatus = 'stale';
    expect((component as any).buildDashboardTodayReadiness().loadText).toBe('-- / --');
  });

  it('adds only the two existing performance snapshot dependencies and never treats them as activity-query charts', () => {
    const ids = ['curated-critical-power', 'curated-w-prime', 'curated-maximum-power', 'curated-durability'];
    const tiles = getDashboardChartCatalog().filter(entry => ids.includes(entry.definition.id)).map(entry => entry.tile);
    component.user = { settings: { dashboardSettings: { tiles: [] } } } as any;
    const internals = component as unknown as { resolveDashboardDerivedMetricKinds(): string[]; isEventDataSettingsTile(tile: unknown): boolean };
    const baseline = internals.resolveDashboardDerivedMetricKinds();
    component.user.settings.dashboardSettings.tiles = tiles;
    const added = internals.resolveDashboardDerivedMetricKinds().filter(kind => !baseline.includes(kind));
    expect(added).toEqual(['training_power_systems', 'training_durability']);
    expect(tiles.every(tile => !internals.isEventDataSettingsTile(tile))).toBe(true);
  });

  it('should delegate tile building with dashboard tiles, events, preferences, and logger on input changes', async () => {
    const builtTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      dataCategoryType: ChartDataCategoryTypes.ActivityType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];

    buildDashboardTileViewModelsSpy.mockReturnValue(builtTiles);

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.ActivityType,
            size: { columns: 1, rows: 1 },
          }],
        },
        summariesSettings: {
          removeAscentForEventTypes: [ActivityTypes.Running],
          removeDescentForEventTypes: [ActivityTypes.Cycling],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledWith({
      previewMetricStatuses: expect.objectContaining({ form: 'missing', acwr: 'missing' }),
      tileEventAnchorsByOrder: {},
      hrvTrend: null,
      hrvPreferredSource: null,
      tiles: component.user.settings.dashboardSettings.tiles,
      events: [],
      tileEventsByOrder: {},
      routePreviews: [],
      preferences: {
        removeAscentForEventTypes: [ActivityTypes.Running],
        removeDescentForEventTypes: [ActivityTypes.Cycling],
      },
      sleepSessions: [],
      sleepTrendWindow: expect.objectContaining({
        range: '14d',
        startMs: expect.any(Number),
        endMs: expect.any(Number),
      }),
      startOfWeek: null,
      logger: mockLogger,
      unitSettings: undefined,
      derivedMetrics: {
        formPoints: null,
        recoveryNow: null,
        acwr: null,
        rampRate: null,
        monotonyStrain: null,
        formNow: null,
        formPlus7d: null,
        easyPercent: null,
        hardPercent: null,
        efficiencyDelta4w: null,
        freshnessForecast: null,
        intensityDistribution: null,
        efficiencyTrend: null,
        powerCurve: null,
        trainingCapacity: null,
        trainingDurability: null,
        trainingPowerSystems: null,
      },
    });
    expect(component.tiles).toBe(builtTiles);
  });

  it('does not populate an intentionally empty dashboard during owner hydration', async () => {
    component.user = { uid: 'owner-user', settings: { dashboardSettings: { tiles: [] } } } as never;
    component.showActions = true;
    await component.ngOnChanges({ user: { currentValue: component.user, firstChange: true, isFirstChange: () => true } } as never);
    expect(component.user.settings.dashboardSettings.tiles).toEqual([]);
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    component.ngOnDestroy();
  });

  it('should keep table date-range state out of tile view-model building', async () => {
    const builtTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];

    buildDashboardTileViewModelsSpy.mockReturnValue(builtTiles);

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledWith(expect.objectContaining({
      events: [],
      tileEventsByOrder: {},
    }));
    expect(buildDashboardTileViewModelsSpy.mock.calls[0][0]).not.toHaveProperty('dashboardDateRange');
  });

  it('should subscribe per custom and map tile using the event owner, not derived tiles', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'viewer-user',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [
            {
              type: TileTypes.Chart,
              order: 0,
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
              eventFilters: { range: '90d', activityTypes: [] },
            },
            {
              type: TileTypes.Map,
              order: 1,
              mapStyle: 'default',
              clusterMarkers: true,
              size: { columns: 1, rows: 1 },
              eventFilters: { range: '30d', activityTypes: [ActivityTypes.Running] },
            },
            {
              type: TileTypes.Chart,
              order: 2,
              chartType: DASHBOARD_FORM_CHART_TYPE,
              dataType: 'Training Stress Score',
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
            },
            {
              type: TileTypes.Chart,
              order: 3,
              chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
              dataType: 'Training Stress Score',
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
            },
            {
              type: TileTypes.Chart,
              order: 4,
              chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
              dataType: 'Recovery Time',
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
            },
            {
              type: TileTypes.Chart,
              order: 5,
              chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE,
              dataType: 'SleepDuration',
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
            },
            {
              type: TileTypes.Chart,
              order: 6,
              chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
              name: 'Cycling Power Curve',
              dataType: 'Training Stress Score',
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
              eventFilters: { range: '1y', activityTypes: getDashboardPowerCurveActivityTypes('cycling') },
            },
          ],
        },
      },
    } as any;
    component.eventUser = { uid: 'event-owner' } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
      eventUser: {
        currentValue: component.eventUser,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
    expect(mockEventService.getEventSummariesBy.mock.calls.map(call => call[0].uid)).toEqual(['event-owner', 'event-owner']);
    expect(mockEventService.getEventSummariesBy.mock.calls[0][1]).toEqual([
      { fieldPath: 'startDate', opStr: '>=', value: nowMs - (90 * 24 * 60 * 60 * 1000) },
      { fieldPath: 'startDate', opStr: '<=', value: nowMs },
    ]);
    expect(mockEventService.getEventSummariesBy.mock.calls[1][1]).toEqual([
      { fieldPath: 'startDate', opStr: '>=', value: nowMs - (30 * 24 * 60 * 60 * 1000) },
      { fieldPath: 'startDate', opStr: '<=', value: nowMs },
    ]);
  });

  describe('shared tile event queries', () => {
    beforeEach(() => {
      buildDashboardTileViewModelsSpy.mockReturnValue([]);
      component.user = {
        uid: 'query-owner', settings: { dashboardSettings: { tiles: [
          { type: TileTypes.Chart, order: 0, chartType: ChartTypes.ColumnsVertical,
            eventFilters: { range: '1y', activityTypes: [ActivityTypes.Running] } },
          { type: TileTypes.Map, order: 1,
            eventFilters: { range: '1y', activityTypes: [ActivityTypes.Cycling] } },
        ] } },
      } as SummariesComponent['user'];
      component.eventUser = component.user;
    });

    it('shares one live subscription and one filtered event array across matching chart and map tiles', () => {
      const incoming$ = new Subject<EventInterface[]>();
      let subscriptions = 0;
      mockEventService.getEventSummariesBy.mockReturnValue(new Observable<EventInterface[]>(subscriber => {
        subscriptions++;

        return incoming$.subscribe(subscriber);
      }));
      const nowMs = 1800000000000;
      const now = vi.spyOn(Date, 'now').mockImplementation(() => nowMs + now.mock.calls.length);
      component['syncTileEventSubscriptions']();

      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledOnce();
      expect(subscriptions).toBe(1);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true });
      const event = { isMerge: false } as EventInterface;
      incoming$.next([event, { isMerge: true } as EventInterface]);
      expect(component['tileEventsByOrder'][0]).toEqual([event]);
      expect(component['tileEventsByOrder'][1]).toBe(component['tileEventsByOrder'][0]);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });
      expect(component.user.settings.dashboardSettings.tiles.map(tile => (tile as AppDashboardChartTileSettingsInterface).eventFilters.activityTypes))
        .toEqual([[ActivityTypes.Running], [ActivityTypes.Cycling]]);
    });

    it('re-reads a shared visible tile range once and updates both tiles without replacing their layout', async () => {
      const refresh = new DashboardRefresh();
      refresh.setOwner(component.user.uid);
      Object.assign(component, { dashboardRefresh: refresh });
      component.isOwnerDashboard = true;
      const layout = component.user.settings.dashboardSettings.tiles;
      const event = { isMerge: false, name: 'New activity' };
      mockEventService.getEventSummariesOnceByWithMeta = vi.fn(() => of({ events: [event], source: 'server' }));
      component['syncTileEventSubscriptions']();
      await refresh.start();
      expect(mockEventService.getEventSummariesOnceByWithMeta).toHaveBeenCalledOnce();
      expect(component['tileEventsByOrder'][0]).toEqual([event]);
      expect(component['tileEventsByOrder'][1]).toBe(component['tileEventsByOrder'][0]);
      expect(component.user.settings.dashboardSettings.tiles).toBe(layout);
      expect(refresh.state().status).toBe('fresh');
      (component.user as AppUserInterface).settings!.dashboardSettings!.hiddenSections = ['section:activityOverview', 'section:routesMaps'];
      expect(refresh.start()).toBeNull();
      expect(mockEventService.getEventSummariesOnceByWithMeta).toHaveBeenCalledOnce();
    });

    it('replays loaded events to a later matching tile without changing the original window', () => {
      const incoming$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValue(incoming$);
      const now = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
      component['syncTileEventSubscriptions']();
      const event = { isMerge: false } as EventInterface;
      incoming$.next([event]);
      now.mockReturnValue(1800000060000);
      component.user.settings.dashboardSettings.tiles.push({
        type: TileTypes.Map, order: 2, eventFilters: { range: '1y', activityTypes: [] },
      } as typeof component.user.settings.dashboardSettings.tiles[number]);
      component['syncTileEventSubscriptions']();

      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledOnce();
      expect(component['tileEventsByOrder'][2]).toBe(component['tileEventsByOrder'][0]);
      expect(component.tileEventLoadingByOrder[2]).toBe(false);
    });

    it.each([
      { change: 'replaced', newOrder: 0 },
      { change: 'replaced', newOrder: 3 },
      { change: 'changed range', newOrder: 0 },
      { change: 'changed range', newOrder: 3 },
    ] as const)(
      'refreshes the latest window when its final consumers are $change and the replacement has order $newOrder', ({ change, newOrder }) => {
        mockEventService.getEventSummariesBy.mockImplementation(() => new Subject<EventInterface[]>());
        component.user.settings.dashboardSettings.tiles.forEach((tile, index) => { tile.order = index + 1; });
        const now = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
        component['syncTileEventSubscriptions']();
        now.mockReturnValue(1800000060000);

        if (change === 'replaced') {
          component.user.settings.dashboardSettings.tiles = [
            { type: TileTypes.Chart, order: 1, chartType: DASHBOARD_FORM_CHART_TYPE },
            { type: TileTypes.Chart, order: 2, chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE },
          ] as typeof component.user.settings.dashboardSettings.tiles;
        } else {
          component.user.settings.dashboardSettings.tiles.forEach(tile => {
            (tile as AppDashboardChartTileSettingsInterface).eventFilters.range = '30d';
          });
        }

        component.user.settings.dashboardSettings.tiles.push({
          type: TileTypes.Map, order: newOrder, eventFilters: { range: '1y', activityTypes: [] },
        } as typeof component.user.settings.dashboardSettings.tiles[number]);
        component['syncTileEventSubscriptions']();

        const latestCall = mockEventService.getEventSummariesBy.mock.calls.filter(call => {
          const clauses = call[1] as Array<{ value: number }>;

          return clauses[1].value - clauses[0].value === 365 * 24 * 60 * 60 * 1000;
        }).at(-1);

        expect(latestCall?.[1]).toEqual([
          { fieldPath: 'startDate', opStr: '>=', value: 1800000060000 - 365 * 24 * 60 * 60 * 1000 },
          { fieldPath: 'startDate', opStr: '<=', value: 1800000060000 },
        ]);
      },
    );

    it('shares a synchronous startup failure across tiles and retries only on the next synchronization', () => {
      mockEventService.getEventSummariesBy.mockImplementation(() => { throw new Error('query startup failed'); });
      component['syncTileEventSubscriptions']();
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledOnce();
      expect(component['tileEventsByOrder']).toEqual({ 0: [], 1: [] });
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });

      const retry$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValue(retry$);
      component['syncTileEventSubscriptions']();
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true });
      retry$.next([]);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });
    });

    it('keeps a shared source alive until its final tile is removed and releases its replayed data', () => {
      const incoming$ = new Subject<EventInterface[]>();
      const teardown = vi.fn();
      mockEventService.getEventSummariesBy.mockReturnValue(new Observable<EventInterface[]>(subscriber => {
        const subscription = incoming$.subscribe(subscriber);

        return () => { subscription.unsubscribe(); teardown(); };
      }));
      component['syncTileEventSubscriptions']();
      incoming$.next([{ isMerge: false } as EventInterface]);
      const savedTiles = component.user.settings.dashboardSettings.tiles;
      component.user.settings.dashboardSettings.tiles = savedTiles.slice(1);
      component['syncTileEventSubscriptions']();
      expect(teardown).not.toHaveBeenCalled();
      expect(component['tileEventsByOrder'][0]).toBeUndefined();
      component.user.settings.dashboardSettings.tiles = [];
      component['syncTileEventSubscriptions']();
      expect(teardown).toHaveBeenCalledOnce();
      expect(component['tileEventQueries'].size).toBe(0);

      component.user.settings.dashboardSettings.tiles = savedTiles;
      component['syncTileEventSubscriptions']();
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(component['tileEventsByOrder']).toEqual({});
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true });
      fixture.destroy();
      expect(teardown).toHaveBeenCalledTimes(2);
      expect(component['tileEventQueries'].size).toBe(0);
    });

    it('keeps changed date windows independent without restarting their unchanged peers', () => {
      const latest$ = new Subject<EventInterface[]>();
      const shorter$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValueOnce(latest$).mockReturnValueOnce(shorter$);
      component['syncTileEventSubscriptions']();
      const event = { isMerge: false } as EventInterface;
      latest$.next([event]);
      (component.user.settings.dashboardSettings.tiles[0] as AppDashboardChartTileSettingsInterface).eventFilters.range = '30d';
      component['syncTileEventSubscriptions']();

      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(latest$.observed).toBe(true);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: false });
      expect(component['tileEventsByOrder'][0]).toBeUndefined();
      expect(component['tileEventsByOrder'][1]).toEqual([event]);
      shorter$.next([]);
      expect(component['tileEventsByOrder']).toEqual({ 0: [], 1: [event] });
    });

    it('refreshes a shared calendar query after a date boundary and reorder before adding a matching tile', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 9, 31, 12));
      component.user.settings.dashboardSettings.tiles.forEach(tile => {
        (tile as AppDashboardChartTileSettingsInterface).eventFilters.range = 'thisMonth';
      });
      const previous$ = new Subject<EventInterface[]>();
      const current$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValueOnce(previous$).mockReturnValueOnce(current$);
      component['syncTileEventSubscriptions']();
      previous$.next([{ isMerge: false } as EventInterface]);

      vi.setSystemTime(new Date(2026, 10, 1, 12));
      component.user.settings.dashboardSettings.tiles.forEach(tile => { tile.order = 1 - tile.order; });
      component['remapTileEventStateForOrderChange'](new Map([[0, 1], [1, 0]]));
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledOnce();
      component.user.settings.dashboardSettings.tiles.push({
        type: TileTypes.Map, order: 2, eventFilters: { range: 'thisMonth', activityTypes: [] },
      } as typeof component.user.settings.dashboardSettings.tiles[number]);
      component['syncTileEventSubscriptions']();

      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(previous$.observed).toBe(false);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true, 2: true });
      expect(mockEventService.getEventSummariesBy.mock.calls[1][1]).toEqual([
        { fieldPath: 'startDate', opStr: '>=', value: new Date(2026, 10, 1).getTime() },
        { fieldPath: 'startDate', opStr: '<=', value: new Date(2026, 10, 2).getTime() },
      ]);
      current$.next([]);
      expect(component['tileEventsByOrder'][0]).toBe(component['tileEventsByOrder'][2]);
      expect(component['tileEventsByOrder'][1]).toBe(component['tileEventsByOrder'][2]);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false, 2: false });
      expect(component['tileEventQueries'].size).toBe(1);
    });

    it('tears down the previous account and clears its values before loading the next account', () => {
      const previous$ = new Subject<EventInterface[]>();
      const next$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValueOnce(previous$).mockReturnValueOnce(next$);
      component['syncTileEventSubscriptions']();
      previous$.next([{ isMerge: false } as EventInterface]);
      component['tileEventAnchorEndMsByOrder'].set(0, 1700000000000);
      component.eventUser = { uid: 'next-account' } as SummariesComponent['eventUser'];
      component['syncTileEventSubscriptions']();

      expect(previous$.observed).toBe(false);
      expect(component['tileEventAnchorEndMsByOrder'].size).toBe(0);
      expect(mockEventService.getEventSummariesBy.mock.calls.map(call => call[0].uid)).toEqual(['query-owner', 'next-account']);
      expect(component['tileEventsByOrder']).toEqual({});
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true });
      previous$.next([{ isMerge: false } as EventInterface]);
      expect(component['tileEventsByOrder']).toEqual({});
      next$.next([]);
      expect(component['tileEventsByOrder']).toEqual({ 0: [], 1: [] });
    });

    it('shares matching historical windows while keeping the latest window independent', () => {
      const latest$ = new Subject<EventInterface[]>();
      const historical$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValueOnce(latest$).mockReturnValueOnce(historical$);
      component['syncTileEventSubscriptions']();
      component['tileEventAnchorEndMsByOrder'].set(0, 1700000000000);
      component['syncTileEventSubscriptions']();
      expect(latest$.observed).toBe(true);
      expect(historical$.observed).toBe(true);
      component['tileEventAnchorEndMsByOrder'].set(1, 1700000000000);
      component['syncTileEventSubscriptions']();
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(latest$.observed).toBe(false);
      historical$.next([]);
      expect(component['tileEventsByOrder'][1]).toBe(component['tileEventsByOrder'][0]);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });
    });

    it('reports errors to all consumers and reconnects once when subscriptions are synchronized again', () => {
      const failed$ = new Subject<EventInterface[]>();
      const retry$ = new Subject<EventInterface[]>();
      mockEventService.getEventSummariesBy.mockReturnValueOnce(failed$).mockReturnValueOnce(retry$);
      component['syncTileEventSubscriptions']();
      failed$.error(new Error('offline'));
      expect(component['tileEventsByOrder']).toEqual({ 0: [], 1: [] });
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });
      component['syncTileEventSubscriptions']();
      expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: true, 1: true });
      retry$.next([]);
      expect(component.tileEventLoadingByOrder).toEqual({ 0: false, 1: false });
    });
  });

  it('should maintain independent tile event loading states and pass per-tile events into the builder', async () => {
    const customEventsSubject = new Subject<any[]>();
    const mapEventsSubject = new Subject<any[]>();
    const customEvent = { id: 'custom-1', isMerge: false };
    const mergedEvent = { id: 'merged-1', isMerge: true };
    const mapEvent = { id: 'map-1', isMerge: false };
    mockEventService.getEventSummariesBy
      .mockReturnValueOnce(customEventsSubject.asObservable())
      .mockReturnValueOnce(mapEventsSubject.asObservable());
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [
            {
              type: TileTypes.Chart,
              order: 0,
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              size: { columns: 1, rows: 1 },
              eventFilters: { range: '90d', activityTypes: [] },
            },
            {
              type: TileTypes.Map,
              order: 1,
              mapStyle: 'default',
              clusterMarkers: true,
              size: { columns: 1, rows: 1 },
              eventFilters: { range: '30d', activityTypes: [] },
            },
          ],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(component.tileEventLoadingByOrder[0]).toBe(true);
    expect(component.tileEventLoadingByOrder[1]).toBe(true);

    customEventsSubject.next([customEvent, mergedEvent]);
    await flushDashboardFrame();

    expect(component.tileEventLoadingByOrder[0]).toBe(false);
    expect(component.tileEventLoadingByOrder[1]).toBe(true);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      tileEventsByOrder: {
        0: [customEvent],
      },
    }));

    mapEventsSubject.next([mapEvent]);
    await flushDashboardFrame();

    expect(component.tileEventLoadingByOrder[1]).toBe(false);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      tileEventsByOrder: {
        0: [customEvent],
        1: [mapEvent],
      },
    }));
  });

  it('should load route preview maps from route previews without event subscriptions', async () => {
    const routePreviewsSubject = new Subject<any[]>();

    const previewRoute = {
      id: 'route-1',
      preview: {
        version: 1,
        encoding: 'polyline5',
        precision: 5,
        sourcePointCount: 2,
        pointCount: 2,
        segments: [{
          sourcePointCount: 2,
          pointCount: 2,
          encodedPolyline: '_p~iF~ps|U_ulLnnqC',
        }],
      },
    };

    mockRouteService.watchRecentRoutePreviews.mockReturnValueOnce(routePreviewsSubject.asObservable());
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'viewer-user',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Map,
            order: 0,
            name: 'Routes',
            mapSource: 'routes',
            mapStyle: 'default',
            clusterMarkers: false,
            showHeatMap: false,
            size: { columns: 2, rows: 2 },
            eventFilters: { range: '90d', activityTypes: [ActivityTypes.Running] },
          }],
        },
      },
    } as any;
    component.eventUser = { uid: 'route-owner' } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
      eventUser: {
        currentValue: component.eventUser,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
    expect(mockRouteService.watchRecentRoutePreviews).toHaveBeenCalledWith(component.eventUser, 50);
    expect(component.routePreviewLoading).toBe(true);
    expect(component.isTileLoading({
      type: TileTypes.Map,
      order: 0,
      mapSource: 'routes',
    } as any)).toBe(true);

    routePreviewsSubject.next([previewRoute]);
    await flushDashboardFrame();

    expect(component.routePreviewLoading).toBe(false);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      tileEventsByOrder: {},
      routePreviews: [previewRoute],
    }));
  });

  it('should not drive derived tile loading from table loading state', () => {
    component.isLoading = true;
    (component as any).derivedMetricsHydrated = true;
    component.tileEventLoadingByOrder[0] = true;

    expect(component.isTileLoading({
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
    } as any)).toBe(true);
    expect(component.isTileLoading({
      type: TileTypes.Chart,
      order: 1,
      chartType: DASHBOARD_FORM_CHART_TYPE,
    } as any)).toBe(false);
    expect(component.isTileLoading({
      type: TileTypes.Chart,
      order: 2,
      chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
    } as any)).toBe(false);
  });

  it('should show KPI loading until derived metrics hydrate', () => {
    const kpiTile = {
      type: TileTypes.Chart,
      order: 2,
      chartType: DASHBOARD_ACWR_KPI_CHART_TYPE,
    } as any;

    (component as any).derivedMetricsHydrated = false;
    expect(component.isTileLoading(kpiTile)).toBe(true);

    (component as any).derivedMetricsHydrated = true;
    expect(component.isTileLoading(kpiTile)).toBe(false);
  });

  it('should navigate duration tile event windows transiently without persisting filters', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            eventFilters: { range: '14d', activityTypes: [] },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    mockEventService.getEventSummariesBy.mockClear();

    expect(component.canNavigateTileEventsNewer({ type: TileTypes.Chart, order: 0 } as any)).toBe(false);

    component.onTileEventFilterNavigate(0, 'older');

    expect(component.canNavigateTileEventsNewer({ type: TileTypes.Chart, order: 0 } as any)).toBe(true);
    expect(component.user.settings.dashboardSettings.tiles[0].eventFilters).toEqual({ range: '14d', activityTypes: [] });
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    expect(mockEventService.getEventSummariesBy).toHaveBeenLastCalledWith(
      component.user,
      [
        { fieldPath: 'startDate', opStr: '>=', value: nowMs - (2 * fourteenDaysMs) },
        { fieldPath: 'startDate', opStr: '<=', value: nowMs - fourteenDaysMs },
      ],
      'startDate',
      false,
      0,
    );

    mockEventService.getEventSummariesBy.mockClear();
    component.onTileEventFilterNavigate(0, 'newer');

    expect(component.canNavigateTileEventsNewer({ type: TileTypes.Chart, order: 0 } as any)).toBe(false);
    expect(component.user.settings.dashboardSettings.tiles[0].eventFilters).toEqual({ range: '14d', activityTypes: [] });
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    expect(mockEventService.getEventSummariesBy).toHaveBeenLastCalledWith(
      component.user,
      [
        { fieldPath: 'startDate', opStr: '>=', value: nowMs - fourteenDaysMs },
        { fieldPath: 'startDate', opStr: '<=', value: nowMs },
      ],
      'startDate',
      false,
      0,
    );
  });

  it('should keep latest duration tile event listeners stable across repeated syncs', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    const incoming$ = new Subject<EventInterface[]>();
    mockEventService.getEventSummariesBy.mockReturnValue(incoming$);
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            eventFilters: { range: '90d', activityTypes: [] },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(1);

    mockEventService.getEventSummariesBy.mockClear();
    vi.setSystemTime(new Date(nowMs + 1000));
    (component as any).syncTileEventSubscriptions();

    expect(component.canNavigateTileEventsNewer({ type: TileTypes.Chart, order: 0 } as any)).toBe(false);
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
  });

  it('should require confirmation before switching a tile event range to all', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            eventFilters: { range: '90d', activityTypes: [] },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    mockEventService.getEventSummariesBy.mockClear();
    mockDialog.open.mockReturnValueOnce({ afterClosed: () => of(false) });

    await component.onTileEventFilterRangeChange(0, 'all');

    expect(mockDialog.open).toHaveBeenCalledTimes(1);
    expect(component.user.settings.dashboardSettings.tiles[0].eventFilters.range).toBe('90d');
    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();

    mockDialog.open.mockReturnValueOnce({ afterClosed: () => of(true) });

    await component.onTileEventFilterRangeChange(0, 'all');

    expect(component.user.settings.dashboardSettings.tiles[0].eventFilters).toEqual({ range: 'all', activityTypes: [] });
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
    expect(mockEventService.getEventSummariesBy).toHaveBeenLastCalledWith(component.user, [], 'startDate', false, 0);
  });

  it('should switch Power Curve ranges without a query or all-range confirmation', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            name: 'Running Power Curve',
            chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            eventFilters: { range: '1y', activityTypes: [ActivityTypes.Cycling, ActivityTypes.Running] },
          }],
        },
      },
    } as any;

    await component.onTileEventFilterRangeChange(0, 'all');

    expect(mockDialog.open).not.toHaveBeenCalled();
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
    expect(component.user.settings.dashboardSettings.tiles[0].eventFilters).toEqual({
      range: 'all',
      activityTypes: getDashboardPowerCurveActivityTypes('running'),
    });
  });

  it.each([false, true])('saves only the Calendar mode, restoring the previous setting on failure (%s)', fails => {
    component.user = { uid: 'user-1', settings: { dashboardSettings: { tiles: [{ type: TileTypes.Chart,
      order: 0, chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE, size: { columns: 4, rows: 2 },
      displaySettings: { calendarView: 'month' } }] } } } as any;
    component.showActions = true;
    component.tiles = [{ ...component.user.settings.dashboardSettings.tiles[0], kind: 'chart' }] as any;
    let settle!: () => void;

    const save = vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save').mockImplementation(() => new Promise((resolve, reject) => {
      settle = () => fails ? reject(new Error('Conflict')) : resolve();
    }));

    const changing = component.onCalendarViewChange(0, '30d');
    expect(component.tiles[0].displaySettings.calendarView).toBe('30d');
    expect(component.calendarSavingOrders.has(0)).toBe(true);
    void component.onCalendarViewChange(0, 'month');
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][2]).toEqual({ tiles: [{ ...component.user.settings.dashboardSettings.tiles[0], displaySettings: { calendarView: '30d' } }] });

    if (fails) component.tiles[0] = { ...component.tiles[0], name: 'Updated while saving' };
    settle();

    return changing.then(() => {
      expect(component.tiles[0].displaySettings.calendarView).toBe(fails ? 'month' : '30d');

      if (fails) expect(component.tiles[0].name).toBe('Updated while saving');
      expect(component.user.settings.dashboardSettings.tiles[0].displaySettings.calendarView).toBe(fails ? 'month' : '30d');
      expect(component.calendarSavingOrders.size).toBe(0);
    });
  });

  it('fences pending Calendar saves across account changes without unlocking the new owner save', async () => {
    const owner = (uid: string) => ({ uid, settings: { dashboardSettings: { calendarDayContextLayoutVersion: 1,
      tiles: [{ type: TileTypes.Chart, order: 0, chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
        size: { columns: 4, rows: 1 }, displaySettings: { calendarView: 'month' } }] } } }) as any;

    component.user = owner('user-1');
    component.showActions = true;
    component.tiles = [{ ...component.user.settings.dashboardSettings.tiles[0], kind: 'chart' }] as any;
    const completions: (() => void)[] = [];
    vi.spyOn(TestBed.inject(DashboardConfigurationService), 'save')
      .mockImplementation(() => new Promise(resolve => completions.push(resolve)));
    vi.spyOn(component, 'unsubscribeAndCreateCharts').mockResolvedValue(undefined);
    const first = component.onCalendarViewChange(0, '30d');
    const previous = component.user;
    component.user = owner('user-2');
    await component.ngOnChanges({ user: { previousValue: previous, currentValue: component.user,
      firstChange: false, isFirstChange: () => false } });
    component.tiles = [{ ...component.user.settings.dashboardSettings.tiles[0], kind: 'chart' }] as any;
    const second = component.onCalendarViewChange(0, '30d');
    completions[0]();
    await first;
    expect(component.calendarSavingOrders.has(0)).toBe(true);
    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings.calendarView).toBe('month');
    expect(TestBed.inject(AppHapticsService).success).not.toHaveBeenCalled();
    completions[1]();
    await second;
    expect(component.calendarSavingOrders.size).toBe(0);
    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings.calendarView).toBe('30d');
    expect(TestBed.inject(AppHapticsService).success).toHaveBeenCalledOnce();
  });

  it('should persist derived chart range changes on the owning tile', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: DASHBOARD_INTENSITY_DISTRIBUTION_CHART_TYPE,
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            displaySettings: { derivedChartRange: '1y' },
          }],
        },
      },
    } as any;

    await component.onTileDerivedChartRangeChange(0, '12w');

    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings).toEqual({
      derivedChartRange: '12w',
    });
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
  });

  it('should persist Form/TSS timeline window changes on the owning tile', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: DASHBOARD_FORM_CHART_TYPE,
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            displaySettings: { formTimelineWindow: 'w' },
          }],
        },
      },
    } as any;

    await component.onTileFormTimelineWindowChange(0, 'm');

    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings).toEqual({
      formTimelineWindow: 'm',
    });
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
  });

  it('should persist Power Curve compare mode changes on the owning tile', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: DASHBOARD_POWER_CURVE_CHART_TYPE,
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            displaySettings: { powerCurveCompareMode: 'latest' },
          }],
        },
      },
    } as any;

    await component.onTilePowerCurveCompareModeChange(0, 'best30d');

    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings).toEqual({
      powerCurveCompareMode: 'best30d',
    });
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
  });

  it('should rollback tile display settings when persistence fails', async () => {
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('persist failed'));
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: DASHBOARD_EFFICIENCY_TREND_CHART_TYPE,
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
            displaySettings: { derivedChartRange: '8w' },
          }],
        },
      },
    } as any;

    await component.onTileDerivedChartRangeChange(0, 'all');

    expect(component.user.settings.dashboardSettings.tiles[0].displaySettings).toEqual({
      derivedChartRange: '8w',
    });
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[SummariesComponent] Failed to persist dashboard tile display settings',
      expect.any(Error),
    );
  });

  it('should keep sleep listening independent from dashboard event date filters', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'SleepTrend',
            dataType: 'SleepDuration',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 2, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(component.sleepTrendRange).toBe('14d');
    expect(component.sleepTrendWindowLabel).toBe('Last 14 days');
    expect(mockSleepService.watchForDashboard).toHaveBeenCalledWith('user-1', nowMs - fourteenDaysMs, nowMs);

    expect(mockSleepService.watchForDashboard).toHaveBeenCalledTimes(2);
  });

  it('should persist sleep range changes and reset the listener to the latest selected window', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '14d' },
          tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_SLEEP_TREND_CHART_TYPE }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    mockSleepService.watchForDashboard.mockClear();

    await component.onSleepTrendRangeChange('30d');

    expect(component.user.settings.dashboardSettings.sleepTrend.range).toBe('30d');
    expect(component.sleepTrendRange).toBe('30d');
    expect(component.sleepTrendWindowLabel).toBe('Last 30 days');
    expectDashboardSettingsWrite(component.user, {
      sleepTrend: component.user.settings.dashboardSettings.sleepTrend,
    });
    expect(mockSleepService.watchForDashboard).toHaveBeenCalledWith('user-1', nowMs - thirtyDaysMs, nowMs);
  });

  it('should refresh sleep listening when a user input refresh changes only the sleep trend range', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);

    const originalUser = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '14d' },
          tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_SLEEP_TREND_CHART_TYPE }],
        },
      },
    } as any;

    component.user = originalUser;

    await component.ngOnChanges({
      user: {
        currentValue: originalUser,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    mockSleepService.watchForDashboard.mockClear();
    buildDashboardTileViewModelsSpy.mockClear();

    const refreshedUser = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '30d' },
          tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_SLEEP_TREND_CHART_TYPE }],
        },
      },
    } as any;

    component.user = refreshedUser;

    await component.ngOnChanges({
      user: {
        currentValue: refreshedUser,
        previousValue: originalUser,
        firstChange: false,
        isFirstChange: () => false,
      },
    });

    expect(component.sleepTrendRange).toBe('30d');
    expect(mockSleepService.watchForDashboard).toHaveBeenCalledWith('user-1', nowMs - thirtyDaysMs, nowMs);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalled();
  });

  it('should page sleep windows by the selected range and cap newer navigation at latest', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '14d' },
          tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_SLEEP_TREND_CHART_TYPE }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    mockSleepService.watchForDashboard.mockClear();

    component.onSleepTrendNavigate('older');

    expect(component.sleepTrendCanNavigateNewer).toBe(true);
    expect(mockSleepService.watchForDashboard).toHaveBeenLastCalledWith(
      'user-1',
      nowMs - (2 * fourteenDaysMs),
      nowMs - fourteenDaysMs,
    );

    component.onSleepTrendNavigate('newer');

    expect(component.sleepTrendCanNavigateNewer).toBe(false);
    expect(component.sleepTrendWindowLabel).toBe('Last 14 days');
    expect(mockSleepService.watchForDashboard).toHaveBeenLastCalledWith(
      'user-1',
      nowMs - fourteenDaysMs,
      nowMs,
    );
  });

  it('should rebuild sleep tiles when paging to a window with the same session array', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    const sleepStreams: Array<Subject<any[]>> = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    mockSleepService.watchForDashboard.mockImplementation(() => {
      const stream = new Subject<any[]>();
      sleepStreams.push(stream);

      return stream.asObservable();
    });
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '14d' },
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'SleepTrend',
            dataType: 'SleepDuration',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 2, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });
    buildDashboardTileViewModelsSpy.mockClear();

    component.onSleepTrendNavigate('older');
    sleepStreams[2].next([]);
    await flushDashboardFrame();

    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledTimes(1);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledWith(expect.objectContaining({
      sleepSessions: [],
      sleepTrendWindow: {
        range: '14d',
        startMs: nowMs - (2 * fourteenDaysMs),
        endMs: nowMs - fourteenDaysMs,
      },
    }));
  });

  it('keeps readiness sleep evidence on the current window while the Sleep tile pages backward', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const sleepStreams: Array<{ startMs: number; endMs: number; stream: Subject<any[]> }> = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    mockSleepService.watchForDashboard.mockImplementation((_uid, startMs, endMs) => {
      const stream = new Subject<any[]>();
      sleepStreams.push({ startMs, endMs, stream });

      return stream.asObservable();
    });
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '14d' },
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: DASHBOARD_SLEEP_TREND_CHART_TYPE,
            dataType: 'SleepDuration',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 2, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    const readinessStream = sleepStreams.find(({ startMs, endMs }) => (
      endMs === Number.MAX_SAFE_INTEGER
      && startMs === nowMs - (60 * dayMs)
    ));

    expect(readinessStream).toBeTruthy();
    readinessStream?.stream.next([{ id: 'current-sleep' }]);
    buildDashboardTileViewModelsSpy.mockClear();

    component.onSleepTrendNavigate('older');
    const historicalStream = sleepStreams.at(-1);
    historicalStream?.stream.next([{ id: 'historical-sleep' }]);
    await flushDashboardFrame();

    expect(mockSleepService.watchForDashboard).toHaveBeenCalledTimes(3);
    expect(buildDashboardTileViewModelsSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      sleepSessions: [{ id: 'historical-sleep' }],
    }));
  });

  it('rebuilds readiness at time-only boundaries and keeps scheduling remaining transitions', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    (component as any).readinessSleepSessions = [
      {
        id: 'current-sleep',
        sleepDate: '2026-04-30',
        startTimeMs: nowMs - (8 * 60 * 60 * 1000),
        endTimeMs: nowMs,
        durationSeconds: 8 * 60 * 60,
        isNap: false,
        source: { provider: 'GarminAPI', sourceSessionKey: 'current-sleep' },
      },
      {
        id: 'future-sleep',
        sleepDate: '2026-04-30',
        startTimeMs: nowMs - (8 * 60 * 60 * 1000) + 1_000,
        endTimeMs: nowMs + 1_000,
        durationSeconds: 8 * 60 * 60,
        isNap: false,
        source: { provider: 'GarminAPI', sourceSessionKey: 'future-sleep' },
      },
    ];
    const rebuildSpy = vi.spyOn(component as any, 'rebuildTilesFromCurrentState').mockResolvedValue(undefined);

    (component as any).updateReadinessSleepRefreshTimer();
    expect((component as any).readinessSleepRefreshTimeoutHandle).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1_050);

    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect((component as any).readinessSleepRefreshTimeoutHandle).not.toBeNull();
  });

  it('should treat the 1y sleep range as a bounded pageable window', async () => {
    const nowMs = Date.UTC(2026, 3, 30, 12, 0, 0);
    const yearMs = 365 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          sleepTrend: { range: '1y' },
          tiles: [{ type: TileTypes.Chart, chartType: SpecialCharts.DASHBOARD_SLEEP_TREND_CHART_TYPE }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    expect(component.sleepTrendRange).toBe('1y');
    expect(component.sleepTrendWindowLabel).toBe('Last 1 year');
    expect(component.sleepTrendCanNavigateOlder).toBe(true);
    expect(mockSleepService.watchForDashboard).toHaveBeenCalledWith(
      'user-1',
      nowMs - yearMs,
      nowMs,
    );

    mockSleepService.watchForDashboard.mockClear();
    component.onSleepTrendNavigate('older');

    expect(component.sleepTrendCanNavigateNewer).toBe(true);
    expect(component.sleepTrendWindowLabel).toContain('2024');
    expect(component.sleepTrendWindowLabel).toContain('2025');
    expect(mockSleepService.watchForDashboard).toHaveBeenLastCalledWith(
      'user-1',
      nowMs - (2 * yearMs),
      nowMs - yearMs,
    );
  });

  it('should rebuild tiles when dashboard settings mutate in place', async () => {
    const initialTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.IntensityZones,
      data: [],
      timeInterval: TimeIntervals.Auto,
      size: { columns: 1, rows: 1 },
    }];

    const updatedTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];

    buildDashboardTileViewModelsSpy
      .mockReturnValueOnce(initialTiles)
      .mockReturnValueOnce(updatedTiles);

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.IntensityZones,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.ActivityType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    component.user.settings.dashboardSettings.tiles[0].chartType = ChartTypes.ColumnsVertical;
    component.ngDoCheck();
    await Promise.resolve();

    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledTimes(2);
    expect((component.tiles[0] as any).chartType).toBe(ChartTypes.ColumnsVertical);
  });

  it('should not rebuild tiles during ngDoCheck when the tile snapshot is unchanged', async () => {
    const builtTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];

    buildDashboardTileViewModelsSpy.mockReturnValue(builtTiles);

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.ActivityType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    component.ngDoCheck();

    expect(buildDashboardTileViewModelsSpy).toHaveBeenCalledTimes(1);
  });

  it('should snapshot tile event filter activity arrays without retaining mutable references', () => {
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: ChartTypes.ColumnsVertical,
            dataType: DataAscent.type,
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.ActivityType,
            size: { columns: 1, rows: 1 },
            eventFilters: {
              range: '90d',
              activityTypes: [],
            },
          }],
        },
      },
    } as any;

    const snapshot = (component as any).getDashboardTileSettingsSnapshot();
    component.user.settings.dashboardSettings.tiles[0].eventFilters.activityTypes.push(ActivityTypes.Running);

    expect(snapshot[0].eventFilters.activityTypes).toEqual([]);
    expect((component as any).getDashboardTileSettingsSnapshot()[0].eventFilters.activityTypes).toEqual([ActivityTypes.Running]);
  });

  it('should show a warning banner and force retry when derived metrics fail for a form tile', () => {
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'Form',
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;
    (component as any).derivedMetricsHydrated = true;
    (component as any).derivedFormStatus = 'failed';
    (component as any).derivedRecoveryNowStatus = 'ready';
    (component as any).refreshDerivedMetricsBannerState();

    expect(component.derivedMetricsBanner?.type).toBe('warning');
    expect(component.derivedMetricsBanner?.showRetry).toBe(true);

    component.retryDerivedMetricsRebuild();

    expect(mockDashboardDerivedMetricsService.ensureForDashboard).toHaveBeenLastCalledWith(
      component.user,
      expect.objectContaining({
        formStatus: 'failed',
        recoveryNowStatus: 'ready',
      }),
      expect.objectContaining({
        force: true,
        metricKinds: expect.arrayContaining(['form']),
      }),
    );
  });

  it('should show a pending banner while derived metrics are stale', () => {
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'Form',
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;
    (component as any).derivedMetricsHydrated = true;
    (component as any).derivedFormStatus = 'stale';
    (component as any).derivedRecoveryNowStatus = 'ready';
    (component as any).refreshDerivedMetricsBannerState();

    expect(component.derivedMetricsBanner?.type).toBe('pending');
    expect(component.derivedMetricsBanner?.title).toBe('Updating your dashboard…');
    expect(component.derivedMetricsBanner?.description).toContain('You can keep browsing');
    expect(component.derivedMetricsBanner?.showRetry).toBe(false);

    fixture.detectChanges();
    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const status = nativeElement.querySelector('.dashboard-summary-status');
    const surface = status?.closest('.dashboard-today-surface');
    const today = nativeElement.querySelector('.dashboard-current-state-row');
    expect(status).not.toBeNull();
    expect(surface).not.toBeNull();
    expect(status?.nextElementSibling).toBe(today?.closest('app-dashboard-today'));
    expect(nativeElement.querySelector('.derived-metrics-banner')).toBeNull();
  });

  it('should show building status in the stable header before first derived hydration completes', () => {
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'Form',
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
          }],
        },
      },
    } as any;
    (component as any).derivedMetricsHydrated = false;
    (component as any).derivedFormStatus = 'missing';
    (component as any).refreshDerivedMetricsBannerState();

    expect(component.derivedMetricsBanner?.type).toBe('pending');
    expect(component.derivedMetricsBanner?.title).toBe('Preparing your dashboard…');
  });

  it('leaves unfinished chart loading on the tile once Today is ready', () => {
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [{
            type: TileTypes.Chart,
            order: 0,
            chartType: 'Form',
            dataType: 'Training Stress Score',
            dataValueType: ChartDataValueTypes.Total,
            dataCategoryType: ChartDataCategoryTypes.DateType,
            size: { columns: 1, rows: 1 },
          }],
          showTodaySummary: true,
        },
      },
    } as any;
    component.showTodaySummary = true;
    component.dashboardTodayReadiness = {
      ...component.dashboardTodayReadiness,
      loading: false,
      label: 'Ready',
      scoreText: '75/100',
    };
    (component as any).derivedFormStatus = 'stale';
    (component as any).derivedFormNowStatus = 'ready';
    (component as any).derivedRampRateStatus = 'ready';

    (component as any).refreshDerivedMetricsBannerState();

    expect(component.derivedMetricsBanner).toBeNull();
  });

  it('ignores the optional recovery status unless Today is showing an active estimate', () => {
    const nowMs = Date.UTC(2026, 6, 18, 12);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowMs));
    component.user = {
      settings: { dashboardSettings: { tiles: [], showTodaySummary: true } },
    } as any;
    component.showTodaySummary = true;
    (component as any).derivedFormStatus = 'ready';
    (component as any).derivedFormNowStatus = 'ready';
    (component as any).derivedRampRateStatus = 'ready';
    (component as any).derivedRecoveryNowStatus = 'failed';

    (component as any).refreshDerivedMetricsBannerState();
    expect(component.derivedMetricsBanner).toBeNull();

    (component.user as any).settings.dashboardSettings.tiles = [{
      type: TileTypes.Chart,
      chartType: DASHBOARD_RECOVERY_NOW_CHART_TYPE,
    }];
    (component as any).refreshDerivedMetricsBannerState();
    expect(component.derivedMetricsBanner?.type).toBe('warning');

    (component.user as any).settings.dashboardSettings.tiles = [];
    (component as any).derivedRecoveryNowContext = {
      totalSeconds: 3_600,
      endTimeMs: nowMs - 7_200_000,
    };
    (component as any).refreshDerivedMetricsBannerState();
    expect(component.derivedMetricsBanner).toBeNull();

    (component as any).derivedRecoveryNowContext = { totalSeconds: 3_600, endTimeMs: nowMs };
    (component as any).refreshDerivedMetricsBannerState();
    expect(component.derivedMetricsBanner).toBeNull();

    component.user.settings.dashboardSettings.today = component.todaySettings = { ...component.todaySettings, recovery: true };
    (component as any).refreshDerivedMetricsBannerState();
    expect(component.derivedMetricsBanner?.type).toBe('warning');
  });

  it('should remove tiles that are no longer returned by the tile builder', async () => {
    const initialTiles = [{
      type: TileTypes.Chart,
      order: 0,
      chartType: ChartTypes.ColumnsVertical,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }, {
      type: TileTypes.Chart,
      order: 1,
      chartType: ChartTypes.ColumnsHorizontal,
      data: [],
      timeInterval: TimeIntervals.Daily,
      size: { columns: 1, rows: 1 },
    }];

    const updatedTiles = [initialTiles[0]];

    buildDashboardTileViewModelsSpy
      .mockReturnValueOnce(initialTiles)
      .mockReturnValueOnce(updatedTiles);

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [
            {
              type: TileTypes.Chart,
              order: 0,
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.ActivityType,
              size: { columns: 1, rows: 1 },
            },
            {
              type: TileTypes.Chart,
              order: 1,
              chartType: ChartTypes.ColumnsHorizontal,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.ActivityType,
              size: { columns: 1, rows: 1 },
            },
          ],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    component.user.settings.dashboardSettings.tiles.pop();
    component.ngDoCheck();
    await Promise.resolve();

    expect(component.tiles).toHaveLength(1);
    expect((component.tiles[0] as any).order).toBe(0);
  });

  it('should build stable trackBy keys for chart and map tiles', () => {
    const chartKey = component.trackByTile(0, {
      type: TileTypes.Chart,
      order: 2,
      name: 'Distance',
      chartType: ChartTypes.ColumnsVertical,
      dataCategoryType: ChartDataCategoryTypes.DateType,
      dataValueType: ChartDataValueTypes.Total,
      timeInterval: TimeIntervals.Monthly,
      data: [],
      size: { columns: 1, rows: 1 },
    } as any);

    const mapKey = component.trackByTile(1, {
      type: TileTypes.Map,
      order: 3,
      name: 'Map',
      clusterMarkers: true,
      showRouteEndpointMarkers: false,
      mapTheme: 'normal',
      mapStyle: 'streets',
      showHeatMap: false,
      events: [],
      size: { columns: 2, rows: 1 },
    } as any);

    const routeMapKey = component.trackByTile(2, {
      type: TileTypes.Map,
      order: 4,
      name: 'Routes',
      clusterMarkers: false,
      showRouteEndpointMarkers: true,
      mapTheme: 'normal',
      mapStyle: 'default',
      mapSource: 'routes',
      showHeatMap: false,
      routePreviews: [{ id: 'route-1' }, { id: 'route-2' }],
      size: { columns: 1, rows: 1 },
    } as any);

    expect(chartKey).toBe(`${ChartTypes.ColumnsVertical}${ChartDataCategoryTypes.DateType}${ChartDataValueTypes.Total}Distance2${TimeIntervals.Monthly}`);
    expect(mapKey).toBe('truefalsenormalstreetseventsMap3false0');
    expect(routeMapKey).toBe('falsetruenormaldefaultroutesRoutes4false2');
  });

  it('should enable desktop drag only when width, fine pointer, and hover are all available', () => {
    const mediaMatches = {
      '(min-width: 960px)': true,
      '(pointer: fine)': true,
      '(hover: hover)': true,
    };

    vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
      matches: !!mediaMatches[query],
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    component.showActions = true;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDistance.type },
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type },
    ] as any;

    (component as any).updateDesktopTileDragCapability();
    expect(component.desktopTileDragEnabled).toBe(true);

    mediaMatches['(hover: hover)'] = false;
    (component as any).updateDesktopTileDragCapability();
    expect(component.desktopTileDragEnabled).toBe(false);
  });

  it('should reorder and persist dashboard tiles on valid drop', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [
            { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDistance.type },
            { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDistance.type } as any,
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type } as any,
    ];

    mockEventService.getEventSummariesBy.mockClear();
    buildDashboardTileViewModelsSpy.mockClear();
    await component.onTilesDrop({ previousIndex: 0, currentIndex: 1 } as any, 'activityOverview');

    expect(component.user.settings.dashboardSettings.tiles[0].dataType).toBe(DataDuration.type);
    expect(component.user.settings.dashboardSettings.tiles[1].dataType).toBe(DataDistance.type);
    expect(component.user.settings.dashboardSettings.tiles[0].order).toBe(0);
    expect(component.user.settings.dashboardSettings.tiles[1].order).toBe(1);
    expect(component.tiles[0].dataType).toBe(DataDuration.type);
    expect(component.tiles[1].dataType).toBe(DataDistance.type);
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
    expect(buildDashboardTileViewModelsSpy).not.toHaveBeenCalled();

    const previousUser = component.user;
    const echoedUser = JSON.parse(JSON.stringify(previousUser));
    component.user = echoedUser;
    mockEventService.getEventSummariesBy.mockClear();
    buildDashboardTileViewModelsSpy.mockClear();

    await component.ngOnChanges({
      user: {
        currentValue: echoedUser,
        previousValue: previousUser,
        firstChange: false,
        isFirstChange: () => false,
      },
    });

    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
    expect(buildDashboardTileViewModelsSpy).not.toHaveBeenCalled();
  });

  it('should reorder and persist KPI tiles from the drop event without live sort mutation', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    component.user = {
      uid: 'user-1',
      settings: {
        dashboardSettings: {
          tiles: [
            { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: DASHBOARD_ACWR_KPI_CHART_TYPE },
            { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: DASHBOARD_RAMP_RATE_KPI_CHART_TYPE },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: DASHBOARD_ACWR_KPI_CHART_TYPE } as any,
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: DASHBOARD_RAMP_RATE_KPI_CHART_TYPE } as any,
    ];

    mockEventService.getEventSummariesBy.mockClear();
    buildDashboardTileViewModelsSpy.mockClear();
    await component.onKpiTilesDrop({ previousIndex: 0, currentIndex: 1 } as any);

    expect(component.user.settings.dashboardSettings.tiles[0].chartType).toBe(DASHBOARD_RAMP_RATE_KPI_CHART_TYPE);
    expect(component.user.settings.dashboardSettings.tiles[1].chartType).toBe(DASHBOARD_ACWR_KPI_CHART_TYPE);
    expect(component.user.settings.dashboardSettings.tiles[0].order).toBe(0);
    expect(component.user.settings.dashboardSettings.tiles[1].order).toBe(1);
    expect(component.tiles[0].chartType).toBe(DASHBOARD_RAMP_RATE_KPI_CHART_TYPE);
    expect(component.tiles[1].chartType).toBe(DASHBOARD_ACWR_KPI_CHART_TYPE);
    expectDashboardSettingsWrite(component.user, {
      tiles: component.user.settings.dashboardSettings.tiles,
    });
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
    expect(buildDashboardTileViewModelsSpy).not.toHaveBeenCalled();
  });

  it('should remap per-order tile event state after dashboard tile reorder without refetching', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [
            {
              type: TileTypes.Chart,
              order: 0,
              size: { columns: 1, rows: 1 },
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              eventFilters: { range: '14d', activityTypes: [] },
            },
            {
              type: TileTypes.Chart,
              order: 1,
              size: { columns: 1, rows: 1 },
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataDuration.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              eventFilters: { range: '30d', activityTypes: [] },
            },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataAscent.type } as any,
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type } as any,
    ];
    (component as any).tileEventsByOrder = {
      0: [{ id: 'old-chart-event' }],
      1: [{ id: 'old-map-event' }],
    };
    component.tileEventLoadingByOrder = {
      0: false,
      1: true,
    };
    const firstSubscription = new Subscription();
    const secondSubscription = new Subscription();
    const firstUnsubscribeSpy = vi.spyOn(firstSubscription, 'unsubscribe');
    const secondUnsubscribeSpy = vi.spyOn(secondSubscription, 'unsubscribe');
    (component as any).tileEventSubscriptions = new Map([
      [0, firstSubscription],
      [1, secondSubscription],
    ]);

    mockEventService.getEventSummariesBy.mockClear();
    await component.onTilesDrop({ previousIndex: 0, currentIndex: 1 } as any, 'activityOverview');

    expect((component as any).tileEventsByOrder).toEqual({
      0: [{ id: 'old-map-event' }],
      1: [{ id: 'old-chart-event' }],
    });
    expect(component.tileEventLoadingByOrder).toEqual({
      0: true,
      1: false,
    });
    expect((component as any).tileEventSubscriptions.get(0)).toBe(secondSubscription);
    expect((component as any).tileEventSubscriptions.get(1)).toBe(firstSubscription);
    expect(firstUnsubscribeSpy).not.toHaveBeenCalled();
    expect(secondUnsubscribeSpy).not.toHaveBeenCalled();
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
  });

  it('should keep late tile event emissions aligned with remapped orders after dashboard tile reorder', async () => {
    const firstTileEvents = new Subject<any[]>();
    const secondTileEvents = new Subject<any[]>();
    mockEventService.getEventSummariesBy
      .mockReturnValueOnce(firstTileEvents.asObservable())
      .mockReturnValueOnce(secondTileEvents.asObservable());
    buildDashboardTileViewModelsSpy.mockReturnValue([]);
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    component.user = {
      uid: 'user-1',
      settings: {
        unitSettings: { startOfTheWeek: 1 },
        dashboardSettings: {
          tiles: [
            {
              type: TileTypes.Chart,
              order: 0,
              size: { columns: 1, rows: 1 },
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataAscent.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              eventFilters: { range: '14d', activityTypes: [] },
            },
            {
              type: TileTypes.Chart,
              order: 1,
              size: { columns: 1, rows: 1 },
              chartType: ChartTypes.ColumnsVertical,
              dataType: DataDuration.type,
              dataValueType: ChartDataValueTypes.Total,
              dataCategoryType: ChartDataCategoryTypes.DateType,
              eventFilters: { range: '30d', activityTypes: [] },
            },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataAscent.type } as any,
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type } as any,
    ];
    (component as any).syncTileEventSubscriptions();
    expect(mockEventService.getEventSummariesBy).toHaveBeenCalledTimes(2);

    mockEventService.getEventSummariesBy.mockClear();
    await component.onTilesDrop({ previousIndex: 0, currentIndex: 1 } as any, 'activityOverview');

    const lateFirstTileEvent = { id: 'late-first-tile-event', isMerge: false };
    const lateSecondTileEvent = { id: 'late-second-tile-event', isMerge: false };
    firstTileEvents.next([lateFirstTileEvent]);
    secondTileEvents.next([lateSecondTileEvent]);
    await Promise.resolve();

    expect((component as any).tileEventsByOrder).toEqual({
      0: [lateSecondTileEvent],
      1: [lateFirstTileEvent],
    });
    expect(mockEventService.getEventSummariesBy).not.toHaveBeenCalled();
  });

  it('should not persist when dropped at the same index', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [
            { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical },
            { type: TileTypes.Map, order: 1, size: { columns: 1, rows: 1 }, clusterMarkers: true, mapStyle: 'default' },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical } as any,
      { type: TileTypes.Map, order: 1, size: { columns: 1, rows: 1 }, clusterMarkers: true, mapStyle: 'default' } as any,
    ];

    await component.onTilesDrop({ previousIndex: 1, currentIndex: 1 } as any, 'activityOverview');

    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    expect(component.user.settings.dashboardSettings.tiles[0].type).toBe(TileTypes.Chart);
    expect(component.user.settings.dashboardSettings.tiles[1].type).toBe(TileTypes.Map);
  });

  it('should not reorder or persist when desktop drag is disabled', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = false;
    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [
            { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical },
            { type: TileTypes.Map, order: 1, size: { columns: 1, rows: 1 }, clusterMarkers: true, mapStyle: 'default' },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical } as any,
      { type: TileTypes.Map, order: 1, size: { columns: 1, rows: 1 }, clusterMarkers: true, mapStyle: 'default' } as any,
    ];

    await component.onTilesDrop({ previousIndex: 0, currentIndex: 1 } as any, 'activityOverview');

    expect(mockUserService.updateUserProperties).not.toHaveBeenCalled();
    expect(component.user.settings.dashboardSettings.tiles[0].type).toBe(TileTypes.Chart);
    expect(component.user.settings.dashboardSettings.tiles[1].type).toBe(TileTypes.Map);
  });

  it('should rollback tile order when persistence fails', async () => {
    component.showActions = true;
    component.desktopTileDragEnabled = true;
    mockUserService.updateUserProperties.mockRejectedValueOnce(new Error('persist failed'));
    component.user = {
      uid: 'owner',
      settings: {
        dashboardSettings: {
          tiles: [
            { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDistance.type },
            { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type },
          ],
        },
      },
    } as any;
    component.tiles = [
      { type: TileTypes.Chart, order: 0, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDistance.type } as any,
      { type: TileTypes.Chart, order: 1, size: { columns: 1, rows: 1 }, chartType: ChartTypes.ColumnsVertical, dataType: DataDuration.type } as any,
    ];

    await component.onTilesDrop({ previousIndex: 0, currentIndex: 1 } as any, 'activityOverview');

    expect(component.user.settings.dashboardSettings.tiles[0].dataType).toBe(DataDistance.type);
    expect(component.user.settings.dashboardSettings.tiles[1].dataType).toBe(DataDuration.type);
    expect(component.tiles[0].dataType).toBe(DataDistance.type);
    expect(component.tiles[1].dataType).toBe(DataDuration.type);
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[SummariesComponent] Failed to persist dashboard tile drag order update',
      expect.any(Error)
    );
  });

  it('should unsubscribe from the theme subscription on destroy', () => {
    const unsubscribe = vi.fn();
    (component as any).appThemeSubscription = { unsubscribe };

    component.ngOnDestroy();

    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('should mark for check when app theme toggles dark mode', async () => {
    const theme$ = new Subject<any>();
    mockThemeService.getAppTheme.mockReturnValue(theme$);
    const markForCheckSpy = vi.spyOn((component as any).changeDetector, 'markForCheck');

    component.user = {
      settings: {
        dashboardSettings: {
          tiles: [],
        },
      },
    } as any;

    await component.ngOnChanges({
      user: {
        currentValue: component.user,
        previousValue: null,
        firstChange: true,
        isFirstChange: () => true,
      },
    });

    theme$.next(AppThemes.Normal);
    expect(component.darkTheme).toBe(false);
    expect(markForCheckSpy).not.toHaveBeenCalled();

    theme$.next(AppThemes.Dark);
    expect(component.darkTheme).toBe(true);
    expect(markForCheckSpy).toHaveBeenCalledTimes(1);

    // No redundant marks when theme emission repeats.
    theme$.next(AppThemes.Dark);
    expect(markForCheckSpy).toHaveBeenCalledTimes(1);
  });
});
