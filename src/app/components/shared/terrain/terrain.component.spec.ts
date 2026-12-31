import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppThemes } from '@sports-alliance/sports-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppThemeService } from '../../../services/app.theme.service';
import {
  TERRAIN_RENDERER_LOADER,
  TerrainComponent
} from './terrain.component';
import type { TerrainOptions } from './terrain.types';

describe('TerrainComponent', () => {
  const theme = signal(AppThemes.Normal);

  const controller = {
    setTheme: vi.fn(),
    setReducedMotion: vi.fn(),
    setPaused: vi.fn(),
    replayEntry: vi.fn(),
    dispose: vi.fn()
  };

  let initiallyReduced = false;
  let options: TerrainOptions;
  let change: (event: Pick<MediaQueryListEvent, 'matches'>) => void;
  const removeListener = vi.fn();

  const createTerrainRenderer = vi.fn(
    (_canvas, _stage, value: TerrainOptions) => {
      options = value;

      return controller;
    }
  );

  const loader = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    initiallyReduced = false;
    theme.set(AppThemes.Normal);
    loader.mockResolvedValue({ createTerrainRenderer });
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: initiallyReduced,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: (_name: string, callback: typeof change) => {
          change = callback;
        },
        removeEventListener: removeListener
      }))
    );
    TestBed.configureTestingModule({
      imports: [TerrainComponent],
      providers: [
        { provide: AppThemeService, useValue: { appTheme: theme } },
        { provide: TERRAIN_RENDERER_LOADER, useValue: loader }
      ]
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  async function render() {
    const fixture = TestBed.createComponent(TerrainComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    return fixture;
  }

  it('keeps the loading poster hidden and repaints the scene on theme changes', async () => {
    const fixture = await render();
    expect(options.dark).toBe(false);
    expect(fixture.nativeElement.querySelector('img').src).toContain(
      'terrain-light.png'
    );
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
    options.onReady();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    theme.set(AppThemes.Dark);
    fixture.detectChanges();
    expect(controller.setTheme).toHaveBeenLastCalledWith(true);
    expect(fixture.nativeElement.querySelector('img').src).toContain(
      'terrain-dark.png'
    );
  });

  it('replays the glide when entering the intro, without replaying for theme changes or leaving', async () => {
    const fixture = await render();
    expect(controller.replayEntry).not.toHaveBeenCalled();
    fixture.componentRef.setInput('introVisible', true);
    fixture.detectChanges();
    expect(controller.replayEntry).toHaveBeenCalledTimes(1);
    theme.set(AppThemes.Dark);
    fixture.detectChanges();
    fixture.componentRef.setInput('introVisible', false);
    fixture.detectChanges();
    expect(controller.replayEntry).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('introVisible', true);
    fixture.detectChanges();
    expect(controller.replayEntry).toHaveBeenCalledTimes(2);
    expect(createTerrainRenderer).toHaveBeenCalledTimes(1);
  });

  it('disables parallax for reduced motion and responds to preference changes', async () => {
    initiallyReduced = true;
    const fixture = await render();
    expect(options.reducedMotion).toBe(true);
    options.onReady();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
    change({ matches: false });
    expect(controller.setReducedMotion).toHaveBeenLastCalledWith(false);
    change({ matches: true });
    expect(controller.setReducedMotion).toHaveBeenLastCalledWith(true);
    fixture.destroy();
    expect(removeListener).toHaveBeenCalledWith('change', change);
    expect(controller.dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps the home poster until motion is enabled and the first frame is ready', async () => {
    initiallyReduced = true;
    const fixture = TestBed.createComponent(TerrainComponent);
    fixture.componentRef.setInput('staticWhenReduced', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(loader).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).toBeNull();
    theme.set(AppThemes.Dark);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img').src).toContain('terrain-dark.png');

    change({ matches: false });
    await fixture.whenStable();
    expect(loader).toHaveBeenCalledOnce();
    expect(options.reducedMotion).toBe(false);
    expect(options.dark).toBe(true);
    expect(fixture.componentInstance.fallbackVisible()).toBe(true);
    options.onReady();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();

    change({ matches: true });
    expect(controller.setReducedMotion).toHaveBeenLastCalledWith(true);
    expect(loader).toHaveBeenCalledOnce();
  });

  it('uses the current theme when the lazy module finishes loading', async () => {
    let resolve: (value: {
      createTerrainRenderer: typeof createTerrainRenderer;
    }) => void;

    loader.mockReturnValue(
      new Promise((value) => {
        resolve = value;
      })
    );
    const fixture = await render();
    theme.set(AppThemes.Dark);
    fixture.componentRef.setInput('motionPaused', true);
    fixture.detectChanges();
    resolve!({ createTerrainRenderer });
    await Promise.resolve();
    expect(options.dark).toBe(true);
    expect(controller.setPaused).toHaveBeenLastCalledWith(true);
  });

  it('pauses from the host without overriding the reduced-motion preference', async () => {
    const fixture = await render();
    expect(controller.setPaused).toHaveBeenLastCalledWith(false);
    fixture.componentRef.setInput('motionPaused', true);
    fixture.detectChanges();
    expect(controller.setPaused).toHaveBeenLastCalledWith(true);
    change({ matches: true });
    fixture.componentRef.setInput('motionPaused', false);
    fixture.detectChanges();
    expect(controller.setPaused).toHaveBeenLastCalledWith(false);
    expect(controller.setReducedMotion).toHaveBeenLastCalledWith(true);
  });

  it('does not create a renderer after its host has been destroyed', async () => {
    let resolve: (value: {
      createTerrainRenderer: typeof createTerrainRenderer;
    }) => void;

    loader.mockReturnValue(
      new Promise((value) => {
        resolve = value;
      })
    );
    const fixture = await render();
    fixture.destroy();
    resolve!({ createTerrainRenderer });
    await Promise.resolve();
    expect(createTerrainRenderer).not.toHaveBeenCalled();
  });

  it('does not flash the still image while the renderer loads or before its first frame', async () => {
    let resolve: (value: { createTerrainRenderer: typeof createTerrainRenderer }) => void;
    loader.mockReturnValue(new Promise(value => { resolve = value; }));
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).toBeNull();
    resolve!({ createTerrainRenderer });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).toBeNull();
    options.onReady();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
  });

  it('leaves onboarding usable with a still image when WebGL or module loading fails', async () => {
    loader.mockRejectedValue(new Error('Unavailable'));
    const fixture = await render();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).toBeNull();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).toBeNull();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });

  it('restores the fallback if the graphics context is lost', async () => {
    const fixture = await render();
    options.onReady();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).not.toBeNull();
    options.onUnavailable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img.is-hidden')).toBeNull();
    expect(fixture.nativeElement.querySelector('canvas.is-ready')).toBeNull();
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });
});
