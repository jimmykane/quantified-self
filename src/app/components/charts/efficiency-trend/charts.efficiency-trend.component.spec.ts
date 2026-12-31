import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { init } from 'echarts';
import { ChartsEfficiencyTrendComponent } from './charts.efficiency-trend.component';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { buildHomeSignalChartsPreviewData, HOME_SIGNAL_CHARTS_PREVIEW_ANCHOR_MS } from '../../home/home-signal-charts-preview-data.helper';

describe('ChartsEfficiencyTrendComponent', () => {
  let fixture: ComponentFixture<ChartsEfficiencyTrendComponent>;
  let component: ChartsEfficiencyTrendComponent;

  let mockLoader: {
    init: ReturnType<typeof vi.fn>;
    setOption: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    subscribeToViewportResize: ReturnType<typeof vi.fn>;
    attachMobileSeriesTapFeedback: ReturnType<typeof vi.fn>;
  };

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

    await TestBed.configureTestingModule({
      declarations: [ChartsEfficiencyTrendComponent],
      imports: [MatButtonModule, MatIconModule],
      providers: [
        { provide: EChartsLoaderService, useValue: mockLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsEfficiencyTrendComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    }
  });

  it('renders latest efficiency value and trend series', async () => {
    component.trend = {
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestValue: 1.92,
      points: [
        {
          weekStartMs: Date.UTC(2025, 11, 29),
          value: 1.8,
          sampleCount: 4,
          totalDurationSeconds: 12400,
        },
        {
          weekStartMs: Date.UTC(2026, 0, 5),
          value: 1.92,
          sampleCount: 3,
          totalDurationSeconds: 9600,
        },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.latestValueText).toBe('1.92');
  });

  it('shows the variation in unchanged preview values with a fitted, labelled y-axis', async () => {
    component.trend = buildHomeSignalChartsPreviewData(HOME_SIGNAL_CHARTS_PREVIEW_ANCHOR_MS).efficiencyTrend;
    const points = component.trend.points;
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());
    const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(option.series[0].data).toEqual(points.map(point => [point.weekStartMs, point.value]));
    expect(points.map(point => point.value)).toEqual([1.82, 1.85, 1.83, 1.88, 1.91, 1.94, 1.92, 1.96]);
    expect(option.yAxis.min).toBeGreaterThan(1.7);
    expect(option.yAxis.min).toBeLessThan(1.82);
    expect(option.yAxis.max).toBeGreaterThan(1.96);
    expect(option.yAxis.max).toBeLessThan(2.1);
    expect(option.yAxis.axisLabel).toMatchObject({ show: true, hideOverlap: true });
    expect(option.grid).toMatchObject({ bottom: 6, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' });
    expect(option.xAxis.axisLabel.margin).toBe(3);
    expect(option.xAxis.splitNumber).toBe(7);
  });

  it.each([0, 1.92])('renders a lone efficiency week as a native marker without changing values (%s)', async value => {
    component.trend = {
      latestWeekStartMs: Date.UTC(2026, 0, 5), latestValue: value,
      points: [{ weekStartMs: Date.UTC(2026, 0, 5), value, sampleCount: 1, totalDurationSeconds: 3600 }],
    };
    const before = structuredClone(component.trend);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    try {
      for (const [width, darkTheme] of [[320, false], [1200, true]] as const) {
        component.darkTheme = darkTheme;
        const option = component['buildOption'](component['getVisiblePoints']());
        const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width, height: 240 });

        try {
          rendered.setOption(option);
          const svg = new DOMParser().parseFromString(rendered.renderToSVGString(), 'image/svg+xml');
          expect(svg.querySelectorAll('[ecmeta_series_index="0"][ecmeta_data_index="0"]')).toHaveLength(1);
          const pixel = rendered.convertToPixel({ seriesIndex: 0 }, [Date.UTC(2026, 0, 5), value]);
          expect(rendered.containPixel({ gridIndex: 0 }, pixel)).toBe(true);
        } finally { rendered.dispose(); }
      }
    } finally { context.mockRestore(); }

    expect(component.showNoDataError).toBe(false);
    expect(component.trend).toEqual(before);
  });

  it('shows a single-week range marker and removes it when the range includes multiple weeks again', async () => {
    const end = Date.UTC(2026, 0, 5);
    component.trend = {
      latestWeekStartMs: end, latestValue: 1.92,
      points: [
        { weekStartMs: end - 20 * 7 * 86400000, value: 1.8, sampleCount: 2, totalDurationSeconds: 7200 },
        { weekStartMs: end, value: 1.92, sampleCount: 1, totalDurationSeconds: 3600 },
        { weekStartMs: end + 86400000, value: NaN, sampleCount: 0, totalDurationSeconds: 0 },
      ],
    };
    const before = structuredClone(component.trend);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());

    for (const [range, count] of [['8w', 1], ['all', 2], ['8w', 1]] as const) {
      mockLoader.setOption.mockClear();
      component.range = range;
      await vi.waitFor(() => expect(mockLoader.setOption).toHaveBeenCalled());
      const option = mockLoader.setOption.mock.calls.at(-1)?.[1] as Record<string, any>;
      expect(option.series[0].showSymbol).toBe(count === 1);
      expect(option.series[0].symbol).toBe(count === 1 ? 'circle' : 'none');
      expect(option.series[0].data).toEqual(count === 1
        ? [[end, 1.92]] : [[end - 20 * 7 * 86400000, 1.8], [end, 1.92]]);
      expect(option.series[0].itemStyle.color).toBe(option.series[0].lineStyle.color);
    }

    expect(component.trend).toEqual(before);
  });

  it('shows pending no-data message while stale', async () => {
    component.trend = { latestWeekStartMs: null, latestValue: null, points: [] };
    component.status = 'stale';

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showNoDataError).toBe(true);
    expect(component.noDataErrorMessage).toBe('Efficiency trend is updating');
  });

  it('includes year in x-axis labels for wide history spans', async () => {
    const points = [
      {
        weekStartMs: Date.UTC(2023, 0, 2),
        value: 1.7,
        sampleCount: 3,
        totalDurationSeconds: 8400,
      },
      {
        weekStartMs: Date.UTC(2026, 0, 5),
        value: 1.95,
        sampleCount: 4,
        totalDurationSeconds: 9200,
      },
    ];

    component.trend = {
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestValue: 1.95,
      points,
    };

    fixture.detectChanges();
    await fixture.whenStable();

    const option = (component as any).buildOption(points) as Record<string, any>;
    const formatter = option?.xAxis?.axisLabel?.formatter as ((value: number) => string);
    expect(typeof formatter).toBe('function');

    const firstLabel = formatter(Date.UTC(2023, 0, 1));
    const secondLabel = formatter(Date.UTC(2026, 0, 1));
    expect(firstLabel).not.toBe(secondLabel);
    expect(firstLabel).toMatch(/\d{4}/);
    expect(secondLabel).toMatch(/\d{4}/);
  });

  it('enables draggable x-axis tooltip handle on mobile viewport', async () => {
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
      component.trend = {
        latestWeekStartMs: Date.UTC(2026, 0, 5),
        latestValue: 1.92,
        points: [
          {
            weekStartMs: Date.UTC(2025, 11, 29),
            value: 1.8,
            sampleCount: 4,
            totalDurationSeconds: 12400,
          },
          {
            weekStartMs: Date.UTC(2026, 0, 5),
            value: 1.92,
            sampleCount: 3,
            totalDurationSeconds: 9600,
          },
        ],
      };
      fixture.detectChanges();
      await fixture.whenStable();
      await vi.waitFor(() => {
        expect(mockLoader.setOption).toHaveBeenCalled();
      });

      const setOptionCall = mockLoader.setOption.mock.calls.at(-1) || [];
      const optionCandidate = setOptionCall[1] || setOptionCall[0];
      const option = optionCandidate as Record<string, any>;
      expect(option?.tooltip?.triggerOn).toBe('click');
      expect(option?.xAxis?.axisPointer?.handle?.show).toBe(true);
      expect(option?.xAxis?.axisPointer?.handle?.size).toBe(20);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('filters to the selected weekly window from the tile header range', async () => {
    const baseWeekMs = Date.UTC(2025, 0, 6);
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    component.trend = {
      latestWeekStartMs: baseWeekMs + (59 * weekMs),
      latestValue: 2.1,
      points: Array.from({ length: 60 }, (_, index) => ({
        weekStartMs: baseWeekMs + (index * weekMs),
        value: 1.5 + (index / 100),
        sampleCount: 2,
        totalDurationSeconds: 7200,
      })),
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.chart-range-selector-button')).toBeNull();
    expect((component as any).getVisiblePoints()).toHaveLength(52);

    component.range = '8w';

    expect(component.selectedRange).toBe('8w');
    expect((component as any).getVisiblePoints()).toHaveLength(8);
  });
});
