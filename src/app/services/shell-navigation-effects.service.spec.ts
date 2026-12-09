import { TestBed } from '@angular/core/testing';
import {
  NavigationCancel,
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

  it('resets the shell scroller on navigation end after initial navigation', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    drawerContent.scrollLeft = 30;
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationEnd(2, '/settings', '/settings'));

    expect(drawerContent.scrollTop).toBe(0);
    expect(drawerContent.scrollLeft).toBe(0);
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('falls back to numeric scrollTo when options object is unsupported', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo' as any).mockImplementation((...args: any[]) => {
      if (typeof args[0] === 'object') {
        throw new Error('not supported');
      }
    });

    service.scrollToTop();
    expect(scrollSpy).toHaveBeenCalledWith(0, 0);
  });

  it('preserves the visible page when a pending navigation is cancelled', () => {
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const drawerContent = document.createElement('div');
    drawerContent.scrollTop = 120;
    service.setShellScroller(drawerContent);

    events$.next(new NavigationEnd(1, '/services', '/services'));
    events$.next(new NavigationStart(2, '/settings?section=app', 'imperative'));

    expect(drawerContent.scrollTop).toBe(120);
    events$.next(new NavigationCancel(2, '/settings?section=app', 'cancelled'));
    expect(drawerContent.scrollTop).toBe(120);
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('waits for the restored list and isolates history by account', () => {
    const scroller = document.createElement('div');
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000 });
    service.setShellScroller(scroller);
    service.setHistoryAccount('first');
    const capture = service.registerHistoryState(() => ({
      eventTable: { search: 'Park', page: 2, tags: [], untagged: false },
    }));
    events$.next(new NavigationEnd(1, '/activities', '/activities'));
    scroller.scrollTop = 240;
    events$.next(new NavigationStart(2, '/detail', 'imperative'));
    capture();
    events$.next(new NavigationEnd(2, '/detail', '/detail'));
    events$.next(new NavigationStart(3, '/activities', 'popstate', { navigationId: 1 }));
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { callback(0); return 1; });
    events$.next(new NavigationEnd(3, '/activities', '/activities'));

    expect(service.getRestoredListState('eventTable')?.page).toBe(2);
    expect(scroller.scrollTop).toBe(0);
    service.markListReady();
    expect(raf).toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(240);
    raf.mockRestore();
    service.setHistoryAccount('second');
    expect(service.getRestoredListState('eventTable')).toBeUndefined();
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

  it('keeps saved controls when Back and Forward interrupt a returning list before its rows arrive', () => {
    const scroller = document.createElement('div');
    service.setShellScroller(scroller);
    service.setHistoryAccount('first');
    const saved = { search: 'Park', page: 2, tags: ['easy'], untagged: false };
    const detach = service.registerHistoryState(() => ({ eventTable: saved }));
    events$.next(new NavigationEnd(1, '/activities', '/activities'));
    events$.next(new NavigationStart(2, '/detail', 'imperative'));
    detach();
    events$.next(new NavigationEnd(2, '/detail', '/detail'));

    events$.next(new NavigationStart(3, '/activities', 'popstate', { navigationId: 1 }));
    const detachLoading = service.registerHistoryState(() => ({
      eventTable: { search: '', page: 0, tags: [], untagged: false },
    }));
    events$.next(new NavigationEnd(3, '/activities', '/activities'));
    expect(service.getRestoredListState('eventTable')).toEqual(saved);

    events$.next(new NavigationStart(4, '/detail', 'popstate', { navigationId: 2 }));
    detachLoading();
    events$.next(new NavigationEnd(4, '/detail', '/detail'));
    events$.next(new NavigationStart(5, '/activities', 'popstate', { navigationId: 3 }));
    events$.next(new NavigationEnd(5, '/activities', '/activities'));

    expect(service.getRestoredListState('eventTable')).toEqual(saved);
  });
});
