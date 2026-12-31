import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { Component, Input, NO_ERRORS_SCHEMA, SimpleChange } from '@angular/core';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { BehaviorSubject, of } from 'rxjs';
import { ChartsKpiComponent } from './charts.kpi.component';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { getOrCreateEChartsTooltipHost } from '../../../helpers/echarts-tooltip-host.helper';
import {
  DASHBOARD_ACWR_KPI_CHART_TYPE,
  DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE,
  DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE,
  DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE,
  DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE,
  DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
  DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE,
  DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE,
  DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE,
  DASHBOARD_RAMP_RATE_KPI_CHART_TYPE,
  DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE,
  DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE,
} from '../../../helpers/dashboard-special-chart-types';
import { requireTestElement } from '../../../test-support/dom-elements';

@Component({
  selector: 'app-loading-overlay',
  template: '<ng-content></ng-content>',
  standalone: false,
})
class MockLoadingOverlayComponent {
  @Input() isLoading = false;
  @Input() hasError = false;
  @Input() allowErrorPassthrough = false;
  @Input() errorMessage = '';
  @Input() errorHint = '';
  @Input() errorIcon = '';
  @Input() showSkeleton = true;
  @Input() height = '';
}

describe('ChartsKpiComponent', () => {
  let fixture: ComponentFixture<ChartsKpiComponent>;
  let component: ChartsKpiComponent;

  let mockLoader: {
    init: ReturnType<typeof vi.fn>;
    setOption: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    subscribeToViewportResize: ReturnType<typeof vi.fn>;
    attachMobileSeriesTapFeedback: ReturnType<typeof vi.fn>;
  };

  let hapticsMock: { selection: ReturnType<typeof vi.fn> };
  let breakpointState$: BehaviorSubject<BreakpointState>;
  let originalResizeObserver: typeof ResizeObserver | undefined;

  beforeEach(async () => {
    originalResizeObserver = globalThis.ResizeObserver;

    class ResizeObserverMock {
      observe = vi.fn();
      disconnect = vi.fn();
    }

    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

    const mockChart = {
      isDisposed: vi.fn().mockReturnValue(false),
      dispatchAction: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    };

    mockLoader = {
      init: vi.fn().mockResolvedValue(mockChart),
      setOption: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => { }),
      attachMobileSeriesTapFeedback: vi.fn(() => () => { }),
    };
    hapticsMock = { selection: vi.fn() };
    breakpointState$ = new BehaviorSubject<BreakpointState>({
      matches: false,
      breakpoints: { '(max-width: 767px)': false },
    });

    await TestBed.configureTestingModule({
      imports: [
        CommonModule,
        MatButtonModule,
        MatDialogModule,
        MatIconModule,
        MatMenuModule,
        NoopAnimationsModule,
      ],
      declarations: [ChartsKpiComponent, MockLoadingOverlayComponent],
      providers: [
        { provide: AppHapticsService, useValue: hapticsMock },
        { provide: BreakpointObserver, useValue: { observe: vi.fn(() => breakpointState$.asObservable()) } },
        { provide: EChartsLoaderService, useValue: mockLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsKpiComponent);
    component = fixture.componentInstance;
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = {
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 210,
      chronicLoad28: 190,
      ratio: 1.11,
      trend8Weeks: [
        { time: Date.UTC(2025, 11, 1), value: 0.9 },
        { time: Date.UTC(2025, 11, 8), value: 1.0 },
      ],
    };
  });

  const getLoadingOverlay = (): MockLoadingOverlayComponent => {
    const debugElement = fixture.debugElement.query(By.directive(MockLoadingOverlayComponent));

    return debugElement.componentInstance as MockLoadingOverlayComponent;
  };

  afterEach(() => {
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    }
  });

  it('renders ACWR headline and sparkline', async () => {
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('ACWR');
    expect(component.primaryValueText).toBe('1.11');
    expect(component.secondaryLabel).toBe('Acute / Chronic');
    expect(component.secondaryValueText).toBe('210 / 190');
    await vi.waitFor(() => expect(mockLoader.init.mock.calls[0]?.[2]).toMatchObject({
      width: 96,
      height: 38,
    }));
  });

  it('switches presentation for ramp rate', async () => {
    component.chartType = DASHBOARD_RAMP_RATE_KPI_CHART_TYPE;
    component.rampRate = {
      latestDayMs: Date.UTC(2026, 0, 1),
      ctlToday: 65,
      ctl7DaysAgo: 61,
      rampRate: 4,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 2 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Ramp Rate');
    expect(component.primaryValueText).toBe('4');
    expect(component.primaryLabel).toBe('7d CTL change');
    expect(component.secondaryLabel).toBe('Current CTL');
    expect(component.secondaryValueText).toBe('65');
  });

  it('switches presentation for monotony/strain', async () => {
    component.chartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE;
    component.monotonyStrain = {
      latestDayMs: Date.UTC(2026, 0, 1),
      weeklyLoad7: 360,
      monotony: 1.7,
      strain: 612,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 520 }],
    };
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Monotony / Strain');
    expect(component.primaryValueText).toBe('612');
    expect(component.secondaryLabel).toBe('Monotony');
    expect(component.secondaryValueText).toBe('1.7');
  });

  it('uses compact title aliases when action space is reserved', async () => {
    component.reserveTitleActionSpace = true;
    component.chartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE;
    component.monotonyStrain = {
      latestDayMs: Date.UTC(2026, 0, 1),
      weeklyLoad7: 360,
      monotony: 1.7,
      strain: 612,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 520 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Monotony / Strain');
    expect(component.titleDisplay).toBe('M/S');
  });

  it('keeps full titles and chart interactions while applying row layout in compact row mode', async () => {
    component.compactRow = true;
    component.reserveTitleActionSpace = true;
    component.chartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE;
    component.monotonyStrain = {
      latestDayMs: Date.UTC(2026, 0, 1),
      weeklyLoad7: 360,
      monotony: 1.7,
      strain: 612,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 520 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    expect(component.title).toBe('Monotony / Strain');
    expect(component.titleDisplay).toBe('Monotony / Strain');
    expect(nativeElement.querySelector('.kpi-layout-row')).not.toBeNull();
    expect(nativeElement.querySelector('.kpi-layout-reserve-actions')).not.toBeNull();
    expect(nativeElement.querySelector('.kpi-copy-block .kpi-title.qs-dashboard-chart-title')?.textContent?.trim()).toBe('Monotony / Strain');
    expect(nativeElement.querySelector('.kpi-subtitle-row')?.textContent).toContain('Strain');
    expect(nativeElement.querySelector('.kpi-value-block .kpi-value')?.textContent?.trim()).toBe('612');

    await component['refreshChart']();
    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'tooltip' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(option?.tooltip?.show).toBe(true);
    expect(option?.tooltip?.triggerOn).toBe('mousemove|click');
    expect(option?.series?.[0]?.silent).toBe(false);
  });

  it('updates compact title alias when action-space reservation toggles without data changes', async () => {
    component.chartType = DASHBOARD_MONOTONY_STRAIN_KPI_CHART_TYPE;
    component.monotonyStrain = {
      latestDayMs: Date.UTC(2026, 0, 1),
      weeklyLoad7: 360,
      monotony: 1.7,
      strain: 612,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 520 }],
    };
    component.reserveTitleActionSpace = false;
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.titleDisplay).toBe('Monotony / Strain');

    component.reserveTitleActionSpace = true;
    component.ngOnChanges({
      reserveTitleActionSpace: new SimpleChange(false, true, false),
    });

    expect(component.titleDisplay).toBe('M/S');
  });

  it('shows pending no-data messaging when context is unavailable and status is stale', async () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = null;
    component.acwrStatus = 'stale';

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showNoDataError).toBe(false);
    expect(component.kpiNoDataState).toBe('pending');
    expect(component.primaryValueText).toBe('--');
    expect(component.primaryLabel).toBe('Updating metrics');
    expect(component.noDataErrorMessage).toBe('Updating KPI data');
    expect(component.noDataErrorHint).toBe('Training metrics are being recalculated in the background.');
  });

  it('shows missing KPI data inside the compact tile after loading finishes', async () => {
    component.compactRow = true;
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = null;
    component.acwrStatus = 'missing';
    component.isLoading = false;

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();
    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const overlay = getLoadingOverlay();

    expect(component.showNoDataError).toBe(false);
    expect(component.kpiNoDataState).toBe('missing');
    expect(component.primaryValueText).toBe('--');
    expect(component.primaryLabel).toBe('Needs training load');
    expect(overlay.isLoading).toBe(false);
    expect(overlay.hasError).toBe(false);
    expect(nativeElement.querySelector('.kpi-layout-empty')).toBeTruthy();
    expect(nativeElement.textContent).toContain('Needs training load');
  });

  it('uses the shared loading overlay while compact KPI data is loading', async () => {
    component.compactRow = true;
    component.isLoading = true;
    component.acwr = null;

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const nativeElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const overlay = getLoadingOverlay();

    expect(component.showNoDataError).toBe(false);
    expect(component.kpiNoDataState).toBe('missing');
    expect(overlay.isLoading).toBe(true);
    expect(overlay.hasError).toBe(false);
    expect(overlay.showSkeleton).toBe(false);
    expect(nativeElement.querySelector('.kpi-layout-empty')).toBeTruthy();
  });

  it('renders Form Now readiness KPI presentation', async () => {
    component.chartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE;
    component.formNow = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: -2.4,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: -1.1 }],
    };
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.title).toBe('Form Now');
    expect(component.primaryLabel).toBe('Current TSB');
    expect(component.primaryValueText).toBe('-2.4');
  });

  it('renders Fitness CTL KPI presentation', async () => {
    component.chartType = DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE;
    component.fitnessCtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 58.42,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 52.8 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Fitness (CTL)');
    expect(component.primaryLabel).toBe('Current CTL');
    expect(component.secondaryLabel).toBe('42-day TSS load');
    expect(component.primaryValueText).toBe('58.4');
  });

  it('renders Fatigue ATL KPI presentation', async () => {
    component.chartType = DASHBOARD_FATIGUE_ATL_KPI_CHART_TYPE;
    component.fatigueAtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 71.37,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 62.4 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Fatigue (ATL)');
    expect(component.primaryLabel).toBe('Current ATL');
    expect(component.secondaryLabel).toBe('7-day TSS load');
    expect(component.primaryValueText).toBe('71.4');
  });

  it('renders Load Status as a current-state KPI presentation', async () => {
    component.chartType = DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE;
    component.formNow = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: -4,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: -2 }],
    };
    component.rampRate = {
      latestDayMs: Date.UTC(2026, 0, 1),
      ctlToday: 62,
      ctl7DaysAgo: 58,
      rampRate: 4,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 3 }],
    };
    component.fitnessCtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 62,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 58 }],
    };
    component.fatigueAtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 66,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 60 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Load Status');
    expect(component.primaryValueText).toBe('Building');
    expect(component.primaryValueIsText).toBe(true);
    expect(component.primaryLabel).toBe('Productive load');
    expect(component.secondaryValueText).toContain('TSB -4');
    expect(component.secondaryValueText).toContain('Ramp +4');
  });

  it('renders Fitness Trend KPI presentation', async () => {
    component.chartType = DASHBOARD_FITNESS_TREND_KPI_CHART_TYPE;
    component.fitnessCtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 58,
      trend8Weeks: [
        { time: Date.UTC(2025, 11, 1), value: 50 },
        { time: Date.UTC(2025, 11, 8), value: 52 },
        { time: Date.UTC(2025, 11, 15), value: 54 },
        { time: Date.UTC(2025, 11, 22), value: 56 },
        { time: Date.UTC(2025, 11, 29), value: 58 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Fitness Trend');
    expect(component.primaryLabel).toBe('4w CTL change');
    expect(component.primaryValueText).toBe('+8');
    expect(component.secondaryLabel).toBe('Current CTL');
    expect(component.secondaryValueText).toBe('58');
  });

  it('renders Fatigue Trend KPI presentation', async () => {
    component.chartType = DASHBOARD_FATIGUE_TREND_KPI_CHART_TYPE;
    component.fatigueAtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 72,
      trend8Weeks: [
        { time: Date.UTC(2025, 11, 22), value: 66 },
        { time: Date.UTC(2025, 11, 29), value: 72 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Fatigue Trend');
    expect(component.primaryLabel).toBe('1w ATL change');
    expect(component.primaryValueText).toBe('+6');
    expect(component.secondaryLabel).toBe('Current ATL');
    expect(component.secondaryValueText).toBe('72');
  });

  it('renders Recovery Debt from freshness forecast zero-load projection', async () => {
    component.chartType = DASHBOARD_RECOVERY_DEBT_KPI_CHART_TYPE;
    component.formNow = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: -12,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: -8 }],
    };
    component.freshnessForecast = {
      generatedAtMs: Date.UTC(2026, 0, 1),
      points: [
        { dayMs: Date.UTC(2026, 0, 1), trainingStressScore: 0, ctl: 55, atl: 67, formSameDay: -12, formPriorDay: -10, isForecast: false },
        { dayMs: Date.UTC(2026, 0, 2), trainingStressScore: 0, ctl: 54, atl: 60, formSameDay: -6, formPriorDay: -12, isForecast: true },
        { dayMs: Date.UTC(2026, 0, 3), trainingStressScore: 0, ctl: 53, atl: 52, formSameDay: 1, formPriorDay: -6, isForecast: true },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Recovery Debt');
    expect(component.primaryValueText).toBe('2 d');
    expect(component.primaryValueIsText).toBe(false);
    expect(component.secondaryLabel).toBe('Current TSB');
    expect(component.secondaryValueText).toBe('-12');
  });

  it('renders Training Balance from the latest intensity distribution split', async () => {
    component.chartType = DASHBOARD_TRAINING_BALANCE_KPI_CHART_TYPE;
    component.intensityDistribution = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      latestEasyPercent: 64,
      latestModeratePercent: 22,
      latestHardPercent: 14,
      weeks: [],
    };
    component.hardPercent = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      value: 14,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 12 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.title).toBe('Training Balance');
    expect(component.primaryValueText).toBe('Balanced');
    expect(component.primaryValueIsText).toBe(true);
    expect(component.secondaryValueText).toBe('Easy 64% / Moderate 22% / Hard 14%');
    expect(requireTestElement(fixture.nativeElement, HTMLElement).querySelector('.kpi-value')?.classList.contains('kpi-value-text')).toBe(true);
  });

  it('renders Form +7d readiness KPI presentation', async () => {
    component.chartType = DASHBOARD_FORM_PLUS_7D_KPI_CHART_TYPE;
    component.formPlus7d = {
      latestDayMs: Date.UTC(2026, 0, 1),
      projectedDayMs: Date.UTC(2026, 0, 8),
      value: 3.2,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 1.6 }],
    };
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.title).toBe('Form +7d');
    expect(component.primaryLabel).toBe('Projected TSB');
    expect(component.primaryValueText).toBe('+3.2');
  });

  it('renders Easy % execution KPI presentation', async () => {
    component.chartType = DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE;
    component.easyPercent = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      value: 62.5,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 58.1 }],
    };
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.title).toBe('Easy %');
    expect(component.primaryValueText).toBe('62.5%');
  });

  it('renders Hard % execution KPI presentation', async () => {
    component.chartType = DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE;
    component.hardPercent = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      value: 14.3,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 12.2 }],
    };
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.title).toBe('Hard %');
    expect(component.primaryValueText).toBe('14.3%');
  });

  it('renders efficiency delta with absolute and percent labels', async () => {
    component.chartType = DASHBOARD_EFFICIENCY_DELTA_4W_KPI_CHART_TYPE;
    component.efficiencyDelta4w = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      latestValue: 1.92,
      baselineValue: 1.8,
      baselineWeekCount: 4,
      deltaAbs: 0.12,
      deltaPct: 6.67,
      trend8Weeks: [{ time: Date.UTC(2025, 11, 1), value: 1.7 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Efficiency Δ (4w)');
    expect(component.primaryValueText).toBe('+0.12');
    expect(component.secondaryValueText).toBe('+6.67%');
  });

  it('renders imported aerobic capacity without presenting a power proxy as VO2 max', async () => {
    component.chartType = DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE;
    component.aerobicCapacity = {
      value: 54,
      discipline: 'running',
      sourceKey: 'garmin:watch',
      sourceLabel: 'Garmin · Watch',
      observationCount: 4,
      changePct: 3.85,
      lastSeenAtMs: Date.UTC(2026, 0, 1),
      trend: [{ time: Date.UTC(2025, 11, 1), value: 52 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Aerobic Capacity');
    expect(component.primaryValueText).toBe('54');
    expect(component.primaryLabel).toBe('VO2 max (ml/kg/min)');
    expect(component.secondaryLabel).toBe('Running · Garmin · Watch');
    expect(component.secondaryValueText).toBe('+3.85%');
  });

  it('renders aerobic durability with metric-specific direction and context', async () => {
    component.chartType = DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE;
    component.aerobicDurability = {
      value: 3.2,
      metric: 'decoupling',
      scopeLabel: 'Running',
      contextLabel: 'Grade-adjusted speed',
      sampleCount: 3,
      eligibilityRatio: 0.75,
      trend: [{ time: Date.UTC(2025, 11, 1), value: 3.8 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.title).toBe('Aerobic Durability');
    expect(component.primaryValueText).toBe('3.2%');
    expect(component.primaryLabel).toBe('Aerobic decoupling');
    expect(component.secondaryLabel).toContain('Running');
    expect(component.secondaryValueText).toBe('3 samples');
  });

  it.each([
    [DASHBOARD_AEROBIC_CAPACITY_KPI_CHART_TYPE, 'No imported VO2 max'],
    [DASHBOARD_AEROBIC_DURABILITY_KPI_CHART_TYPE, 'No eligible durability evidence'],
  ])('uses evidence-specific empty copy for %s', async (chartType, expectedLabel) => {
    component.chartType = chartType;

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    expect(component.kpiNoDataState).toBe('missing');
    expect(component.primaryLabel).toBe(expectedLabel);
    expect(component.hasTrendData).toBe(false);
  });

  it('re-enables tooltip when KPI transitions from no-data to data', async () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = {
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 0,
      chronicLoad28: 0,
      ratio: null,
      trend8Weeks: [],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    const noDataCallCount = mockLoader.setOption.mock.calls.length;

    component.acwr = {
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 210,
      chronicLoad28: 190,
      ratio: 1.11,
      trend8Weeks: [
        { time: Date.UTC(2025, 11, 1), value: 0.9 },
        { time: Date.UTC(2025, 11, 8), value: 1.0 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    expect(mockLoader.setOption.mock.calls.length).toBeGreaterThan(noDataCallCount);
    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const tooltipEnabledOption = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'tooltip' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(tooltipEnabledOption).toBeTruthy();
    expect(tooltipEnabledOption?.tooltip?.show).toBe(true);
    expect(tooltipEnabledOption?.tooltip?.triggerOn).toBe('mousemove|click');
    expect(tooltipEnabledOption?.tooltip?.renderMode).toBe('html');
  });

  it('uses tap-only tooltip triggering on mobile viewport', async () => {
    const originalMatchMedia = window.matchMedia;

    const matchMediaSpy = vi.fn().mockImplementation(() => ({
      matches: true,
      media: '',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    window.matchMedia = matchMediaSpy as unknown as typeof window.matchMedia;

    try {
      fixture.detectChanges();
      await fixture.whenStable();
      await component['refreshChart']();

      const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

      const option = latestSetOptionArgs.find((arg) => (
        !!arg
        && typeof arg === 'object'
        && 'tooltip' in (arg as Record<string, unknown>)
      )) as Record<string, any> | undefined;

      expect(option?.tooltip?.triggerOn).toBe('click');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('updates tooltip interaction after resizing across the phone breakpoint without input changes', async () => {
    const originalMatchMedia = window.matchMedia;
    let mobile = false;
    window.matchMedia = vi.fn(() => ({
      matches: mobile,
      media: '',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    const option = () => mockLoader.setOption.mock.calls.at(-1)?.[1] as {
      tooltip?: { triggerOn?: string; confine?: boolean };
      series?: Array<{ type?: string }>;
    };

    try {
      fixture.detectChanges();
      await vi.waitFor(() => expect(option()?.tooltip?.triggerOn).toBe('mousemove|click'));
      const chartElement = mockLoader.init.mock.calls[0][0] as HTMLElement;
      Object.defineProperties(chartElement, {
        clientWidth: { value: 58, configurable: true },
        clientHeight: { value: 38, configurable: true },
      });
      const resize = mockLoader.subscribeToViewportResize.mock.calls[0][0] as () => void;
      mobile = true;
      resize();
      await vi.waitFor(() => expect(option()?.tooltip?.triggerOn).toBe('click'));
      expect(option()?.tooltip?.confine).toBe(false);
      expect(option()?.series?.[0]?.type).toBe('bar');

      Object.defineProperty(chartElement, 'clientWidth', { value: 94, configurable: true });
      mobile = false;
      resize();
      await vi.waitFor(() => expect(option()?.tooltip?.triggerOn).toBe('mousemove|click'));
      expect(option()?.series?.[0]?.type).toBe('bar');
      expect(mockLoader.init).toHaveBeenCalledTimes(1);
      expect(mockLoader.attachMobileSeriesTapFeedback).toHaveBeenCalledTimes(1);
      expect(hapticsMock.selection).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('trims empty history edges and leaves half a slot for the endpoint columns', async () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = {
      latestDayMs: Date.UTC(2026, 0, 1),
      acuteLoad7: 210,
      chronicLoad28: 190,
      ratio: 1.11,
      trend8Weeks: [
        { time: Date.UTC(2025, 10, 24), value: null },
        { time: Date.UTC(2025, 11, 1), value: 0.9 },
        { time: Date.UTC(2025, 11, 8), value: 1.0 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    expect(mockLoader.setOption.mock.calls.length).toBeGreaterThan(0);
    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'series' in (arg as Record<string, unknown>)
      && 'xAxis' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(option).toBeTruthy();
    expect(option?.xAxis?.min).toBe(Date.UTC(2025, 11, 1) - 3.5 * 86400000);
    expect(option?.xAxis?.max).toBe(Date.UTC(2025, 11, 8) + 3.5 * 86400000);
    expect(option?.xAxis?.boundaryGap).toEqual([0, 0]);
    expect(option?.series?.[0]?.type).toBe('bar');
    expect(option?.grid?.bottom).toBe(2);
    expect(option?.series?.[0]?.data).toEqual([
      [Date.UTC(2025, 11, 1), 0.9],
      [Date.UTC(2025, 11, 8), 1.0],
    ]);
  });

  it('formats weekly sparkline tooltip headings with week number and exact range', async () => {
    component.chartType = DASHBOARD_ACWR_KPI_CHART_TYPE;
    component.acwr = {
      latestDayMs: Date.UTC(2026, 3, 6),
      acuteLoad7: 210,
      chronicLoad28: 190,
      ratio: 1.11,
      trend8Weeks: [
        { time: Date.UTC(2026, 3, 6), value: 1.11 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'tooltip' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    const formatter = option?.tooltip?.formatter as ((params: Array<{ data?: [number, number | null] }>) => string);

    const tooltipHtml = formatter([{ data: [Date.UTC(2026, 3, 6), 1.11] }]);
    expect(tooltipHtml).toContain('Week 15,');
    expect(tooltipHtml).toContain('Apr');
    expect(tooltipHtml).toContain('2026 -');
    expect(tooltipHtml).not.toContain('Week of Apr 6');
    expect(option?.tooltip).toMatchObject({ confine: false, appendTo: getOrCreateEChartsTooltipHost, position: expect.any(Function) });
    const content = document.createElement('div');
    content.innerHTML = tooltipHtml;
    const heading = Array.from(content.querySelectorAll('div')).find(element => element.childElementCount === 0 && element.textContent?.startsWith('Week 15,'));
    expect(heading?.style.whiteSpace).toBe('normal');
  });

  it('renders KPI detail rows for the info menu without row-level haptics', async () => {
    component.chartType = DASHBOARD_LOAD_STATUS_KPI_CHART_TYPE;
    component.infoTooltip = 'KPI info';
    component.formNow = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: -4,
      trend8Weeks: [],
    };
    component.rampRate = {
      latestDayMs: Date.UTC(2026, 0, 1),
      ctlToday: 62,
      ctl7DaysAgo: 58,
      rampRate: 4,
      trend8Weeks: [],
    };
    component.fitnessCtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 62,
      trend8Weeks: [],
    };
    component.fatigueAtl = {
      latestDayMs: Date.UTC(2026, 0, 1),
      value: 66,
      trend8Weeks: [],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.hasKpiDetails).toBe(true);
    expect(component.kpiDetailsRows).toContainEqual({ label: 'Current label', value: 'Building' });
    expect(component.kpiDetailsRows).toContainEqual({ label: 'Reason', value: 'Productive load' });
    expect(component.kpiDetailsRows).toContainEqual({ label: 'Fitness (CTL)', value: '62' });
    expect(hapticsMock.selection).not.toHaveBeenCalled();
  });

  it('triggers haptics when info button is clicked', () => {
    const stopPropagation = vi.fn();
    component.infoTooltip = 'KPI info';

    component.onInfoButtonClick({ stopPropagation } as unknown as MouseEvent);

    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
  });

  it('opens KPI details in a centered dialog on mobile viewport', async () => {
    breakpointState$.next({
      matches: true,
      breakpoints: { '(max-width: 767px)': true },
    });
    component.infoTooltip = 'KPI info';
    component.hasKpiDetails = true;
    fixture.detectChanges();
    await fixture.whenStable();

    const dialog = TestBed.inject(MatDialog);

    const dialogRefStub = {
      afterClosed: () => of(undefined),
      close: vi.fn(),
    } as Partial<MatDialogRef<unknown>> as MatDialogRef<unknown>;

    const openSpy = vi.spyOn(dialog, 'open').mockReturnValue({
      ...dialogRefStub,
    });

    const infoButton = requireTestElement(fixture.debugElement.query(By.css('.title-info-button')).nativeElement, HTMLButtonElement);
    infoButton.click();

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ariaLabel: 'KPI details',
        autoFocus: false,
        maxWidth: '340px',
        restoreFocus: true,
        width: 'calc(100vw - 32px)',
      }),
    );
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
  });

  it('renders compact history columns with chart-type color accents', async () => {
    const pointTime = Date.UTC(2025, 11, 1);
    const xAxisPaddingMs = 3.5 * 24 * 60 * 60 * 1000;
    component.chartType = DASHBOARD_HARD_PERCENT_KPI_CHART_TYPE;
    component.hardPercent = {
      latestWeekStartMs: Date.UTC(2026, 0, 1),
      value: 14.3,
      trend8Weeks: [{ time: pointTime, value: 12.2 }],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'series' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(option).toBeTruthy();
    expect(option?.xAxis?.min).toBe(pointTime - xAxisPaddingMs);
    expect(option?.xAxis?.max).toBe(pointTime + xAxisPaddingMs);
    expect(option?.series?.[0]?.type).toBe('bar');
    expect(option?.series?.[0]?.barMaxWidth).toBe(8);
    expect(option?.series?.[0]?.itemStyle.color({ dataIndex: 0 })).toBe('#e65100');
    expect(option?.yAxis?.min).toBe(0);
  });

  it('anchors signed history columns to zero without a background band', async () => {
    component.chartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE;
    component.formNow = {
      latestDayMs: Date.UTC(2026, 2, 9),
      value: -14.9,
      trend8Weeks: [
        { time: Date.UTC(2026, 1, 26), value: 4.2 },
        { time: Date.UTC(2026, 2, 5), value: -3.6 },
        { time: Date.UTC(2026, 2, 9), value: -14.9 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'series' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(option).toBeTruthy();
    expect(option?.series?.[0]?.markLine?.data).toEqual([{ yAxis: 0 }]);
    expect(option?.series?.[0]?.markArea).toBeUndefined();
    expect(option?.series?.[0]?.type).toBe('bar');
    expect(option?.yAxis?.min).toBeLessThan(-14.9);
    expect(option?.yAxis?.max).toBeGreaterThan(4.2);
  });

  it('keeps zero baseline visible when sparkline window is entirely negative', async () => {
    component.chartType = DASHBOARD_FORM_NOW_KPI_CHART_TYPE;
    component.formNow = {
      latestDayMs: Date.UTC(2026, 2, 9),
      value: -7.2,
      trend8Weeks: [
        { time: Date.UTC(2026, 1, 26), value: -2.1 },
        { time: Date.UTC(2026, 2, 5), value: -5.4 },
        { time: Date.UTC(2026, 2, 9), value: -7.2 },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await component['refreshChart']();

    const latestSetOptionArgs = mockLoader.setOption.mock.calls.at(-1) || [];

    const option = latestSetOptionArgs.find((arg) => (
      !!arg
      && typeof arg === 'object'
      && 'series' in (arg as Record<string, unknown>)
    )) as Record<string, any> | undefined;

    expect(option).toBeTruthy();
    expect(option?.series?.[0]?.markLine?.data).toEqual([{ yAxis: 0 }]);
    expect(option?.series?.[0]?.markArea).toBeUndefined();
    expect(option?.yAxis?.min).toBeLessThan(-7.2);
    expect(option?.yAxis?.max).toBeGreaterThanOrEqual(0);
  });
});
