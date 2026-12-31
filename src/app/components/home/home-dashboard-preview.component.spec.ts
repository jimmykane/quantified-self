import { BreakpointObserver } from '@angular/cdk/layout';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { AppThemes } from '@sports-alliance/sports-lib';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartsKpiComponent } from '../charts/kpi/charts.kpi.component';
import {
  DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
  DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
  DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
} from '../../helpers/dashboard-special-chart-types';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import { DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS } from '../../helpers/echarts-tooltip-interaction.helper';
import { HomeDashboardPreviewComponent } from './home-dashboard-preview.component';
import { requireTestElement } from '../../test-support/dom-elements';

describe('HomeDashboardPreviewComponent', () => {
  let fixture: ComponentFixture<HomeDashboardPreviewComponent>;

  const chart = {
    dispatchAction: vi.fn(),
    isDisposed: vi.fn(() => false),
    on: vi.fn(),
    off: vi.fn(),
  };

  const loader = {
    init: vi.fn().mockResolvedValue(chart),
    setOption: vi.fn(),
    dispose: vi.fn(),
    resize: vi.fn(),
    subscribeToViewportResize: vi.fn(() => vi.fn()),
    attachMobileSeriesTapFeedback: vi.fn(() => vi.fn()),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [HomeDashboardPreviewComponent, NoopAnimationsModule],
      providers: [
        { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
        { provide: AppHapticsService, useValue: { selection: vi.fn() } },
        { provide: BreakpointObserver, useValue: { observe: vi.fn(() => of({ matches: false, breakpoints: {} })) } },
        { provide: EChartsLoaderService, useValue: loader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HomeDashboardPreviewComponent);
  });

  it('reuses real Dashboard KPI charts and the production map cluster palette', async () => {
    fixture.detectChanges();
    await vi.waitFor(() => expect(loader.setOption).toHaveBeenCalledTimes(3));

    const kpiComponents = fixture.debugElement
      .queryAll(By.directive(ChartsKpiComponent))
      .map(debugElement => debugElement.componentInstance as ChartsKpiComponent);

    const text = fixture.nativeElement.textContent as string;
    const clusterMap = requireTestElement(fixture.nativeElement.querySelector('.dashboard-preview__cluster-map'), HTMLElement);
    const clusterMarkers = fixture.nativeElement.querySelectorAll('.dashboard-preview__cluster');

    expect(kpiComponents.map(component => component.chartType)).toEqual([
      DASHBOARD_FITNESS_CTL_KPI_CHART_TYPE,
      DASHBOARD_FORM_NOW_KPI_CHART_TYPE,
      DASHBOARD_EASY_PERCENT_KPI_CHART_TYPE,
    ]);
    expect(kpiComponents.every(component => component.compactRow)).toBe(true);
    expect(kpiComponents.every(component => component.mobileTapFeedbackOptions === DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS)).toBe(true);
    expect(kpiComponents.map(component => component.primaryValueText)).toEqual(['62', '+8', '72%']);
    expect(clusterMap.style.getPropertyValue('--cluster-small')).toBe('#87d4ff');
    expect(clusterMarkers).toHaveLength(4);
    expect(text).toContain('Training preset');
    expect(text).toContain('Activity map');
    expect(text).toContain('Curated');
    expect(text).toContain('KPI');
    expect(text).toContain('Custom');
    expect(text).toContain('Map');
    expect(fixture.nativeElement.querySelector('.dashboard-preview__tiles').hasAttribute('inert')).toBe(false);

    const options = loader.setOption.mock.calls.map(call => call[1] as {
      tooltip?: { show?: boolean };
      series?: Array<{ type?: string; silent?: boolean }>;
    });

    expect(options.every(option => option.tooltip?.show === true)).toBe(true);
    expect(options.every(option => option.series?.[0]?.type === 'bar')).toBe(true);
    expect(options.every(option => option.series?.every(series => series.silent === false))).toBe(true);
    expect(loader.attachMobileSeriesTapFeedback.mock.calls.filter(
      call => call[1] === DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS,
    ).length).toBeGreaterThanOrEqual(3);
    expect(loader.attachMobileSeriesTapFeedback).toHaveBeenCalledWith(
      chart,
      DASHBOARD_ECHARTS_MOBILE_TAP_FEEDBACK_OPTIONS,
    );
    expect(getComputedStyle(fixture.nativeElement).pointerEvents).not.toBe('none');
  });
});
