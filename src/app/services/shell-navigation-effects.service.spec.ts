import { TestBed } from '@angular/core/testing';
import {
  NavigationEnd,
  NavigationStart,
  Router,
} from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Subject } from 'rxjs';
import { AppHapticsService } from './app.haptics.service';
import { ShellNavigationEffectsService } from './shell-navigation-effects.service';

describe('ShellNavigationEffectsService', () => {
  let events$: Subject<unknown>;
  let mockRouter: Router;
  let hapticsMock: { selection: ReturnType<typeof vi.fn> };
  let service: ShellNavigationEffectsService;

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    events$ = new Subject<unknown>();
    mockRouter = { events: events$ } as unknown as Router;
    hapticsMock = { selection: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        ShellNavigationEffectsService,
        { provide: Router, useValue: mockRouter },
        { provide: AppHapticsService, useValue: hapticsMock }
      ]
    });

    service = TestBed.inject(ShellNavigationEffectsService);
  });

  it('resets shell and window scroll without navigation or additional haptics', () => {
    const scrollSpy = vi.mocked(window.scrollTo);
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    drawerContent.scrollLeft = 30;
    service.setShellScroller(drawerContent);

    service.scrollToTop();

    expect(drawerContent.scrollTop).toBe(0);
    expect(drawerContent.scrollLeft).toBe(0);
    expect(scrollSpy).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' });
    expect(hapticsMock.selection).not.toHaveBeenCalled();
  });

  it('triggers haptics only for imperative navigation after initial navigation', () => {
    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationStart(2, '/help', 'imperative'));
    events$.next(new NavigationEnd(2, '/help', '/help'));

    expect(hapticsMock.selection).toHaveBeenCalledTimes(1);
  });

  it('does not trigger haptics for popstate navigation', () => {
    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationStart(2, '/dashboard', 'popstate'));
    events$.next(new NavigationEnd(2, '/dashboard', '/dashboard'));

    expect(hapticsMock.selection).not.toHaveBeenCalled();
  });

  it('leaves query-only metric and overview feedback to the active workspace', () => {
    events$.next(new NavigationEnd(1, '/health', '/health'));
    events$.next(new NavigationStart(2, '/health?metric=body_weight', 'imperative'));
    events$.next(new NavigationEnd(2, '/health?metric=body_weight', '/health?metric=body_weight'));
    events$.next(new NavigationStart(3, '/health', 'imperative'));
    events$.next(new NavigationEnd(3, '/health', '/health'));

    expect(hapticsMock.selection).not.toHaveBeenCalled();
  });

  it('does not reset shell scroller or window scroll on initial navigation end', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    drawerContent.scrollLeft = 30;
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));

    expect(drawerContent.scrollTop).toBe(120);
    expect(drawerContent.scrollLeft).toBe(30);
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('resets shell scroller and window scroll on navigation end after initial navigation', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    drawerContent.scrollLeft = 30;
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationEnd(2, '/settings', '/settings'));

    expect(drawerContent.scrollTop).toBe(0);
    expect(drawerContent.scrollLeft).toBe(0);
    expect(scrollSpy).toHaveBeenCalled();
  });

  it('falls back to numeric scrollTo when options object is unsupported', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo' as any).mockImplementation((...args: any[]) => {
      if (typeof args[0] === 'object') {
        throw new Error('not supported');
      }
    });

    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationEnd(2, '/settings', '/settings'));

    expect(scrollSpy).toHaveBeenCalledWith(0, 0);
  });

  it('resets immediately when navigation starts for a different route path', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/services', '/services'));
    events$.next(new NavigationStart(2, '/settings?section=app', 'imperative'));

    expect(drawerContent.scrollTop).toBe(0);
    expect(scrollSpy).toHaveBeenCalled();
  });

  it('preserves shell scroll for query-only section changes', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/settings?section=app', '/settings?section=app'));
    drawerContent.scrollTop = 120;
    events$.next(new NavigationStart(2, '/settings?section=map', 'imperative'));
    events$.next(new NavigationEnd(2, '/settings?section=map', '/settings?section=map'));

    expect(drawerContent.scrollTop).toBe(120);
    expect(scrollSpy).not.toHaveBeenCalled();
  });
});
