import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { PLATFORM_ID, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MatIconTestingModule } from '@angular/material/icon/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatButtonToggle } from '@angular/material/button-toggle';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { AppThemes } from '@sports-alliance/sports-lib';
import { AppShareService } from '../../services/app.share.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import { DashboardHealthService } from '../../services/dashboard-health.service';
import { HealthOverviewPreviewComponent } from './health-overview-preview.component';
import { TrainingExplorerPreviewComponent } from './training-explorer-preview.component';
import { PublicFeaturePreviewComponent } from './public-feature-preview.component';
import { HomeSignalChartsPreviewComponent } from '../home/home-signal-charts-preview.component';
import type { PublicFeaturePreviewKey } from './public-feature-preview.types';
import { chartViewportQueue } from '../../helpers/chart-viewport-queue';
import { AppWindowService } from '../../services/app.window.service';
import { DeferredLoadErrorComponent } from '../shared/deferred-load-error/deferred-load-error.component';

describe('PublicFeaturePreviewComponent', () => {
  let fixture: ComponentFixture<PublicFeaturePreviewComponent>;
  let wait: MockInstance<typeof chartViewportQueue.wait>;
  const warmCharts = vi.fn();

  beforeEach(async () => {
    wait = vi.spyOn(chartViewportQueue, 'wait');
    warmCharts.mockReset().mockResolvedValue(undefined);
    await TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
      imports: [PublicFeaturePreviewComponent, MatIconTestingModule, NoopAnimationsModule],
      providers: [{ provide: EChartsLoaderService, useValue: { load: warmCharts } }],
    }).compileComponents();
  });

  afterEach(() => wait.mockRestore());

  it('starts the hero and warms its chart library without waiting for viewport entry', async () => {
    renderPlaceholder('training-hero');
    await fixture.whenStable();
    expect(fixture.componentInstance.previewReady()).toBe(true);
    expect(warmCharts).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it('keeps the hero eligible to render if speculative library warming fails', async () => {
    warmCharts.mockRejectedValueOnce(new Error('Temporary chunk failure'));
    renderPlaceholder('training-hero');
    await fixture.whenStable();
    expect(fixture.componentInstance.previewReady()).toBe(true);
    expect(warmCharts).toHaveBeenCalledOnce();
  });

  it('prepares an opted-in example before viewport entry through the shared chart queue', async () => {
    let approach: (ready: boolean) => void;
    const cancel = vi.fn();
    wait.mockReturnValue({
      ready: new Promise<boolean>(resolve => { approach = resolve; }), cancel,
    });
    fixture = TestBed.createComponent(PublicFeaturePreviewComponent);
    fixture.componentRef.setInput('previewKey', 'training-signals');
    fixture.componentRef.setInput('prepareAhead', true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(wait).toHaveBeenCalledExactlyOnceWith(fixture.nativeElement);
    expect(fixture.componentInstance.previewReady()).toBe(false);
    expect(fixture.nativeElement.querySelector('app-home-signal-charts-preview')).toBeNull();
    approach!(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.previewReady()).toBe(true);
    expect(fixture.nativeElement.classList.contains('preview-prepares-ahead')).toBe(true);
  });

  it('cancels pending preparation and ignores completion after navigation', async () => {
    let approach: (ready: boolean) => void;
    const cancel = vi.fn();
    wait.mockReturnValue({
      ready: new Promise<boolean>(resolve => { approach = resolve; }), cancel,
    });
    fixture = TestBed.createComponent(PublicFeaturePreviewComponent);
    fixture.componentRef.setInput('previewKey', 'training-signals');
    fixture.componentRef.setInput('prepareAhead', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.destroy();
    expect(cancel).toHaveBeenCalledOnce();
    approach!(true);
    await Promise.resolve();
    expect(fixture.componentInstance.previewReady()).toBe(false);
  });

  it('keeps default public previews out of the preparation queue', async () => {
    renderPlaceholder('training-signals');
    await fixture.whenStable();
    expect(wait).not.toHaveBeenCalled();
    expect(warmCharts).not.toHaveBeenCalled();
  });

  it.each(['training-signals', 'training-hero'])('preserves the %s server placeholder without loading browser charts', async previewKey => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
    fixture = TestBed.createComponent(PublicFeaturePreviewComponent);
    fixture.componentRef.setInput('previewKey', previewKey);
    fixture.componentRef.setInput('prepareAhead', true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(wait).not.toHaveBeenCalled();
    expect(fixture.componentInstance.previewReady()).toBe(false);
    expect(warmCharts).not.toHaveBeenCalled();
  });

  function renderPlaceholder(previewKey: PublicFeaturePreviewKey): HTMLElement {
    fixture = TestBed.createComponent(PublicFeaturePreviewComponent);
    fixture.componentRef.setInput('previewKey', previewKey);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each([
    ['health-overview', 'health-overview'],
    ['health-sleep', 'health'],
    ['health-hrv', 'health'],
    ['health-note-comparison', 'note-comparison'],
    ['health-weight', 'health'],
    ['training-snapshot', 'training'],
    ['training-signals', 'signals'],
    ['training-hero', 'hero'],
    ['training-readiness', 'readiness'],
    ['training-explorer', 'explorer'],
    ['training-plans', 'training-plans'],
    ['daily-workout', 'daily-workout'],
    ['dashboard', 'dashboard'],
    ['workout-analysis', 'workout'],
    ['activity-map', 'map'],
    ['reviewer-benchmark', 'reviewer'],
    ['assistant-example', 'assistant'],
    ['mcp-flow', 'mcp'],
    ['provider-flow', 'flow'],
  ] as const)('keeps %s behind a fixed SSR-safe placeholder', (previewKey, placeholderClass) => {
    const element = renderPlaceholder(previewKey);
    const placeholder = element.querySelector(`.preview-placeholder--${placeholderClass}`);

    expect(placeholder).toBeTruthy();
    expect(placeholder?.getAttribute('aria-hidden')).toBe('true');
    expect(placeholder?.closest('div[data-nosnippet]')).toBeTruthy();
    expect(element.querySelector('app-health-preview')).toBeNull();
    expect(element.querySelector('app-training-explorer-preview')).toBeNull();
  });

  it('announces a mounted comparison once, excluding the placeholder', async () => {
    TestBed.overrideProvider(AppThemeService, { useValue: { appTheme: signal(AppThemes.Normal) } });
    TestBed.overrideProvider(AppShareService, { useValue: {} });
    TestBed.overrideProvider(LoggerService, { useValue: { error: vi.fn(), warn: vi.fn() } });
    TestBed.overrideProvider(EChartsLoaderService, { useValue: {
      init: vi.fn().mockResolvedValue(null), dispose: vi.fn(), subscribeToViewportResize: () => () => undefined,
    } });
    renderPlaceholder('reviewer-benchmark');
    const rendered = vi.fn();
    fixture.componentInstance.benchmarkRendered.subscribe(rendered);
    const [block] = await fixture.getDeferBlocks();
    expect(rendered).not.toHaveBeenCalled();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(rendered).toHaveBeenCalledOnce();
  });

  it('keeps hydrated previews inside the same native snippet exclusion', async () => {
    const element = renderPlaceholder('mcp-flow');
    const wrapper = element.querySelector('div[data-nosnippet]');
    const blocks = await fixture.getDeferBlocks();
    await blocks[0].render(DeferBlockState.Complete);
    expect(element.querySelector('app-mcp-read-only-flow-preview')?.closest('div[data-nosnippet]')).toBe(wrapper);
  });

  it.each(['health-overview', 'health-sleep', 'health-hrv', 'health-note-comparison', 'health-weight', 'training-snapshot',
    'training-signals', 'training-hero', 'training-readiness', 'training-explorer', 'training-plans', 'daily-workout',
    'dashboard', 'workout-analysis', 'activity-map', 'reviewer-benchmark', 'assistant-example', 'mcp-flow', 'provider-flow'] as const)(
    'renders recoverable %s failures without loading account data or reloading automatically', async previewKey => {
      const captureMessage = vi.fn(), reload = vi.fn(), selection = vi.fn();
      TestBed.overrideProvider(LoggerService, { useValue: { captureMessage } });
      TestBed.overrideProvider(AppWindowService, { useValue: { windowRef: { location: { reload } } } });
      TestBed.overrideProvider(AppHapticsService, { useValue: { selection } });
      const element = renderPlaceholder(previewKey), [block] = await fixture.getDeferBlocks();
      const rendered = vi.fn();
      fixture.componentInstance.benchmarkRendered.subscribe(rendered);
      await block.render(DeferBlockState.Error); fixture.detectChanges();
      expect(rendered).not.toHaveBeenCalled();
      expect(fixture.debugElement.query(By.directive(DeferredLoadErrorComponent))).toBeTruthy();
      expect(element.querySelector('div[data-nosnippet]')?.textContent).toContain("Preview couldn't load");
      expect(element.querySelector('button')?.textContent).toContain('Reload page');
      expect(captureMessage).toHaveBeenCalledOnce();
      expect(captureMessage.mock.calls[0][1].tags.area).toBe(previewKey);
      expect(reload).not.toHaveBeenCalled(); expect(selection).not.toHaveBeenCalled();
    });

  it('identifies a new Health preview while reusing an already failed defer block', async () => {
    const captureMessage = vi.fn();
    TestBed.overrideProvider(LoggerService, { useValue: { captureMessage } });
    TestBed.overrideProvider(AppHapticsService, { useValue: { selection: vi.fn() } });
    renderPlaceholder('health-sleep');
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Error); fixture.detectChanges();
    const recovery = fixture.debugElement.query(By.directive(DeferredLoadErrorComponent)).componentInstance;
    fixture.componentRef.setInput('previewKey', 'health-hrv'); fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(DeferredLoadErrorComponent)).componentInstance).toBe(recovery);
    expect(captureMessage.mock.calls.map(([, context]) => context.tags.area)).toEqual(['health-sleep', 'health-hrv']);
  });

  it('hydrates the hero chart inside its persistent layout reservation', async () => {
    TestBed.overrideProvider(AppThemeService, { useValue: { appTheme: signal(AppThemes.Normal) } });
    TestBed.overrideProvider(EChartsLoaderService, { useValue: {
      load: warmCharts,
      init: vi.fn().mockResolvedValue({ isDisposed: () => false, dispatchAction: vi.fn() }),
      setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
      subscribeToViewportResize: () => () => undefined, attachMobileSeriesTapFeedback: () => () => undefined,
    } });
    const element = renderPlaceholder('training-hero');
    const reservation = element.querySelector('.preview-content--hero') as HTMLElement;
    expect(reservation).toBeTruthy();
    expect(element.classList.contains('preview--hero')).toBe(true);
    expect(reservation.querySelector('.preview-placeholder--hero')).toBeTruthy();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    await fixture.whenStable();
    const preview = fixture.debugElement.query(By.directive(HomeSignalChartsPreviewComponent));
    expect(preview.componentInstance.hero()).toBe(true);
    expect(preview.nativeElement.closest('.preview-content--hero')).toBe(reservation);
    expect(element.querySelector('.preview-content--hero')).toBe(reservation);
    expect(reservation.querySelector('.preview-placeholder--hero')).toBeNull();
    expect(reservation.querySelectorAll('app-form-chart')).toHaveLength(1);
    expect(reservation.querySelectorAll('.hero-summary mat-card')).toHaveLength(2);
  });
  it('hydrates the current Health overview as a static example inside the snippet exclusion', async () => {
    const watch = vi.fn(), selection = vi.fn();
    TestBed.overrideProvider(DashboardHealthService, { useValue: { isOwner: () => true, watch } });
    TestBed.overrideProvider(AppThemeService, { useValue: { appTheme: signal(AppThemes.Normal) } });
    TestBed.overrideProvider(AppHapticsService, { useValue: { selection } });
    TestBed.overrideProvider(EChartsLoaderService, { useValue: {
      init: vi.fn().mockResolvedValue({ isDisposed: () => false, dispatchAction: vi.fn(), on: vi.fn(), off: vi.fn(), getWidth: () => 320 }),
      setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
      subscribeToViewportResize: () => () => undefined, attachMobileSeriesTapFeedback: () => () => undefined,
    } });
    TestBed.overrideProvider(LoggerService, { useValue: { error: vi.fn() } });
    const element = renderPlaceholder('health-overview'), wrapper = element.querySelector('div[data-nosnippet]');
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete); fixture.detectChanges(); await fixture.whenStable();
    const preview = fixture.debugElement.query(By.directive(HealthOverviewPreviewComponent));
    expect(preview.nativeElement.closest('div[data-nosnippet]')).toBe(wrapper);
    expect(preview.nativeElement.querySelectorAll('.health-overview-card')).toHaveLength(6);
    expect(element.textContent).toContain('Fictional sample readings');
    expect(watch).not.toHaveBeenCalled(); expect(selection).not.toHaveBeenCalled();
  });

  it('hydrates the Training Plans fixture without account-data services', async () => {
    const selection = vi.fn();
    TestBed.overrideProvider(AppHapticsService, { useValue: { selection } });
    TestBed.overrideProvider(EChartsLoaderService, { useValue: {
      init: vi.fn().mockResolvedValue({ on: vi.fn(), off: vi.fn(), dispatchAction: vi.fn(), isDisposed: () => false }),
      setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
      subscribeToViewportResize: vi.fn(() => vi.fn()), attachMobileSeriesTapFeedback: vi.fn(() => vi.fn()),
    } });
    const element = renderPlaceholder('training-plans');
    const wrapper = element.querySelector('div[data-nosnippet]');
    const blocks = await fixture.getDeferBlocks();
    expect(blocks).toHaveLength(1);
    await blocks[0].render(DeferBlockState.Complete);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.querySelector('app-training-plans-preview')?.closest('div[data-nosnippet]')).toBe(wrapper);
    expect(element.textContent).toContain('Run + ride build');
    expect(element.textContent).toContain('Threshold bike blocks');
    expect(selection).not.toHaveBeenCalled();
    const toggle = fixture.debugElement.queryAll(By.directive(MatButtonToggle))
      .find(button => button.componentInstance.value === 'profile')!;
    toggle.nativeElement.querySelector('button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(element.querySelector('app-workout-profile')?.closest('div[data-nosnippet]')).toBe(wrapper);
    expect(element.textContent).toContain('This sample is read-only; nothing is saved');
    expect(element.textContent).toContain('Workout prescription');
    expect(selection).toHaveBeenCalledOnce();
  });

  it.each(['training-readiness', 'training-explorer'] as const)(
    'hydrates %s into the correct shared view without account-data providers', async previewKey => {
      const selection = vi.fn();
      TestBed.overrideProvider(AppThemeService, { useValue: { appTheme: signal(AppThemes.Normal) } });
      TestBed.overrideProvider(AppHapticsService, { useValue: { selection } });
      TestBed.overrideProvider(EChartsLoaderService, { useValue: {
        init: vi.fn().mockResolvedValue({ dispatchAction: vi.fn(), isDisposed: () => false }),
        setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
        subscribeToViewportResize: vi.fn(() => vi.fn()), attachMobileSeriesTapFeedback: vi.fn(() => vi.fn()),
      } });
      TestBed.overrideProvider(LoggerService, { useValue: { error: vi.fn() } });
      const element = renderPlaceholder(previewKey);
      const wrapper = element.querySelector('div[data-nosnippet]');
      expect(element.querySelector('app-training-explorer-preview')).toBeNull();
      const blocks = await fixture.getDeferBlocks();
      expect(blocks).toHaveLength(1);
      await blocks[0].render(DeferBlockState.Complete);
      await fixture.whenStable();
      fixture.detectChanges();
      const preview = fixture.debugElement.query(By.directive(TrainingExplorerPreviewComponent));
      expect(preview.componentInstance.kind()).toBe(previewKey === 'training-readiness' ? 'readiness' : 'explorer');
      expect(preview.nativeElement.closest('div[data-nosnippet]')).toBe(wrapper);
      expect(element.querySelector('app-training-readiness-trend-chart') !== null).toBe(previewKey === 'training-readiness');
      expect(element.querySelector('app-training-mix-details') !== null).toBe(previewKey === 'training-explorer');
      expect(selection).not.toHaveBeenCalled();
    },
  );
});
