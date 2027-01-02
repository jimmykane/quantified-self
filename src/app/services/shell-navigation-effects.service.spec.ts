import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationStart,
  DefaultUrlSerializer,
  RedirectCommand,
  Router,
} from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Subject } from 'rxjs';
import { AppHapticsService } from './app.haptics.service';
import { ShellNavigationEffectsService } from './shell-navigation-effects.service';
import { AndroidWorkspaceResume } from '../helpers/android-workspace-resume.helper';
import * as androidWebView from '../helpers/android-webview.helper';

describe('ShellNavigationEffectsService', () => {
  const createRouter = () => ({ events: new Subject<unknown>(), navigateByUrl: vi.fn() });
  const createLocation = () => ({ back: vi.fn(), getState: vi.fn(), go: vi.fn(), replaceState: vi.fn() });
  let events$: Subject<unknown>;
  let mockRouter: ReturnType<typeof createRouter>;
  let hapticsMock: { selection: ReturnType<typeof vi.fn> };
  let service: ShellNavigationEffectsService;
  let location: ReturnType<typeof createLocation>;

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    mockRouter = createRouter();
    events$ = mockRouter.events;
    hapticsMock = { selection: vi.fn() };
    location = createLocation();

    TestBed.configureTestingModule({
      providers: [
        ShellNavigationEffectsService,
        { provide: Location, useValue: location },
        { provide: Router, useValue: mockRouter },
        { provide: AppHapticsService, useValue: hapticsMock }
      ]
    });

    service = TestBed.inject(ShellNavigationEffectsService);
  });

  it('uses the existing list entry for Back and forgets it on an account change', () => {
    service.setHistoryAccount('viewer');
    events$.next(new NavigationStart(1, '/routes?sort=date'));
    events$.next(new NavigationEnd(1, '/routes?sort=date', '/routes?sort=date'));
    events$.next(new NavigationStart(2, '/user/viewer/route/12'));
    events$.next(new NavigationEnd(2, '/user/viewer/route/12', '/user/viewer/route/12'));
    hapticsMock.selection.mockClear();
    service.returnToList('/routes');
    expect(location.back).toHaveBeenCalledOnce();
    expect(hapticsMock.selection).toHaveBeenCalledOnce();
    expect(mockRouter.navigateByUrl).not.toHaveBeenCalled();
    service.setHistoryAccount('another');
    service.returnToList('/routes');
    expect(location.back).toHaveBeenCalledOnce();
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/routes', { replaceUrl: true });
  });

  it('replaces direct details and never traverses an unrelated previous entry', () => {
    service.setHistoryAccount('viewer');
    events$.next(new NavigationStart(1, '/dashboard'));
    events$.next(new NavigationEnd(1, '/dashboard', '/dashboard'));
    events$.next(new NavigationStart(2, '/user/viewer/event/12'));
    events$.next(new NavigationEnd(2, '/user/viewer/event/12', '/user/viewer/event/12'));
    service.returnToList('/activities');
    expect(location.back).not.toHaveBeenCalled();
    expect(mockRouter.navigateByUrl).toHaveBeenCalledWith('/activities', { replaceUrl: true });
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
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation((...args: any[]) => {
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

    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { callback(0);

      return 1; });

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

  it('seeds saved Routes controls before activating the cold-launch list', () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const store = new AndroidWorkspaceResume(() => window.localStorage);
    const session = store.accountChanged('owner');
    store.capture(session, { workspace: 'routes', list: { fileType: 'gpx', sortBy: 'name', sortDirection: 'asc' } });
    const serializer = new DefaultUrlSerializer();
    const currentNavigation = vi.fn();
    Object.assign(mockRouter, { parseUrl: (url: string) => serializer.parse(url), currentNavigation });

    try {
      const redirect = service.prepareWorkspaceRestore('cold-launcher', 'owner');
      expect(redirect).toBeInstanceOf(RedirectCommand);

      if (!(redirect instanceof RedirectCommand)) return;
      currentNavigation.mockReturnValue({ extras: redirect.navigationBehaviorOptions });
      events$.next(new NavigationStart(1, '/routes'));

      expect(service.getRestoredListState('routes', 'owner')).toEqual({
        text: '', fileType: 'gpx', activityType: '', sort: 'name', direction: 'asc',
      });
      expect(service.getRestoredListState('routes', 'other')).toBeUndefined();
    } finally {
      native.mockRestore();
      store.accountChanged(null);
    }
  });

  function startRestoredDetail() {
    const store = new AndroidWorkspaceResume(() => window.localStorage);
    store.capture(store.accountChanged('owner'), {
      workspace: 'activities', detailId: 'item-17', list: { period: 'week', search: 'hill', pageIndex: 2, scrollTop: 375 },
    }, 'owner');
    const serializer = new DefaultUrlSerializer();
    const currentNavigation = vi.fn();
    const navigateByUrl = vi.fn().mockResolvedValue(true);
    Object.assign(mockRouter, { parseUrl: (url: string) => serializer.parse(url), currentNavigation, navigateByUrl });
    const redirect = service.prepareWorkspaceRestore('cold-launcher', 'owner') as RedirectCommand;
    currentNavigation.mockReturnValue({ extras: redirect.navigationBehaviorOptions });
    const path = redirect.redirectTo.toString();
    events$.next(new NavigationStart(2, path));
    location.getState.mockReturnValue({ navigationId: 2 });
    events$.next(new NavigationEnd(2, path, path));
    currentNavigation.mockReturnValue(null);

    return { store, path, navigateByUrl };
  }

  it('adds Back to the saved Activities list only after the restored detail is readable', () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    try {
      const { store, path } = startRestoredDetail();
      expect(service.workspaceStartupPending()).toBe(true);
      expect(location.go).not.toHaveBeenCalled();
      service.reportWorkspaceDetail('activities', 'owner', 'item-17', true);

      expect(location.replaceState).toHaveBeenCalledWith('/activities', '', { navigationId: expect.any(Number) });
      expect(location.go).toHaveBeenCalledWith(path, '', { navigationId: 2 });
      expect(service.workspaceStartupPending()).toBe(false);
      service.returnToList('/activities');
      expect(location.back).toHaveBeenCalledOnce();
      const [, , originState] = location.replaceState.mock.calls[0];
      events$.next(new NavigationStart(3, '/activities', 'popstate', originState));
      expect(service.getRestoredListState('activityFilters', 'owner')?.period).toBe('week');
      expect(service.getRestoredListState('eventTable', 'owner')).toMatchObject({ search: 'hill', page: 2 });
      store.accountChanged(null);
    } finally { native.mockRestore(); }
  });

  it('replaces an unavailable restored detail with Dashboard without seeding Back', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    try {
      const { store, navigateByUrl } = startRestoredDetail();
      service.reportWorkspaceDetail('activities', 'owner', 'item-17', false);
      service.reportWorkspaceDetail('activities', 'owner', 'item-17', false);
      await Promise.resolve();

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/dashboard', { replaceUrl: true });
      expect(location.go).not.toHaveBeenCalled();
      expect(store.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
      expect(service.workspaceStartupPending()).toBe(true);
      events$.next(new NavigationStart(3, '/dashboard'));
      events$.next(new NavigationEnd(3, '/dashboard', '/dashboard'));
      expect(service.workspaceStartupPending()).toBe(false);
    } finally { native.mockRestore(); }
  });

  it('unblocks startup when an incoming private detail supersedes the restore', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    try {
      const { store, navigateByUrl } = startRestoredDetail();
      const link = '/user/owner/route/linked-route';
      events$.next(new NavigationStart(3, link));
      events$.next(new NavigationEnd(3, link, link));

      expect(service.workspaceStartupPending()).toBe(false);
      expect(service.reportWorkspaceDetail('activities', 'owner', 'item-17', false)).toBe(false);
      await Promise.resolve();
      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(location.go).not.toHaveBeenCalled();
      store.accountChanged(null);
    } finally { native.mockRestore(); }
  });

  it('replaces an unresponsive restored detail at the startup deadline', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    try {
      const { store, navigateByUrl } = startRestoredDetail();
      service.fallbackFromWorkspaceRestore();
      expect(service.reportWorkspaceDetail('activities', 'owner', 'item-17', true)).toBe(false);
      await Promise.resolve();
      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/dashboard', { replaceUrl: true });
      expect(location.go).not.toHaveBeenCalled();
      expect(store.selectStartupTarget('cold-launcher', 'owner')).toBeNull();
    } finally { native.mockRestore(); }
  });

  it('replaces an unresolved workspace when its launch account changes', async () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);

    try {
      const { store, navigateByUrl } = startRestoredDetail();
      service.setWorkspaceAccount('other-owner');
      expect(service.reportWorkspaceDetail('activities', 'owner', 'item-17', true)).toBe(false);
      await Promise.resolve();
      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith('/dashboard', { replaceUrl: true });
      expect(location.go).not.toHaveBeenCalled();
      expect(store.selectStartupTarget('cold-launcher', 'other-owner')).toBeNull();
    } finally { native.mockRestore(); }
  });

  it('does not capture the outgoing account’s live list under the new account', () => {
    const native = vi.spyOn(androidWebView, 'isAndroidWebView').mockReturnValue(true);
    const store = new AndroidWorkspaceResume(() => window.localStorage);

    try {
      service.setWorkspaceAccount('old-owner');
      service.setHistoryAccount('old-owner');
      events$.next(new NavigationStart(1, '/activities'));
      service.registerHistoryState(() => ({ eventTable: { search: 'old control', page: 2, tags: [], untagged: false } }));
      events$.next(new NavigationEnd(1, '/activities', '/activities'));
      service.setWorkspaceAccount('new-owner');
      service.setHistoryAccount('new-owner');
      events$.next(new NavigationStart(2, '/dashboard'));
      events$.next(new NavigationEnd(2, '/dashboard', '/dashboard'));

      expect(store.selectStartupTarget('cold-launcher', 'new-owner')).toBeNull();
    } finally { store.accountChanged(null); native.mockRestore(); }
  });
});
