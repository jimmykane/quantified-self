import { ElementRef, NO_ERRORS_SCHEMA, SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TrainingDurabilityTrajectoryViewModel } from '../../helpers/training-durability-view.helper';
import { formatDashboardWeeklyAxisLabel } from '../../helpers/dashboard-chart-data.helper';
import { getOrCreateEChartsTooltipHost } from '../../helpers/echarts-tooltip-host.helper';
import { getViewportConstrainedTooltipPosition } from '../../helpers/echarts-tooltip-position.helper';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import { TrainingDurabilityTrajectoryChartComponent } from './training-durability-trajectory-chart.component';

function trajectory(): TrainingDurabilityTrajectoryViewModel {
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  return {
    contextKey: 'running|power|W|-|-',
    contextLabel: 'Running · Power',
    title: 'Running durability trend',
    metricLabel: 'Aerobic decoupling',
    metricDescription: 'Weekly median first-versus-second-half aerobic-efficiency drift.',
    eligibilityDescription: 'Only comparable steady power-and-heart-rate sessions produce a trend point.',
    sourceActivityLabel: 'Power recorded',
    barExplanation: 'Bar height shows power-recorded activities; labels show eligible / power-recorded.',
    activityCountSummary: 'Across 12 weeks: 35 candidates · 33 with power · 32 eligible · 1 without processed evidence',
    exclusionSummary: 'Processed evidence missing 1 · Primary exclusions: No recorded power 1 · Too variable 1',
    unitLabel: '%',
    noEligibleWeekCount: 1,
    unavailableMetricWeekCount: 1,
    points: Array.from({ length: 12 }, (_, index) => ({
      weekStartDayMs: Date.UTC(2026, 3, 20) + (index * weekMs),
      weekEndDayMs: Date.UTC(2026, 3, 26) + (index * weekMs),
      value: index === 1 || index === 2 ? null : 4 - (index * 0.1),
      candidateActivityCount: index === 1 ? 2 : 3,
      sourceActivityCount: index === 1 ? 0 : 3,
      missingEvidenceActivityCount: index === 1 ? 1 : 0,
      eligibleSampleCount: index === 1 ? 0 : index === 2 ? 2 : 3,
      exclusionReasons: index === 1
        ? [{ reason: 'missing-output', label: 'No recorded power', activityCount: 1 }]
        : index === 2
          ? [{ reason: 'too-variable', label: 'Too variable', activityCount: 1 }]
          : [],
      hasEligibleSamples: index !== 1,
    })),
  };
}

function createComponent(): TrainingDurabilityTrajectoryChartComponent {
  return new TrainingDurabilityTrajectoryChartComponent(
    { init: vi.fn() } as any,
    { error: vi.fn() } as any,
  );
}

describe('TrainingDurabilityTrajectoryChartComponent', () => {
  it('initializes after Angular inserts the conditional chart host', async () => {
    const chart = {
      dispatchAction: vi.fn(),
      isDisposed: vi.fn(() => false),
    };
    const eChartsLoader = {
      attachMobileSeriesTapFeedback: vi.fn(() => () => undefined),
      dispose: vi.fn(),
      init: vi.fn().mockResolvedValue(chart),
      resize: vi.fn(),
      setOption: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => undefined),
    };
    await TestBed.configureTestingModule({
      imports: [TrainingDurabilityTrajectoryChartComponent],
      providers: [
        { provide: EChartsLoaderService, useValue: eChartsLoader },
        { provide: LoggerService, useValue: { error: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    const fixture = TestBed.createComponent(TrainingDurabilityTrajectoryChartComponent);

    fixture.detectChanges();
    await fixture.whenStable();
    expect(eChartsLoader.init).not.toHaveBeenCalled();

    fixture.componentRef.setInput('trajectory', trajectory());
    fixture.componentRef.setInput('status', 'ready');
    fixture.detectChanges();
    await fixture.whenStable();

    const chartElement = fixture.nativeElement.querySelector('.durability-trajectory-chart');
    expect(chartElement).not.toBeNull();
    expect(eChartsLoader.init).toHaveBeenCalledTimes(1);
    expect(eChartsLoader.init).toHaveBeenCalledWith(chartElement, 'light', undefined);
    await vi.waitFor(() => expect(eChartsLoader.setOption).toHaveBeenCalledTimes(1));

    fixture.componentRef.setInput('trajectory', null);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(eChartsLoader.dispose).toHaveBeenCalledWith(chart);

    fixture.destroy();
  });

  it('refreshes an active chart after its Material tab animation finishes', async () => {
    const chart = {
      dispatchAction: vi.fn(),
      isDisposed: vi.fn(() => false),
    };
    const eChartsLoader = {
      attachMobileSeriesTapFeedback: vi.fn(() => () => undefined),
      dispose: vi.fn(),
      init: vi.fn().mockResolvedValue(chart),
      resize: vi.fn(),
      setOption: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => undefined),
    };
    await TestBed.configureTestingModule({
      imports: [TrainingDurabilityTrajectoryChartComponent],
      providers: [
        { provide: EChartsLoaderService, useValue: eChartsLoader },
        { provide: LoggerService, useValue: { error: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    const fixture = TestBed.createComponent(TrainingDurabilityTrajectoryChartComponent);

    fixture.componentRef.setInput('trajectory', trajectory());
    fixture.componentRef.setInput('status', 'ready');
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(eChartsLoader.setOption).toHaveBeenCalledTimes(1));

    fixture.componentInstance.refreshAfterTabAnimation();
    await vi.waitFor(() => expect(eChartsLoader.setOption).toHaveBeenCalledTimes(2));

    fixture.destroy();
  });

  it('initializes a replacement chart host when the first lazy initialization is still pending', async () => {
    const firstChart = {
      dispatchAction: vi.fn(),
      isDisposed: vi.fn(() => false),
    };
    const replacementChart = {
      dispatchAction: vi.fn(),
      isDisposed: vi.fn(() => false),
    };
    let resolveFirstInitialization: ((chart: typeof firstChart) => void) | null = null;
    const eChartsLoader = {
      attachMobileSeriesTapFeedback: vi.fn(() => () => undefined),
      dispose: vi.fn(),
      init: vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => {
          resolveFirstInitialization = resolve;
        }))
        .mockResolvedValueOnce(replacementChart),
      resize: vi.fn(),
      setOption: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => undefined),
    };
    await TestBed.configureTestingModule({
      imports: [TrainingDurabilityTrajectoryChartComponent],
      providers: [
        { provide: EChartsLoaderService, useValue: eChartsLoader },
        { provide: LoggerService, useValue: { error: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    const fixture = TestBed.createComponent(TrainingDurabilityTrajectoryChartComponent);

    fixture.detectChanges();
    fixture.componentRef.setInput('trajectory', trajectory());
    fixture.componentRef.setInput('status', 'ready');
    fixture.detectChanges();
    const firstChartElement = fixture.nativeElement.querySelector('.durability-trajectory-chart');
    expect(firstChartElement).not.toBeNull();
    await vi.waitFor(() => expect(eChartsLoader.init).toHaveBeenCalledTimes(1));

    fixture.componentRef.setInput('trajectory', null);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.durability-trajectory-chart')).toBeNull();

    fixture.componentRef.setInput('trajectory', trajectory());
    fixture.detectChanges();
    const replacementChartElement = fixture.nativeElement.querySelector('.durability-trajectory-chart');
    expect(replacementChartElement).not.toBeNull();
    expect(replacementChartElement).not.toBe(firstChartElement);

    resolveFirstInitialization?.(firstChart);
    await vi.waitFor(() => expect(eChartsLoader.init).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(eChartsLoader.setOption).toHaveBeenCalledTimes(1));

    expect(eChartsLoader.init).toHaveBeenNthCalledWith(2, replacementChartElement, 'light', undefined);
    expect(eChartsLoader.dispose).toHaveBeenCalledWith(firstChart);
    expect(eChartsLoader.setOption.mock.calls[0][0]).toBe(replacementChart);

    fixture.destroy();
  });

  it('plots a readable 12-week primary metric with power-data bars and explained ineligible weeks', () => {
    const component = createComponent();
    component.trajectory = trajectory();
    component.status = 'ready';
    component.chartDiv = new ElementRef(document.createElement('div'));
    const chartDiv = component.chartDiv;
    expect(chartDiv).not.toBeNull();
    Object.defineProperty(chartDiv?.nativeElement, 'clientWidth', { value: 900 });
    (component as any).refreshLabels();

    const option = (component as any).buildOption();
    expect(option.xAxis.data).toHaveLength(12);
    expect(option.yAxis).toHaveLength(2);
    expect(option.series.map((series: any) => series.name)).toEqual(['Power recorded', 'Aerobic decoupling']);
    expect(option.series[0].data[1]).toBe(0);
    expect(option.series[0].label.formatter({ dataIndex: 1 })).toBe('Power unknown');
    expect(option.series[0].label.formatter({ dataIndex: 2 })).toBe('2/3');
    expect(option.series[1].data[1]).toBeNull();
    expect(option.series[1].connectNulls).toBe(false);
    expect(option.xAxis.axisLabel.formatter(Date.UTC(2026, 3, 20))).not.toMatch(/^W\d+$/);
    expect(option.xAxis.axisLabel.formatter(Date.UTC(2026, 3, 20))).toBe(
      formatDashboardWeeklyAxisLabel(Date.UTC(2026, 3, 20), false, undefined, 'UTC'),
    );
    expect(option.tooltip).toEqual(expect.objectContaining({
      appendTo: getOrCreateEChartsTooltipHost,
      confine: false,
      position: getViewportConstrainedTooltipPosition,
      triggerOn: 'mousemove|click',
    }));
    expect(component.availabilityText).toContain('11 of 12 weeks produced comparable evidence');
    expect(component.availabilityText).toContain('1 with eligible samples but no aerobic decoupling');

    const emptyTooltip = option.tooltip.formatter([{ dataIndex: 1 }]);
    expect(option.tooltip.formatter([{ dataIndex: 0 }])).toContain('Week 17');
    expect(emptyTooltip).toContain('No comparable sample');
    expect(emptyTooltip).toContain('Power recorded');
    expect(emptyTooltip).toContain('0 workouts');
    expect(emptyTooltip).toContain('Processed evidence missing');
    expect(emptyTooltip).toContain('No recorded power');
  });

  it('labels an unsupported Cycling context without claiming that power was absent', () => {
    const component = createComponent();
    const view = trajectory();
    view.points[1] = {
      ...view.points[1],
      candidateActivityCount: 1,
      sourceActivityCount: 0,
      missingEvidenceActivityCount: 0,
      exclusionReasons: [{ reason: 'unsupported-context', label: 'Unsupported context', activityCount: 1 }],
    };
    component.trajectory = view;
    component.status = 'ready';
    component.chartDiv = new ElementRef(document.createElement('div'));

    const option = (component as any).buildOption();

    expect(option.series[0].label.formatter({ dataIndex: 1 })).toBe('Unsupported');
    expect(option.tooltip.formatter([{ dataIndex: 1 }])).toContain('Unsupported context');
  });

  it('summarizes only leading zero-activity weeks and keeps later gaps in the chart', () => {
    const component = createComponent();
    const view = trajectory();
    view.points[0] = { ...view.points[0], candidateActivityCount: 0, sourceActivityCount: 0, value: null, eligibleSampleCount: 0, hasEligibleSamples: false };
    view.points[1] = { ...view.points[1], candidateActivityCount: 0, sourceActivityCount: 0, value: null, eligibleSampleCount: 0, hasEligibleSamples: false };
    view.points[2] = { ...view.points[2], candidateActivityCount: 0, sourceActivityCount: 0, value: null, eligibleSampleCount: 0, hasEligibleSamples: false };
    view.points[5] = { ...view.points[5], candidateActivityCount: 0, sourceActivityCount: 0, value: null, eligibleSampleCount: 0, hasEligibleSamples: false };
    component.trajectory = view;
    component.status = 'ready';
    component.chartDiv = new ElementRef(document.createElement('div'));
    (component as any).refreshLabels();

    const option = (component as any).buildOption();

    expect(component.leadingNoActivityText).toBe('No workouts in the first 3 weeks.');
    expect(option.xAxis.data).toHaveLength(9);
    expect(option.xAxis.data[0]).toBe(view.points[3].weekStartDayMs);
    expect(option.series[0].data[2]).toBe(0);
    expect(option.series[0].label.formatter({ dataIndex: 2 })).toBe('No activity');
  });

  it('keeps the twelve-week evidence chart horizontally readable on narrow screens', () => {
    const styles = readFileSync(resolve(
      process.cwd(),
      'src/app/components/training/training-durability-trajectory-chart.component.scss',
    ), 'utf8');

    expect(styles).toContain('.durability-trajectory-scroll { width: 100%; overflow-x: auto;');
    expect(styles).toContain('.durability-trajectory-chart { width: 100%; min-width: 720px; height: 270px; }');
    expect(styles).toContain('@media (max-width: bp.$bp-max-640)');
    expect(styles).toContain('@media (max-width: bp.$bp-xsmall-max) { .durability-trajectory-week-note { display: block; } }');
  });

  it('keeps mobile tooltips tap-triggered and visible outside the horizontal chart scroller', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      media: '',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as typeof window.matchMedia;

    try {
      const component = createComponent();
      component.trajectory = trajectory();
      component.status = 'ready';
      component.chartDiv = new ElementRef(document.createElement('div'));

      const option = (component as any).buildOption();

      expect(option.tooltip).toEqual(expect.objectContaining({
        appendTo: getOrCreateEChartsTooltipHost,
        confine: false,
        position: getViewportConstrainedTooltipPosition,
        triggerOn: 'click',
      }));
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('surfaces pending status without replacing available trajectory data', async () => {
    const component = createComponent();
    component.trajectory = trajectory();
    component.status = 'building';
    component.ngOnChanges({
      trajectory: new SimpleChange(null, component.trajectory, true),
      status: new SimpleChange('missing', 'building', true),
    });
    await Promise.resolve();

    expect(component.isUpdating).toBe(true);
    expect(component.availabilityText).toContain('11 of 12 weeks');
  });
});
