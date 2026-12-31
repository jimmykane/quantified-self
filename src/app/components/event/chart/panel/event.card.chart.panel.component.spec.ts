import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, NgZone, SimpleChange } from '@angular/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatSnackBar } from '@angular/material/snack-bar';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DataAirPower,
  DataAltitude,
  DataCadence,
  DataSpeed,
  DataStrokeRate,
  DataSwimPace,
  ChartCursorBehaviours,
  DataDepth,
  DataDistance,
  DataGNSSDistance,
  DataGNSSDistanceMiles,
  DataStrydDistance,
  DataHeartRate,
  DataPotentialStamina,
  DataPower,
  DataStamina,
  DistanceUnits,
  WeightUnits,
  ElevationUnits,
  SpeedUnits,
  DynamicDataLoader,
  LapTypes,
  XAxisTypes,
} from '@sports-alliance/sports-lib';
import {
  ENABLE_LIVE_SELECTION_PREVIEW_STATS,
  EventCardChartPanelComponent
} from './event.card.chart.panel.component';
import { EChartsLoaderService } from '../../../../services/echarts-loader.service';
import { LoggerService } from '../../../../services/logger.service';
import { AppShareService } from '../../../../services/app.share.service';
import { getOrCreateEChartsTooltipHost } from '../../../../helpers/echarts-tooltip-host.helper';
import { getViewportConstrainedTooltipPosition } from '../../../../helpers/echarts-tooltip-position.helper';
import { MaterialModule } from '../../../../modules/material.module';
import { resolveDeviceChartColor } from '../../../../helpers/device-chart-appearance.helper';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { init } from 'echarts';
import type { LineSeriesOption } from 'echarts/charts';
import { AppHapticsService } from '../../../../services/app.haptics.service';
import { requireTestElement } from '../../../../test-support/dom-elements';

describe('EventCardChartPanelComponent', () => {
  let fixture: ComponentFixture<EventCardChartPanelComponent>;
  let component: EventCardChartPanelComponent;
  let intersectionObserverCallbacks: IntersectionObserverCallback[] = [];
  let intersectionObserverObserveSpies: Array<ReturnType<typeof vi.fn>> = [];
  let intersectionObserverDisconnectSpies: Array<ReturnType<typeof vi.fn>> = [];
  let originalIntersectionObserver: typeof IntersectionObserver | undefined;
  let originalRequestFullscreenDescriptor: PropertyDescriptor | undefined;
  let originalExitFullscreenDescriptor: PropertyDescriptor | undefined;
  let originalFullscreenElementDescriptor: PropertyDescriptor | undefined;
  let originalMatchMedia: typeof window.matchMedia | undefined;

  const zr = {
    on: vi.fn(),
    off: vi.fn(),
  };

  const chart = {
    on: vi.fn(),
    off: vi.fn(),
    getZr: vi.fn(() => zr),
    dispatchAction: vi.fn(),
    getOption: vi.fn().mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 120,
        }
      ]
    }),
    setOption: vi.fn(),
    convertFromPixel: vi.fn((_finder: unknown, value: number | number[]) => value),
    convertToPixel: vi.fn((_finder: unknown, value: number | number[]) => value),
    resize: vi.fn(),
    dispose: vi.fn(),
    isDisposed: vi.fn().mockReturnValue(false),
  } as any;

  const eChartsLoaderMock = {
    init: vi.fn().mockResolvedValue(chart),
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    subscribeToViewportResize: vi.fn(() => () => { }),
    attachMobileSeriesTapFeedback: vi.fn(() => () => { }),
  };

  const shareServiceMock = {
    copyElementImageToClipboard: vi.fn().mockResolvedValue(undefined),
  };

  const snackBarMock = {
    open: vi.fn(),
  };

  const hapticsMock = { selection: vi.fn() };

  const altitudeGradeColors = {
    moderate: '#F9A825',
    hard: '#E64A19',
    verySteep: '#7F1D1D',
  };

  it('renders four device patterns with matching accessible legend samples and overlay styles', async () => {
    component.strokeWidth = 1;
    const base = component.panel!.series[0];
    component.showActivityNamesInTooltip = true;
    component.panel = { ...component.panel!, series: ['solid', 'dashed', 'dotted', 'dash-dot'].map((lineStyle, index) => ({
      ...base, id: `device-${index}`, activityID: `device-${index}`, activityName: `Device ${index + 1}`, lineStyle,
    })) } as any;
    component.overlayPanel = { ...component.panel, dataType: DataAltitude.type, displayName: 'Altitude' } as any;
    await renderComponent();
    const option = getRenderedOption();
    expect(option.series.slice(0, 4).map((series: any) => series.lineStyle.type)).toEqual(['solid', 'dashed', 'dotted', [8, 3, 2, 3]]);
    expect(option.series.slice(4).map((series: any) => series.lineStyle.type)).toEqual(['solid', 'dashed', 'dotted', [8, 3, 2, 3]]);
    expect(option.series.every((series: any) => series.lineStyle.width === 1)).toBe(true);
    expect(option.series.slice(4).every((series: any) => series.lineStyle.opacity === 1)).toBe(true);
    expect(option.series[4].lineStyle.width).toBe(option.series[0].lineStyle.width);
    const samples = [...fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-dot--line')];
    expect(samples.map(sample => sample.getAttribute('aria-label'))).toEqual([
      'solid line', 'dashed line', 'dotted line', 'dash-dot line', 'solid line', 'dashed line', 'dotted line', 'dash-dot line',
    ]);
    expect(samples[1].style.borderTopStyle).toBe('dashed');
    expect(samples[2].style.borderTopStyle).toBe('dotted');
    expect(samples[3].classList.contains('event-chart-panel__series-legend-dot--dash-dot')).toBe(true);
    expect(samples[0].style.getPropertyValue('--series-line-width')).toBe(`${option.series[0].lineStyle.width}px`);
    expect(samples[4].style.getPropertyValue('--series-line-width')).toBe(`${option.series[4].lineStyle.width}px`);

    component.panel = { ...component.panel!, series: component.panel!.series.map(series => ({ ...series, lineStyle: undefined })) };
    component.overlayPanel = { ...component.overlayPanel!, series: component.overlayPanel!.series.map(series => ({ ...series, lineStyle: undefined })) };
    // Model changes use ECharts merge updates; explicitly solid types clear old dashes.
    fixture.componentRef.setInput('panel', component.panel);
    fixture.componentRef.setInput('overlayPanel', component.overlayPanel);
    await renderComponent();
    const disabledOption = getRenderedOption();
    expect(disabledOption.series.every((series: any) => series.lineStyle.type === 'solid')).toBe(true);
    expect(disabledOption.series[0].lineStyle.width).toBe(1);
    expect(disabledOption.series[4].lineStyle.width).toBe(1);
    expect(disabledOption.series[4].lineStyle.opacity).toBeLessThan(1);
    expect(fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-dot--line')).toHaveLength(0);
  });

  it.each([0.5, 1, 2, 6])('keeps primary, overlay and legend widths unchanged when enabling patterns at %spx', async (strokeWidth) => {
    component.strokeWidth = strokeWidth;
    component.showActivityNamesInTooltip = true;
    component.overlayPanel = { ...component.panel!, dataType: DataAltitude.type, displayName: 'Altitude' };
    await renderComponent();
    const normalWidths = getRenderedOption().series.map((series: any) => series.lineStyle.width);
    expect(normalWidths[0]).toBe(strokeWidth);

    fixture.componentRef.setInput('panel', { ...component.panel!, series: component.panel!.series.map(series => ({ ...series, lineStyle: 'dashed' })) });
    fixture.componentRef.setInput('overlayPanel', { ...component.overlayPanel!, series: component.overlayPanel!.series.map(series => ({ ...series, lineStyle: 'dashed' })) });
    await renderComponent();
    expect(getRenderedOption().series.map((series: any) => series.lineStyle.width)).toEqual(normalWidths);
    const samples = [...fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-dot--line')];
    expect(samples.map(sample => sample.style.getPropertyValue('--series-line-width'))).toEqual(normalWidths.map(width => `${width}px`));
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 120,
        }
      ]
    });
    intersectionObserverCallbacks = [];
    intersectionObserverObserveSpies = [];
    intersectionObserverDisconnectSpies = [];
    originalIntersectionObserver = globalThis.IntersectionObserver;

    class IntersectionObserverMock {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      takeRecords = vi.fn().mockReturnValue([]);
      root = null;
      rootMargin = '';
      thresholds = [0.1];

      constructor(callback: IntersectionObserverCallback) {
        intersectionObserverCallbacks.push(callback);
        intersectionObserverObserveSpies.push(this.observe);
        intersectionObserverDisconnectSpies.push(this.disconnect);
      }
    }

    globalThis.IntersectionObserver = IntersectionObserverMock as unknown as typeof IntersectionObserver;
    originalRequestFullscreenDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'requestFullscreen');
    originalExitFullscreenDescriptor = Object.getOwnPropertyDescriptor(document, 'exitFullscreen');
    originalFullscreenElementDescriptor = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    originalMatchMedia = window.matchMedia;
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: null,
    });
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
      imports: [MaterialModule, NoopAnimationsModule],
      declarations: [EventCardChartPanelComponent],
      providers: [
        { provide: AppHapticsService, useValue: hapticsMock },
        { provide: EChartsLoaderService, useValue: eChartsLoaderMock },
        { provide: LoggerService, useValue: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() } },
        { provide: AppShareService, useValue: shareServiceMock },
        { provide: MatSnackBar, useValue: snackBarMock },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();

    fixture = TestBed.createComponent(EventCardChartPanelComponent);
    component = fixture.componentInstance;
    component.panel = {
      dataType: 'power',
      displayName: 'Power',
      unit: 'W',
      colorGroupKey: 'Power',
      minX: 0,
      maxX: 100,
      series: [
        {
          id: 'a1::power',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#ff0000',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 100, time: 0 },
            { x: 10, y: 120, time: 10 },
          ],
        }
      ]
    };
    component.xAxisType = XAxisTypes.Duration;
    component.xDomain = { start: 0, end: 120 };
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
  });

  afterEach(() => {
    document.getElementById('qs-echarts-tooltip-host')?.remove();

    if (originalIntersectionObserver) {
      globalThis.IntersectionObserver = originalIntersectionObserver;
    } else {
      delete (globalThis as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
    }

    if (originalRequestFullscreenDescriptor) {
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', originalRequestFullscreenDescriptor);
    } else {
      delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
    }

    if (originalExitFullscreenDescriptor) {
      Object.defineProperty(document, 'exitFullscreen', originalExitFullscreenDescriptor);
    } else {
      delete (document as Document & { exitFullscreen?: unknown }).exitFullscreen;
    }

    if (originalFullscreenElementDescriptor) {
      Object.defineProperty(document, 'fullscreenElement', originalFullscreenElementDescriptor);
    } else {
      delete (document as Document & { fullscreenElement?: unknown }).fullscreenElement;
    }

    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    } else {
      delete (window as Window & { matchMedia?: unknown }).matchMedia;
    }
  });

  async function flushQueuedChartRefreshes(iterations = 4): Promise<void> {
    for (let index = 0; index < iterations; index += 1) {
      await fixture.whenStable();
      await Promise.resolve();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  async function waitForChartStabilization(iterations = 6): Promise<void> {
    for (let index = 0; index < iterations; index += 1) {
      await fixture.whenStable();
      await Promise.resolve();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  async function renderComponent(): Promise<void> {
    fixture.detectChanges();
    await waitForChartStabilization();
  }

  function getRenderedOption(): any {
    return eChartsLoaderMock.setOption.mock.calls.findLast(([, option]) =>
      option?.series?.some(series => series.type === 'line'))?.[1] as any;
  }

  function setPowerPanel(values = [100, 100, 396, 200, 0, 100, 110]): void {
    fixture.componentRef.setInput('panel', buildTestPanel(DataPower.type,
      values.map((y, index) => ({ x: index, y, time: index * 1000 })), { displayName: 'Power' }));
    fixture.componentRef.setInput('xDomain', { start: 0, end: values.length - 1 });
  }

  function getFullPowerOption(): ReturnType<typeof getRenderedOption> {
    return eChartsLoaderMock.setOption.mock.calls.findLast(([, option]) => option?.series?.some(series => series.id === `a1::${DataPower.type}`))?.[1];
  }

  it('defaults Power to Raw, switches through Material with one haptic and keeps range stats and source data unchanged', async () => {
    setPowerPanel();
    fixture.componentRef.setInput('selectedRange', { start: 0, end: 6 });
    await renderComponent();
    expect(component.powerView()).toBe('raw');
    expect(fixture.nativeElement.querySelector('mat-button-toggle[value="raw"] button').getAttribute('aria-checked')).toBe('true');
    expect(getFullPowerOption().series).toHaveLength(1);
    expect(hapticsMock.selection).not.toHaveBeenCalled();
    const source = structuredClone(component.panel);
    const stats = structuredClone(component.rangeStats);

    fixture.nativeElement.querySelector('mat-button-toggle[value="3s"] button').click();
    await renderComponent();
    const option = getFullPowerOption();
    expect(component.powerView()).toBe('3s');
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
    expect([...option.series[0].data].slice(0, 6)).toEqual([0, NaN, 1, NaN, 2, 596 / 3]);
    expect(option.series).toHaveLength(2);
    expect(option.series[0].areaStyle.opacity).toBe(0);
    expect(option.series[1]).toMatchObject({ type: 'custom', silent: true, clip: true });
    expect(option.series[1].data).toContainEqual([2, 396, 596 / 3]);
    expect(option.series[1].data).toContainEqual([4, 0, 596 / 3]);
    expect(component.panel).toEqual(source);
    expect(component.rangeStats).toEqual(stats);

    component.setPowerView('3s');
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
    component.setPowerView('raw');
    await renderComponent();
    expect(getFullPowerOption().series).toHaveLength(1);
    expect(Array.from(getFullPowerOption().series[0].data)).toEqual(source!.series[0].points!.flatMap(p => [p.x, p.y]));
    expect(component.rangeStats).toEqual(stats);
  });

  it('keeps each comparison and its recorded extrema independent, preserves overlays and rebuckets on zoom', async () => {
    setPowerPanel();
    const primary = component.panel!;
    fixture.componentRef.setInput('panel', { ...primary, series: [...primary.series,
      { ...primary.series[0], id: 'second::Power', activityID: 'second', points: primary.series[0].points!.map(p => ({ ...p, y: p.y! * 2 })) }] });
    fixture.componentRef.setInput('overlayPanel', buildTestPanel(DataHeartRate.type, [120, 130]));
    await renderComponent();
    component.setPowerView('3s');
    await renderComponent();
    const option = getFullPowerOption();
    expect(option.series.map(series => series.type)).toEqual(['line', 'custom', 'line', 'custom', 'line']);
    expect(option.series[2].data[5]).toBe(option.series[0].data[5] * 2);
    expect(Array.from(option.series[4].data)).toEqual([0, 120, 10, 130]);
    expect(option.series[3].data).toContainEqual([2, 792, 1192 / 3]);
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 3, endValue: 6 }] });
    fixture.componentRef.setInput('sharedZoomRange', { start: 3, end: 6 });
    component['applyCanonicalAxisScales']();
    const update = eChartsLoaderMock.setOption.mock.calls.at(-1)![1];
    expect(update.series.map(series => series.id)).toEqual([
      'power-whiskers::a1::Power', 'power-whiskers::second::Power',
    ]);
    expect(update.series.slice(0, 2).every(series => series.data.every(point => point[0] >= 3 && point[0] <= 6))).toBe(true);
    expect(eChartsLoaderMock.setOption.mock.calls.at(-1)![2].replaceMerge).toBeUndefined();
    expect(component.panel).toEqual({ ...primary, series: [...primary.series,
      { ...primary.series[0], id: 'second::Power', activityID: 'second', points: primary.series[0].points!.map(p => ({ ...p, y: p.y! * 2 })) }] });
    expect(component.powerView()).toBe('3s');
  });

  it('keeps recorded minimum and maximum while a zoomed 3s average includes samples before the visible range', async () => {
    setPowerPanel([900, 900, 900, 500, 490, 480]);
    fixture.componentRef.setInput('selectedRange', { start: 3, end: 5 });
    await renderComponent();
    const recordedStats = structuredClone(component.rangeStats);
    component.setPowerView('3s');
    await renderComponent();
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 3, endValue: 5 }] });
    component['applyCanonicalAxisScales']();
    const update = eChartsLoaderMock.setOption.mock.calls.at(-1)![1];
    expect(update.yAxis.max).toBeGreaterThanOrEqual(2300 / 3);
    expect(update.series[0].data).toContainEqual([3, 500, 2300 / 3]);
    expect(update.series[0].data).toContainEqual([5, 480, 490]);
    expect(component.rangeStats).toEqual(recordedStats);
    expect(recordedStats[0].min.value).toBe(String(DynamicDataLoader.getDataInstanceFromDataType(DataPower.type, 480).getDisplayValue()));
    expect(recordedStats[0].max.value).toBe(String(DynamicDataLoader.getDataInstanceFromDataType(DataPower.type, 500).getDisplayValue()));
    expect(component.panel!.series[0].points!.slice(3).map(point => point.y)).toEqual([500, 490, 480]);
  });

  it('scales a narrow 3s view to the average segment without offscreen raw whiskers', async () => {
    setPowerPanel([100, 100, 100, 900, 100]);
    await renderComponent();
    const before = structuredClone(component.panel);
    component.setPowerView('3s');
    await renderComponent();
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 2.25, endValue: 2.75 }] });
    component['applyCanonicalAxisScales']();
    const update = eChartsLoaderMock.setOption.mock.calls.at(-1)![1];
    expect(update.yAxis.min).toBeLessThanOrEqual(100);
    expect(update.yAxis.max).toBeGreaterThanOrEqual(1100 / 3);
    expect(update.yAxis.max).toBeLessThan(900);
    expect(update.series[0].data).toEqual([]); // No recorded whisker lies inside this range.
    expect(component.panel).toEqual(before);
  });

  it('renders recorded whiskers in ECharts, keeps the 3s line on zoom and removes whiskers on Raw', async () => {
    setPowerPanel();
    await renderComponent();
    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });
    const applyFull = () => rendered.setOption(getFullPowerOption(), { notMerge: false, replaceMerge: ['series', 'xAxis', 'yAxis', 'dataZoom'], lazyUpdate: false });

    try {
      applyFull();
      component.setPowerView('3s');
      await renderComponent();
      applyFull();
      expect(rendered.getOption().series).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'a1::Power', type: 'line' }),
        expect.objectContaining({ id: 'power-whiskers::a1::Power', type: 'custom', silent: true }),
      ]));
      expect(rendered.renderToSVGString()).toMatch(/(?:stroke-)?opacity="0\.55"/);
      chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 3, endValue: 6 }] });
      component['applyCanonicalAxisScales']();
      rendered.setOption(eChartsLoaderMock.setOption.mock.calls.at(-1)![1], { notMerge: false, lazyUpdate: false });
      expect(rendered.getOption().series).toHaveLength(2);
      expect(rendered.getOption().series[0]).toMatchObject({ id: 'a1::Power', type: 'line' });
      component.setPowerView('raw');
      await renderComponent();
      applyFull();
      expect(rendered.getOption().series).toHaveLength(1);
      expect(rendered.getOption().series[0]).toMatchObject({ id: 'a1::Power', type: 'line' });
    } finally {
      rendered.dispose();
      canvasContext.mockRestore();
    }
  });

  it('keeps zone coloring on both averaged lines rather than their whiskers', async () => {
    setPowerPanel();
    const base = component.panel!;

    const colored = { ...base.series[0], zoneColorPieces: [
      { zone: 'Easy', color: '#0099ff', lt: 200 }, { zone: 'Hard', color: '#ffaa00', gte: 200 },
    ] };

    fixture.componentRef.setInput('panel', { ...base, series: [colored, { ...colored, id: 'second::Power', activityID: 'second' }] });
    await renderComponent();
    component.setPowerView('3s');
    await renderComponent();
    expect(getFullPowerOption().visualMap.map(map => map.seriesIndex)).toEqual([0, 2]);
  });

  it.each([DistanceUnits.Kilometers, DistanceUnits.Miles])('labels derived and original tooltip values through Sports Lib with %s settings', async distanceUnits => {
    setPowerPanel([0, 300, 600]);
    fixture.componentRef.setInput('userUnitSettings', { ...getDefaultUserUnitSettings(), distanceUnits });
    fixture.componentRef.setInput('xAxisType', XAxisTypes.Distance);
    await renderComponent();
    component.setPowerView('3s');
    await renderComponent();
    const html = getFullPowerOption().tooltip.formatter([{ value: [2, 300] }]);
    const average = DynamicDataLoader.getDataInstanceFromDataType(DataPower.type, 300);
    const raw = DynamicDataLoader.getDataInstanceFromDataType(DataPower.type, 600);
    expect(html).toContain(`3s average: ${average.getDisplayValue()}${average.getDisplayUnit()}`);
    expect(html).toContain(`Recorded: ${raw.getDisplayValue()}${raw.getDisplayUnit()}`);
    expect(html).not.toContain('3s average: 600');
  });

  it('silently resets Raw for another activity, keeps 3s across axis changes and hides controls for unsupported metrics or short streams', async () => {
    setPowerPanel();
    await renderComponent();
    component.setPowerView('3s');
    await renderComponent();
    fixture.componentRef.setInput('xAxisType', XAxisTypes.Time);
    await renderComponent();
    expect(component.powerView()).toBe('3s');
    fixture.componentRef.setInput('panel', { ...component.panel!, series: component.panel!.series.map(s => ({ ...s, id: 'new-ride::Power' })) });
    await renderComponent();
    expect(component.powerView()).toBe('raw');
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
    setPowerPanel([100, 200]);
    await renderComponent();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__power-view')).toBeNull();
    component.setPowerView('3s');
    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('panel', buildTestPanel(DataHeartRate.type, [100, 200, 300]));
    await renderComponent();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__power-view')).toBeNull();
  });

  function createTouch(identifier: number, clientX: number, clientY: number): Touch {
    return { identifier, clientX, clientY } as Touch;
  }

  function createTouchList(touches: Touch[]): TouchList {
    return {
      length: touches.length,
      item: (index: number) => touches[index] ?? null,
      ...touches,
    } as unknown as TouchList;
  }

  function dispatchChartTouch(
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    touches: Touch[],
    changedTouches = touches,
  ): TouchEvent {
    const event = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
    Object.defineProperties(event, {
      touches: { configurable: true, value: createTouchList(touches) },
      changedTouches: { configurable: true, value: createTouchList(changedTouches) },
    });
    component.chartDiv.nativeElement.dispatchEvent(event);

    return event;
  }

  function setMobileViewport(): void {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  function buildTestPanel(
    dataType: string,
    values: Array<number | { x: number; y: number; time?: number }>,
    options: {
      displayName?: string;
      unit?: string;
      color?: string;
      activityName?: string;
      activityID?: string;
    } = {}
  ): any {
    const displayName = options.displayName || dataType;
    const unit = options.unit || '';
    const activityID = options.activityID || 'a1';

    const points = values.map((value, index) => {
      if (typeof value === 'number') {
        const x = index * 10;

        return { x, y: value, time: x };
      }

      return {
        x: value.x,
        y: value.y,
        time: value.time ?? value.x,
      };
    });

    return {
      dataType,
      displayName,
      unit,
      colorGroupKey: dataType,
      minX: Math.min(...points.map((point) => point.x)),
      maxX: Math.max(...points.map((point) => point.x)),
      series: [
        {
          id: `${activityID}::${dataType}`,
          activityID,
          activityName: options.activityName || 'Garmin',
          color: options.color || '#ff0000',
          streamType: dataType,
          displayName,
          unit,
          points,
        }
      ],
    };
  }

  it('initializes chart host and renders panel option', async () => {
    component.showZoomBar = true;
    await renderComponent();

    expect(eChartsLoaderMock.init).toHaveBeenCalledOnce();
    expect(eChartsLoaderMock.dispose).not.toHaveBeenCalledWith(chart);
    expect(eChartsLoaderMock.setOption).toHaveBeenCalled();
    expect(chart.on).not.toHaveBeenCalledWith('click', expect.any(Function));
    expect(intersectionObserverObserveSpies).toHaveLength(1);
    expect(intersectionObserverObserveSpies[0]).toHaveBeenCalledTimes(1);

    const option = getRenderedOption();
    expect(option?.xAxis?.min).toBe(0);
    expect(option?.xAxis?.max).toBe(120);
    expect(option?.xAxis?.interval).toBe(15);
    expect(option?.yAxis?.interval).toBe(5);
    expect(option?.tooltip?.renderMode).toBe('html');
    expect(option?.tooltip?.appendTo).toBe(getOrCreateEChartsTooltipHost);
    expect(option?.tooltip?.confine).toBe(false);
    expect(option?.tooltip?.position).toBe(getViewportConstrainedTooltipPosition);
    expect(option?.tooltip?.triggerOn).toBe('mousemove|click');
    expect(option?.toolbox?.show).toBe(false);
    expect(option?.brush?.brushMode).toBe('single');
    expect(option?.dataZoom?.[0]?.zoomOnMouseWheel).toBe(false);
    expect(option?.dataZoom?.[0]?.disabled).toBe(false);
    expect(option?.dataZoom?.[0]?.filterMode).toBe('none');
    expect(option?.dataZoom?.[0]?.moveOnMouseMove).toBe(true);
    expect(option?.dataZoom?.[0]?.moveOnMouseWheel).toBe(false);
    expect(option?.dataZoom?.[1]?.show).toBe(true);
    expect(option?.dataZoom?.[1]?.filterMode).toBe('none');
  });

  it('renders a non-interactive chart when preview mode is enabled', async () => {
    component.previewMode = true;
    component.overlayOptions = [{ dataType: 'heartRate', label: 'Heart Rate', color: '#ff0000', unit: 'bpm' }];
    component.showResetChartState = true;

    await renderComponent();

    const option = getRenderedOption();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__actions')).toBeNull();
    expect(option?.tooltip?.show).toBe(false);
    expect(option?.yAxis?.axisLabel?.show).toBe(true);
    expect(option?.series?.[0]?.silent).toBe(true);
    expect(chart.on.mock.calls).toEqual([['finished', expect.any(Function)]]);
    expect(zr.on).not.toHaveBeenCalled();
    expect(intersectionObserverObserveSpies).toHaveLength(0);
    expect(fixture.nativeElement.querySelector('.event-chart-panel__chart--pinch-enabled')).toBeNull();
  });

  it('keeps compact preview chrome while enabling the production tooltip and interactions', async () => {
    component.previewMode = true;
    component.previewInteractions = true;
    component.overlayOptions = [{ dataType: 'heartRate', label: 'Heart Rate', color: '#ff0000', unit: 'bpm' }];
    component.showResetChartState = true;

    await renderComponent();

    const option = getRenderedOption();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__actions')).toBeNull();
    expect(option?.tooltip?.show).toBe(true);
    expect(option?.tooltip?.triggerOn).toBe('mousemove|click');
    expect(option?.yAxis?.axisLabel?.show).toBe(true);
    expect(option?.series?.[0]?.silent).toBe(false);
    expect(chart.on).toHaveBeenCalledWith('datazoom', expect.any(Function));
    expect(intersectionObserverObserveSpies).toHaveLength(1);
  });

  it.each([DataHeartRate.type, DataAltitude.type, DataPower.type, DataDepth.type])(
    'keeps readable axes in the mobile %s preview', async dataType => {
      setMobileViewport();
      component.previewMode = true;
      component.previewInteractions = true;
      component.panel = buildTestPanel(dataType, [0, 60, 120]);

      await renderComponent();

      const option = getRenderedOption();
      expect(option?.yAxis?.axisLabel).toEqual(expect.objectContaining({
        show: true, hideOverlap: true, showMinLabel: true, showMaxLabel: true, fontSize: 11, margin: 8,
      }));
      expect(option?.xAxis?.axisLabel).toEqual(expect.objectContaining({
        hideOverlap: true, fontSize: 11, margin: 10,
      }));
      expect(option?.grid).toEqual(expect.objectContaining({
        outerBoundsMode: 'same', outerBoundsContain: 'axisLabel',
      }));
      expect(option?.yAxis?.inverse).toBe(dataType === DataDepth.type);
    },
  );

  it.each([
    [DistanceUnits.Kilometers, '10.00Km'],
    [DistanceUnits.Miles, '6.22mi'],
  ] as const)('labels preview Distance ticks with their actual %s unit', async (distanceUnits, expected) => {
    component.previewMode = true;
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), distanceUnits };
    component.panel = buildTestPanel(DataDistance.type, [0, 10000]);

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.yAxis?.axisLabel?.show).toBe(true);
    expect(option?.yAxis?.axisLabel?.formatter(10000)).toBe(expected);
  });

  it.each([DataDistance.type, DataStrydDistance.type, DataGNSSDistance.type, 'Step Length', 'Jump Distance'].flatMap(type =>
    [false, true].map(overlay => ({ type, overlay }))))(
    'labels $type ticks on the primary or overlay axis (overlay=$overlay)', async ({ type, overlay }) => {
      const panel = buildTestPanel(type, [0, 800, 1000, 10000]);

      if (overlay) component.overlayPanel = panel;
      else component.panel = panel;
      await renderComponent();
      const axes = getRenderedOption()?.yAxis;
      const axis = overlay ? axes[1] : axes;
      expect(axis.axisLabel.formatter(0)).toBe('0.0m');
      expect(axis.axisLabel.formatter(800)).toBe('800.0m');
      expect(axis.axisLabel.formatter(1000)).toBe('1.00Km');
      expect(axis.axisLabel.formatter(10000)).toBe('10.00Km');
    },
  );

  it.each([false, true])('keeps Weight axes, tooltips and range statistics in pounds (overlay=%s)', async overlay => {
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), weightUnits: WeightUnits.Pounds };
    const panel = buildTestPanel('Weight', [70, 80], { unit: 'lb' });
    const before = structuredClone(panel);

    if (overlay) component.overlayPanel = panel;
    else component.panel = panel;
    await renderComponent();
    const axes = getRenderedOption()?.yAxis;
    expect((overlay ? axes[1] : axes).axisLabel.formatter(70)).toBe('154.3');
    expect(component['formatDataValue']('Weight', 70)).toBe('154.3lb');
    component['updateRangeStats']({ start: 0, end: 10 });
    expect(component.rangeStats.flatMap(stat => stat.entries).some(entry => entry.value === '165.3lb')).toBe(true);
    expect(panel).toEqual(before);
  });

  it('keeps each selected speed unit on its own axis and tooltip', async () => {
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), speedUnits: [SpeedUnits.MilesPerHour, SpeedUnits.MetersPerSecond] };
    component.panel = buildTestPanel('Speed', [1, 2], { unit: 'm/s' });
    component.overlayPanel = buildTestPanel(SpeedUnits.MilesPerHour, [2.237, 4.474], { unit: 'mph' });
    await renderComponent();
    const axes = getRenderedOption()?.yAxis;
    expect(axes).toHaveLength(2);
    expect(axes[0].axisLabel.formatter(2)).toBe('2.00');
    expect(axes[1].axisLabel.formatter(4.474)).toBe('4.47');
    expect(component['formatDataValue']('Speed', 2)).toBe('2.00m/s');
    expect(component['formatDataValue'](SpeedUnits.MilesPerHour, 4.474)).toBe('4.47mph');
  });

  it.each([false, true])('labels imperial GNSS Distance without converting it twice (overlay=%s)', async overlay => {
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), distanceUnits: DistanceUnits.Miles };
    const panel = buildTestPanel(DataGNSSDistanceMiles.type, [0, 6.22]);
    panel.unit = 'mi';

    if (overlay) component.overlayPanel = panel;
    else component.panel = panel;
    await renderComponent();
    const axes = getRenderedOption()?.yAxis;
    expect((overlay ? axes[1] : axes).axisLabel.formatter(6.22)).toBe('6.22');
    expect(component['formatDataValue'](DataGNSSDistanceMiles.type, 6.22)).toBe('6.22mi');
  });

  it.each([
    [false, DistanceUnits.Kilometers], [true, DistanceUnits.Kilometers],
    [false, DistanceUnits.Miles], [true, DistanceUnits.Miles],
  ] as const)('renders sustainable-distance axes and tooltips on mobile=%s with %s', async (mobile, distanceUnits) => {
    try { DynamicDataLoader.getDataClassFromDataType('Estimated Sustainable Distance'); } catch { return; }

    if (mobile) setMobileViewport();
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), distanceUnits };
    const imperial = distanceUnits === DistanceUnits.Miles;
    const type = `Estimated Sustainable Distance${imperial ? ' in miles' : ''}`;
    component.panel = buildTestPanel(type, imperial ? [0, 6.22] : [0, 10000]);
    component.panel.unit = imperial ? 'mi' : '';
    await renderComponent();
    const formatAxis = getRenderedOption()?.yAxis?.axisLabel?.formatter;
    expect(formatAxis(imperial ? 6.22 : 10000)).toBe(imperial ? '6.22' : '10.00Km');

    if (!imperial) expect(formatAxis(800)).toBe('800.0m');
    expect((component as any).formatDataValue(type, imperial ? 6.22 : 10000)).toBe(imperial ? '6.22mi' : '10.00Km');
    expect((component as any).formatDataValue(type, 0)).toBe(imperial ? '0.00mi' : '0.0m');
  });

  it('clears the active tooltip before replacing series for an overlay', async () => {
    await renderComponent();

    chart.dispatchAction.mockClear();
    eChartsLoaderMock.setOption.mockClear();
    component.overlayPanel = buildTestPanel('heartRate', [132, 146], {
      displayName: 'Heart rate',
      unit: 'bpm',
      color: '#00ff00',
    });

    component.ngOnChanges({
      overlayPanel: new SimpleChange(null, component.overlayPanel, false),
    });
    await flushQueuedChartRefreshes();

    expect(chart.dispatchAction).toHaveBeenNthCalledWith(1, {
      type: 'hideTip',
      escapeConnect: true,
    });

    const structuralUpdateIndex = eChartsLoaderMock.setOption.mock.calls.findIndex(([, option]) => {
      const series = (option as { series?: unknown } | null)?.series;

      return Array.isArray(series) && series.length === 2;
    });

    expect(structuralUpdateIndex).toBeGreaterThanOrEqual(0);
    expect(chart.dispatchAction.mock.invocationCallOrder[0]).toBeLessThan(
      eChartsLoaderMock.setOption.mock.invocationCallOrder[structuralUpdateIndex]
    );
  });

  it('caps stamina chart y-axis at 100 percent', async () => {
    component.panel = {
      dataType: DataStamina.type,
      displayName: DataStamina.type,
      unit: '%',
      colorGroupKey: DataStamina.type,
      minX: 0,
      maxX: 10,
      series: [
        {
          id: `a1::${DataStamina.type}`,
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#ff0000',
          streamType: DataStamina.type,
          displayName: DataStamina.type,
          unit: '%',
          points: [
            { x: 0, y: 65, time: 0 },
            { x: 5, y: 92, time: 5 },
            { x: 10, y: 100, time: 10 },
          ],
        }
      ]
    };

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.yAxis?.max).toBe(100);
    expect(option?.yAxis?.axisLabel?.formatter(100)).toBe('100');
  });

  it.each([DataHeartRate.type, DataPower.type, DataCadence.type, DataSpeed.type, DataAltitude.type, DataStrokeRate.type, DataSwimPace.type, DataDistance.type].flatMap(streamType =>
    (['legacy', 'packed'] as const).flatMap(format => [false, true].map(overlay => ({ streamType, format, overlay })))))(
    'connects two-second recorded readings with real line breaks, no dots and unchanged data ($streamType, $format, overlay=$overlay)',
    async ({ streamType, format, overlay }) => {
      const points = [118, null, 117, null, null, null, 115, 114, null, 113]
        .map((y, x) => ({ x, y, time: x * 1000 }));

      const base = component.panel!.series[0];

      const series = {
        ...base, id: 'test::hr', streamType,
        lineContinuity: { mode: 'custom' as const, maxGapSeconds: 2 },
        zoneColorPieces: [
          { zone: 'Zone 1', color: '#0099ff', lt: 110 },
          { zone: 'Zone 2', color: '#00aa00', gte: 110, lt: 120 },
          { zone: 'Zone 3', color: '#ffaa00', gte: 120 },
        ],
        points: format === 'legacy' ? points : undefined,
        ...(format === 'packed' ? {
          lineValues: Float64Array.from(points.flatMap(p => [p.x, p.y ?? NaN])),
          timeValues: Float64Array.from(points.map(p => p.time)),
          pointCount: points.length,
        } : {}),
      };

      const hrPanel = { ...component.panel!, dataType: streamType, minX: 0, maxX: 9, series: [series] };

      if (overlay) {
        component.overlayPanel = hrPanel;
      } else {
        component.panel = hrPanel;
      }

      component.xDomain = { start: 0, end: 9 };

      const snapshot = () => ({
        ...hrPanel,
        series: hrPanel.series.map(item => ({
          ...item,
          lineValues: item.lineValues && Array.from(item.lineValues),
          timeValues: item.timeValues && Array.from(item.timeValues),
        })),
      });

      const before = structuredClone(snapshot());
      const option = component['buildOption']();
      const lines = option.series as LineSeriesOption[];
      const seriesIndex = overlay ? 1 : 0;
      const line = lines[seriesIndex];
      expect(line).toMatchObject({ showSymbol: false, connectNulls: false });
      expect(line.markPoint).toBeUndefined();
      expect(Array.from(line.data as unknown as Float64Array))
        .toEqual([0, 118, 2, 117, 6, NaN, 6, 115, 7, 114, 9, 113]);

      if (overlay) expect(lines[0].showSymbol).toBe(false);
      expect(component['resolveTooltipPointsAtX'](1).filter(point => point.series.id === series.id)).toEqual([]);
      expect(component['resolveTooltipPointsAtX'](2).find(point => point.series.id === series.id)?.point.y).toBe(117);

      const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });
      const hostChart = vi.spyOn(component['chartHost'], 'getChart').mockReturnValue(rendered);

      const hostOptions = vi.spyOn(component['chartHost'], 'setOption')
        .mockImplementation(update => rendered.setOption(update, { lazyUpdate: false }));

      try {
        rendered.setOption(option);

        const model = (rendered as unknown as {
          getModel(): { getSeriesByIndex(index: number): { getData(): {
            count(): number;
            getItemGraphicEl(index: number): { getSymbolType(): string } | undefined;
            getRawIndex(index: number): number;
          } } };
        }).getModel();

        const hrPaths = () => {
          const svg = new DOMParser().parseFromString(rendered.renderToSVGString(), 'image/svg+xml');
          expect(svg.querySelectorAll(`path[ecmeta_series_index="${seriesIndex}"][ecmeta_silent="true"]`)).toHaveLength(0);

          return [...svg.querySelectorAll('path[fill="none"][stroke]')]
            .filter(path => Number(path.getAttribute('stroke-width') || 1) === line.lineStyle!.width)
            .filter(path => overlay ? path.getAttribute('stroke') === series.color : path.getAttribute('stroke')?.startsWith('url('))
            .map(path => path.getAttribute('d') || '').filter(d => d.includes('L'));
        };

        // Inspect the actual ECharts geometry and clip rectangle, not just its input data.
        const visibleHrSegments = () => {
          const displayList = rendered.getZr().storage.getDisplayList() as unknown as Array<{
            type: string;
            shape: { points: Float32Array };
            style: { lineWidth: number };
            __clipPaths: Array<{ getBoundingRect(): { x: number; width: number } }>;
          }>;

          const paths = displayList.filter(item => item.type === 'ec-polyline' && item.style.lineWidth === line.lineStyle!.width);
          expect(paths).toHaveLength(1);
          const path = paths[0];
          const clip = path.__clipPaths[0].getBoundingRect();
          const points = path.shape.points;
          let segments = 0;

          for (let i = 2; i < points.length; i += 2) {
            const coordinates = [points[i - 2], points[i - 1], points[i], points[i + 1]];

            if (coordinates.every(Number.isFinite)
              && Math.max(points[i - 2], points[i]) >= clip.x
              && Math.min(points[i - 2], points[i]) <= clip.x + clip.width) segments++;
          }

          return segments;
        };

        const zoom = (startValue: number, endValue: number) => {
          rendered.dispatchAction({ type: 'dataZoom', startValue, endValue });
          component['applyCanonicalAxisScales']();

          return visibleHrSegments();
        };

        // ECharts renders two continuous subpaths: [0,2] and [6,7,9].
        expect(hrPaths().map(d => [(d.match(/M/g) || []).length, (d.match(/L/g) || []).length])).toContainEqual([2, 3]);
        expect(visibleHrSegments()).toBe(3);
        rendered.dispatchAction({ type: 'highlight', seriesIndex, dataIndex: 3 });
        expect(model.getSeriesByIndex(seriesIndex).getData().getItemGraphicEl(3)?.getSymbolType()).toBe('emptyCircle');
        rendered.dispatchAction({ type: 'downplay', seriesIndex, dataIndex: 3 });
        expect(zoom(0, 2)).toBe(1);
        expect(zoom(0.5, 1.5)).toBe(1); // Both recorded endpoints are outside the view.
        expect(zoom(3, 5)).toBe(0); // A real gap stays blank, with neither endpoint in view.
        expect(component['formatTooltip']([{ value: [2, 117], seriesId: line.id as string }])).toBe('');
        expect(component['formatTooltip']([{ value: [6, 115], seriesId: line.id as string }])).toBe('');
        component['updateRangeStats']({ start: 3, end: 5 });
        expect(component.rangeStats.filter(stat => stat.activityID === series.activityID)).toEqual([]);
        expect(zoom(5.5, 6.5)).toBe(1); // Only one recorded endpoint is in view.
        expect(zoom(0, 9)).toBe(3);
        expect(hrPaths().map(d => [(d.match(/M/g) || []).length, (d.match(/L/g) || []).length])).toContainEqual([2, 3]);
        expect(snapshot()).toEqual(before);
      } finally {
        hostChart.mockRestore();
        hostOptions.mockRestore();
        rendered.dispose();
        canvasContext.mockRestore();
      }
    }
  );

  it.each([DataHeartRate.type, DataPower.type, DataCadence.type, DataSpeed.type, DataAltitude.type, DataStrokeRate.type, DataSwimPace.type, DataDistance.type].flatMap(streamType =>
    (['legacy', 'packed'] as const).flatMap(format => [false, true].flatMap(overlay => [XAxisTypes.Duration, XAxisTypes.Time, XAxisTypes.Distance].map(axis => ({ streamType, format, overlay, axis }))))))(
    'keeps connected recorded segments inside the vertical scale through zoom cycles ($streamType, $format, overlay=$overlay, $axis)',
    ({ streamType, format, overlay, axis }) => {
      const x = (seconds: number) => axis === XAxisTypes.Time ? 1700000000000 + seconds * 1000
        : axis === XAxisTypes.Distance ? 500 + seconds * 0.1 : seconds;

      component.xAxisType = axis;

      const hrPanel = buildTestPanel(streamType, [
        { x: 0, y: 100, time: 0 }, { x: 2, y: 120, time: 2000 },
        { x: 6, y: 80, time: 6000 }, { x: 8, y: 100, time: 8000 },
      ].map(point => ({ ...point, x: x(point.x) })), { color: '#008800' });

      hrPanel.series[0].lineContinuity = { mode: 'detect', maxGapSeconds: 10 };

      if (format === 'packed') {
        hrPanel.series = hrPanel.series.map(series => ({
          ...series,
          lineValues: Float64Array.from(series.points.flatMap(point => [point.x, point.y])),
          timeValues: Float64Array.from(series.points.map(point => point.time)),
          pointCount: series.points.length,
          points: undefined,
        }));
      }

      if (overlay) component.overlayPanel = hrPanel;
      else component.panel = hrPanel;
      component.xDomain = { start: x(0), end: x(8) };
      const before = JSON.stringify(hrPanel);
      const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });
      const hostChart = vi.spyOn(component['chartHost'], 'getChart').mockReturnValue(rendered);

      const hostOptions = vi.spyOn(component['chartHost'], 'setOption')
        .mockImplementation(update => rendered.setOption(update, { lazyUpdate: false }));

      try {
        rendered.setOption(component['buildOption']());
        const seriesIndex = overlay ? 1 : 0;

        const expectVisible = (seconds: number, y: number) => {
          const pixel: number[] = rendered.convertToPixel({ seriesIndex }, [x(seconds), y]);
          expect(rendered.containPixel({ gridIndex: 0 }, pixel)).toBe(true);
        };

        for (let cycle = 0; cycle < 2; cycle++) {
          for (const [start, end, seconds, y] of [
            [0, 1.5, 1.4, 114], // Following endpoint lies outside the viewport.
            [0.5, 1.5, 1, 110], // Both endpoints lie outside the viewport.
            [6.5, 8, 6.6, 86], // Preceding endpoint lies outside the viewport.
            [0, 8, 1, 110],
          ]) {
            rendered.dispatchAction({ type: 'dataZoom', startValue: x(start), endValue: x(end) });
            component['applyCanonicalAxisScales']();
            expectVisible(seconds, y);
          }

          rendered.dispatchAction({ type: 'dataZoom', startValue: x(2.5), endValue: x(5.5) });
          component['applyCanonicalAxisScales']();

          const displayList = rendered.getZr().storage.getDisplayList() as unknown as Array<{
            type: string;
            style: { stroke: string };
            shape: { points: Float32Array };
            __clipPaths: Array<{ getBoundingRect(): { x: number; width: number } }>;
          }>;

          const paths = displayList.filter(item => item.type === 'ec-polyline' && item.style.stroke === '#008800');
          expect(paths).toHaveLength(1);
          const path = paths[0];
          const clip = path.__clipPaths[0].getBoundingRect();
          const pixels = path.shape.points;

          for (let i = 2; i < pixels.length; i += 2) {
            if (![pixels[i - 2], pixels[i - 1], pixels[i], pixels[i + 1]].every(Number.isFinite)) continue;

            const crossesView = Math.max(pixels[i - 2], pixels[i]) >= clip.x
              && Math.min(pixels[i - 2], pixels[i]) <= clip.x + clip.width;

            expect(crossesView).toBe(false);
          }

          component['updateRangeStats']({ start: x(2.5), end: x(5.5) });
          expect(component.rangeStats).toEqual([]);
        }

        expect(JSON.stringify(hrPanel)).toBe(before);
      } finally {
        hostChart.mockRestore();
        hostOptions.mockRestore();
        rendered.dispose();
        canvasContext.mockRestore();
      }
    }
  );

  it.each((['continuous', 'detect', 'custom'] as const).flatMap(mode =>
    [false, true].flatMap(overlay => [XAxisTypes.Duration, XAxisTypes.Time, XAxisTypes.Distance].map(axis => ({ mode, overlay, axis })))))(
    'renders the selected policy through zoom cycles with sparse sampling ($mode, overlay=$overlay, $axis)', ({ mode, overlay, axis }) => {
      const x = (seconds: number) => axis === XAxisTypes.Time ? 1700000000000 + seconds * 1000
        : axis === XAxisTypes.Distance ? 500 + seconds * 3 : seconds;

      component.xAxisType = axis;

      const points = Array.from({ length: 40 }, (_, index) => ({
        x: x(index * 5), time: index * 5000, y: index >= 20 && index <= 23 ? null : 100 + index,
      }));

      const panel = buildTestPanel(DataHeartRate.type, points, { color: '#008800' });

      // Leave the default absent for existing accounts.
      if (mode !== 'continuous') panel.series[0].lineContinuity = { mode, maxGapSeconds: 10 };

      if (overlay) component.overlayPanel = panel;
      else component.panel = panel;
      component.xDomain = { start: x(0), end: x(195) };
      const before = JSON.stringify(panel);
      const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });
      const hostChart = vi.spyOn(component['chartHost'], 'getChart').mockReturnValue(rendered);

      const hostOptions = vi.spyOn(component['chartHost'], 'setOption')
        .mockImplementation(update => rendered.setOption(update, { lazyUpdate: false }));

      const crossesViewport = () => {
        const paths = (rendered.getZr().storage.getDisplayList() as any[])
          .filter(item => item.type === 'ec-polyline' && item.style.stroke === '#008800');

        expect(paths).toHaveLength(1);
        const pixels = paths[0].shape.points;
        const clip = paths[0].__clipPaths[0].getBoundingRect();

        for (let i = 2; i < pixels.length; i += 2) {
          if ([pixels[i - 2], pixels[i - 1], pixels[i], pixels[i + 1]].every(Number.isFinite)
            && Math.max(pixels[i - 2], pixels[i]) >= clip.x
            && Math.min(pixels[i - 2], pixels[i]) <= clip.x + clip.width) return true;
        }

        return false;
      };

      try {
        rendered.setOption(component['buildOption']());

        for (let cycle = 0; cycle < 2; cycle++) {
          for (const [start, end, connected] of [[0, 195, true], [86, 89, true], [98, 115, mode === 'continuous']] as const) {
            rendered.dispatchAction({ type: 'dataZoom', startValue: x(start), endValue: x(end) });
            component['applyCanonicalAxisScales']();
            expect(crossesViewport()).toBe(connected);
          }

          component['updateRangeStats']({ start: x(98), end: x(115) });
          expect(component.rangeStats).toEqual([]);
          expect(component['resolveTooltipPointsAtX'](x(105)).filter(point => point.series.id === panel.series[0].id)).toEqual([]);
        }

        expect(JSON.stringify(panel)).toBe(before);
      } finally {
        hostChart.mockRestore(); hostOptions.mockRestore(); rendered.dispose(); canvas.mockRestore();
      }
    },
  );

  it('applies a custom gap limit to sparse Battery readings', () => {
    component.panel = buildTestPanel('Battery Charge', [
      { x: 0, time: 0, y: 90 }, { x: 10, time: 10_000, y: 89 }, { x: 40, time: 40_000, y: 88 },
    ]);
    component.panel.series[0].lineContinuity = { mode: 'custom', maxGapSeconds: 10 };
    const option = component['buildOption']();
    const line = (option.series as LineSeriesOption[])[0];
    expect(line.connectNulls).toBe(false);
    expect(Array.from(line.data as unknown as Float64Array)).toEqual([0, 90, 10, 89, 40, NaN, 40, 88]);
  });

  it('keeps native clipping when overlays are added and removed', async () => {
    await renderComponent();
    expect(getRenderedOption().dataZoom.map(zoom => zoom.filterMode)).toEqual(['none', 'none']);
    fixture.componentRef.setInput('overlayPanel', buildTestPanel(DataHeartRate.type, [120, 130]));
    await renderComponent();
    expect(getRenderedOption().dataZoom.map(zoom => zoom.filterMode)).toEqual(['none', 'none']);
    fixture.componentRef.setInput('overlayPanel', null);
    await renderComponent();
    expect(getRenderedOption().dataZoom.map(zoom => zoom.filterMode)).toEqual(['none', 'none']);
  });

  it('uses native confined tooltip placement on mobile panels', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    component.showZoomBar = true;
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.tooltip?.appendTo).toBeUndefined();
    expect(option?.tooltip?.position).toBeUndefined();
    expect(option?.tooltip?.confine).toBe(true);
    expect(option?.xAxis?.splitNumber).toBe(4);
    expect(option?.xAxis?.interval).toBeUndefined();
    expect(option?.xAxis?.minInterval).toBeUndefined();
    expect(option?.xAxis?.maxInterval).toBeUndefined();
    expect(option?.xAxis?.axisLabel?.hideOverlap).toBe(true);
  });

  it('uses adaptive mobile x-axis scaling for distance mode', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    component.xAxisType = XAxisTypes.Distance;
    component.xDomain = { start: 0, end: 5_000 };
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.xAxis?.splitNumber).toBe(4);
    expect(option?.xAxis?.interval).toBeUndefined();
    expect(option?.xAxis?.axisLabel?.hideOverlap).toBe(true);
  });

  it('connects sparse battery series across missing values and normalizes NaN points to null', async () => {
    component.panel = {
      ...(component.panel as any),
      dataType: 'Battery Charge',
      displayName: 'Battery Charge',
      unit: '%',
      series: [
        {
          ...(component.panel as any).series[0],
          streamType: 'Battery Charge',
          points: [
            { x: 0, y: 40, time: 0 },
            { x: 1, y: Number.NaN, time: 1 },
            { x: 2, y: 41, time: 2 },
          ],
        }
      ]
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.connectNulls).toBe(true);
    expect(option?.series?.[0]?.data).toEqual([[0, 40], [1, null], [2, 41]]);
  });

  it('renders an overlay panel on a secondary y-axis with solid no-fill series', async () => {
    component.fillOpacity = 0.4;
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 100,
      series: [
        {
          id: 'a1::altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#0066cc',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.yAxis).toHaveLength(2);
    expect(option?.yAxis?.[0]?.position).toBe('left');
    expect(option?.yAxis?.[1]?.position).toBe('right');
    expect(option?.yAxis?.[1]?.splitLine?.show).toBe(false);
    expect(option?.series).toHaveLength(2);
    expect(option?.series?.[0]?.yAxisIndex).toBe(0);
    expect(option?.series?.[0]?.z).toBeUndefined();
    expect(option?.series?.[0]?.areaStyle?.opacity).toBe(0.4);
    expect(option?.series?.[0]?.lineStyle?.shadowBlur).toBeUndefined();
    expect(option?.series?.[1]).toEqual(expect.objectContaining({
      id: 'overlay::a1::altitude',
      yAxisIndex: 1,
    }));
    expect(option?.series?.[1]?.z).toBeUndefined();
    expect(option?.series?.[1]?.areaStyle).toBeUndefined();
    expect(option?.series?.[1]?.lineStyle).toEqual(expect.objectContaining({
      color: '#0066cc',
      opacity: 0.82,
    }));
    expect(option?.series?.[1]?.itemStyle).toEqual(expect.objectContaining({
      color: '#0066cc',
      opacity: 0.82,
    }));
    expect(option?.series?.[1]?.lineStyle?.width).toBeLessThanOrEqual(option?.series?.[0]?.lineStyle?.width);
    expect(option?.series?.[1]?.lineStyle?.type).toBe('solid');
    expect(option?.series?.[1]?.lineStyle?.shadowBlur).toBeUndefined();
  });

  it('supports filling an inverse depth chart toward the surface', async () => {
    component.panel = buildTestPanel(DataDepth.type, [0, 5, 10], {
      displayName: 'Depth',
      unit: 'm',
    });
    component.fillOpacity = 1;
    component.areaFillOrigin = 'start';
    component.areaFillColor = '#0277bd';

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.yAxis?.inverse).toBe(true);
    expect(option?.series?.[0]?.areaStyle).toEqual(expect.objectContaining({
      color: '#0277bd',
      opacity: 1,
      origin: 'start',
    }));
  });

  it('shares one y-axis for stamina and potential stamina overlays', async () => {
    component.panel = buildTestPanel(
      DataStamina.type,
      [65, 92, 100],
      { unit: '%', displayName: DataStamina.type }
    );
    component.overlayPanel = buildTestPanel(
      DataPotentialStamina.type,
      [70, 94, 99],
      { unit: '%', displayName: DataPotentialStamina.type, color: '#0066cc' }
    );

    await renderComponent();

    const option = getRenderedOption();
    expect(Array.isArray(option?.yAxis)).toBe(false);
    expect(option?.yAxis?.position).toBe('left');
    expect(option?.yAxis?.max).toBe(100);
    expect(option?.series).toHaveLength(2);
    expect(option?.series?.[0]?.yAxisIndex).toBe(0);
    expect(option?.series?.[1]).toEqual(expect.objectContaining({
      id: `overlay::a1::${DataPotentialStamina.type}`,
      yAxisIndex: 0,
    }));
  });

  it('shares one y-axis when potential stamina overlays stamina in reverse', async () => {
    component.panel = buildTestPanel(
      DataPotentialStamina.type,
      [70, 94, 99],
      { unit: '%', displayName: DataPotentialStamina.type }
    );
    component.overlayPanel = buildTestPanel(
      DataStamina.type,
      [65, 92, 100],
      { unit: '%', displayName: DataStamina.type, color: '#0066cc' }
    );

    await renderComponent();

    const option = getRenderedOption();
    expect(Array.isArray(option?.yAxis)).toBe(false);
    expect(option?.yAxis?.max).toBe(100);
    expect(option?.series?.[1]).toEqual(expect.objectContaining({
      id: `overlay::a1::${DataStamina.type}`,
      yAxisIndex: 0,
    }));
  });

  it('shares one y-axis for explicit power variant overlays', async () => {
    component.panel = buildTestPanel(
      DataPower.type,
      [100, 120],
      { unit: 'W', displayName: DataPower.type }
    );
    component.overlayPanel = buildTestPanel(
      DataAirPower.type,
      [180, 220],
      { unit: 'W', displayName: DataAirPower.type, color: '#0066cc' }
    );

    await renderComponent();

    const option = getRenderedOption();
    expect(Array.isArray(option?.yAxis)).toBe(false);
    expect(option?.yAxis?.max).toBeGreaterThanOrEqual(220);
    expect(option?.series?.[1]).toEqual(expect.objectContaining({
      id: `overlay::a1::${DataAirPower.type}`,
      yAxisIndex: 0,
    }));
  });

  it('keeps primary styling unchanged when the overlay is missing or the same metric', async () => {
    component.fillOpacity = 0.4;
    component.overlayPanel = {
      ...(component.panel as any),
      dataType: (component.panel as any).dataType,
    };

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series).toHaveLength(1);
    expect(option?.series?.[0]?.lineStyle?.shadowBlur).toBeUndefined();
    expect(option?.series?.[0]?.lineStyle?.shadowColor).toBeUndefined();
    expect(option?.series?.[0]?.areaStyle?.opacity).toBe(0.4);
  });

  it('uses the overlay series color even when it matches a primary series color', async () => {
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 100,
      series: [
        {
          id: 'a1::altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#ff0000',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[1]?.lineStyle?.color).toBe('#ff0000');
    expect(option?.series?.[1]?.itemStyle?.color).toBe('#ff0000');

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('background:#ff0000;');
  });

  it('enables mobile chart interactions immediately while reserving native vertical touch gestures', async () => {
    setMobileViewport();
    component.showZoomBar = false;
    const runOutsideAngularSpy = vi.spyOn(TestBed.inject(NgZone), 'runOutsideAngular');
    await renderComponent();

    const option = getRenderedOption();

    const styles = readFileSync(resolve(
      process.cwd(),
      'src/app/components/event/chart/panel/event.card.chart.panel.component.scss',
    ), 'utf8');

    expect(option?.tooltip?.triggerOn).toBe('click');
    expect(option?.tooltip?.show).toBe(true);
    expect(option?.dataZoom?.[0]?.disabled).toBe(false);
    expect(zr.on).not.toHaveBeenCalledWith('click', expect.any(Function));
    expect(runOutsideAngularSpy).toHaveBeenCalled();
    expect(styles).toMatch(/\.event-chart-panel__chart\s*\{[^}]*touch-action:\s*pan-y pinch-zoom/s);
  });

  it('leaves a mobile vertical swipe native without changing chart selection or zoom', async () => {
    setMobileViewport();
    await renderComponent();
    chart.dispatchAction.mockClear();

    dispatchChartTouch('touchstart', [createTouch(1, 60, 40)]);
    const moveEvent = dispatchChartTouch('touchmove', [createTouch(1, 63, 100)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 64, 150)]);

    expect(moveEvent.defaultPrevented).toBe(false);
    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'brush' }));
    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
  });

  it('pans a zoomed chart from the first horizontal mobile drag and syncs the range', async () => {
    setMobileViewport();
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 20, endValue: 80 }] });
    const zoomRangeEmit = vi.spyOn(component.zoomRangeChange, 'emit');
    await renderComponent();

    const boundsSpy = vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 360,
      width: 320,
      height: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    chart.dispatchAction.mockClear();

    try {
      dispatchChartTouch('touchstart', [createTouch(1, 80, 100)]);
      const moveEvent = dispatchChartTouch('touchmove', [createTouch(1, 90, 103)]);
      dispatchChartTouch('touchend', [], [createTouch(1, 100, 103)]);

      expect(moveEvent.defaultPrevented).toBe(false);
      expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'brush' }));
      expect(chart.dispatchAction).toHaveBeenNthCalledWith(1, {
        type: 'dataZoom',
        startValue: 10,
        endValue: 70,
        $from: 'event-chart-touch-zoom',
      });
      expect(chart.dispatchAction).toHaveBeenLastCalledWith({
        type: 'dataZoom',
        startValue: 0,
        endValue: 60,
        $from: 'event-chart-touch-zoom',
      });
      expect(zoomRangeEmit).toHaveBeenLastCalledWith({ start: 0, end: 60 });
    } finally {
      boundsSpy.mockRestore();
    }
  });

  it.each(['touchend', 'touchcancel'] as const)('handles the first mobile drag to zoom on %s', async finalEvent => {
    setMobileViewport();
    component.zoomHistoryVersion = 2;
    const zoomRangeChanged = vi.fn();
    const zoomStep = vi.fn();
    const selectedRangeChanged = vi.fn();
    component.zoomRangeChange.subscribe(zoomRangeChanged);
    component.zoomGestureEnd.subscribe(zoomStep);
    component.selectedRangeChange.subscribe(selectedRangeChanged);
    await renderComponent();
    vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 320, 360),
    );
    chart.dispatchAction.mockClear();

    dispatchChartTouch('touchstart', [createTouch(1, 30, 100)]);
    dispatchChartTouch('touchmove', [createTouch(1, 70, 102)]);
    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'brush',
      areas: [expect.objectContaining({ coordRange: [30, 70] })],
    }));

    dispatchChartTouch(finalEvent, [], [createTouch(1, 80, 102)]);

    expect(selectedRangeChanged).not.toHaveBeenCalled();
    expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'brush', areas: [] }));

    if (finalEvent === 'touchcancel') {
      expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
      expect(zoomRangeChanged).not.toHaveBeenCalled();
      expect(zoomStep).not.toHaveBeenCalled();
    } else {
      expect(chart.dispatchAction).toHaveBeenLastCalledWith({
        type: 'dataZoom', startValue: 30, endValue: 80, $from: 'event-chart-brush-zoom',
      });
      expect(zoomRangeChanged).toHaveBeenCalledExactlyOnceWith({ start: 30, end: 80 });
      expect(zoomStep).toHaveBeenCalledExactlyOnceWith({
        previousRange: null, range: { start: 30, end: 80 }, version: 2,
      });
    }
  });

  it('records a pan left visible after touch cancellation so Previous zoom can restore its starting range', async () => {
    setMobileViewport();
    component.zoomHistoryVersion = 2;
    component.sharedZoomRange = { start: 20, end: 80 };
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 20, endValue: 80 }] });
    const zoomRangeChanged = vi.fn();
    const zoomStep = vi.fn();
    component.zoomRangeChange.subscribe(zoomRangeChanged);
    component.zoomGestureEnd.subscribe(zoomStep);
    await renderComponent();

    dispatchChartTouch('touchstart', [createTouch(1, 40, 100)]);
    dispatchChartTouch('touchmove', [createTouch(1, 50, 102)]);
    expect(zoomRangeChanged).toHaveBeenLastCalledWith({ start: 10, end: 70 });
    expect(zoomStep).not.toHaveBeenCalled();

    dispatchChartTouch('touchcancel', [], [createTouch(1, 50, 102)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 50, 102)]);

    expect(zoomRangeChanged).toHaveBeenLastCalledWith({ start: 10, end: 70 });
    expect(zoomStep).toHaveBeenCalledExactlyOnceWith({
      previousRange: { start: 20, end: 80 },
      range: { start: 10, end: 70 },
      version: 2,
    });
  });

  it('keeps the panned range and records both zoom steps when a second finger joins', async () => {
    setMobileViewport();
    component.zoomHistoryVersion = 2;
    const zoomStep = vi.fn();
    component.zoomGestureEnd.subscribe(zoomStep);
    await renderComponent();
    let visibleRange = { start: 20, end: 80 };
    chart.getOption.mockImplementation(() => ({ dataZoom: [{
      startValue: visibleRange.start,
      endValue: visibleRange.end,
    }] }));
    chart.dispatchAction.mockImplementation((action: { type: string; startValue?: number; endValue?: number }) => {
      if (action.type === 'dataZoom') {
        visibleRange = { start: action.startValue!, end: action.endValue! };
      }
    });
    dispatchChartTouch('touchstart', [createTouch(1, 40, 100)]);
    dispatchChartTouch('touchmove', [createTouch(1, 50, 102)]);
    expect(visibleRange).toEqual({ start: 10, end: 70 });

    dispatchChartTouch('touchstart', [createTouch(1, 50, 102), createTouch(2, 70, 102)],
      [createTouch(2, 70, 102)]);
    expect(chart.convertToPixel).toHaveBeenCalledWith({ xAxisIndex: 0 }, 10);
    expect(chart.convertToPixel).toHaveBeenCalledWith({ xAxisIndex: 0 }, 70);
    dispatchChartTouch('touchmove', [createTouch(1, 40, 102), createTouch(2, 80, 102)]);

    expect(visibleRange.end - visibleRange.start).toBe(30);
    dispatchChartTouch('touchend', [], [createTouch(1, 40, 102), createTouch(2, 80, 102)]);
    expect(zoomStep.mock.calls.map(([step]) => step.previousRange)).toEqual([
      { start: 20, end: 80 },
      { start: 10, end: 70 },
    ]);
  });

  it('stops a chart pan when the mode changes to selection', async () => {
    setMobileViewport();
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 20, endValue: 80 }] });
    await renderComponent();

    dispatchChartTouch('touchstart', [createTouch(1, 80, 100)]);
    dispatchChartTouch('touchmove', [createTouch(1, 90, 102)]);
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.ngOnChanges({
      cursorBehaviour: new SimpleChange(ChartCursorBehaviours.ZoomX, ChartCursorBehaviours.SelectX, false),
    });
    chart.dispatchAction.mockClear();
    const zoomRangeEmit = vi.spyOn(component.zoomRangeChange, 'emit');

    dispatchChartTouch('touchend', [], [createTouch(1, 110, 102)]);

    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    expect(zoomRangeEmit).not.toHaveBeenCalled();
  });

  it('selects from the first horizontal mobile drag', async () => {
    setMobileViewport();
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    const selectedRangeEmit = vi.spyOn(component.selectedRangeChange, 'emit');
    await renderComponent();

    const boundsSpy = vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 360,
      width: 320,
      height: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    chart.dispatchAction.mockClear();

    try {
      dispatchChartTouch('touchstart', [createTouch(1, 25, 100)]);
      dispatchChartTouch('touchmove', [createTouch(1, 70, 102)]);
      dispatchChartTouch('touchend', [], [createTouch(1, 70, 102)]);

      expect(selectedRangeEmit).toHaveBeenCalledWith({ start: 25, end: 70 });
      expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    } finally {
      boundsSpy.mockRestore();
    }
  });

  it('cancels an active mobile selection when the interaction mode changes', async () => {
    setMobileViewport();
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    const previewRangeEmit = vi.spyOn(component.previewRangeChange, 'emit');
    const selectedRangeEmit = vi.spyOn(component.selectedRangeChange, 'emit');
    await renderComponent();

    const boundsSpy = vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 360,
      width: 320,
      height: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    try {
      dispatchChartTouch('touchstart', [createTouch(1, 25, 100)]);
      dispatchChartTouch('touchmove', [createTouch(1, 70, 102)]);
      expect(previewRangeEmit).toHaveBeenCalledWith({ start: 25, end: 70 });

      chart.dispatchAction.mockClear();
      component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
      component.ngOnChanges({
        cursorBehaviour: new SimpleChange(ChartCursorBehaviours.SelectX, ChartCursorBehaviours.ZoomX, false),
      });
      dispatchChartTouch('touchend', [], [createTouch(1, 90, 102)]);

      expect(previewRangeEmit).toHaveBeenLastCalledWith(null);
      expect(selectedRangeEmit).not.toHaveBeenCalled();
      expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    } finally {
      boundsSpy.mockRestore();
    }
  });

  it('shows a fullscreen toggle only for real data panels', async () => {
    await renderComponent();

    expect(component.canToggleFullscreen).toBe(true);
    expect(fixture.nativeElement.querySelector('.event-chart-panel__fullscreen-button')).not.toBeNull();

    component.panel = null;
    component.showZoomBar = true;
    fixture.detectChanges();

    expect(component.canToggleFullscreen).toBe(false);
    expect(fixture.nativeElement.querySelector('.event-chart-panel__fullscreen-button')).toBeNull();
  });

  it('shows a contextual reset control only while chart state is active', async () => {
    await renderComponent();

    expect(fixture.nativeElement.querySelector('.event-chart-panel__reset-button')).toBeNull();

    const resetSpy = vi.spyOn(component.resetChartState, 'emit');
    component.showResetChartState = true;
    fixture.detectChanges();

    const resetButton = requireTestElement(fixture.nativeElement.querySelector('.event-chart-panel__reset-button'), HTMLButtonElement);
    expect(resetButton).not.toBeNull();

    resetButton.click();

    expect(resetSpy).toHaveBeenCalledTimes(1);
  });

  it('toggles fullscreen on the current panel only', async () => {
    await renderComponent();

    const panelElement = component.panelRoot.nativeElement as HTMLElement & { requestFullscreen: ReturnType<typeof vi.fn> };
    const requestFullscreenSpy = vi.spyOn(panelElement, 'requestFullscreen');
    const exitFullscreenSpy = vi.spyOn(document, 'exitFullscreen' as never);

    await component.onFullscreenToggle();
    expect(requestFullscreenSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: panelElement,
    });
    document.dispatchEvent(new Event('fullscreenchange'));

    expect(component.isFullscreen).toBe(true);

    await component.onFullscreenToggle();
    expect(exitFullscreenSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: null,
    });
    document.dispatchEvent(new Event('fullscreenchange'));

    expect(component.isFullscreen).toBe(false);
  });

  it('restores chart tooltips when the panel enters fullscreen after being marked offscreen', async () => {
    await renderComponent();

    expect(intersectionObserverCallbacks).toHaveLength(1);
    intersectionObserverCallbacks[0]([
      { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    eChartsLoaderMock.setOption.mockClear();
    const panelElement = component.panelRoot.nativeElement;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: panelElement,
    });

    document.dispatchEvent(new Event('fullscreenchange'));
    await waitForChartStabilization();

    expect(intersectionObserverDisconnectSpies[0]).toHaveBeenCalled();
    const option = getRenderedOption();
    expect(option?.tooltip?.confine).toBe(true);
  });

  it('reconfigures the mounted chart with confined tooltip placement when the panel enters fullscreen', async () => {
    await renderComponent();

    const initCallsBeforeFullscreen = eChartsLoaderMock.init.mock.calls.length;
    eChartsLoaderMock.dispose.mockClear();
    chart.dispatchAction.mockClear();
    const panelElement = component.panelRoot.nativeElement;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: panelElement,
    });

    document.dispatchEvent(new Event('fullscreenchange'));
    await waitForChartStabilization();

    expect(eChartsLoaderMock.dispose).not.toHaveBeenCalled();
    expect(eChartsLoaderMock.init.mock.calls.length).toBe(initCallsBeforeFullscreen);
    expect(chart.dispatchAction).toHaveBeenCalledWith({
      type: 'hideTip',
      escapeConnect: true,
    });

    const option = getRenderedOption();
    expect(option?.tooltip?.confine).toBe(true);
    expect(option?.tooltip?.appendTo).toBeUndefined();
    expect(option?.tooltip?.position).toBeUndefined();
  });

  it('keeps the ECharts instance and listeners stable through repeated fullscreen cycles', async () => {
    await renderComponent();

    const panelElement = component.panelRoot.nativeElement;
    const initCallsBeforeFullscreen = eChartsLoaderMock.init.mock.calls.length;
    const chartListenerCallsBeforeFullscreen = chart.on.mock.calls.length;
    const rendererListenerCallsBeforeFullscreen = zr.on.mock.calls.length;
    eChartsLoaderMock.dispose.mockClear();

    for (let index = 0; index < 3; index += 1) {
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        writable: true,
        value: panelElement,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
      await waitForChartStabilization();
      fixture.detectChanges();
      expect(component.isFullscreen).toBe(true);
      expect(panelElement.classList.contains('event-chart-panel--fullscreen')).toBe(true);
      expect(getRenderedOption()?.tooltip).toEqual(expect.objectContaining({
        confine: true,
      }));
      expect(getRenderedOption()?.tooltip?.appendTo).toBeUndefined();
      expect(getRenderedOption()?.tooltip?.position).toBeUndefined();

      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        writable: true,
        value: null,
      });
      document.dispatchEvent(new Event('fullscreenchange'));
      await waitForChartStabilization();
      fixture.detectChanges();
      expect(component.isFullscreen).toBe(false);
      expect(panelElement.classList.contains('event-chart-panel--fullscreen')).toBe(false);
      expect(getRenderedOption()?.tooltip).toEqual(expect.objectContaining({
        appendTo: getOrCreateEChartsTooltipHost,
        confine: false,
        position: getViewportConstrainedTooltipPosition,
      }));
    }

    expect(eChartsLoaderMock.dispose).not.toHaveBeenCalled();
    expect(eChartsLoaderMock.init.mock.calls.length).toBe(initCallsBeforeFullscreen);
    expect(chart.on.mock.calls.length).toBe(chartListenerCallsBeforeFullscreen);
    expect(zr.on.mock.calls.length).toBe(rendererListenerCallsBeforeFullscreen);
    expect(getRenderedOption()?.series).toHaveLength(1);
  });

  it('preserves the current zoom range when exiting fullscreen before shared zoom input catches up', async () => {
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 120,
        }
      ]
    });

    await renderComponent();

    const panelElement = component.panelRoot.nativeElement;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: panelElement,
    });
    document.dispatchEvent(new Event('fullscreenchange'));
    await waitForChartStabilization();

    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 24,
          endValue: 60,
        }
      ]
    });
    (component as any).emitVisibleZoomRange();

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      writable: true,
      value: null,
    });
    document.dispatchEvent(new Event('fullscreenchange'));
    await waitForChartStabilization();

    const option = getRenderedOption();
    expect(option?.dataZoom?.[0]?.startValue).toBe(24);
    expect(option?.dataZoom?.[0]?.endValue).toBe(60);
    expect(option?.dataZoom?.[1]?.startValue).toBe(24);
    expect(option?.dataZoom?.[1]?.endValue).toBe(60);
  });

  it('renders a merge-only series legend under the chart title', async () => {
    component.showActivityNamesInTooltip = true;
    component.panel = {
      ...(component.panel as any),
      series: [
        {
          ...(component.panel as any).series[0],
        },
        {
          id: 'a2::power',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 101, time: 0 },
            { x: 10, y: 121, time: 10 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const legendItems = fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-item');
    expect(legendItems).toHaveLength(2);
    expect(fixture.nativeElement.textContent).toContain('Garmin');
    expect(fixture.nativeElement.textContent).toContain('Wahoo');
  });

  it('renders overlay metric legend entries for merged multi-activity panels', async () => {
    component.showActivityNamesInTooltip = true;
    component.panel = {
      ...(component.panel as any),
      series: [
        {
          ...(component.panel as any).series[0],
        },
        {
          id: 'a2::power',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 101, time: 0 },
            { x: 10, y: 121, time: 10 },
          ],
        }
      ],
    } as any;
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 100,
      series: [
        {
          id: 'a1::altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#ff0000',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        },
        {
          id: 'a2::altitude',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 12, time: 0 },
            { x: 10, y: 22, time: 10 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const legendLabels = [...fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-label')]
      .map((element: Element) => element.textContent?.trim());

    expect(legendLabels).toEqual([
      'Garmin',
      'Wahoo',
      'Altitude · Garmin',
      'Altitude · Wahoo',
    ]);
    const legendDots = fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-dot');
    expect(legendDots).toHaveLength(4);
    expect(fixture.nativeElement.querySelectorAll('.event-chart-panel__series-legend-dot--dashed')).toHaveLength(0);
  });

  it('serializes queued chart refresh requests', async () => {
    const refreshOrder: string[] = [];
    (component as any).refreshChart = vi.fn(() => {
      refreshOrder.push('refresh-start');

      if (refreshOrder.filter((entry) => entry === 'refresh-start').length === 1) {
        (component as any).queueChartRefresh('nested');
      }

      refreshOrder.push('refresh-end');
    });
    (component as any).syncViewportObserver = vi.fn(() => {
      refreshOrder.push('sync');
    });

    (component as any).queueChartRefresh('first');
    (component as any).queueChartRefresh('second');
    await flushQueuedChartRefreshes();

    expect((component as any).refreshChart).toHaveBeenCalledTimes(3);
    expect(refreshOrder).toEqual([
      'refresh-start',
      'refresh-end',
      'sync',
      'refresh-start',
      'refresh-end',
      'sync',
      'refresh-start',
      'refresh-end',
      'sync',
    ]);
  });

  it('rebinds chart interactions when a theme change replaces the ECharts instance', async () => {
    await renderComponent();

    const replacementChart = {
      ...chart,
      on: vi.fn(),
      off: vi.fn(),
      dispatchAction: vi.fn(),
      getOption: vi.fn().mockReturnValue({
        dataZoom: [{ startValue: 0, endValue: 120 }],
      }),
      isDisposed: vi.fn().mockReturnValue(false),
    } as any;

    eChartsLoaderMock.init.mockResolvedValueOnce(replacementChart);

    component.darkTheme = true;
    component.ngOnChanges({
      darkTheme: new SimpleChange(false, true, false),
    });
    await flushQueuedChartRefreshes();

    expect(replacementChart.on).toHaveBeenCalledWith('datazoom', expect.any(Function));
    expect(replacementChart.on).toHaveBeenCalledWith('brush', expect.any(Function));
    expect(replacementChart.on).toHaveBeenCalledWith('brushEnd', expect.any(Function));
  });

  it('recomputes canonical x-axis interval and visible-range y-axis scale from the zoomed visible range', async () => {
    component.xDomain = { start: 0, end: 3600 };
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 300,
        }
      ]
    });

    await renderComponent();

    const dataZoomHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'datazoom')?.[1] as (() => void);
    expect(dataZoomHandler).toBeTypeOf('function');

    eChartsLoaderMock.setOption.mockClear();
    dataZoomHandler();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledTimes(1);
    expect(eChartsLoaderMock.setOption).toHaveBeenNthCalledWith(
      1,
      chart,
      {
        xAxis: {
          interval: 60,
          minInterval: 60,
          maxInterval: 60,
          splitNumber: 6,
        },
        yAxis: {
          inverse: false,
          interval: 5,
          min: 95,
          max: 125,
        }
      },
      {
        notMerge: false,
        lazyUpdate: true,
        silent: true,
      }
    );
  });

  it('recomputes shared overlay y-axis scale from the combined zoomed visible range', async () => {
    component.xDomain = { start: 0, end: 3600 };
    component.panel = buildTestPanel(
      DataStamina.type,
      [
        { x: 0, y: 80, time: 0 },
        { x: 200, y: 85, time: 200000 },
        { x: 600, y: 95, time: 600000 },
      ],
      { unit: '%', displayName: DataStamina.type }
    );
    component.overlayPanel = buildTestPanel(
      DataPotentialStamina.type,
      [
        { x: 0, y: 40, time: 0 },
        { x: 200, y: 45, time: 200000 },
        { x: 600, y: 100, time: 600000 },
      ],
      { unit: '%', displayName: DataPotentialStamina.type, color: '#0066cc' }
    );
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 300,
        }
      ]
    });

    await renderComponent();

    const dataZoomHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'datazoom')?.[1] as (() => void);
    expect(dataZoomHandler).toBeTypeOf('function');

    eChartsLoaderMock.setOption.mockClear();
    dataZoomHandler();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledTimes(1);
    expect(eChartsLoaderMock.setOption).toHaveBeenNthCalledWith(
      1,
      chart,
      {
        xAxis: {
          interval: 60,
          minInterval: 60,
          maxInterval: 60,
          splitNumber: 6,
        },
        yAxis: {
          inverse: false,
          interval: 5,
          min: 35,
          max: 100, // Readings across a real gap do not widen the shared viewport scale.
        }
      },
      {
        notMerge: false,
        lazyUpdate: true,
        silent: true,
      }
    );
  });

  it('recomputes adaptive mobile x-axis scale from the zoomed visible range without forcing intervals', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    component.xDomain = { start: 0, end: 3600 };
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 0,
          endValue: 300,
        }
      ]
    });

    await renderComponent();

    const dataZoomHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'datazoom')?.[1] as (() => void);
    expect(dataZoomHandler).toBeTypeOf('function');

    eChartsLoaderMock.setOption.mockClear();
    dataZoomHandler();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledTimes(1);
    expect(eChartsLoaderMock.setOption).toHaveBeenNthCalledWith(
      1,
      chart,
      {
        xAxis: {
          splitNumber: 4,
        },
        yAxis: {
          inverse: false,
          interval: 5,
          min: 95,
          max: 125,
        }
      },
      {
        notMerge: false,
        lazyUpdate: true,
        silent: true,
      }
    );
  });

  it('hides slider zoom bar when showZoomBar is false', async () => {
    component.showZoomBar = false;
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.dataZoom?.[1]?.show).toBe(false);
  });

  it('applies series fill opacity to rendered event line series', async () => {
    component.fillOpacity = 0.4;
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.areaStyle).toEqual(
      expect.objectContaining({
        color: '#ff0000',
        opacity: 0.4,
      })
    );
  });

  it('does not render zone visual maps when series do not have zone color pieces', async () => {
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.visualMap).toBeUndefined();
    expect(option?.yAxis?.splitArea).toBeUndefined();
  });

  it.each([DataHeartRate.type, DataPower.type])('removes and restores %s zone colors in the same ECharts instance', async type => {
    const plainPanel = {
      ...component.panel!, dataType: type,
      series: component.panel!.series.map(series => ({ ...series, streamType: type })),
    };

    const coloredPanel = {
      ...plainPanel,
      series: plainPanel.series.map(series => ({
        ...series,
        zoneColorPieces: [
          { zone: 'Zone 1', color: '#0099ff', lt: 110 },
          { zone: 'Zone 2', color: '#00aa00', gte: 110, lt: 130 },
          { zone: 'Zone 3', color: '#ffaa00', gte: 130 },
        ],
      })),
    };

    component.panel = coloredPanel;
    component.sharedZoomRange = { start: 2, end: 8 };
    await renderComponent();
    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });

    const applyLastUpdate = () => {
      const update = eChartsLoaderMock.setOption.mock.calls.findLast(([, option]) =>
        option?.series?.some(series => series.type === 'line'));

      rendered.setOption(update![1], { ...update![2], lazyUpdate: false });
    };

    try {
      applyLastUpdate();
      expect(rendered.getOption().visualMap).toHaveLength(1);
      component.panel = plainPanel;
      component.ngOnChanges({ panel: new SimpleChange(coloredPanel, plainPanel, false) });
      await flushQueuedChartRefreshes();
      applyLastUpdate();
      expect(rendered.getOption().visualMap || []).toHaveLength(0);
      expect(rendered.getOption().dataZoom).toEqual(expect.arrayContaining([
        expect.objectContaining({ startValue: 2, endValue: 8 }),
      ]));

      component.panel = coloredPanel;
      component.ngOnChanges({ panel: new SimpleChange(plainPanel, coloredPanel, false) });
      await flushQueuedChartRefreshes();
      applyLastUpdate();
      expect(rendered.getOption().visualMap).toHaveLength(1);
      const series = rendered.getOption().series as Array<{ lineStyle?: { color?: string } }>;
      expect(series[0].lineStyle?.color).toBeUndefined();
      expect(rendered.renderToSVGString()).toContain('<svg');
    } finally {
      rendered.dispose();
      canvasContext.mockRestore();
    }
  });

  it('renders heart-rate zone visual maps scoped to the matching series index', async () => {
    component.fillOpacity = 0.4;
    component.panel = {
      dataType: DataHeartRate.type,
      displayName: 'Heart Rate',
      unit: 'bpm',
      colorGroupKey: 'Heart Rate',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Heart Rate',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#aa0000',
          streamType: DataHeartRate.type,
          displayName: 'Heart Rate',
          unit: 'bpm',
          points: [
            { x: 0, y: 110, time: 0 },
            { x: 10, y: 130, time: 10 },
          ],
        },
        {
          id: 'a2::Heart Rate',
          activityID: 'a2',
          activityName: 'Coros',
          color: '#bb0000',
          streamType: DataHeartRate.type,
          displayName: 'Heart Rate',
          unit: 'bpm',
          points: [
            { x: 0, y: 112, time: 0 },
            { x: 10, y: 152, time: 10 },
          ],
          zoneColorPieces: [
            { zone: 'Zone 1', color: '#0099ff', lt: 120 },
            { zone: 'Zone 2', color: '#00aa00', gte: 120, lt: 140 },
            { zone: 'Zone 3', color: '#ffaa00', gte: 140 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.lineStyle).toEqual(
      expect.objectContaining({
        color: '#aa0000',
      })
    );
    expect(option?.series?.[1]?.lineStyle).toEqual(
      expect.not.objectContaining({
        color: expect.any(String),
      })
    );
    expect(option?.series?.[1]?.itemStyle).toBeUndefined();
    expect(option?.series?.[1]?.areaStyle).toEqual(
      expect.objectContaining({
        opacity: 0.4,
      })
    );
    expect(option?.series?.[1]?.areaStyle).toEqual(
      expect.not.objectContaining({
        color: expect.any(String),
      })
    );
    expect(option?.yAxis?.splitArea).toBeUndefined();
    expect(option?.visualMap).toEqual([
      expect.objectContaining({
        type: 'piecewise',
        show: false,
        hoverLink: false,
        seriesIndex: 1,
        dimension: 1,
        pieces: [
          { color: '#0099ff', label: 'Zone 1', lt: 120 },
          { color: '#00aa00', label: 'Zone 2', gte: 120, lt: 140 },
          { color: '#ffaa00', label: 'Zone 3', gte: 140 },
        ],
        outOfRange: {
          color: '#bb0000',
        },
      })
    ]);
  });

  it('keeps heart-rate zone coloring mapped to y values on time-axis charts', async () => {
    const startTime = Date.UTC(2024, 0, 1, 12, 0, 0);
    component.xAxisType = XAxisTypes.Time;
    component.xDomain = { start: startTime, end: startTime + 2_000 };
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: startTime, endValue: startTime + 2_000 }] });
    component.panel = {
      dataType: DataHeartRate.type,
      displayName: 'Heart Rate',
      unit: 'bpm',
      colorGroupKey: 'Heart Rate',
      minX: startTime,
      maxX: startTime + 2_000,
      series: [
        {
          id: 'a1::Heart Rate',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#aa0000',
          streamType: DataHeartRate.type,
          displayName: 'Heart Rate',
          unit: 'bpm',
          points: [
            { x: startTime, y: 110, time: startTime },
            { x: startTime + 2_000, y: 130, time: startTime + 2_000 },
          ],
          zoneColorPieces: [
            { zone: 'Zone 1', color: '#0099ff', lt: 120 },
            { zone: 'Zone 2', color: '#00aa00', gte: 120, lt: 140 },
            { zone: 'Zone 3', color: '#ffaa00', gte: 140 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.xAxis?.type).toBe('time');
    expect(option?.series?.[0]?.dimensions).toEqual(['x', 'y']);
    expect(Array.from(option?.series?.[0]?.data)).toEqual([startTime, 110, startTime + 2_000, 130]);
    expect(option?.visualMap?.[0]).toEqual(
      expect.objectContaining({
        seriesIndex: 0,
        dimension: 1,
      })
    );

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::Heart Rate',
        seriesName: 'Garmin',
        color: '#aa0000',
        value: [startTime + 2_000, 130],
      }
    ]);

    expect(tooltipHtml).toContain('background:#00aa00;');
  });

  it('renders power zone visual maps without coloring the grid', async () => {
    component.fillOpacity = 0.35;
    component.panel = {
      dataType: DataPower.type,
      displayName: 'Power',
      unit: 'W',
      colorGroupKey: 'Power',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Power',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#aa0000',
          streamType: DataPower.type,
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 190, time: 0 },
            { x: 10, y: 260, time: 10 },
          ],
          zoneColorPieces: [
            { zone: 'Zone 1', color: '#0099ff', lt: 180 },
            { zone: 'Zone 2', color: '#00aa00', gte: 180, lt: 240 },
            { zone: 'Zone 3', color: '#ffaa00', gte: 240 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.lineStyle).toEqual(
      expect.not.objectContaining({
        color: expect.any(String),
      })
    );
    expect(option?.series?.[0]?.areaStyle).toEqual(
      expect.objectContaining({
        opacity: 0.35,
      })
    );
    expect(option?.series?.[0]?.areaStyle).toEqual(
      expect.not.objectContaining({
        color: expect.any(String),
      })
    );
    expect(option?.yAxis?.splitArea).toBeUndefined();
    expect(option?.visualMap).toEqual([
      expect.objectContaining({
        type: 'piecewise',
        show: false,
        hoverLink: false,
        seriesIndex: 0,
        dimension: 1,
        pieces: [
          { color: '#0099ff', label: 'Zone 1', lt: 180 },
          { color: '#00aa00', label: 'Zone 2', gte: 180, lt: 240 },
          { color: '#ffaa00', label: 'Zone 3', gte: 240 },
        ],
        outOfRange: {
          color: '#aa0000',
        },
      })
    ]);
  });

  it.each([false, true])('preserves grade-colored gap policy for activity/route lines (route=%s)', route => {
    const points = [100, null, 120, null, null, null, 80, null, 100]
      .map((y, x) => ({ x, y, time: x * 1000 }));

    component.panel = buildTestPanel(DataAltitude.type, points);
    const series = component.panel!.series[0];
    series.lineContinuity = { mode: 'custom', maxGapSeconds: 2 };

    if (route) series.lineGapPolicy = 'adjacent';
    series.gradeColorValues = Float64Array.from(points.map(() => 4));
    component.colorAltitudeByGrade = true;
    const snapshot = () => ({ ...series, gradeColorValues: Array.from(series.gradeColorValues!) });
    const before = structuredClone(snapshot());
    const option = component['buildOption']();
    const lines = option.series as LineSeriesOption[];

    if (route) expect(lines).toEqual([]); // Explicit missing route elevations still break the line.
    else {
      expect(lines).toHaveLength(1);
      expect(Array.from(lines[0].data as unknown as Float64Array))
        .toEqual([0, 100, 2, 120, 6, NaN, 6, 80, 8, 100]);
    }

    expect(snapshot()).toEqual(before);
  });

  it('keeps untimed route segments connected regardless of distance spacing, without closing missing elevations', () => {
    component.panel = buildTestPanel(DataAltitude.type, [
      { x: 0, y: 100, time: 0 }, { x: 5000, y: 120, time: 5000 },
      { x: 6000, y: null, time: 6000 }, { x: 7000, y: 80, time: 7000 },
      { x: 12000, y: 100, time: 12000 },
    ]);
    const series = component.panel!.series[0];
    series.lineGapPolicy = 'adjacent';
    series.gradeColorValues = Float64Array.from([4, 4, 4, 4, 4]);
    component.colorAltitudeByGrade = true;
    const line = (component['buildOption']().series as LineSeriesOption[])[0];
    expect(Array.from(line.data as unknown as Float64Array))
      .toEqual([0, 100, 5000, 120, 7000, NaN, 7000, 80, 12000, 100]);
    component.colorAltitudeByGrade = false;
    const plain = (component['buildOption']().series as LineSeriesOption[])[0];
    expect(plain.data).toEqual([[0, 100], [5000, 120], [6000, null], [7000, 80], [12000, 100]]);
  });

  it('renders altitude grade color segments without third-dimension visual maps', async () => {
    component.fillOpacity = 0.3;
    component.panel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 20,
      series: [
        {
          id: 'a1::Altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#00aa00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 100, time: 0 },
            { x: 10, y: 120, time: 10 },
            { x: 20, y: 150, time: 20 },
          ],
          gradeColorValues: new Float64Array([1, 4, 13]),
          gradeColorSourceType: 'Grade Smooth',
        },
        {
          id: 'a2::Altitude',
          activityID: 'a2',
          activityName: 'Coros',
          color: '#00bb00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 80, time: 0 },
            { x: 10, y: 90, time: 10 },
            { x: 20, y: 110, time: 20 },
          ],
          gradeColorValues: new Float64Array([1, Number.NaN, 8]),
          gradeColorSourceType: 'Grade Smooth',
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.visualMap).toBeUndefined();
    expect(option?.series).toHaveLength(4);
    expect(option?.series?.map((series: any) => series.dimensions)).toEqual([
      ['x', 'y'],
      ['x', 'y'],
      ['x', 'y'],
      ['x', 'y'],
    ]);
    expect(option?.series?.map((series: any) => series.lineStyle?.color)).toEqual([
      altitudeGradeColors.moderate,
      altitudeGradeColors.verySteep,
      altitudeGradeColors.hard,
      '#00bb00',
    ]);
    expect(option?.series?.[0]?.areaStyle).toEqual(
      expect.objectContaining({
        color: altitudeGradeColors.moderate,
        opacity: 0.3,
      })
    );
    expect(Array.from(option?.series?.[0]?.data)).toEqual([0, 100, 10, 120]);
    expect(Array.from(option?.series?.[1]?.data)).toEqual([10, 120, 20, 150]);
    expect(Array.from(option?.series?.[2]?.data)).toEqual([10, 90, 20, 110]);
    expect(Array.from(option?.series?.[3]?.data)).toEqual([0, 80, 10, 90]);
    expect(component.gradeLegendItems.map((item) => item.label)).toEqual([
      'Downhill',
      '0-3%',
      '3-6%',
      '6-9%',
      '9-12%',
      '12%+',
    ]);

    component.showGradeLegend = false;
    expect(component.gradeLegendItems).toEqual([]);
  });

  it('renders normal altitude styling when grade coloring is toggled off', async () => {
    component.colorAltitudeByGrade = false;
    component.panel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#00aa00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 100, time: 0 },
            { x: 10, y: 120, time: 10 },
          ],
          gradeColorValues: new Float64Array([-2, 8]),
          gradeColorSourceType: 'Grade Smooth',
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.dimensions).toEqual(['x', 'y']);
    expect(option?.series?.[0]?.lineStyle).toEqual(
      expect.objectContaining({
        color: '#00aa00',
      })
    );
    expect(Array.from(option?.series?.[0]?.data)).toEqual([0, 100, 10, 120]);
    expect(option?.visualMap).toBeUndefined();
    expect(component.gradeLegendItems).toEqual([]);
  });

  it('renders one-point altitude series normally even when grade values are available', async () => {
    component.panel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 0,
      series: [
        {
          id: 'a1::Altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#00aa00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 100, time: 0 },
          ],
          gradeColorValues: new Float64Array([8]),
          gradeColorSourceType: 'Grade Smooth',
        }
      ],
    } as any;

    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series).toHaveLength(1);
    expect(option?.series?.[0]?.id).toBe('a1::Altitude');
    expect(option?.series?.[0]?.lineStyle).toEqual(
      expect.objectContaining({
        color: '#00aa00',
      })
    );
    expect(Array.from(option?.series?.[0]?.data)).toEqual([0, 100]);
    expect(option?.visualMap).toBeUndefined();
    expect(component.gradeLegendItems).toEqual([]);
  });

  it('switches to selection mode with native brush and disables inside zoom', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.dataZoom?.[0]?.disabled).toBe(true);
    expect(chart.dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'takeGlobalCursor',
        key: 'brush',
        brushOption: expect.objectContaining({ brushType: 'lineX' }),
      })
    );
  });

  it('keeps the selection overlay visible when switching from select to zoom mode', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.selectedRange = { start: 20, end: 60 };
    await renderComponent();

    chart.dispatchAction.mockClear();
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
    component.ngOnChanges({
      cursorBehaviour: new SimpleChange(ChartCursorBehaviours.SelectX, ChartCursorBehaviours.ZoomX, false),
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'brush',
        areas: [expect.objectContaining({ coordRange: [20, 60] })],
      })
    );
  });

  it('uses brush drag to trigger native dataZoom updates in zoom mode', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.ZoomX;
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');
    await renderComponent();

    chart.dispatchAction.mockClear();
    const brushEndHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brushEnd')?.[1] as ((params: any) => void);
    expect(brushEndHandler).toBeTypeOf('function');

    brushEndHandler({
      areas: [
        {
          coordRange: [15, 75],
        }
      ]
    });

    expect(chart.dispatchAction).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'brush',
        areas: [],
      })
    );
    expect(chart.dispatchAction).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'dataZoom',
        startValue: 15,
        endValue: 75,
      })
    );
    expect(emitSpy).toHaveBeenCalledWith({ start: 15, end: 75 });
  });

  it('makes a completed brush step available to an immediate Previous zoom click', async () => {
    const wide = { start: 15, end: 100 };
    const narrow = { start: 30, end: 65 };
    component.zoomHistoryVersion = 2;
    component.sharedZoomRange = wide;
    component.hasPreviousZoom = true;
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: wide.start, endValue: wide.end }] });
    const zoomStep = vi.fn();
    component.zoomGestureEnd.subscribe(zoomStep);
    const stepAtClick = vi.fn(() => zoomStep.mock.lastCall?.[0]);
    component.previousZoom.subscribe(stepAtClick);
    await renderComponent();
    component.isFullscreen = true;
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();

    const down = zr.on.mock.calls.find(([name]) => name === 'mousedown')![1];
    const up = zr.on.mock.calls.find(([name]) => name === 'mouseup')![1];
    const brushEnd = chart.on.mock.calls.find(([name]) => name === 'brushEnd')![1];
    const previousButton = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Previous zoom"]'), HTMLButtonElement);

    vi.useFakeTimers();

    try {
      down({ event: { button: 0 } });
      up();
      brushEnd({ areas: [{ coordRange: [narrow.start, narrow.end] }] });
      previousButton.click();

      expect(stepAtClick).toHaveReturnedWith({ previousRange: wide, range: narrow, version: 2 });
      vi.advanceTimersByTime(60);
      expect(zoomStep).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('emits the selection preview while brushing so every panel replaces the prior range', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    const emitSpy = vi.spyOn(component.previewRangeChange, 'emit');
    await renderComponent();

    const brushHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brush')?.[1] as ((params: any) => void);
    expect(brushHandler).toBeTypeOf('function');

    brushHandler({
      areas: [
        {
          coordRange: [20, 60],
        }
      ]
    });

    expect(emitSpy).toHaveBeenCalledWith({ start: 20, end: 60 });
  });

  it('disables hover tooltips during an active selection brush and restores them on brush end', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await renderComponent();

    const brushHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brush')?.[1] as ((params: any) => void);
    const brushEndHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brushEnd')?.[1] as ((params: any) => void);
    expect(brushHandler).toBeTypeOf('function');
    expect(brushEndHandler).toBeTypeOf('function');

    eChartsLoaderMock.setOption.mockClear();
    chart.dispatchAction.mockClear();

    brushHandler({
      areas: [
        {
          coordRange: [20, 60],
        }
      ]
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'hideTip' });
    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      {
        tooltip: {
          show: false,
          triggerOn: 'none',
        },
      },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );

    eChartsLoaderMock.setOption.mockClear();
    brushEndHandler({
      areas: [
        {
          coordRange: [20, 60],
        }
      ]
    });

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      {
        tooltip: {
          show: true,
          triggerOn: 'mousemove|click',
        },
      },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );
  });

  it('commits the selected range on brush end in selection mode', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    const previewEmitSpy = vi.spyOn(component.previewRangeChange, 'emit');
    const selectedEmitSpy = vi.spyOn(component.selectedRangeChange, 'emit');
    await renderComponent();

    const brushEndHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brushEnd')?.[1] as ((params: any) => void);
    expect(brushEndHandler).toBeTypeOf('function');

    brushEndHandler({
      areas: [
        {
          coordRange: [20, 60],
        }
      ]
    });

    expect(previewEmitSpy).toHaveBeenCalledWith({ start: 20, end: 60 });
    expect(selectedEmitSpy).toHaveBeenCalledWith({ start: 20, end: 60 });
  });

  it('applies incoming shared selection range with official brush action', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await renderComponent();

    chart.dispatchAction.mockClear();
    component.selectedRange = { start: 25, end: 55 };
    component.ngOnChanges({
      selectedRange: new SimpleChange(null, component.selectedRange, false),
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'brush',
        areas: [
          expect.objectContaining({
            brushType: 'lineX',
            coordRange: [25, 55],
          })
        ],
      })
    );
  });

  it('renders zoom-bar-only mode when panel is null and showZoomBar is true', async () => {
    component.panel = null;
    component.showZoomBar = true;
    component.showLaps = true;
    component.lapTypes = [LapTypes.AutoLap];
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 60,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'auto',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '01:00' }
        ]
      }
    ];
    component.zoomBarOverviewData = [
      [0, 0.25],
      [60, 0.8],
      [120, 0.35],
    ];
    await renderComponent();

    const option = eChartsLoaderMock.setOption.mock.calls.at(-1)?.[1] as any;
    expect(option?.tooltip?.show).toBe(false);
    expect(option?.xAxis?.show).toBe(false);
    expect(option?.grid).toEqual(expect.objectContaining({
      left: 12,
      right: 44,
      top: 4,
      bottom: 16,
    }));
    expect(option?.dataZoom?.[0]?.type).toBe('slider');
    expect(option?.dataZoom?.[0]?.show).toBe(true);
    expect(option?.dataZoom?.[0]?.filterMode).toBe('filter');
    expect(option?.dataZoom?.[0]?.showDataShadow).toBe(true);
    expect(option?.dataZoom?.[0]?.showDetail).toBe(true);
    expect(option?.dataZoom?.[0]?.height).toBe(24);
    expect(option?.dataZoom?.[0]?.handleSize).toBe(24);
    expect(option?.series?.[0]?.data).toEqual(component.zoomBarOverviewData);
    expect(option?.series?.[0]?.markLine?.data).toEqual([
      expect.objectContaining({
        xAxis: 60,
        name: 'Lap 1',
      })
    ]);
    expect(option?.dataZoom?.[0]?.labelFormatter(65)).toBe('01:05');
  });

  it('drags a mobile zoom-bar handle on the first horizontal gesture', async () => {
    setMobileViewport();
    component.panel = null;
    component.showZoomBar = true;
    chart.getOption.mockReturnValue({
      dataZoom: [{ startValue: 20, endValue: 80 }],
    });
    await renderComponent();

    const boundsSpy = vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 56,
      width: 320,
      height: 56,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const option = eChartsLoaderMock.setOption.mock.calls.at(-1)?.[1] as any;
    expect(option?.dataZoom?.[0]?.disabled).toBe(false);
    chart.dispatchAction.mockClear();

    try {
      // Track: left 12, width 264. Value 20 is at x=56; x=100 maps to value 40.
      dispatchChartTouch('touchstart', [createTouch(1, 56, 20)]);
      dispatchChartTouch('touchmove', [createTouch(1, 100, 22)]);
      dispatchChartTouch('touchend', [], [createTouch(1, 100, 22)]);

      expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({
        type: 'dataZoom',
        startValue: 40,
        endValue: 80,
      }));
    } finally {
      boundsSpy.mockRestore();
    }
  });

  it('restores the mobile zoom-bar range when a second touch cancels the drag', async () => {
    setMobileViewport();
    component.panel = null;
    component.showZoomBar = true;
    chart.getOption.mockReturnValue({
      dataZoom: [{ startValue: 20, endValue: 80 }],
    });
    await renderComponent();

    const boundsSpy = vi.spyOn(component.chartDiv.nativeElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 320,
      bottom: 56,
      width: 320,
      height: 56,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    chart.dispatchAction.mockClear();

    try {
      dispatchChartTouch('touchstart', [createTouch(1, 56, 20)]);
      dispatchChartTouch('touchmove', [createTouch(1, 100, 22)]);
      dispatchChartTouch(
        'touchstart',
        [createTouch(1, 100, 22), createTouch(2, 140, 22)],
        [createTouch(2, 140, 22)],
      );

      expect(chart.dispatchAction).toHaveBeenLastCalledWith(expect.objectContaining({
        type: 'dataZoom',
        startValue: 20,
        endValue: 80,
      }));
    } finally {
      boundsSpy.mockRestore();
    }
  });

  it('refreshes zoom-bar-only mode when overview data changes', async () => {
    component.panel = null;
    component.showZoomBar = true;
    component.zoomBarOverviewData = [
      [0, 0.1],
      [120, 0.4],
    ];
    await renderComponent();

    eChartsLoaderMock.setOption.mockClear();
    component.zoomBarOverviewData = [
      [0, 0.2],
      [120, 0.9],
    ];

    component.ngOnChanges({
      zoomBarOverviewData: new SimpleChange(
        [[0, 0.1], [120, 0.4]],
        component.zoomBarOverviewData,
        false
      ),
    });
    await flushQueuedChartRefreshes();

    const option = eChartsLoaderMock.setOption.mock.calls.at(-1)?.[1] as any;
    expect(option?.series?.[0]?.data).toEqual(component.zoomBarOverviewData);
  });

  it('emits canonical zoom range from the zoom bar on datazoom', async () => {
    component.panel = null;
    component.showZoomBar = true;
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');
    chart.getOption.mockReturnValue({
      dataZoom: [
        {
          startValue: 15,
          endValue: 75,
        }
      ]
    });

    await renderComponent();

    const dataZoomHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'datazoom')?.[1] as (() => void);
    expect(dataZoomHandler).toBeTypeOf('function');

    dataZoomHandler();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(emitSpy).toHaveBeenCalledWith({ start: 15, end: 75 });
  });

  it('syncs intermediate pinch ranges and records one zoom step when the fingers lift', async () => {
    component.zoomHistoryVersion = 2;
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');
    const stepSpy = vi.spyOn(component.zoomGestureEnd, 'emit');
    await renderComponent();
    chart.dispatchAction.mockClear();

    dispatchChartTouch('touchstart', [createTouch(1, 30, 20)]);
    dispatchChartTouch('touchstart', [createTouch(1, 30, 20), createTouch(2, 90, 20)],
      [createTouch(2, 90, 20)]);
    dispatchChartTouch('touchmove', [createTouch(1, 20, 20), createTouch(2, 100, 20)]);
    dispatchChartTouch('touchmove', [createTouch(1, 15, 20), createTouch(2, 105, 20)]);
    expect(stepSpy).not.toHaveBeenCalled();
    dispatchChartTouch('touchend', [createTouch(1, 15, 20)], [createTouch(2, 105, 20)]);

    expect(chart.dispatchAction).toHaveBeenCalledWith({
      type: 'dataZoom', startValue: 20, endValue: 100, $from: 'event-chart-touch-zoom',
    });
    expect(emitSpy).toHaveBeenCalledWith({ start: 20, end: 100 });
    expect(stepSpy).toHaveBeenCalledExactlyOnceWith({
      previousRange: null, range: { start: 20, end: 100 }, version: 2,
    });
    expect(fixture.nativeElement.querySelector('.event-chart-panel__chart--pinch-enabled')).not.toBeNull();
  });

  it('records a desktop slider drag once, including its trailing datazoom update', async () => {
    component.panel = null;
    component.showZoomBar = true;
    component.zoomHistoryVersion = 3;
    const stepSpy = vi.spyOn(component.zoomGestureEnd, 'emit');
    await renderComponent();
    const down = zr.on.mock.calls.find(([name]) => name === 'mousedown')![1];
    const up = zr.on.mock.calls.find(([name]) => name === 'mouseup')![1];
    const zoom = chart.on.mock.calls.find(([name]) => name === 'datazoom')![1];

    const emitRange = (startValue: number, endValue: number, source?: string) => {
      chart.getOption.mockReturnValue({ dataZoom: [{ startValue, endValue }] });
      zoom({ $from: source });
    };

    vi.useFakeTimers();

    try {
      down({ event: { button: 0 } });
      emitRange(5, 120);
      vi.advanceTimersByTime(120);
      emitRange(25, 120);
      expect(stepSpy).not.toHaveBeenCalled();
      up();
      emitRange(35, 120);
      emitRange(40, 120, 'event-chart-zoom-sync');
      vi.advanceTimersByTime(60);

      expect(stepSpy).toHaveBeenCalledExactlyOnceWith({
        previousRange: null, range: { start: 35, end: 120 }, version: 3,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the chart range unchanged when pinching in selection mode', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    await renderComponent();
    chart.dispatchAction.mockClear();
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');

    dispatchChartTouch('touchstart', [createTouch(1, 30, 20), createTouch(2, 90, 20)]);
    dispatchChartTouch('touchmove', [createTouch(1, 15, 20), createTouch(2, 105, 20)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 15, 20), createTouch(2, 105, 20)]);

    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    expect(emitSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__chart--pinch-enabled')).toBeNull();
  });

  it('stops an active pinch when chart mode changes to selection', async () => {
    await renderComponent();
    dispatchChartTouch('touchstart', [createTouch(1, 30, 20), createTouch(2, 90, 20)]);

    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.ngOnChanges({
      cursorBehaviour: new SimpleChange(ChartCursorBehaviours.ZoomX, ChartCursorBehaviours.SelectX, false),
    });
    fixture.detectChanges();
    chart.dispatchAction.mockClear();
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');

    dispatchChartTouch('touchmove', [createTouch(1, 15, 20), createTouch(2, 105, 20)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 15, 20), createTouch(2, 105, 20)]);

    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataZoom' }));
    expect(emitSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.event-chart-panel__chart--pinch-enabled')).toBeNull();
  });

  it('zooms horizontally from a vertical pinch and applies its final touch position', async () => {
    const emitSpy = vi.spyOn(component.zoomRangeChange, 'emit');
    await renderComponent();
    chart.dispatchAction.mockClear();

    dispatchChartTouch('touchstart', [createTouch(1, 60, 20), createTouch(2, 60, 120)]);
    dispatchChartTouch('touchmove', [createTouch(1, 60, -10), createTouch(2, 60, 150)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 60, -30), createTouch(2, 60, 170)]);

    expect(chart.dispatchAction).toHaveBeenLastCalledWith({
      type: 'dataZoom', startValue: 30, endValue: 90, $from: 'event-chart-touch-zoom',
    });
    expect(emitSpy).toHaveBeenLastCalledWith({ start: 30, end: 90 });
  });

  it('renders empty-axis no-data option when panel is null outside zoom mode', async () => {
    component.panel = null;
    component.showZoomBar = false;
    await renderComponent();

    const option = eChartsLoaderMock.setOption.mock.calls.at(-1)?.[1] as any;
    expect(Array.isArray(option?.xAxis)).toBe(true);
    expect(option?.xAxis).toHaveLength(0);
    expect(Array.isArray(option?.yAxis)).toBe(true);
    expect(option?.yAxis).toHaveLength(0);
    expect(Array.isArray(option?.series)).toBe(true);
  });

  it('applies incoming shared zoom range to visible data panels', async () => {
    await renderComponent();

    chart.dispatchAction.mockClear();
    component.sharedZoomRange = { start: 20, end: 60 };

    component.ngOnChanges({
      sharedZoomRange: new SimpleChange(null, component.sharedZoomRange, false),
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'dataZoom',
        startValue: 20,
        endValue: 60,
      })
    );
  });

  it('replays stored zoom range once when a hidden panel becomes visible again', async () => {
    await renderComponent();

    chart.dispatchAction.mockClear();
    (component as any).viewportVisible = false;
    (component as any).zoomSyncVisibleForViewport = false;
    component.sharedZoomRange = { start: 20, end: 60 };

    const viewportCallback = intersectionObserverCallbacks[0];
    expect(viewportCallback).toBeTypeOf('function');

    viewportCallback([
      { isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    expect(chart.dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'dataZoom',
        startValue: 20,
        endValue: 60,
      })
    );
  });

  it('enables tooltip hover without requiring a click first', async () => {
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.tooltip?.triggerOn).toBe('mousemove|click');
  });

  it('keeps axis-pointer cursor emission disabled by default', async () => {
    await renderComponent();

    expect(chart.on).not.toHaveBeenCalledWith('updateAxisPointer', expect.any(Function));
  });

  it('binds axis-pointer cursor emission when enabled and forwards pointer values', async () => {
    component.emitAxisPointerCursor = true;
    const emitSpy = vi.spyOn(component.cursorPositionChange, 'emit');

    await renderComponent();

    const axisPointerHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'updateAxisPointer')?.[1] as ((params: any) => void);
    expect(axisPointerHandler).toBeTypeOf('function');

    axisPointerHandler({
      axesInfo: [{ value: 42 }],
    });

    expect(emitSpy).toHaveBeenCalledWith(42);
  });

  it('binds and unbinds axis-pointer cursor emission when the input toggles', async () => {
    await renderComponent();

    chart.on.mockClear();
    component.emitAxisPointerCursor = true;
    component.ngOnChanges({
      emitAxisPointerCursor: new SimpleChange(false, true, false),
    });

    const axisPointerHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'updateAxisPointer')?.[1];
    expect(axisPointerHandler).toBeTypeOf('function');

    chart.off.mockClear();
    component.emitAxisPointerCursor = false;
    component.ngOnChanges({
      emitAxisPointerCursor: new SimpleChange(true, false, false),
    });

    expect(chart.off).toHaveBeenCalledWith('updateAxisPointer', axisPointerHandler);
  });

  it('hides tooltip when chart panel leaves viewport', async () => {
    await renderComponent();

    expect(intersectionObserverCallbacks).toHaveLength(1);
    intersectionObserverCallbacks[0]([
      { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    expect(chart.dispatchAction).toHaveBeenCalledWith({ type: 'hideTip' });
    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      { tooltip: { show: false } },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );
  });

  it('restores tooltip when chart panel re-enters viewport', async () => {
    await renderComponent();

    expect(intersectionObserverCallbacks).toHaveLength(1);
    intersectionObserverCallbacks[0]([
      { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);
    intersectionObserverCallbacks[0]([
      { isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      { tooltip: { show: true } },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );
  });

  it('keeps tooltip enabled when a chart is only partially intersecting the viewport', async () => {
    await renderComponent();

    expect(intersectionObserverCallbacks).toHaveLength(1);
    intersectionObserverCallbacks[0]([
      { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    eChartsLoaderMock.setOption.mockClear();
    intersectionObserverCallbacks[0]([
      { isIntersecting: true, intersectionRatio: 0.05 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);

    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      { tooltip: { show: true } },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );
  });

  it('formats y-axis labels without units', async () => {
    await renderComponent();

    const option = getRenderedOption();
    const formatter = option?.yAxis?.axisLabel?.formatter as ((value: number) => string);

    const getDataInstanceSpy = vi.spyOn(DynamicDataLoader, 'getDataInstanceFromDataType').mockReturnValue({
      getDisplayValue: () => '12.3',
      getDisplayUnit: () => 'km/h',
    } as any);

    expect(formatter(12.3)).toBe('12.3');
    expect(formatter(12.3)).toBe('12.3');
    expect(getDataInstanceSpy).toHaveBeenCalledTimes(1);

    getDataInstanceSpy.mockRestore();
  });

  it('computes range stats for the current selected range', async () => {
    const getDataInstanceSpy = vi.spyOn(DynamicDataLoader, 'getDataInstanceFromDataType').mockImplementation((_type: string, value: number) => ({
      getDisplayValue: () => value.toFixed(0),
      getDisplayUnit: () => 'u',
    } as any));

    await renderComponent();

    component.selectedRange = { start: 0, end: 10 };
    component.ngOnChanges({
      selectedRange: new SimpleChange(null, component.selectedRange, false),
    });

    expect(component.rangeStats).toHaveLength(1);
    expect(component.rangeStats[0].min.value).toBe('100');
    expect(component.rangeStats[0].avg.value).toBe('110');
    expect(component.rangeStats[0].max.value).toBe('120');

    getDataInstanceSpy.mockRestore();
  });

  it('computes range stats for primary and overlay metrics grouped by activity', async () => {
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#0066cc',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        }
      ],
    } as any;

    const getDataInstanceSpy = vi.spyOn(DynamicDataLoader, 'getDataInstanceFromDataType').mockImplementation((_type: string, value: number) => ({
      getDisplayValue: () => value.toFixed(0),
      getDisplayUnit: () => 'u',
    } as any));

    await renderComponent();

    component.selectedRange = { start: 0, end: 10 };
    component.ngOnChanges({
      selectedRange: new SimpleChange(null, component.selectedRange, false),
    });

    expect(component.rangeStats).toHaveLength(1);
    expect(component.rangeStats[0].entries.map((entry) => entry.label)).toEqual([
      'Power Min',
      'Power Avg',
      'Power Max',
      'Altitude Min',
      'Altitude Avg',
      'Altitude Max',
      'Altitude Gain',
      'Altitude Loss',
    ]);

    getDataInstanceSpy.mockRestore();
  });

  it('uses the overlay series color for overlay-only selection stats in merged panels', async () => {
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a2::altitude',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#ff0000',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        }
      ],
    } as any;

    const getDataInstanceSpy = vi.spyOn(DynamicDataLoader, 'getDataInstanceFromDataType').mockImplementation((_type: string, value: number) => ({
      getDisplayValue: () => value.toFixed(0),
      getDisplayUnit: () => 'u',
    } as any));

    await renderComponent();

    component.selectedRange = { start: 0, end: 10 };
    component.ngOnChanges({
      selectedRange: new SimpleChange(null, component.selectedRange, false),
    });

    expect(component.rangeStats).toHaveLength(2);
    expect(component.rangeStats[1].activityName).toBe('Wahoo');
    expect(component.rangeStats[1].color).toBe('#ff0000');

    getDataInstanceSpy.mockRestore();
  });

  it('exposes selection start/end/span labels for the compact range readout', () => {
    component.xAxisType = XAxisTypes.Duration;
    component.selectedRange = { start: 65, end: 140 };

    expect(component.selectedRangeStartLabel).toBe('01:05');
    expect(component.selectedRangeEndLabel).toBe('02:20');
    expect(component.selectedRangeSpanLabel).toBe('01:15');
  });

  it('formats distance range labels with the user distance preference', () => {
    component.xAxisType = XAxisTypes.Distance;
    component.userUnitSettings = { distanceUnits: DistanceUnits.Miles } as any;
    component.selectedRange = { start: 0, end: 10000 };

    expect(component.selectedRangeStartLabel).toBe('0.00mi');
    expect(component.selectedRangeEndLabel).toBe('6.22mi');
    expect(component.selectedRangeSpanLabel).toBe('6.22mi');
  });

  it('formats altitude axis and tooltip values in feet while leaving recorded samples in metres', () => {
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), elevationUnits: ElevationUnits.Feet };
    expect((component as any).formatDataValue(DataAltitude.type, 30.48)).toBe('100ft');
    expect((component as any).formatDataValue(DataAltitude.type, -30.48, false)).toBe('-100');
    component.userUnitSettings = { ...getDefaultUserUnitSettings(), elevationUnits: ElevationUnits.Meters };
    expect((component as any).formatDataValue(DataAltitude.type, 30.48)).toBe('30m');
  });
  it('formats distance data values with the user distance preference', () => {
    component.userUnitSettings = { distanceUnits: DistanceUnits.Miles } as any;

    expect((component as any).formatDataValue(DataDistance.type, 10000)).toBe('6.22mi');
    expect((component as any).formatDataValue(DataDistance.type, 10000, false)).toBe('6.22');
  });

  it('uses the live selection preview for active selection labels', () => {
    component.xAxisType = XAxisTypes.Duration;
    component.previewRange = { start: 10, end: 20 };
    component.selectedRange = { start: 65, end: 140 };

    expect(component.selectedRangeStartLabel).toBe('00:10');
    expect(component.selectedRangeEndLabel).toBe('00:20');
    expect(component.selectedRangeSpanLabel).toBe('00:10');
  });

  it('follows preview-stats constant for preview-only range stat updates', async () => {
    await renderComponent();

    const updateRangeStatsSpy = vi.spyOn(component as any, 'updateRangeStats');
    component.previewRange = { start: 20, end: 60 };
    component.ngOnChanges({
      previewRange: new SimpleChange(null, component.previewRange, false),
    });

    if (ENABLE_LIVE_SELECTION_PREVIEW_STATS) {
      expect(updateRangeStatsSpy).toHaveBeenCalledTimes(1);

      return;
    }

    expect(updateRangeStatsSpy).not.toHaveBeenCalled();
  });

  it('hides activity names in selection stats when tooltip activity names are disabled', async () => {
    const getDataInstanceSpy = vi.spyOn(DynamicDataLoader, 'getDataInstanceFromDataType').mockImplementation((_type: string, value: number) => ({
      getDisplayValue: () => value.toFixed(0),
      getDisplayUnit: () => 'u',
    } as any));

    component.showActivityNamesInTooltip = false;
    await renderComponent();

    component.selectedRange = { start: 0, end: 10 };
    component.ngOnChanges({
      selectedRange: new SimpleChange(null, component.selectedRange, false),
    });
    fixture.detectChanges();

    expect(component.rangeStats).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.event-chart-panel__activity')).toBeNull();

    getDataInstanceSpy.mockRestore();
  });

  it('uses strokeWidth input for line series width', async () => {
    component.strokeWidth = 3.25;
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.lineStyle?.width).toBe(3.25);
  });

  it('renders a per-panel watermark graphic in the lower-right plot area', async () => {
    component.waterMark = 'Dimitrios';
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.graphic).toEqual([
      expect.objectContaining({
        type: 'text',
        right: 8,
        top: 10,
        style: expect.objectContaining({
          text: 'Dimitrios',
          font: '600 16px "Barlow Condensed", sans-serif',
        }),
      })
    ]);
  });

  it('does not render a watermark on the zoom bar', async () => {
    component.panel = null;
    component.showZoomBar = true;
    component.waterMark = 'Dimitrios';
    await renderComponent();

    const option = eChartsLoaderMock.setOption.mock.calls.at(-1)?.[1] as any;
    expect(option?.graphic).toBeUndefined();
  });

  it('renders lap markers when configured lap types use enum aliases', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapTypes = [LapTypes.AutoLap];
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'auto',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '00:05' }
        ]
      }
    ];
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.markLine?.data).toEqual([
      expect.objectContaining({
        xAxis: 5,
        name: 'Lap 1',
      })
    ]);
    expect(option?.series?.[0]?.markLine?.label).toEqual({ show: false });
    expect(option?.series?.[0]?.markLine?.silent).toBe(false);
    expect(option?.series?.[0]?.markLine?.tooltip).toEqual({ show: false });
  });

  it('renders a zoom-aligned swim/rest strip without changing metric data or its y axis, and removes it when disabled', async () => {
    component.showZoomBar = false;
    await renderComponent();
    const originalOption = getRenderedOption();

    const marker = { markerType: 'swimLength' as const, timelineStartXValue: 0, xValue: 30,
      label: 'Length 1', color: '#2656a8', swimLengthIndex: 1, swimLengthType: 'active', isIdle: false,
      activityID: 'a1', activityName: 'Garmin', tooltipTitle: 'Length 1 (Active)',
      tooltipDetails: [{ label: 'Swim Pace', value: '02:00 min/100m' }] };

    fixture.componentRef.setInput('swimLengthMarkers', [marker,
      { ...marker, timelineStartXValue: 30, xValue: 50, swimLengthIndex: 2, swimLengthType: 'idle', isIdle: true,
        tooltipTitle: 'Length 2 (Idle)', tooltipDetails: [{ label: 'Duration', value: '00:20' }] },
      { ...marker, timelineStartXValue: 60, xValue: 90, swimLengthIndex: 3 }]);
    await renderComponent();
    const option = getRenderedOption();
    const strip = option.series.find(series => series.id === 'swim-rest-timeline');
    expect(strip.data.map(item => item.value)).toEqual([[0, 30, 0], [30, 50, 0], [60, 90, 0]]);
    expect(option.grid.top).toBe(originalOption.grid.top + 22);
    expect([option.yAxis.min, option.yAxis.max, option.yAxis.inverse, option.yAxis.type])
      .toEqual([originalOption.yAxis.min, originalOption.yAxis.max, originalOption.yAxis.inverse, originalOption.yAxis.type]);
    expect(option.series[0].data).toEqual(originalOption.series[0].data);
    expect(strip.tooltip.trigger).toBe('item');
    expect(strip.tooltip.show).toBe(false);
    expect(chart.on).toHaveBeenCalledWith('click', { seriesId: 'swim-rest-timeline' }, expect.any(Function));
    const click = chart.on.mock.calls.find(([name]) => name === 'click')?.[2];
    expect(click).toBeTypeOf('function');
    click({ componentType: 'series', seriesId: 'swim-rest-timeline', data: strip.data[1], event: { offsetX: 100, offsetY: 15 } });
    const showTip = chart.dispatchAction.mock.calls.at(-1)[0];
    expect(showTip).toMatchObject({ type: 'showTip', escapeConnect: true });
    expect(showTip.tooltip.formatter()).toContain('Duration: 00:20');
    expect(strip.silent).toBe(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Swim and rest timeline legend"]').textContent).toContain('Gaps: unavailable');
    expect(hapticsMock.selection).not.toHaveBeenCalled();
    expect(eChartsLoaderMock.attachMobileSeriesTapFeedback).toHaveBeenCalled();

    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const rendered = init(null, undefined, { renderer: 'svg', ssr: true, width: 640, height: 320 });

    const apply = () => rendered.setOption(getRenderedOption(), {
      notMerge: false, replaceMerge: ['series', 'xAxis', 'yAxis', 'dataZoom'], lazyUpdate: false,
    });

    try {
      apply();
      expect(rendered.renderToSVGString()).toContain('stroke-dasharray="3,2"');
      rendered.dispatchAction({ type: 'dataZoom', startValue: 20, endValue: 70 });
      expect(rendered.renderToSVGString()).toContain('stroke-dasharray="3,2"');
      fixture.componentRef.setInput('showSwimLengths', false);
      await renderComponent();
      apply();
      expect(rendered.getOption().series).toHaveLength(originalOption.series.length);
      expect(getRenderedOption().grid.top).toBe(originalOption.grid.top);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[aria-label="Swim and rest timeline legend"]')).toBeNull();
    } finally {
      rendered.dispose();
      canvasContext.mockRestore();
    }
  });

  it('keeps comparison timelines separate, hides the strip on distance axes, and disables preview interaction', async () => {
    const base = component.panel!.series[0];
    fixture.componentRef.setInput('panel', { ...component.panel!, series: [base,
      { ...base, id: 'second', activityID: 'second', activityName: 'Suunto' }] });
    fixture.componentRef.setInput('swimLengthMarkers', ['a1', 'second', 'unselected'].map(activityID => ({
      markerType: 'swimLength', timelineStartXValue: 0, xValue: 30, label: 'Length 1', color: '#2656a8',
      swimLengthIndex: 1, swimLengthType: 'active', isIdle: false, activityID, activityName: activityID,
      tooltipTitle: 'Length 1', tooltipDetails: [],
    })));
    fixture.componentRef.setInput('previewMode', true);
    await renderComponent();
    expect(component.swimTimelineLanes().map(lane => lane.activityID)).toEqual(['a1', 'second']);
    expect(getRenderedOption().series.find(series => series.id === 'swim-rest-timeline').silent).toBe(true);
    expect(getRenderedOption().grid.top).toBe(52);
    fixture.componentRef.setInput('xAxisType', XAxisTypes.Distance);
    await renderComponent();
    expect(getRenderedOption().series.some(series => series.id === 'swim-rest-timeline')).toBe(false);
    expect(component.swimTimelineLanes()).toEqual([]);
  });

  it('renders lap and swim length markers together with swim idle styling', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.showSwimLengths = true;
    component.lapTypes = [LapTypes.AutoLap];
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'auto',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [],
      }
    ];
    component.swimLengthMarkers = [
      {
        markerType: 'swimLength',
        xValue: 10,
        label: 'Length 1',
        color: '#00aaff',
        swimLengthIndex: 1,
        swimLengthType: 'active',
        isIdle: false,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Length 1 (Active)',
        tooltipDetails: [],
      },
      {
        markerType: 'swimLength',
        xValue: 12,
        label: 'Length 2',
        color: '#00aaff',
        swimLengthIndex: 2,
        swimLengthType: 'idle',
        isIdle: true,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Length 2 (Idle)',
        tooltipDetails: [],
      }
    ];
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.markLine?.data).toEqual([
      expect.objectContaining({
        markerType: 'lap',
        xAxis: 5,
        name: 'Lap 1',
        lineStyle: expect.objectContaining({ type: 'dashed', opacity: 0.45 }),
      }),
      expect.objectContaining({
        markerType: 'swimLength',
        xAxis: 10,
        name: 'Length 1',
        lineStyle: expect.objectContaining({ type: 'solid', opacity: 0.38 }),
      }),
      expect.objectContaining({
        markerType: 'swimLength',
        xAxis: 12,
        name: 'Length 2',
        lineStyle: expect.objectContaining({ type: 'dotted', opacity: 0.24 }),
      })
    ]);
  });

  it.each([false, true])('keeps neutral marker colors visible in dark mode, including the zoom bar (%s)', async (zoomBar) => {
    component.showZoomBar = zoomBar;

    if (zoomBar) {
      component.panel = null;
      component.zoomBarOverviewData = [[0, 0], [120, 1]];
    }

    component.showLaps = true;
    component.showSwimLengths = true;
    component.lapTypes = [LapTypes.AutoLap];
    component.lapMarkers = [{
      markerType: 'lap', xValue: 5, label: 'Lap 1', color: '#000000', lapType: 'auto', lapNumber: 1,
      activityID: 'a1', activityName: 'Garmin', tooltipTitle: 'Lap 1', tooltipDetails: [],
    }];
    component.swimLengthMarkers = [{
      markerType: 'swimLength', xValue: 10, label: 'Length 1', color: '#3D3D3D', swimLengthIndex: 1,
      swimLengthType: 'active', isIdle: false, activityID: 'a1', activityName: 'Garmin',
      tooltipTitle: 'Length 1', tooltipDetails: [],
    }];
    component.darkTheme = true;
    await renderComponent();
    const markers = getRenderedOption().series[0].markLine.data;
    expect(markers.map(marker => marker.lineStyle.color)).toEqual([
      resolveDeviceChartColor('#000000', true), resolveDeviceChartColor('#3D3D3D', true),
    ]);
    expect(component.lapMarkers[0].color).toBe('#000000');
    expect(component.swimLengthMarkers[0].color).toBe('#3D3D3D');
  });

  it('filters session end lap markers from the chart even when configured', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapTypes = [LapTypes.session_end];
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: LapTypes.session_end,
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: []
      }
    ];
    await renderComponent();

    const option = getRenderedOption();
    expect(option?.series?.[0]?.markLine?.data).toEqual([]);
  });

  it('clears lap markers when showLaps is toggled off', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: LapTypes.Manual,
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [],
      }
    ];
    await renderComponent();

    let option = getRenderedOption();
    expect(option?.series?.[0]?.markLine?.data).toHaveLength(1);

    eChartsLoaderMock.setOption.mockClear();
    component.showLaps = false;
    component.ngOnChanges({
      showLaps: new SimpleChange(true, false, false),
    });
    await flushQueuedChartRefreshes();

    option = eChartsLoaderMock.setOption.mock.calls.findLast(([, candidate]) => candidate?.series)?.[1] as any;
    expect(option?.series?.[0]?.markLine?.data).toEqual([]);
  });

  it('clears swim length markers when showSwimLengths is toggled off', async () => {
    component.showZoomBar = false;
    component.showSwimLengths = true;
    component.swimLengthMarkers = [
      {
        markerType: 'swimLength',
        xValue: 25,
        label: 'Length 1',
        color: '#00aaff',
        swimLengthIndex: 1,
        swimLengthType: 'active',
        isIdle: false,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Length 1 (Active)',
        tooltipDetails: [],
      }
    ];
    await renderComponent();

    let option = getRenderedOption();
    expect(option?.series?.[0]?.markLine?.data).toHaveLength(1);

    eChartsLoaderMock.setOption.mockClear();
    component.showSwimLengths = false;
    component.ngOnChanges({
      showSwimLengths: new SimpleChange(true, false, false),
    });
    await flushQueuedChartRefreshes();

    option = eChartsLoaderMock.setOption.mock.calls.findLast(([, candidate]) => candidate?.series)?.[1] as any;
    expect(option?.series?.[0]?.markLine?.data).toEqual([]);
  });

  it('formats lap marker tooltip content from markLine data', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapTypes = [LapTypes.AutoLap];
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'Autolap',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '00:05' },
          { label: 'Distance', value: '1.00km' },
          { label: 'Avg Pace', value: '05:00min/km' },
          { label: 'Avg Heart Rate', value: '150bpm' },
          { label: 'Avg Power', value: '250W' },
          { label: 'Ascent', value: '10m' },
          { label: 'Descent', value: '4m' },
          { label: 'Avg Cadence', value: '172spm' }
        ]
      }
    ];
    await renderComponent();

    const tooltipHtml = (component as any).formatLapMarkerTooltip({
      data: component.lapMarkers[0],
      name: 'Lap 1',
    });

    expect(tooltipHtml).toContain('Lap 1');
    expect(tooltipHtml).toContain('Duration: 00:05');
    expect(tooltipHtml).toContain('Distance: 1.00km');
    expect(tooltipHtml).toContain('Avg Pace: 05:00min/km');
    expect(tooltipHtml).toContain('Avg Heart Rate: 150bpm');
    expect(tooltipHtml).toContain('Avg Power: 250W');
    expect(tooltipHtml).toContain('Ascent: 10m');
    expect(tooltipHtml).toContain('Descent: 4m');
    expect(tooltipHtml).toContain('Avg Cadence: 172spm');
  });

  it('formats swim length marker tooltip content from markLine data', async () => {
    component.showZoomBar = false;
    component.showSwimLengths = true;
    component.swimLengthMarkers = [
      {
        markerType: 'swimLength',
        xValue: 25,
        label: 'Length 1',
        color: '#00aaff',
        swimLengthIndex: 1,
        swimLengthType: 'active',
        isIdle: false,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Length 1 (Active)',
        tooltipDetails: [
          { label: 'Duration', value: '00:25' },
          { label: 'Distance', value: '25m' },
          { label: 'Swim Pace', value: '01:31 /100yd' },
        ],
      }
    ];
    await renderComponent();

    const tooltipHtml = (component as any).formatLapMarkerTooltip({
      data: component.swimLengthMarkers[0],
      name: 'Length 1',
    });

    expect(tooltipHtml).toContain('Length 1 (Active)');
    expect(tooltipHtml).toContain('Duration: 00:25');
    expect(tooltipHtml).toContain('Distance: 25m');
    expect(tooltipHtml).toContain('Swim Pace: 01:31 /100yd');
  });

  it('omits activity names from the main tooltip when disabled', async () => {
    component.showActivityNamesInTooltip = false;
    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('120');
    expect(tooltipHtml).not.toContain('Garmin:');
  });

  it('uses heart-rate zone colors for tooltip markers when zone pieces exist', async () => {
    component.panel = {
      dataType: DataHeartRate.type,
      displayName: 'Heart Rate',
      unit: 'bpm',
      colorGroupKey: 'Heart Rate',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Heart Rate',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#aa0000',
          streamType: DataHeartRate.type,
          displayName: 'Heart Rate',
          unit: 'bpm',
          points: [
            { x: 0, y: 110, time: 0 },
            { x: 10, y: 130, time: 10 },
          ],
          zoneColorPieces: [
            { zone: 'Zone 1', color: '#0099ff', lt: 120 },
            { zone: 'Zone 2', color: '#00aa00', gte: 120, lt: 140 },
            { zone: 'Zone 3', color: '#ffaa00', gte: 140 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::Heart Rate',
        seriesName: 'Garmin',
        color: '#aa0000',
        value: [10, 130],
      }
    ]);

    expect(tooltipHtml).toContain('background:#00aa00;');
    expect(tooltipHtml).not.toContain('background:#aa0000;');
  });

  it('uses power zone colors for tooltip markers when zone pieces exist', async () => {
    component.panel = {
      dataType: DataPower.type,
      displayName: 'Power',
      unit: 'W',
      colorGroupKey: 'Power',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Power',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#aa0000',
          streamType: DataPower.type,
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 190, time: 0 },
            { x: 10, y: 260, time: 10 },
          ],
          zoneColorPieces: [
            { zone: 'Zone 1', color: '#0099ff', lt: 180 },
            { zone: 'Zone 2', color: '#00aa00', gte: 180, lt: 240 },
            { zone: 'Zone 3', color: '#ffaa00', gte: 240 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::Power',
        seriesName: 'Garmin',
        color: '#aa0000',
        value: [10, 260],
      }
    ]);

    expect(tooltipHtml).toContain('background:#ffaa00;');
    expect(tooltipHtml).not.toContain('background:#aa0000;');
  });

  it('uses altitude grade colors and labels in tooltip rows when grade coloring is active', async () => {
    component.panel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::Altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#00aa00',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 100, time: 0 },
            { x: 10, y: 120, time: 10 },
          ],
          gradeColorValues: new Float64Array([2, 8]),
          gradeColorSourceType: 'Grade Smooth',
        }
      ],
    } as any;

    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::Altitude',
        seriesName: 'Garmin',
        color: '#00aa00',
        value: [10, 120, 8],
      }
    ]);

    expect(tooltipHtml).toContain(`background:${altitudeGradeColors.hard};`);
    expect(tooltipHtml).toContain('Grade 8%');
    expect(tooltipHtml).not.toContain('background:#00aa00;');
  });

  it('shows activity names in the main tooltip when enabled', async () => {
    component.showActivityNamesInTooltip = true;
    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('Garmin:');
  });

  it('labels primary and overlay metric rows in the main tooltip', async () => {
    component.overlayPanel = {
      dataType: DataAltitude.type,
      displayName: 'Altitude',
      unit: 'm',
      colorGroupKey: 'Altitude',
      minX: 0,
      maxX: 10,
      series: [
        {
          id: 'a1::altitude',
          activityID: 'a1',
          activityName: 'Garmin',
          color: '#0066cc',
          streamType: DataAltitude.type,
          displayName: 'Altitude',
          unit: 'm',
          points: [
            { x: 0, y: 10, time: 0 },
            { x: 10, y: 20, time: 10 },
          ],
        }
      ],
    } as any;

    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('Power:');
    expect(tooltipHtml).toContain('Altitude:');
  });

  it.each([
    ['legacy', false], ['packed', false], ['legacy', true], ['packed', true],
  ] as const)('omits offscreen tooltip rows at both zoom edges without changing samples (%s, HR overlay=%s)', async (format, hrOverlay) => {
    component.xAxisType = XAxisTypes.Distance;
    component.xDomain = { start: 0, end: 1000 };

    const hrPanel = buildTestPanel(DataHeartRate.type, [
      { x: 500, y: 110, time: 0 }, { x: 600, y: 120, time: 2000 },
    ]);

    const powerPanel = buildTestPanel(DataPower.type, [
      { x: 500.2, y: 200, time: 0 }, { x: 599.8, y: 210, time: 2000 },
    ]);

    if (format === 'packed') {
      for (const panel of [hrPanel, powerPanel]) {
        panel.series = panel.series.map(series => ({
          ...series,
          lineValues: Float64Array.from(series.points.flatMap(point => [point.x, point.y])),
          timeValues: Float64Array.from(series.points.map(point => point.time)),
          pointCount: series.points.length,
          points: undefined,
        }));
      }
    }

    component.panel = hrOverlay ? powerPanel : hrPanel;
    component.overlayPanel = hrOverlay ? hrPanel : powerPanel;

    const snapshot = () => [component.panel!, component.overlayPanel!].map(panel => ({
      ...panel,
      series: panel.series.map(series => ({
        ...series,
        lineValues: series.lineValues && Array.from(series.lineValues),
        timeValues: series.timeValues && Array.from(series.timeValues),
      })),
    }));

    const before = structuredClone(snapshot());
    await renderComponent();

    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 500.1, endValue: 599.9 }] });

    for (const x of [500.2, 599.8]) {
      const tooltip = component['formatTooltip']([{ value: [x, 200] }]);
      expect(tooltip).toContain(`${DataPower.type}:`);
      expect(tooltip).not.toContain(`${DataHeartRate.type}:`);
    }

    // Points exactly on the viewport boundary are visible; zooming out restores them.
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 500, endValue: 600 }] });

    for (const x of [500.2, 599.8]) {
      const tooltip = component['formatTooltip']([{ value: [x, 200] }]);
      expect(tooltip).toContain(`${DataPower.type}:`);
      expect(tooltip).toContain(`${DataHeartRate.type}:`);
    }

    expect(snapshot()).toEqual(before);
  });

  it('uses the current native zoom for tooltip proximity before the shared zoom catches up', async () => {
    component.xAxisType = XAxisTypes.Distance;
    component.xDomain = { start: 0, end: 1000 };
    component.panel = buildTestPanel(DataPower.type, [
      { x: 500, y: 200 }, { x: 600, y: 210 },
    ]);
    component.overlayPanel = buildTestPanel(DataHeartRate.type, [
      { x: 501.5, y: 110 }, { x: 599, y: 120 },
    ]);
    await renderComponent();
    // Both readings are inside the viewport, but 1.5 m is far apart at this zoom.
    component.sharedZoomRange = { start: 500, end: 600 };
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 500, endValue: 510 }] });
    const tooltip = component['formatTooltip']([{ value: [500, 200] }]);
    expect(tooltip).toContain(`${DataPower.type}:`);
    expect(tooltip).not.toContain(`${DataHeartRate.type}:`);

    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 500, endValue: 600 }] });
    expect(component['formatTooltip']([{ value: [500, 200] }])).toContain(`${DataHeartRate.type}:`);
  });

  it('skips synced tooltip rows whose series value is null', async () => {
    component.showActivityNamesInTooltip = true;
    await renderComponent();

    const formatSpy = vi.spyOn(component as any, 'formatDataValue');

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, null],
      },
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('120');
    expect(tooltipHtml).not.toContain('null');
    expect(formatSpy).toHaveBeenCalledTimes(1);
    expect(formatSpy).toHaveBeenCalledWith('power', 120);
  });

  it('deduplicates repeated tooltip rows for the same series on distance-style sync', async () => {
    component.showActivityNamesInTooltip = true;
    component.panel = {
      ...(component.panel as any),
      series: [
        {
          ...(component.panel as any).series[0],
        },
        {
          id: 'a2::power',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0, y: 101, time: 0 },
            { x: 10, y: 121, time: 10 },
          ],
        }
      ],
    } as any;
    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      },
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      },
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      },
      {
        seriesId: 'a2::power',
        seriesName: 'Wahoo',
        color: '#00ff00',
        value: [10, 121],
      }
    ]);

    expect((tooltipHtml.match(/Garmin:/g) || [])).toHaveLength(1);
    expect((tooltipHtml.match(/Wahoo:/g) || [])).toHaveLength(1);
  });

  it('includes nearby points from other visible series even when ECharts omits them from tooltip params', async () => {
    component.showActivityNamesInTooltip = true;
    component.panel = {
      ...(component.panel as any),
      series: [
        {
          ...(component.panel as any).series[0],
        },
        {
          id: 'a2::power',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 0.2, y: 102, time: 0 },
            { x: 10.4, y: 121, time: 10 },
          ],
        }
      ],
    } as any;
    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10, 120],
      }
    ]);

    expect(tooltipHtml).toContain('Garmin:');
    expect(tooltipHtml).toContain('Wahoo:');
    expect(tooltipHtml).toContain('120');
    expect(tooltipHtml).toContain('121');
  });

  it('omits far nearest points on long domains even when the global pixel tolerance would allow them', async () => {
    component.showActivityNamesInTooltip = true;
    component.xAxisType = XAxisTypes.Duration;
    component.xDomain = { start: 0, end: 36_000 };
    chart.getOption.mockReturnValue({ dataZoom: [{ startValue: 0, endValue: 36_000 }] });
    component.panel = {
      ...(component.panel as any),
      minX: 0,
      maxX: 36_000,
      series: [
        {
          ...(component.panel as any).series[0],
          points: [
            { x: 10_000, y: 120, time: 10_000 },
            { x: 10_001, y: 121, time: 10_001 },
          ],
        },
        {
          id: 'a2::power',
          activityID: 'a2',
          activityName: 'Wahoo',
          color: '#00ff00',
          streamType: 'power',
          displayName: 'Power',
          unit: 'W',
          points: [
            { x: 11_000, y: 130, time: 11_000 },
            { x: 21_000, y: 131, time: 21_000 },
          ],
        }
      ],
    } as any;
    await renderComponent();

    const tooltipHtml = (component as any).formatTooltip([
      {
        seriesId: 'a1::power',
        seriesName: 'Garmin',
        color: '#ff0000',
        value: [10_000, 120],
      }
    ]);

    expect(tooltipHtml).toContain('Garmin:');
    expect(tooltipHtml).not.toContain('Wahoo:');
    expect(tooltipHtml).toContain('120');
    expect(tooltipHtml).not.toContain('130');
  });

  it('shows lap tooltip locally without propagating to connected charts', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'Autolap',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '00:05' }
        ]
      }
    ];
    await renderComponent();

    const mousemoveHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'mousemove')?.[1] as ((params: any) => void);
    expect(mousemoveHandler).toBeTypeOf('function');

    mousemoveHandler({
      componentType: 'markLine',
      data: component.lapMarkers[0],
      event: {
        offsetX: 40,
        offsetY: 24,
      }
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'showTip',
      x: 52,
      y: 36,
      escapeConnect: true,
    }));
  });

  it('suppresses lap tooltip while a selection brush is active', async () => {
    component.cursorBehaviour = ChartCursorBehaviours.SelectX;
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'Autolap',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '00:05' }
        ]
      }
    ];
    await renderComponent();

    const brushHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'brush')?.[1] as ((params: any) => void);
    const mousemoveHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'mousemove')?.[1] as ((params: any) => void);
    expect(brushHandler).toBeTypeOf('function');
    expect(mousemoveHandler).toBeTypeOf('function');

    chart.dispatchAction.mockClear();
    brushHandler({
      areas: [
        {
          coordRange: [20, 60],
        }
      ]
    });
    chart.dispatchAction.mockClear();

    mousemoveHandler({
      componentType: 'markLine',
      data: component.lapMarkers[0],
      event: {
        offsetX: 40,
        offsetY: 24,
      }
    });

    expect(chart.dispatchAction).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'showTip',
    }));
  });

  it('hides local lap tooltip with escapeConnect when leaving the marker', async () => {
    component.showZoomBar = false;
    component.showLaps = true;
    component.lapMarkers = [
      {
        markerType: 'lap',
        xValue: 5,
        label: 'Lap 1',
        color: '#00ff00',
        lapType: 'Autolap',
        lapNumber: 1,
        activityID: 'a1',
        activityName: 'Garmin',
        tooltipTitle: 'Lap 1',
        tooltipDetails: [
          { label: 'Duration', value: '00:05' }
        ]
      }
    ];
    await renderComponent();

    const mousemoveHandler = chart.on.mock.calls.find(([eventName]) => eventName === 'mousemove')?.[1] as ((params: any) => void);
    mousemoveHandler({
      componentType: 'markLine',
      data: component.lapMarkers[0],
      event: {
        offsetX: 40,
        offsetY: 24,
      }
    });
    chart.dispatchAction.mockClear();

    mousemoveHandler({
      componentType: 'series',
      event: {
        offsetX: 45,
        offsetY: 28,
      }
    });

    expect(chart.dispatchAction).toHaveBeenCalledWith(expect.objectContaining({
      type: 'hideTip',
      escapeConnect: true,
    }));
  });

  it('tears down viewport observation on destroy', async () => {
    await renderComponent();

    component.ngOnDestroy();

    expect(intersectionObserverDisconnectSpies).toHaveLength(1);
    expect(intersectionObserverDisconnectSpies[0]).toHaveBeenCalledTimes(1);
  });

  it('does not resume initialization after being destroyed during chart loading', async () => {
    let resolveInit: (value: typeof chart) => void = () => { };

    eChartsLoaderMock.init.mockReturnValueOnce(new Promise((resolve) => {
      resolveInit = resolve;
    }));

    fixture.detectChanges();
    await Promise.resolve();
    component.ngOnDestroy();
    resolveInit(chart);
    await Promise.resolve();
    await Promise.resolve();

    expect(eChartsLoaderMock.init).toHaveBeenCalledTimes(1);
    expect(chart.on).not.toHaveBeenCalled();
    expect(intersectionObserverObserveSpies).toHaveLength(0);
  });

  it('hides and restores zoom-bar slider based on viewport visibility', async () => {
    component.panel = null;
    component.showZoomBar = true;
    await renderComponent();

    expect(intersectionObserverCallbacks).toHaveLength(1);
    intersectionObserverCallbacks[0]([
      { isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);
    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      { dataZoom: [{ show: false }] },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );

    intersectionObserverCallbacks[0]([
      { isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry
    ], {} as IntersectionObserver);
    expect(eChartsLoaderMock.setOption).toHaveBeenCalledWith(
      chart,
      { dataZoom: [{ show: true }] },
      expect.objectContaining({ lazyUpdate: true, silent: true })
    );
  });

  it('stops wheel event propagation on chart container to preserve page scrolling', async () => {
    await renderComponent();

    const hostElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const bubbleWheelSpy = vi.fn();
    hostElement.addEventListener('wheel', bubbleWheelSpy);

    component.chartDiv.nativeElement.dispatchEvent(new Event('wheel', { bubbles: true, cancelable: true }));

    expect(bubbleWheelSpy).not.toHaveBeenCalled();
  });

  it('does not treat a touch long-press context menu as a desktop chart copy', async () => {
    setMobileViewport();
    await renderComponent();

    dispatchChartTouch('touchstart', [createTouch(1, 80, 80)]);
    dispatchChartTouch('touchend', [], [createTouch(1, 80, 80)]);

    const touchContextMenu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
    });

    component.chartDiv.nativeElement.dispatchEvent(touchContextMenu);
    await waitForChartStabilization(2);

    expect(touchContextMenu.defaultPrevented).toBe(true);
    expect(shareServiceMock.copyElementImageToClipboard).not.toHaveBeenCalled();
  });

  it('copies a themed panel image on right click while suppressing native canvas copy', async () => {
    await renderComponent();

    const hostElement = requireTestElement(fixture.nativeElement, HTMLElement);
    const chartDiv = component.chartDiv.nativeElement;
    vi.spyOn(component.panelRoot.nativeElement, 'getBoundingClientRect').mockReturnValue({
      width: 640,
      height: 420,
      top: 0,
      right: 640,
      bottom: 420,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const bubbleContextMenuSpy = vi.fn();
    const bubbleClickSpy = vi.fn();
    hostElement.addEventListener('contextmenu', bubbleContextMenuSpy);
    hostElement.addEventListener('click', bubbleClickSpy);

    const rightMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 });
    const rightContextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    const middleClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 });
    const leftMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });

    expect(chartDiv.dispatchEvent(rightMouseDown)).toBe(true);
    expect(rightMouseDown.defaultPrevented).toBe(false);

    expect(chartDiv.dispatchEvent(rightContextMenu)).toBe(false);
    expect(rightContextMenu.defaultPrevented).toBe(true);
    expect(bubbleContextMenuSpy).not.toHaveBeenCalled();
    await waitForChartStabilization(2);
    expect(shareServiceMock.copyElementImageToClipboard).toHaveBeenCalledWith(
      component.panelRoot.nativeElement,
      expect.objectContaining({
        embedFonts: true,
        exportClassName: 'event-chart-panel--image-export',
        backgroundColor: '#ffffff',
        width: 676,
      }),
    );
    expect(snackBarMock.open).toHaveBeenCalledWith('Chart image copied', 'Dismiss', { duration: 2500 });

    expect(chartDiv.dispatchEvent(middleClick)).toBe(false);
    expect(middleClick.defaultPrevented).toBe(true);
    expect(bubbleClickSpy).not.toHaveBeenCalled();

    expect(chartDiv.dispatchEvent(leftMouseDown)).toBe(true);
    expect(leftMouseDown.defaultPrevented).toBe(false);
  });

  it('uses an opaque dark export background for dark themed chart copies', async () => {
    component.darkTheme = true;
    await renderComponent();

    vi.spyOn(component.panelRoot.nativeElement, 'getBoundingClientRect').mockReturnValue({
      width: 500,
      height: 420,
      top: 0,
      right: 500,
      bottom: 420,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const rightContextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    expect(component.chartDiv.nativeElement.dispatchEvent(rightContextMenu)).toBe(false);
    await waitForChartStabilization(2);

    expect(shareServiceMock.copyElementImageToClipboard).toHaveBeenCalledWith(
      component.panelRoot.nativeElement,
      expect.objectContaining({
        backgroundColor: '#121212',
        width: 536,
      }),
    );
  });
});
