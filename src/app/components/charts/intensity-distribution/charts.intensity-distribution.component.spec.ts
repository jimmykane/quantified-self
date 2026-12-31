import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataDistanceMiles, DataDuration } from '@sports-alliance/sports-lib';
import { formatUnitAwareDataValue } from '@shared/unit-aware-display';
import { ChartsIntensityDistributionComponent } from './charts.intensity-distribution.component';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';

describe('ChartsIntensityDistributionComponent', () => {
  let fixture: ComponentFixture<ChartsIntensityDistributionComponent>;
  let component: ChartsIntensityDistributionComponent;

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
      declarations: [ChartsIntensityDistributionComponent],
      imports: [MatButtonModule, MatIconModule],
      providers: [
        { provide: EChartsLoaderService, useValue: mockLoader },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn() } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(ChartsIntensityDistributionComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    }
  });

  it('renders latest easy/moderate/hard zone time with percentages as supporting detail', async () => {
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2025, 11, 31, 12, 0, 0, 0));
    component.distribution = {
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestEasyPercent: 50,
      latestModeratePercent: 30,
      latestHardPercent: 20,
      weeks: [
        {
          weekStartMs: Date.UTC(2025, 11, 29),
          easySeconds: 7200,
          moderateSeconds: 3600,
          hardSeconds: 1800,
          source: 'power',
        },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    dateNowSpy.mockRestore();

    expect(component.easyText).toBe('02h 00m');
    expect(component.moderateText).toBe('01h 00m');
    expect(component.hardText).toBe('30m');
    expect(component.easyPercentText).toBe('57%');
    expect(component.moderatePercentText).toBe('29%');
    expect(component.hardPercentText).toBe('14%');
    expect(component.weekZoneTimeText).toBe('03h 30m');
    expect(component.weekContextText.startsWith('Current week')).toBe(true);
  });

  it('shows latest-week context when latest bucket is not current week', async () => {
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 2, 10, 12, 0, 0, 0));
    component.distribution = {
      latestWeekStartMs: Date.UTC(2025, 11, 29),
      latestEasyPercent: 57,
      latestModeratePercent: 29,
      latestHardPercent: 14,
      weeks: [
        {
          weekStartMs: Date.UTC(2025, 11, 29),
          easySeconds: 7200,
          moderateSeconds: 3600,
          hardSeconds: 1800,
          source: 'power',
        },
      ],
    };

    fixture.detectChanges();
    await fixture.whenStable();
    dateNowSpy.mockRestore();

    expect(component.weekContextText.startsWith('Latest week')).toBe(true);
  });

  it('uses a stable caller-provided context label when supplied', async () => {
    component.weekContextTextOverride = 'Example training week';
    component.distribution = {
      latestWeekStartMs: Date.UTC(2026, 7, 31),
      latestEasyPercent: 84,
      latestModeratePercent: 14,
      latestHardPercent: 2,
      weeks: [{
        weekStartMs: Date.UTC(2026, 7, 31),
        easySeconds: 50400,
        moderateSeconds: 8400,
        hardSeconds: 1200,
        source: 'power',
      }],
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.weekContextText).toBe('Example training week');
  });

  it('shows pending no-data message when empty and stale', async () => {
    component.distribution = { latestWeekStartMs: null, latestEasyPercent: null, latestModeratePercent: null, latestHardPercent: null, weeks: [] };
    component.status = 'stale';

    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.showNoDataError).toBe(true);
    expect(component.noDataErrorMessage).toBe('Intensity distribution is updating');
  });

  it.each([null, { distance: [DataDistanceMiles.type] }])('shows mixed-source coverage with canonical durations for units %j', unitSettings => {
    component.unitSettings = unitSettings as typeof component.unitSettings;
    const weekStartMs = Date.UTC(2026, 5, 29);
    component.distribution = {
      weeks: [{ weekStartMs, easySeconds: 3600, moderateSeconds: 1800, hardSeconds: 900, source: 'power' }],
      latestWeekStartMs: weekStartMs, latestEasyPercent: 57.14, latestModeratePercent: 28.57, latestHardPercent: 14.29,
      coverageWeeks: [{ weekStartMs, powerActivityCount: 2, heartRateActivityCount: 1, excludedActivityCount: 3,
        powerZoneSeconds: 3600, heartRateZoneSeconds: 2700 }],
    };
    const formatter = (component as any).buildOption(component.distribution.weeks).tooltip.formatter;
    const html = formatter([{ axisValue: weekStartMs, seriesName: 'Easy', value: 3600 }]);
    expect(html).toContain('Zone sources: Power and heart rate');
    expect(html).toContain('Power: 2 activities · ' + formatUnitAwareDataValue(DataDuration.type, 3600, component.unitSettings, { compactDuration: true }));
    expect(html).toContain('Heart rate: 1 activity · ' + formatUnitAwareDataValue(DataDuration.type, 2700, component.unitSettings, { compactDuration: true }));
    expect(html).toContain('Without usable zones: 3 activities');
  });

  it('formats tooltip values as zone time with whole percentages', async () => {
    const weeks = [
      {
        weekStartMs: Date.UTC(2025, 11, 29),
        easySeconds: 7200,
        moderateSeconds: 3600,
        hardSeconds: 1800,
        source: 'power' as const,
      },
    ];

    component.distribution = {
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestEasyPercent: 50,
      latestModeratePercent: 30,
      latestHardPercent: 20,
      weeks,
    };

    fixture.detectChanges();
    await fixture.whenStable();

    const option = (component as any).buildOption(weeks) as Record<string, any>;
    const formatter = option?.tooltip?.formatter as ((params: Array<{ axisValue?: string | number; seriesName?: string; value?: number }>) => string);

    expect(typeof formatter).toBe('function');

    const tooltipHtml = formatter([
      { axisValue: Date.UTC(2025, 11, 29), seriesName: 'Easy', value: 7200 },
      { axisValue: Date.UTC(2025, 11, 29), seriesName: 'Moderate', value: 3600 },
      { axisValue: Date.UTC(2025, 11, 29), seriesName: 'Hard', value: 1800 },
    ]);

    expect(tooltipHtml).toContain('Week 1,');
    expect(tooltipHtml).toContain('2025 -');
    expect(tooltipHtml).toContain('2026');
    expect(tooltipHtml).toContain('Easy: 02h 00m · 57%');
    expect(tooltipHtml).toContain('Moderate: 01h 00m · 29%');
    expect(tooltipHtml).toContain('Hard: 30m · 14%');
    expect(tooltipHtml).not.toContain('57.1');
  });

  it('keeps a short hard-only week visibly short instead of normalizing it to 100% height', async () => {
    const weeks = [{
      weekStartMs: Date.UTC(2026, 0, 5),
      easySeconds: 0,
      moderateSeconds: 0,
      hardSeconds: 120,
      source: 'power' as const,
    }];

    component.distribution = {
      latestWeekStartMs: Date.UTC(2026, 0, 5),
      latestEasyPercent: 0,
      latestModeratePercent: 0,
      latestHardPercent: 100,
      weeks,
    };

    fixture.detectChanges();
    await fixture.whenStable();

    const option = (component as any).buildOption(weeks) as Record<string, any>;
    const formatter = option?.tooltip?.formatter as ((params: Array<{ axisValue?: string | number; seriesName?: string; value?: number }>) => string);

    expect(component.hardText).toBe('02m');
    expect(component.hardPercentText).toBe('100%');
    expect(component.weekZoneTimeText).toBe('02m');
    expect(option?.yAxis?.max).toBeUndefined();
    expect(option?.series?.[0]?.data).toEqual([0]);
    expect(option?.series?.[1]?.data).toEqual([0]);
    expect(option?.series?.[2]?.data).toEqual([120]);
    expect(formatter([{ axisValue: Date.UTC(2026, 0, 5), seriesName: 'Hard', value: 120 }]))
      .toContain('Hard: 02m · 100%');
  });

  it('keeps tooltip week headings specific when x-axis labels collapse to month-year', () => {
    const weekMs = 7 * 24 * 60 * 60 * 1000;

    const weeks = Array.from({ length: 30 }, (_, index) => ({
      weekStartMs: Date.UTC(2026, 0, 5) + (index * weekMs),
      easySeconds: 7200,
      moderateSeconds: 3600,
      hardSeconds: 1800,
      source: 'power' as const,
    }));

    const option = (component as any).buildOption(weeks) as Record<string, any>;
    const formatter = option?.tooltip?.formatter as ((params: Array<{ axisValue?: string | number; seriesName?: string; value?: number }>) => string);

    const tooltipHtml = formatter([
      { axisValue: Date.UTC(2026, 3, 6), seriesName: 'Easy', value: 7200 },
    ]);

    expect(tooltipHtml).toContain('Week 15,');
    expect(tooltipHtml).toContain('Apr');
    expect(tooltipHtml).toContain('2026 -');
    expect(tooltipHtml).not.toContain('Week of Apr 2026');
  });

  it('uses compact x-axis bounds and label spacing', () => {
    const weeks = [
      {
        weekStartMs: Date.UTC(2026, 0, 5),
        easySeconds: 7200,
        moderateSeconds: 3600,
        hardSeconds: 1800,
        source: 'power' as const,
      },
    ];

    const option = (component as any).buildOption(weeks) as Record<string, any>;

    expect(option.grid).toMatchObject({ bottom: 24, outerBoundsMode: 'auto', outerBounds: { bottom: 6 } });
    expect(option.xAxis.axisLabel.margin).toBe(3);
    expect(option.xAxis.axisLabel.interval).toBe(0);
  });

  it('thins weekly labels in compact tiles while retaining the first and last week', () => {
    Object.defineProperty(component.chartDiv.nativeElement, 'clientWidth', { configurable: true, value: 440 });

    const weeks = Array.from({ length: 12 }, (_, index) => ({
      weekStartMs: Date.UTC(2026, 5, 22) + (index * 7 * 24 * 60 * 60 * 1000),
      easySeconds: 7200,
      moderateSeconds: 3600,
      hardSeconds: 1800,
      source: 'power' as const,
    }));

    const option = (component as any).buildOption(weeks) as Record<string, any>;
    const interval = option.xAxis.axisLabel.interval as (index: number) => boolean;
    const visibleLabelCount = weeks.filter((_week, index) => interval(index)).length;

    expect(interval(0)).toBe(true);
    expect(interval(weeks.length - 1)).toBe(true);
    expect(visibleLabelCount).toBeLessThanOrEqual(6);
  });

  it('uses tap-only tooltip triggering on mobile viewport', () => {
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
      const weeks = [
        {
          weekStartMs: Date.UTC(2025, 11, 29),
          easySeconds: 7200,
          moderateSeconds: 3600,
          hardSeconds: 1800,
          source: 'power' as const,
        },
      ];

      const option = (component as any).buildOption(weeks) as Record<string, any>;

      expect(option?.tooltip?.triggerOn).toBe('click');
      expect(option?.tooltip?.confine).toBe(false);
      expect(typeof option?.tooltip?.appendTo).toBe('function');
      expect(option?.xAxis?.axisPointer?.triggerTooltip).toBe(true);
      expect(option?.xAxis?.axisPointer?.handle?.show).toBe(true);
      expect(option?.xAxis?.axisPointer?.handle?.size).toBe(20);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('formats x-axis labels with year for cross-year ranges', () => {
    const weeks = [
      {
        weekStartMs: Date.UTC(2025, 11, 29),
        easySeconds: 7200,
        moderateSeconds: 3600,
        hardSeconds: 1800,
        source: 'power' as const,
      },
      {
        weekStartMs: Date.UTC(2026, 0, 5),
        easySeconds: 5400,
        moderateSeconds: 1800,
        hardSeconds: 900,
        source: 'power' as const,
      },
    ];

    const option = (component as any).buildOption(weeks) as Record<string, any>;
    const formatter = option?.xAxis?.axisLabel?.formatter as ((value: string | number) => string);

    expect(typeof formatter).toBe('function');
    const label = formatter(Date.UTC(2026, 0, 5));
    expect(label).toContain('2026');
  });

  it('filters to the selected weekly window from the tile header range', async () => {
    const baseWeekMs = Date.UTC(2025, 0, 6);
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    component.distribution = {
      latestWeekStartMs: baseWeekMs + (59 * weekMs),
      latestEasyPercent: 50,
      latestModeratePercent: 30,
      latestHardPercent: 20,
      weeks: Array.from({ length: 60 }, (_, index) => ({
        weekStartMs: baseWeekMs + (index * weekMs),
        easySeconds: 3600 + index,
        moderateSeconds: 1800,
        hardSeconds: 900,
        source: 'power' as const,
      })),
    };

    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.chart-range-selector-button')).toBeNull();
    expect((component as any).getVisibleWeeks()).toHaveLength(52);

    component.range = '8w';

    expect(component.selectedRange).toBe('8w');
    expect((component as any).getVisibleWeeks()).toHaveLength(8);
  });

  it('allows the chart to fill a constrained parent card', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/charts/intensity-distribution/charts.intensity-distribution.component.scss'),
      'utf8',
    );

    expect(styles).toMatch(/:host\s*\{[\s\S]*display:\s*flex;[\s\S]*height:\s*100%;[\s\S]*min-height:\s*0;/);
    expect(styles).toMatch(/app-loading-overlay\s*\{[\s\S]*flex:\s*1 1 auto;[\s\S]*height:\s*100%;/);
    expect(styles).toMatch(/\.intensity-chart\s*\{[\s\S]*flex:\s*1 1 auto;/);
  });
});
