import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, SimpleChange } from '@angular/core';
import {
  ChartDataCategoryTypes,
  ChartDataValueTypes,
  DataDuration,
  DataDistance,
  DataPaceAvg,
  DataRecoveryTime,
  DistanceUnits,
  PaceUnits,
  TimeIntervals
} from '@sports-alliance/sports-lib';
import { formatUnitAwareDataValue, normalizeUserUnitSettings } from '@shared/unit-aware-display';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartsPieComponent } from './charts.pie.component';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { LoggerService } from '../../../services/logger.service';
import { formatDashboardNumericValue } from '../../../helpers/dashboard-chart-data.helper';
import { getOrCreateEChartsTooltipHost } from '../../../helpers/echarts-tooltip-host.helper';
import { getViewportConstrainedTooltipPosition } from '../../../helpers/echarts-tooltip-position.helper';
import {
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY,
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE,
  ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT,
} from '../../../helpers/echarts-theme.helper';

type ResizeObserverRecord = {
  trigger: () => void;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

function expectedRecoveryFinishMeta(finishTimeMs: number, compact = false): string {
  const finishDate = new Date(finishTimeMs);

  const date = finishDate.toLocaleDateString('en-US', {
    weekday: 'short', day: 'numeric', month: 'short',
  });

  const time = finishDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

  return `Expected by:${compact ? '\n' : ' '}${date} · ${time}`;
}

describe('ChartsPieComponent', () => {
  let fixture: ComponentFixture<ChartsPieComponent>;
  let component: ChartsPieComponent;
  let resizeObserverRecords: ResizeObserverRecord[];
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let originalRequestAnimationFrame: typeof requestAnimationFrame | undefined;
  let originalCancelAnimationFrame: typeof cancelAnimationFrame | undefined;

  const mockChart = {
    isDisposed: vi.fn().mockReturnValue(false),
    dispatchAction: vi.fn(),
  };

  let mockLoader: {
    init: ReturnType<typeof vi.fn>;
    setOption: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    subscribeToViewportResize: ReturnType<typeof vi.fn>;
    attachMobileSeriesTapFeedback: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    resizeObserverRecords = [];
    originalResizeObserver = globalThis.ResizeObserver;
    originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

    class ResizeObserverMock {
      public observe = vi.fn();
      public disconnect = vi.fn();

      constructor(callback: ResizeObserverCallback) {
        resizeObserverRecords.push({
          trigger: () => callback([], this as unknown as ResizeObserver),
          observe: this.observe,
          disconnect: this.disconnect,
        });
      }
    }

    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();

    mockLoader = {
      init: vi.fn().mockResolvedValue(mockChart),
      setOption: vi.fn(),
      resize: vi.fn(),
      dispose: vi.fn(),
      subscribeToViewportResize: vi.fn(() => () => { }),
      attachMobileSeriesTapFeedback: vi.fn(() => () => { }),
    };

    await TestBed.configureTestingModule({
      declarations: [ChartsPieComponent],
      providers: [
        { provide: EChartsLoaderService, useValue: mockLoader },
        {
          provide: AppEventColorService,
          useValue: {
            getColorForActivityTypeByActivityTypeGroup: vi.fn().mockReturnValue('#16B4EA')
          }
        },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } }
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsPieComponent);
    component = fixture.componentInstance;
    component.darkTheme = false;
    component.useAnimations = false;
    component.chartDataType = DataDistance.type;
    component.chartDataValueType = ChartDataValueTypes.Total;
    component.chartDataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
  });

  afterEach(() => {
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

  const waitForChartStabilization = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  const getLastOption = (): Record<string, any> => {
    return mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
  };

  it('keeps a long dashboard legend in its own bounded row below the donut', async () => {
    fixture.nativeElement.classList.add('dashboard-chart-frame');
    component.data = Array.from({ length: 14 }, (_, index) => ({
      type: `Sport ${index}`, [ChartDataValueTypes.Total]: index + 1, count: 1,
    }));
    fixture.detectChanges();
    await waitForChartStabilization();
    const option = getLastOption();
    expect(option.legend).toMatchObject({ type: 'scroll', orient: 'horizontal', bottom: 0, left: 8, right: 8 });
    expect(option.series[0].data).toHaveLength(14);
    expect(component.chartDiv.nativeElement.style.getPropertyValue('--qs-dashboard-chart-extra-height')).toBe('32px');
    expect(mockLoader.attachMobileSeriesTapFeedback.mock.calls.at(-1)?.[1]).toMatchObject({ legendScrollFeedback: true });
  });

  it('should initialize ECharts and render pie option', async () => {
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 60, count: 2 },
      { type: 'Cycling', [ChartDataValueTypes.Total]: 40, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;

    expect(mockLoader.init).toHaveBeenCalledTimes(1);
    expect(resizeObserverRecords).toHaveLength(1);
    expect(option.tooltip.renderMode).toBe('html');
    expect(option.tooltip.appendTo).toBe(getOrCreateEChartsTooltipHost);
    expect(option.tooltip.confine).toBe(false);
    expect(option.tooltip.position).toBe(getViewportConstrainedTooltipPosition);
    expect(option.series[0].type).toBe('pie');
    expect(option.series[0].data).toHaveLength(2);
    expect(mockChart.dispatchAction).toHaveBeenCalledWith({ type: 'hideTip' });
    expect(mockLoader.setOption.mock.calls.at(-1)?.[2]).toEqual({
      notMerge: false,
      lazyUpdate: false,
      replaceMerge: ['series']
    });
  });

  it('should keep activity-type slices ungrouped', async () => {
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 90, count: 5 },
      { type: 'Cycling', [ChartDataValueTypes.Total]: 5, count: 1 },
      { type: 'Swimming', [ChartDataValueTypes.Total]: 5, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    const names = option.series[0].data.map((entry: { name: string }) => entry.name);

    expect(names).toContain('Running');
    expect(names).toContain('Cycling');
    expect(names).toContain('Swimming');
    expect(names).not.toContain('Other');
    expect(option.series[0].data).toHaveLength(3);
  });

  it('should render center sub label as "per activity type" for activity categories', async () => {
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 60, count: 2 },
      { type: 'Cycling', [ChartDataValueTypes.Total]: 40, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.graphic[0].children[0].style.fontFamily).toBe(ECHARTS_DASHBOARD_CHART_TITLE_FONT_FAMILY);
    expect(option.graphic[0].children[0].style.fontSize).toBe(ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE);
    expect(option.graphic[0].children[0].style.fontWeight).toBe(ECHARTS_DASHBOARD_CHART_TITLE_FONT_WEIGHT);
    expect(option.graphic[0].children[2].style.text).toBe('Total per activity type');
  });

  it('should not group date-type slices', async () => {
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [
      { type: 1704067200000, time: 1704067200000, [ChartDataValueTypes.Total]: 90, count: 5 },
      { type: 1704153600000, time: 1704153600000, [ChartDataValueTypes.Total]: 5, count: 1 },
      { type: 1704240000000, time: 1704240000000, [ChartDataValueTypes.Total]: 5, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    const names = option.series[0].data.map((entry: { name: string }) => entry.name);

    expect(option.series[0].data).toHaveLength(3);
    expect(names).not.toContain('Other');
  });

  it('should render center sub label as "per month" for monthly date categories', async () => {
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Monthly;
    component.data = [
      { type: Date.UTC(2024, 0, 1), time: Date.UTC(2024, 0, 1), [ChartDataValueTypes.Total]: 90, count: 5 },
      { type: Date.UTC(2024, 1, 1), time: Date.UTC(2024, 1, 1), [ChartDataValueTypes.Total]: 10, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.graphic[0].children[2].style.text).toBe('Total per month');
  });

  it('should align the recovery summary, finish date, legend, and recovery color', async () => {
    const nowMs = Date.UTC(2024, 0, 3, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [
      { type: Date.UTC(2024, 0, 3), time: Date.UTC(2024, 0, 3), [ChartDataValueTypes.Total]: 5400, count: 1 },
    ];
    component.recoveryNow = {
      totalSeconds: 5400,
      endTimeMs: nowMs - (10 * 60 * 1000),
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;

    const expectedRemaining = formatUnitAwareDataValue(
      DataDuration.type,
      4800,
      component.userUnitSettings,
      { compactDuration: true, stripRepeatedUnit: true },
    );

    const recoverySliceNames = option.series[0].data.map((entry: { name: string }) => entry.name);
    expect(option.graphic[0].children[0].style.text).toBe('Recovery left');
    expect(option.graphic[0].children[1].style.text).toBe(expectedRemaining);
    expect(option.graphic[0].children[2].style.text).toBe(expectedRecoveryFinishMeta(nowMs + (4800 * 1000)));
    expect(recoverySliceNames).toEqual(['Recovery left', 'Elapsed']);
    expect(option.series[0].data[0].itemStyle.color).toBe('#ba1a1a');
    const tooltip = option.tooltip.formatter({ data: option.series[0].data[0] });
    expect(tooltip).toContain('Active total');
    expect(tooltip).toContain('Expected by');
    expect(tooltip).toContain(formatUnitAwareDataValue(
      DataDuration.type,
      5400,
      component.userUnitSettings,
      { compactDuration: true, stripRepeatedUnit: true },
    ));

    dateNowSpy.mockRestore();
  });

  it.each([280, 340])('fits a long recovery summary in a narrow %spx preview without changing its values', async width => {
    const now = Date.UTC(2026, 8, 11);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.recoveryNow = { totalSeconds: 4 * 86400 + 3500, endTimeMs: now - 3600000 };
    Object.defineProperty(component.chartDiv.nativeElement, 'clientWidth', { value: width, configurable: true });
    Object.defineProperty(component.chartDiv.nativeElement, 'clientHeight', { value: 260, configurable: true });
    fixture.detectChanges(); await fixture.whenStable();
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());
    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    const [label, value, meta] = option.graphic[0].children;
    expect(option.series[0].radius).toEqual(['54%', '74%']);
    expect(label.style.fontSize).toBeLessThan(ECHARTS_DASHBOARD_CHART_TITLE_FONT_SIZE);
    expect(value.style.fontSize).toBeLessThan(22);
    expect(value.style.text).toBe(formatDashboardNumericValue(DataDuration.type, 4 * 86400 - 100, undefined as any));
    expect(meta.style.text).toBe(expectedRecoveryFinishMeta(now + ((4 * 86400 - 100) * 1000), true));
    expect(meta.style.fontSize).toBe(10);
    expect(meta.style.width).toBeLessThan(260 * 0.54);
    expect(meta.style.overflow).toBe('break');
    nowSpy.mockRestore();
  });

  it('updates Recovery layout in both resize directions without rebuilding the chart or repeating unchanged work', async () => {
    const now = Date.UTC(2026, 8, 11);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = vi.fn(callback => { frames.push(callback);

      return frames.length; });
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.recoveryNow = { totalSeconds: 4 * 86400 + 3500, endTimeMs: now - 3600000 };

    const resize = (width: number, height: number) => {
      Object.defineProperty(component.chartDiv.nativeElement, 'clientWidth', { configurable: true, value: width });
      Object.defineProperty(component.chartDiv.nativeElement, 'clientHeight', { configurable: true, value: height });
    };

    resize(800, 400); fixture.detectChanges(); await fixture.whenStable();
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());
    const original = mockLoader.setOption.mock.calls.at(-1)![1] as any;
    expect(original.legend.orient).toBe('vertical');
    frames.shift()!(0);
    const writes = mockLoader.setOption.mock.calls.length;
    resize(280, 260); resizeObserverRecords[0].trigger(); frames.shift()!(16);
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalledTimes(writes + 1));
    const mobile = mockLoader.setOption.mock.calls.at(-1)![1] as any;
    expect(mobile.legend).toMatchObject({ orient: 'horizontal', top: 'bottom' });
    expect(mobile.graphic[0].children[1].style.text).toBe(original.graphic[0].children[1].style.text);
    expect(mobile.graphic[0].children[1].style.fontSize).toBeLessThan(original.graphic[0].children[1].style.fontSize);
    resizeObserverRecords[0].trigger(); frames.shift()!(32); await fixture.whenStable();
    expect(mockLoader.setOption).toHaveBeenCalledTimes(writes + 1);
    resize(800, 400); resizeObserverRecords[0].trigger(); frames.shift()!(48);
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalledTimes(writes + 2));
    expect((mockLoader.setOption.mock.calls.at(-1)![1] as any).legend.orient).toBe('vertical');
    expect(mockLoader.init).toHaveBeenCalledOnce();
    expect(mockLoader.dispose).not.toHaveBeenCalled();
    nowSpy.mockRestore();
  });

  it('should compute recovery total from currently active segments only', async () => {
    const nowMs = Date.UTC(2024, 0, 10, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [
      { type: Date.UTC(2024, 0, 10), time: Date.UTC(2024, 0, 10), [ChartDataValueTypes.Total]: 1, count: 1 },
    ];
    component.recoveryNow = {
      totalSeconds: 999999, // legacy aggregate value should not drive curated summary
      endTimeMs: nowMs,
      segments: [
        {
          totalSeconds: 6 * 3600,
          endTimeMs: nowMs - (10 * 3600 * 1000), // expired
        },
        {
          totalSeconds: 5 * 3600,
          endTimeMs: nowMs - (2 * 3600 * 1000), // 3h left
        },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;

    const expectedRemaining = formatUnitAwareDataValue(
      DataDuration.type,
      3 * 3600,
      component.userUnitSettings,
      { compactDuration: true, stripRepeatedUnit: true },
    );

    expect(option.graphic[0].children[1].style.text).toBe(expectedRemaining);
    expect(option.graphic[0].children[2].style.text)
      .toBe(expectedRecoveryFinishMeta(nowMs + (3 * 3600 * 1000)));
    expect(option.series[0].data[0].value).toBe(3 * 3600);
    expect(option.series[0].data[1].value).toBe(2 * 3600);

    dateNowSpy.mockRestore();
  });

  it('should keep generic summary when recovery mode is disabled for pie charts', async () => {
    component.enableRecoveryNowMode = false;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [
      { type: Date.UTC(2024, 0, 3), time: Date.UTC(2024, 0, 3), [ChartDataValueTypes.Total]: 5400, count: 1 },
    ];
    component.recoveryNow = {
      totalSeconds: 5400,
      endTimeMs: Date.UTC(2024, 0, 3, 11, 50, 0),
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.graphic[0].children[0].style.text).not.toBe('Recovery left');
    expect(option.series[0].data.map((entry: { name: string }) => entry.name)).not.toEqual(['Recovery left', 'Elapsed']);
  });

  it('should format pie center and tooltip values using passed unit settings', async () => {
    component.chartDataType = DataPaceAvg.type;
    component.chartDataValueType = ChartDataValueTypes.Average;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Monthly;
    component.userUnitSettings = normalizeUserUnitSettings({
      paceUnits: [PaceUnits.MinutesPerMile],
    });
    component.data = [
      { type: Date.UTC(2026, 2, 1), time: Date.UTC(2026, 2, 1), [ChartDataValueTypes.Average]: 422.3478623928474, count: 5 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;

    const expectedValue = formatDashboardNumericValue(
      DataPaceAvg.type,
      422.3478623928474,
      undefined as any,
      component.userUnitSettings,
    );

    expect(option.graphic[0].children[1].style.text).toBe(expectedValue);
    expect(option.tooltip.formatter({
      data: {
        name: 'Mar 2026',
        value: 422.3478623928474,
        percent: 100,
        count: 5,
      },
    })).toContain(expectedValue);
  });

  it('should format distance pie center and tooltip values using passed unit settings', async () => {
    component.chartDataType = DataDistance.type;
    component.chartDataValueType = ChartDataValueTypes.Total;
    component.chartDataCategoryType = ChartDataCategoryTypes.ActivityType;
    component.userUnitSettings = normalizeUserUnitSettings({
      distanceUnits: DistanceUnits.Miles,
    });
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 10000, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;

    const expectedValue = formatDashboardNumericValue(
      DataDistance.type,
      10000,
      undefined as any,
      component.userUnitSettings,
    );

    expect(option.graphic[0].children[1].style.text).toBe(expectedValue);
    expect(option.tooltip.formatter({
      data: {
        name: 'Running',
        value: 10000,
        percent: 100,
        count: 1,
      },
    })).toContain(expectedValue);
  });

  it('should use dark tooltip styles for dark chart theme', async () => {
    component.darkTheme = true;
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 10, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.tooltip.backgroundColor).toBe('#22282c');
  });

  it('should keep pie labels and connector lines disabled', async () => {
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 60, count: 2 },
      { type: 'Cycling', [ChartDataValueTypes.Total]: 40, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.series[0].label.show).toBe(false);
    expect(option.series[0].labelLine.show).toBe(false);
  });

  it('should ignore ngOnChanges before chart initialization', () => {
    component.ngOnChanges({
      data: new SimpleChange([], [{ type: 'Running', [ChartDataValueTypes.Total]: 12 }], false)
    });

    expect(mockLoader.setOption).not.toHaveBeenCalled();
  });

  it('should start a one-minute refresh timer only for active recovery contexts and clear it on destroy', async () => {
    const nowMs = Date.UTC(2024, 0, 3, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(() => 789 as any);
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [
      { type: Date.UTC(2024, 0, 3), time: Date.UTC(2024, 0, 3), [ChartDataValueTypes.Total]: 3600, count: 1 },
    ];
    component.recoveryNow = {
      totalSeconds: 3600,
      endTimeMs: nowMs - (300 * 1000),
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60 * 1000);
    fixture.destroy();
    expect(clearIntervalSpy).toHaveBeenCalledWith(789);

    clearIntervalSpy.mockRestore();
    setIntervalSpy.mockRestore();
    dateNowSpy.mockRestore();
  });

  it('should fully reset chart option when there is no data', async () => {
    component.data = [];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    const settings = mockLoader.setOption.mock.calls.at(-1)?.[2];

    expect(option.series).toEqual([]);
    expect(option.tooltip.show).toBe(false);
    expect(component.showNoDataError).toBe(true);
    expect(settings).toEqual({
      notMerge: true,
      lazyUpdate: false
    });
  });

  it('should re-enable tooltips after rendering an empty state', async () => {
    component.data = [];

    fixture.detectChanges();
    await waitForChartStabilization();
    expect(getLastOption().tooltip.show).toBe(false);

    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 42, count: 1 },
    ];
    component.ngOnChanges({
      data: new SimpleChange([], component.data, false),
    });
    await waitForChartStabilization();

    expect(getLastOption().tooltip.show).toBe(true);
    expect(mockLoader.setOption.mock.calls.at(-1)?.[2]).toEqual({
      notMerge: false,
      lazyUpdate: false,
      replaceMerge: ['series'],
    });
  });

  it('should suppress no-data overlay in curated recovery mode when recovery context is renderable', async () => {
    const nowMs = Date.UTC(2024, 0, 3, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [];
    component.recoveryNow = {
      totalSeconds: 5400,
      endTimeMs: nowMs - (10 * 60 * 1000),
    };

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(component.showNoDataError).toBe(false);
    dateNowSpy.mockRestore();
  });

  it('should show an updating message while curated recovery metrics are stale/building', async () => {
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [];
    component.recoveryNow = null;
    component.recoveryNowStatus = 'stale' as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(component.showNoDataError).toBe(true);
    expect(component.noDataErrorMessage).toBe('Recovery is updating');
    expect(component.noDataErrorHint).toBe('We are recalculating your current recovery window.');
    expect(component.noDataErrorIcon).toBe('autorenew');
  });

  it('should render a fully-recovered pie state (no overlay) when curated recovery is ready with no active recovery', async () => {
    const nowMs = Date.UTC(2024, 0, 3, 12, 0, 0);
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [];
    component.recoveryNow = {
      totalSeconds: 3600,
      endTimeMs: nowMs - (2 * 3600 * 1000), // expired
    };
    component.recoveryNowStatus = 'ready' as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(component.showNoDataError).toBe(false);
    expect(option.series[0].data.map((entry: { name: string }) => entry.name)).toEqual(['Recovered']);
    expect(option.graphic[0].children).toHaveLength(2);
    expect(option.graphic[0].children[0].style.text).toBe('No active recovery now');
    expect(option.graphic[0].children[1].style.text).toBe('You are fully recovered based on your latest activities.');
    dateNowSpy.mockRestore();
  });

  it('should keep default no-data message for failed curated recovery states', async () => {
    component.enableRecoveryNowMode = true;
    component.chartDataType = DataRecoveryTime.type;
    component.chartDataCategoryType = ChartDataCategoryTypes.DateType;
    component.chartDataTimeInterval = TimeIntervals.Daily;
    component.data = [];
    component.recoveryNow = null;
    component.recoveryNowStatus = 'failed' as any;

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(component.showNoDataError).toBe(true);
    expect(component.noDataErrorMessage).toBe('No data yet');
    expect(component.noDataErrorHint).toBe('Try a different date range or metric');
    expect(component.noDataErrorIcon).toBe('pie_chart');
  });

  it('should dispose chart on destroy', async () => {
    component.data = [
      { type: 'Running', [ChartDataValueTypes.Total]: 10, count: 1 },
    ];

    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.destroy();

    expect(mockLoader.dispose).toHaveBeenCalledWith(mockChart);
  });
});
