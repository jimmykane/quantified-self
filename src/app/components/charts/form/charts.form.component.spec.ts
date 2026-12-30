import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ChartsFormComponent } from './charts.form.component';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import type { DashboardFormPoint } from '../../../helpers/dashboard-form.helper';

type ResizeObserverRecord = {
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  notify: () => void;
};

const DAY_MS = 24 * 60 * 60 * 1000;

describe('ChartsFormComponent', () => {
  let fixture: ComponentFixture<ChartsFormComponent>;
  let component: ChartsFormComponent;
  let resizeObserverRecords: ResizeObserverRecord[];
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let originalRequestAnimationFrame: typeof requestAnimationFrame | undefined;
  let originalCancelAnimationFrame: typeof cancelAnimationFrame | undefined;
  let dateNowSpy: ReturnType<typeof vi.spyOn> | null;

  let mockChart: {
    isDisposed: ReturnType<typeof vi.fn>;
    dispatchAction: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
  };

  let mockLoader: {
    init: ReturnType<typeof vi.fn>;
    setOption: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    subscribeToViewportResize: ReturnType<typeof vi.fn>;
    attachMobileSeriesTapFeedback: ReturnType<typeof vi.fn>;
  };
  const waitForChartStabilization = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  const points: DashboardFormPoint[] = [
    {
      time: Date.UTC(2024, 0, 1),
      trainingStressScore: 40,
      ctl: 10.4,
      atl: 14.6,
      formSameDay: -4.2,
      formPriorDay: null,
    },
    {
      time: Date.UTC(2024, 0, 2),
      trainingStressScore: 0,
      ctl: 10,
      atl: 13,
      formSameDay: -3,
      formPriorDay: -4.2,
    },
    {
      time: Date.UTC(2024, 0, 3),
      trainingStressScore: 22,
      ctl: 10.8,
      atl: 12.4,
      formSameDay: -1.6,
      formPriorDay: -3,
    },
  ];

  const buildLongRangePoints = (count: number): DashboardFormPoint[] => (
    Array.from({ length: count }, (_, index) => {
      const ctl = 10 + index * 0.15;
      const atl = 11 + index * 0.1;
      return {
        time: Date.UTC(2024, 0, index + 1),
        trainingStressScore: index % 5 === 0 ? 40 : 0,
        ctl,
        atl,
        formSameDay: ctl - atl,
        formPriorDay: index === 0 ? null : (10 + (index - 1) * 0.15) - (11 + (index - 1) * 0.1),
      };
    })
  );

  beforeEach(async () => {
    resizeObserverRecords = [];
    dateNowSpy = null;
    originalResizeObserver = globalThis.ResizeObserver;
    originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

    class ResizeObserverMock {
      public observe = vi.fn();
      public disconnect = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resizeObserverRecords.push({
          observe: this.observe,
          disconnect: this.disconnect,
          notify: () => callback([], this as unknown as ResizeObserver),
        });
      }
    }

    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();

    mockChart = {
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
    await TestBed.configureTestingModule({
      declarations: [ChartsFormComponent],
      imports: [MatButtonModule, MatIconModule],
      providers: [
        { provide: EChartsLoaderService, useValue: mockLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsFormComponent);
    component = fixture.componentInstance;
    component.darkTheme = false;
    component.isLoading = false;
    component.data = points;
    // Keep tests deterministic; individual tests can override this.
    dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(points[points.length - 1].time);
  });

  afterEach(() => {
    dateNowSpy?.mockRestore();
    dateNowSpy = null;
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    }
    if (originalRequestAnimationFrame) {
      globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    } else {
      delete (globalThis as { requestAnimationFrame?: typeof requestAnimationFrame }).requestAnimationFrame;
    }
    if (originalCancelAnimationFrame) {
      globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    } else {
      delete (globalThis as { cancelAnimationFrame?: typeof cancelAnimationFrame }).cancelAnimationFrame;
    }
    document.body.classList.remove('dark-theme');
  });

  const getLastFullChartOption = (): Record<string, any> => {
    const call = [...mockLoader.setOption.mock.calls]
      .reverse()
      .find(([, option]) => Array.isArray((option as Record<string, unknown>)?.series));
    return (call?.[1] || {}) as Record<string, any>;
  };

  it('resizes only dashboard panel geometry and ignores repeated or width-only notifications', async () => {
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const flushFrames = () => { while (frames.length) frames.shift()!(0); };
    const canvas = component.chartDiv.nativeElement;
    let height = 440;
    let width = 393;
    fixture.nativeElement.classList.add('dashboard-chart-frame');
    Object.defineProperty(canvas, 'clientHeight', { get: () => height });
    Object.defineProperty(canvas, 'clientWidth', { get: () => width });
    fixture.detectChanges();
    await waitForChartStabilization();
    const fullOption = getLastFullChartOption();
    expect(fullOption.grid[0]).toMatchObject({ top: 8, height: 196 });
    expect(fullOption.grid[1]).toMatchObject({ bottom: 24, height: 196 });
    mockLoader.setOption.mockClear();
    flushFrames();
    expect(mockLoader.setOption).not.toHaveBeenCalled();

    height = 800;
    resizeObserverRecords[0].notify();
    flushFrames();
    expect(mockLoader.setOption).toHaveBeenCalledOnce();
    expect(mockLoader.setOption).toHaveBeenLastCalledWith(mockChart, {
      grid: [{ top: 8, height: 376 }, { bottom: 24, height: 376 }],
    }, { notMerge: false, lazyUpdate: false, silent: true });
    expect(fullOption.series).toHaveLength(3);
    expect(points[0].ctl).toBe(10.4);

    resizeObserverRecords[0].notify();
    flushFrames();
    width = 700;
    resizeObserverRecords[0].notify();
    flushFrames();
    expect(mockLoader.setOption).toHaveBeenCalledOnce();
  });

  it('should initialize echarts with two panes and default same-day form series', async () => {
    fixture.detectChanges();
    await waitForChartStabilization();

    const option = getLastFullChartOption();
    const formSeries = option.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');
    const topGrid = option.grid?.[0];
    const bottomGrid = option.grid?.[1];

    expect(mockLoader.init).toHaveBeenCalledTimes(1);
    expect(resizeObserverRecords).toHaveLength(1);
    expect(Array.isArray(option.grid)).toBe(true);
    expect(option.grid).toHaveLength(2);
    expect(topGrid.left).toBe(bottomGrid.left);
    expect(topGrid.right).toBe(bottomGrid.right);
    expect(topGrid.height).toBe(bottomGrid.height);
    expect(topGrid.outerBoundsMode).toBe('none');
    expect(bottomGrid.outerBoundsMode).toBe('none');
    expect(option.xAxis[0].type).toBe('time');
    expect(option.xAxis[1].type).toBe('time');
    expect(Array.isArray(formSeries.data)).toBe(true);
    expect(formSeries.data).toHaveLength(points.length);
    expect(formSeries.data[formSeries.data.length - 1][1]).toBe(points[points.length - 1].formSameDay);
    expect(formSeries.symbol).toBe('none');
    expect(option.dataZoom).toBeUndefined();
    expect(option.toolbox).toBeUndefined();
    expect(option.xAxis[1].minInterval).toBe(7 * DAY_MS);
    expect(option.xAxis[1].interval).toBe(7 * DAY_MS);
    expect(option.xAxis[1].splitNumber).toBeGreaterThanOrEqual(2);
    expect(option.xAxis[1].splitNumber).toBeLessThanOrEqual(7);
    expect(typeof option.xAxis[1].axisLabel.formatter).toBe('function');
    expect(option.xAxis[1].axisLabel.margin).toBe(3);
    expect(option.xAxis[0].axisPointer?.snap).toBe(true);
    expect(option.xAxis[1].axisPointer?.snap).toBe(true);
    expect(option.axisPointer?.snap).toBe(true);
    expect(option.tooltip?.axisPointer?.snap).toBe(true);
    expect(option.animation).toBe(false);
    expect(option.tooltip?.axisPointer?.axis).toBe('x');
    expect(option.yAxis?.[0]?.axisPointer?.show).toBe(false);
    expect(option.yAxis?.[1]?.axisPointer?.show).toBe(false);
    expect(mockChart.on).not.toHaveBeenCalledWith('datazoom', expect.any(Function));
    expect(mockChart.on).not.toHaveBeenCalledWith('restore', expect.any(Function));
  });

  it('should enable chart animation only when explicitly requested', async () => {
    component.useAnimations = true;

    fixture.detectChanges();
    await waitForChartStabilization();

    expect(getLastFullChartOption().animation).toBe(true);
  });

  it('should expose current-day readiness stats while keeping latest workout TSS from latest real point', async () => {
    component.absoluteLatestPoint = {
      time: Date.UTC(2024, 1, 5),
      trainingStressScore: 18,
      ctl: 42.2,
      atl: 44.1,
      formSameDay: -1.9,
      formPriorDay: -1.9,
    };

    fixture.detectChanges();
    await waitForChartStabilization();

    const labels = Array.from(
      fixture.nativeElement.querySelectorAll('.form-stat-label')
    ).map((element: Element) => element.textContent?.trim());
    expect(labels).toEqual([
      'Current CTL',
      'Current ATL',
      'Current TSB',
      'Latest workout TSS',
    ]);
    expect(component.status().title).toBe('Maintaining fitness');
    expect(component.headlineStats()).toEqual({
      fitness: {
        value: '11',
      },
      fatigue: {
        value: '12',
      },
      form: {
        value: '-2',
      },
      tss: {
        value: '18',
      },
    });
  });

  it('should show safe fallback headline values when latest points are unavailable', async () => {
    component.data = [];

    fixture.detectChanges();
    await waitForChartStabilization();

    expect(component.headlineStats()).toEqual({
      fitness: { value: '--' },
      fatigue: { value: '--' },
      form: { value: '--' },
      tss: { value: '--' },
    });
  });

  it('should show updating no-data messaging while form derived metrics are pending', async () => {
    component.formStatus = 'stale' as any;
    component.data = [];

    fixture.detectChanges();
    await waitForChartStabilization();

    expect(component.noDataErrorMessage).toBe('Training metrics are updating');
    expect(component.noDataErrorHint).toBe('We are recalculating your fitness, fatigue, and form.');
    expect(component.noDataErrorIcon).toBe('autorenew');
  });

  it('should extend form trend to today with zero-load decay days', async () => {
    dateNowSpy?.mockRestore();
    dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2024, 0, 10, 13, 0, 0));
    component.data = points;

    fixture.detectChanges();
    await waitForChartStabilization();

    const option = getLastFullChartOption();
    const formSeries = option.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');

    expect(formSeries.data.length).toBe(10);
    expect(option.xAxis[1].max).toBe(Date.UTC(2024, 0, 10));
    expect(option.xAxis[1].max).toBeGreaterThan(points[points.length - 1].time);
    expect(component.headlineStats().tss.value).toBe('22');
    expect(component.headlineStats().fitness.value).not.toBe('11');
  });

  it('should emit empty chart option when there are no form points', async () => {
    component.data = [];

    fixture.detectChanges();
    await waitForChartStabilization();

    const option = getLastFullChartOption();
    expect(option.series).toEqual([]);
    expect(option.xAxis).toEqual([]);
    expect(option.yAxis).toEqual([]);
  });

  it('should apply daily render points for W view by default with thinner line styling', async () => {
    const longRangePoints = buildLongRangePoints(260);
    component.data = longRangePoints;
    fixture.detectChanges();
    await waitForChartStabilization();

    const option = getLastFullChartOption();
    const formSeries = option.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');
    const fitnessSeries = option.series.find((entry: { name?: string }) => entry.name === 'Fitness (CTL)');
    const fatigueSeries = option.series.find((entry: { name?: string }) => entry.name === 'Fatigue (ATL)');

    expect(component.selectedGranularity()).toBe('w');
    expect(formSeries.data.length).toBe(longRangePoints.length);
    expect(option.xAxis[1].axisLabel.rotate).toBe(0);
    expect(option.xAxis[1].minInterval).toBe(7 * DAY_MS);
    expect(option.xAxis[1].splitNumber).toBeGreaterThanOrEqual(2);
    expect(option.xAxis[1].splitNumber).toBeLessThanOrEqual(7);
    expect(option.xAxis[1].min).toBeGreaterThan(longRangePoints[0].time);
    expect(option.xAxis[1].max).toBe(formSeries.data[formSeries.data.length - 1][0]);
    expect(typeof option.xAxis[1].axisLabel.formatter).toBe('function');
    expect(formSeries.symbol).toBe('none');
    expect(fitnessSeries.lineStyle.width).toBe(1.45);
    expect(fatigueSeries.lineStyle.width).toBe(1.45);
    expect(formSeries.lineStyle.width).toBe(1.3);
    expect(option.dataZoom).toBeUndefined();
    expect(option.toolbox).toBeUndefined();
  });

  it('should switch render granularity and timeline window via Material toggles without zoom/restore toolbar', async () => {
    const longRangePoints = buildLongRangePoints(1200);
    component.data = longRangePoints;
    fixture.detectChanges();
    await waitForChartStabilization();

    const weeklyOption = getLastFullChartOption();
    const weeklyFormSeries = weeklyOption.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');
    const weeklyLength = weeklyFormSeries.data.length;
    const weeklyMin = weeklyOption.xAxis[1].min;
    const weeklyMax = weeklyOption.xAxis[1].max;

    const granularityMenuButton = fixture.nativeElement.querySelector('.chart-range-selector-button');
    const granularityFullLabel = fixture.nativeElement.querySelector('.chart-range-selector-label-full');
    const granularityCompactLabel = fixture.nativeElement.querySelector('.chart-range-selector-label-compact');
    expect(granularityMenuButton).toBeNull();
    expect(granularityFullLabel).toBeNull();
    expect(granularityCompactLabel).toBeNull();
    expect(component.granularityOptions.map(option => option.label)).toEqual(['Week', 'Month', 'Year']);

    component.timelineWindow = 'm';
    fixture.detectChanges();
    await waitForChartStabilization();

    const monthlyOption = getLastFullChartOption();
    const monthlyFormSeries = monthlyOption.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');
    const monthlyLength = monthlyFormSeries.data.length;
    const monthlyMin = monthlyOption.xAxis[1].min;
    const monthlyMax = monthlyOption.xAxis[1].max;

    expect(component.selectedGranularity()).toBe('m');
    expect(monthlyOption.xAxis[1].minInterval).toBe(28 * DAY_MS);
    expect(monthlyOption.xAxis[1].splitNumber).toBeGreaterThanOrEqual(2);
    expect(monthlyOption.xAxis[1].splitNumber).toBeLessThanOrEqual(7);
    expect(monthlyLength).toBeLessThan(weeklyLength);
    expect(monthlyMin).toBeLessThan(weeklyMin);
    expect(monthlyMax).toBeLessThanOrEqual(weeklyMax);
    expect(monthlyOption.dataZoom).toBeUndefined();
    expect(monthlyOption.toolbox).toBeUndefined();

    component.timelineWindow = 'y';
    fixture.detectChanges();
    await waitForChartStabilization();

    const yearlyOption = getLastFullChartOption();
    const yearlyFormSeries = yearlyOption.series.find((entry: { name?: string }) => entry.name === 'Form (TSB)');
    const yearlyMin = yearlyOption.xAxis[1].min;
    const yearlyMax = yearlyOption.xAxis[1].max;

    expect(component.selectedGranularity()).toBe('y');
    expect(yearlyOption.xAxis[1].minInterval).toBe(365 * DAY_MS);
    expect(yearlyOption.xAxis[1].splitNumber).toBeGreaterThanOrEqual(2);
    expect(yearlyOption.xAxis[1].splitNumber).toBeLessThanOrEqual(7);
    expect(yearlyFormSeries.data.length).toBeLessThan(monthlyLength);
    expect(yearlyMin).toBe(yearlyFormSeries.data[0][0]);
    expect(yearlyMax).toBeLessThanOrEqual(weeklyMax);
    expect(yearlyMin).toBeLessThan(monthlyMin);
    expect(yearlyOption.dataZoom).toBeUndefined();
    expect(yearlyOption.toolbox).toBeUndefined();
  });

  it.each(['w', 'm'] as const)('scales both %s-view panes to the visible period rather than older extremes', async timelineWindow => {
    const history = buildLongRangePoints(1200).map((point, index) => index < 40
      ? { ...point, ctl: 1000, atl: 2000, formSameDay: -1000 } : point);
    component.data = history;
    component.timelineWindow = timelineWindow;
    fixture.detectChanges();
    await waitForChartStabilization();

    const recent = getLastFullChartOption();
    expect(recent.yAxis[0].min).toBe(0);
    expect(recent.yAxis[0].max).toBeLessThan(500);
    expect(recent.yAxis[1].min).toBe(0);
    expect(recent.yAxis[1].max).toBeLessThan(100);
    expect(recent.series[0].data[0][1]).toBe(1000);
    expect(recent.series[1].data[0][1]).toBe(2000);
    expect(recent.series[2].data[0][1]).toBe(-1000);

    component.timelineWindow = 'y';
    fixture.detectChanges();
    await waitForChartStabilization();
    const full = getLastFullChartOption();
    expect(full.yAxis[0].max).toBeGreaterThanOrEqual(2000);
    expect(full.yAxis[1].min).toBeLessThanOrEqual(-1000);
    expect(history[0]).toMatchObject({ ctl: 1000, atl: 2000, formSameDay: -1000 });
  });

  it('should render a rich tooltip card with shared dashboard tooltip typography', async () => {
    fixture.detectChanges();
    await waitForChartStabilization();

    const option = getLastFullChartOption();
    const tooltipHtml = option.tooltip.formatter([{ dataIndex: 0 }]);

    expect(tooltipHtml).toContain('qs-dashboard-echarts-tooltip-card');
    expect(tooltipHtml).toContain('Fitness');
    expect(tooltipHtml).toContain('Fatigue');
    expect(tooltipHtml).toContain('Form');
    expect(tooltipHtml).toContain('TSS');
    expect(tooltipHtml).toContain('Fitness change');
    expect(tooltipHtml).toContain('width:max-content');
    expect(tooltipHtml).toContain('font-size:14px');
    expect(tooltipHtml).toContain('font-size:13px');
    expect(tooltipHtml).toContain('font-size:12px');
    expect(tooltipHtml).not.toContain('min-width:312px');
    expect(tooltipHtml).not.toContain('font-size:16px');
    expect(tooltipHtml).not.toContain('aria-hidden="true"');

    const position = option.tooltip.position(
      [0, 0],
      [],
      null,
      null,
      { contentSize: [320, 150], viewSize: [360, 400] },
    );
    expect(position).toEqual([20, 8]);
  });

  it('should enable draggable x-axis tooltip handle on mobile viewport', async () => {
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
      await waitForChartStabilization();

      const option = getLastFullChartOption();
      expect(option.xAxis?.[0]?.axisPointer?.handle?.show).toBe(false);
      expect(option.xAxis?.[1]?.axisPointer?.handle?.show).toBe(true);
      expect(option.xAxis?.[1]?.axisPointer?.handle?.size).toBe(20);
      expect(option.xAxis?.[1]?.axisPointer?.handle?.margin).toBe(2);
      expect(option.xAxis?.[1]?.axisLabel?.margin).toBe(3);
      expect(option.grid?.[0]?.top).toBe('3%');
      expect(option.grid?.[0]?.height).toBe('36%');
      expect(option.grid?.[1]?.bottom).toBe(24);
      expect(option.grid?.[1]?.height).toBe('36%');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

});

describe('ChartsFormComponent styles', () => {
  it('should keep the mobile stat header compact above the two-pane chart', () => {
    const stylesPath = resolve(process.cwd(), 'src/app/components/charts/form/charts.form.component.scss');
    const styles = readFileSync(stylesPath, 'utf8');

    expect(styles).toContain('@media (max-width: bp.$bp-max-640)');
    expect(styles).toContain('padding: var(--space-1) var(--qs-dashboard-chart-content-inset, var(--space-2)) 0;');
    expect(styles).toContain('gap: var(--space-1);');
    expect(styles).toContain('margin-bottom: var(--space-1);');
    expect(styles).toContain('font-size: 1.08rem;');
    expect(styles).toContain('font-size: 0.66rem;');
    expect(styles).toContain('line-height: 1.08;');
  });
});
