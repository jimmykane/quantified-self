import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartsFreshnessForecastComponent } from './charts.freshness-forecast.component';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';

describe('ChartsFreshnessForecastComponent', () => {
  let fixture: ComponentFixture<ChartsFreshnessForecastComponent>;
  let component: ChartsFreshnessForecastComponent;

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
      declarations: [ChartsFreshnessForecastComponent],
      providers: [
        { provide: EChartsLoaderService, useValue: mockLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsFreshnessForecastComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    }
  });

  it('renders current and +7d form values from derived forecast points', async () => {
    component.forecast = {
      generatedAtMs: Date.now(),
      points: [
        {
          dayMs: Date.UTC(2026, 0, 8),
          trainingStressScore: 20,
          ctl: 50,
          atl: 55,
          formSameDay: -5,
          formPriorDay: -4,
          isForecast: false,
        },
        {
          dayMs: Date.UTC(2026, 0, 15),
          trainingStressScore: 0,
          ctl: 47,
          atl: 40,
          formSameDay: 7,
          formPriorDay: 6,
          isForecast: true,
        },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.currentFormText).toBe('-5');
    expect(component.forecastFormText).toBe('7');
  });

  it('renders a labelled shared y-axis and zero guide when Form crosses zero', async () => {
    component.forecast = {
      generatedAtMs: Date.now(),
      points: [
        {
          dayMs: Date.UTC(2026, 0, 8),
          trainingStressScore: 20,
          ctl: 50,
          atl: 55,
          formSameDay: -5,
          formPriorDay: -4,
          isForecast: false,
        },
        {
          dayMs: Date.UTC(2026, 0, 15),
          trainingStressScore: 0,
          ctl: 47,
          atl: 40,
          formSameDay: 7,
          formPriorDay: 6,
          isForecast: true,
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

    expect(option.grid).toMatchObject({
      left: 6,
      bottom: 24,
      outerBoundsMode: 'auto',
      outerBoundsContain: 'axisLabel',
    });
    expect(option.yAxis.axisLabel).toMatchObject({ show: true, fontSize: 12 });
    expect(option.yAxis.axisLabel.formatter(12.5)).toBe('12.5');
    expect(option.series[2].markLine).toMatchObject({ data: [{ yAxis: 0 }] });
  });

  it('keeps the plot bounds compact on narrow chart tiles', async () => {
    Object.defineProperty(component.chartDiv.nativeElement, 'clientWidth', {
      configurable: true,
      value: 320,
    });
    component.forecast = {
      generatedAtMs: Date.now(),
      points: [
        {
          dayMs: Date.UTC(2026, 0, 8),
          trainingStressScore: 20,
          ctl: 50,
          atl: 55,
          formSameDay: -5,
          formPriorDay: -4,
          isForecast: false,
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

    expect(option.grid).toMatchObject({ left: 6, right: 6, bottom: 24 });
    expect(option.xAxis.axisLabel.margin).toBe(3);
    expect(option.yAxis.axisLabel).toMatchObject({ show: true, fontSize: 11 });
  });

  it('shows pending message when no points exist and status is stale', async () => {
    component.forecast = { generatedAtMs: Date.now(), points: [] };
    component.status = 'stale';

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showNoDataError).toBe(true);
    expect(component.noDataErrorMessage).toBe('Forecast is updating');
  });

  it('formats tooltip with labeled metrics and forecast context', async () => {
    const dayOne = Date.UTC(2026, 0, 8);
    const dayTwo = Date.UTC(2026, 0, 9);
    const dayThree = Date.UTC(2026, 0, 10);

    component.forecast = {
      generatedAtMs: Date.now(),
      points: [
        {
          dayMs: dayOne,
          trainingStressScore: 20,
          ctl: 50,
          atl: 55,
          formSameDay: -5,
          formPriorDay: -4,
          isForecast: false,
        },
        {
          dayMs: dayTwo,
          trainingStressScore: 24,
          ctl: 49,
          atl: 54,
          formSameDay: -5,
          formPriorDay: -5,
          isForecast: false,
        },
        {
          dayMs: dayThree,
          trainingStressScore: 0,
          ctl: 47,
          atl: 40,
          formSameDay: 7,
          formPriorDay: 6,
          isForecast: true,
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

    const option = optionCandidate as {
      tooltip?: {
        formatter?: (params: Array<{ data?: [number, number | null] }>) => string;
      };
    };

    const formatter = option.tooltip?.formatter;
    expect(typeof formatter).toBe('function');

    const tooltipHtml = formatter?.([{ data: [dayThree, 47] }]) || '';
    expect(tooltipHtml).toContain('qs-dashboard-echarts-tooltip-card');
    expect(tooltipHtml).toContain('font-size:14px');
    expect(tooltipHtml).toContain('font-size:13px');
    expect(tooltipHtml).toContain('font-size:12px');
    expect(tooltipHtml).toContain('Forecast · Day +1');
    expect(tooltipHtml).toContain('Fitness (CTL): 47');
    expect(tooltipHtml).toContain('Fatigue (ATL): 40');
    expect(tooltipHtml).toContain('Form (TSB): +7');
    expect(tooltipHtml).toContain('TSS: 0');
    expect(tooltipHtml).toContain('Δ Form vs prev: +12');
    expect(tooltipHtml).toContain('Assumes zero load.');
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
      component.forecast = {
        generatedAtMs: Date.now(),
        points: [
          {
            dayMs: Date.UTC(2026, 0, 8),
            trainingStressScore: 20,
            ctl: 50,
            atl: 55,
            formSameDay: -5,
            formPriorDay: -4,
            isForecast: false,
          },
          {
            dayMs: Date.UTC(2026, 0, 9),
            trainingStressScore: 0,
            ctl: 49,
            atl: 53,
            formSameDay: -4,
            formPriorDay: -5,
            isForecast: true,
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
});
