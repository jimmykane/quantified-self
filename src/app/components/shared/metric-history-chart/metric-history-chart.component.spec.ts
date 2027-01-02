import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { MetricHistoryChartComponent } from './metric-history-chart.component';
import { requireTestElement, optionalTestElement } from '../../../test-support/dom-elements';

const time = Date.UTC(2026, 7, 3);

const history = {
  caption: '8-week history', points: [
    { time, value: -2, valueText: '-2' },
    { time: time + 7 * 86400000, value: null, valueText: '--' },
    { time: time + 14 * 86400000, value: 3.2, valueText: '+3.2' },
  ],
};

async function setup() {
  const chart = { dispatchAction: vi.fn(), isDisposed: vi.fn(() => false) };
  const detach = vi.fn();

  const loader = {
    init: vi.fn().mockResolvedValue(chart), setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(),
    attachMobileSeriesTapFeedback: vi.fn(() => detach), subscribeToViewportResize: vi.fn((_callback: () => void) => () => undefined),
  };

  const haptics = { selection: vi.fn() };
  await TestBed.configureTestingModule({
    imports: [MetricHistoryChartComponent],
    providers: [
      { provide: EChartsLoaderService, useValue: loader },
      { provide: LoggerService, useValue: { error: vi.fn() } },
      { provide: AppHapticsService, useValue: haptics },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(MetricHistoryChartComponent);
  fixture.componentRef.setInput('history', history);
  fixture.componentRef.setInput('label', 'Form now');
  fixture.detectChanges();
  await fixture.whenStable();
  await vi.waitFor(() => expect(loader.setOption).toHaveBeenCalled());
  const option = () => loader.setOption.mock.calls.at(-1)![1];

  return { fixture, loader, chart, detach, haptics, option };
}

describe('MetricHistoryChartComponent', () => {
  it('shares the host lifecycle and haptic owner while hydration stays silent', async () => {
    const { fixture, loader, chart, detach, haptics, option } = await setup();
    expect(option().series[0].type).toBe('bar');
    expect(loader.attachMobileSeriesTapFeedback).toHaveBeenCalledTimes(1);
    expect(haptics.selection).not.toHaveBeenCalled();
    const image = requireTestElement(fixture.nativeElement.querySelector('[role="img"]'), HTMLElement);
    expect(image.getAttribute('aria-label')).toContain('+3.2');
    expect(image.getAttribute('aria-label')).toContain('Unavailable');

    fixture.componentRef.setInput('darkTheme', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(loader.init).toHaveBeenLastCalledWith(image, 'dark', undefined));
    await vi.waitFor(() => expect(loader.setOption).toHaveBeenCalledTimes(2));
    expect(haptics.selection).not.toHaveBeenCalled();
    fixture.destroy();
    expect(detach).toHaveBeenCalled();
    expect(loader.dispose).toHaveBeenCalledWith(chart);
  });

  it('keeps dates, legend, accessible text and empty observations aligned in both featured charts', async () => {
    const { fixture, option } = await setup();
    fixture.componentRef.setInput('label', 'Fitness');
    fixture.componentRef.setInput('history', {
      ...history, featured: { kind: 'comparison', label: 'Fatigue', color: 'orange', points: [
        { time: time + 7 * 86400000, value: 0, valueText: '0' },
      ] },
    });
    fixture.detectChanges();
    await vi.waitFor(() => expect(option().series).toHaveLength(2));
    expect(option().series[1].data.map((pair: unknown[]) => pair[1])).toEqual([null, 0, null]);
    expect(option().series[0].connectNulls).toBe(false);
    const tooltip = option().tooltip.formatter([{ data: option().series[1].data[1] }]);
    expect(tooltip).toContain('Fatigue');
    expect(tooltip).toContain('Unavailable');
    expect(fixture.componentInstance.accessibleSummary()).toContain('Fatigue 0');
    fixture.componentRef.setInput('label', 'Sleep score');
    fixture.componentRef.setInput('history', {
      caption: 'Last 2 recorded nights', featured: { kind: 'score', color: 'purple' }, points: [
        { time, value: 90, valueText: '90' }, { time: time + 86400000, value: 75, valueText: '75' },
      ],
    });
    fixture.detectChanges();
    await vi.waitFor(() => expect(option().series[0].type).toBe('bar'));
    expect(option().yAxis).toMatchObject({ min: 0, max: 100 });
    expect(option().series[0].label.formatter({ dataIndex: 1 })).toBe('75');
    expect(option().tooltip.formatter([{ data: option().series[0].data[0] }])).not.toContain('Week');
  });

  it('uses preformatted values and the shared escaped tooltip for weekly history', async () => {
    const { option } = await setup();
    const tooltip = option().tooltip.formatter([{ data: [time + 14 * 86400000, 3.2] }]);
    expect(tooltip).toContain('+3.2');
    expect(tooltip).toContain('Week');
    expect(option().series[0].data[1]).toEqual([time + 7 * 86400000, null]);
    expect(option().tooltip.formatter([{ data: [time + 7 * 86400000, null] }])).toContain('Unavailable');
  });

  it('uses click tooltips on phones and identifies the forecast as a scenario', async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as any;

    try {
      const { fixture, option, loader, haptics } = await setup();
      expect(option().tooltip.triggerOn).toBe('click');
      fixture.componentRef.setInput('history', { ...history, mode: 'forecast', caption: 'Next 7 days · no additional load' });
      fixture.detectChanges();
      await vi.waitFor(() => expect(loader.setOption).toHaveBeenCalledTimes(2));
      expect(option().series[0]).toMatchObject({ type: 'line', connectNulls: false, lineStyle: { type: 'dashed' } });
      const tooltip = option().tooltip.formatter([{ data: [time, -2] }]);
      expect(tooltip).toContain('a scenario, not a prediction');
      const content = document.createElement('div');
      content.innerHTML = tooltip;
      const explanation = Array.from(content.querySelectorAll('div')).find(element => element.childElementCount === 0 && element.textContent === 'No additional training load; a scenario, not a prediction.');
      expect(explanation?.style.whiteSpace).toBe('normal');
      expect(explanation?.style.overflowWrap).toBe('anywhere');
      expect(haptics.selection).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = original;
    }
  });

  it('refreshes tooltip interaction after resizing across the phone breakpoint without input changes', async () => {
    const original = window.matchMedia;
    let mobile = false;
    window.matchMedia = vi.fn(() => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as any;

    try {
      const { fixture, loader, haptics, option } = await setup();
      expect(option().tooltip.triggerOn).toBe('mousemove|click');
      const image = optionalTestElement(fixture.nativeElement.querySelector('[role="img"]'), HTMLElement);
      Object.defineProperties(image, { clientWidth: { value: 200, configurable: true }, clientHeight: { value: 38 } });
      const resize: () => void = loader.subscribeToViewportResize.mock.calls[0][0];
      mobile = true;
      resize();
      await vi.waitFor(() => expect(option().tooltip.triggerOn).toBe('click'));
      expect(option().tooltip.confine).toBe(false);
      expect(option().tooltip.appendTo).toBeTypeOf('function');

      Object.defineProperty(image, 'clientWidth', { value: 300, configurable: true });
      mobile = false;
      resize();
      await vi.waitFor(() => expect(option().tooltip.triggerOn).toBe('mousemove|click'));
      expect(option().tooltip.confine).toBe(false);
      expect(haptics.selection).not.toHaveBeenCalled();
      expect(loader.attachMobileSeriesTapFeedback).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = original;
    }
  });
});
