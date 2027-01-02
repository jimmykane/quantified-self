import { DOCUMENT, Location } from '@angular/common';
import { DestroyRef, Injectable, Injector, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  NavigationSkipped,
  RedirectCommand,
  Router,
} from '@angular/router';
import { fromEvent, Subject } from 'rxjs';
import { AppHapticsService } from './app.haptics.service';
import { AuthSessionCleanupService } from './auth-session-cleanup.service';
import { AndroidWorkspaceRestoreNavigation, isAndroidWebView } from '../helpers/android-webview.helper';
import {
  AndroidWorkspaceResume, type AndroidWorkspaceLaunch, type AndroidWorkspaceSession, type AndroidWorkspaceTarget,
} from '../helpers/android-workspace-resume.helper';

type ActivityListPreferences = NonNullable<Extract<AndroidWorkspaceTarget, { workspace: 'activities' }>['list']>;

type RouteListPreferences = NonNullable<Extract<AndroidWorkspaceTarget, { workspace: 'routes' }>['list']>;

interface HistoryListState {
  eventTable?: { search: string; page: number; tags: string[]; untagged: boolean };
  routes?: {
    previewId?: string;
    fullTable?: boolean;
    text: string;
    fileType: string;
    activityType: string;
    sort: NonNullable<RouteListPreferences['sortBy']>;
    direction: 'asc' | 'desc';
  };
  allActivityDates?: boolean;
  activityFilters?: ActivityListPreferences;
}

interface ScrollEntry {
  top: number;
  left: number;
  views: HistoryListState;
  returnPath: string;
  parentPath?: string;
  workspace?: boolean;
}

interface WorkspaceRestore {
  readonly accountId: string;
  readonly path: string;
  readonly target: AndroidWorkspaceTarget;
  readonly entry?: ScrollEntry;
  readonly token: object;
  navigationId?: number;
  fallingBack?: boolean;
}

interface WorkspaceDetail {
  readonly session: AndroidWorkspaceSession;
  readonly path: string;
  readonly target: AndroidWorkspaceTarget;
  available?: boolean;
}

const MAX_HISTORY_ENTRIES = 50;
const WORKSPACE_ORIGIN_ID = -1; // Angular allocates positive navigation IDs.
const WORKSPACE_LIST_CACHE_GRACE_MS = 2000;

@Injectable({ providedIn: 'root' })
export class ShellNavigationEffectsService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly documentRef = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly hapticsService = inject(AppHapticsService);
  private readonly injector = inject(Injector);

  private readonly navigationEndSubject = new Subject<void>();
  readonly navigationEnd$ = this.navigationEndSubject.asObservable();

  private shouldTriggerNavigationHaptics = false;
  private shellScroller: HTMLElement | null = null;
  private parentPath?: string;
  private lastNavigationPath: string | null = null;

  private accountID: string | null = null;
  private activeID: number | null = null;
  private pendingNavigation: NavigationStart | null = null;
  private readonly history = new Map<number, ScrollEntry>();
  private readonly captureState = new Set<() => HistoryListState>();
  private restoredEntry: { id: number; entry: ScrollEntry } | null = null;
  private scrollRestore: AbortController | null = null;
  private listReady = false;
  private readonly workspaceResume = (typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE) ? new AndroidWorkspaceResume(() => {
    const window = this.documentRef.defaultView;

    return window && isAndroidWebView(window) ? window.localStorage : null;
  }) : null;
  private workspaceRestore: WorkspaceRestore | null = null;
  private workspaceSession: AndroidWorkspaceSession | null = null;
  private navigationWorkspaceSession: AndroidWorkspaceSession | null = null;
  private activeWorkspaceSession: AndroidWorkspaceSession | null = null;
  private workspaceDetail: WorkspaceDetail | null = null;
  private nextWorkspaceDetail: WorkspaceDetail | null = null;
  private readonly workspacePending = signal(false);
  readonly workspaceStartupPending = this.workspacePending.asReadonly();
  private workspaceLinkReceived = false;
  private workspaceReadyMarked = false;

  setShellScroller(shellScroller: HTMLElement | null): void {
    this.shellScroller = shellScroller;

    if (shellScroller && this.scrollRestore && this.listReady) this.scheduleRestoration();
  }

  prepareWorkspaceRestore(launch: AndroidWorkspaceLaunch, accountId: string): RedirectCommand | true {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE) || !isAndroidWebView(this.documentRef.defaultView)) return true;
    this.setWorkspaceAccount(accountId);
    const target = this.workspaceResume.selectStartupTarget(this.workspaceLinkReceived ? 'explicit-link' : launch, accountId);

    if (!target) return true;
    this.setHistoryAccount(accountId);

    const path = target.detailId
      ? `/user/${encodeURIComponent(accountId)}/${target.workspace === 'activities' ? 'event' : 'route'}/${encodeURIComponent(target.detailId)}`
      : `/${target.workspace}`;

    const request: WorkspaceRestore = {
      accountId, path, target, entry: this.workspaceListEntry(target, path), token: new AndroidWorkspaceRestoreNavigation(),
    };

    this.workspaceRestore = request;
    this.workspacePending.set(!!target.detailId);

    return new RedirectCommand(this.router.parseUrl(path), { replaceUrl: true, info: request.token });
  }

  mayActivateWorkspace(info: unknown, accountId: string | undefined): boolean {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return true;
    const request = this.workspaceRestore;

    return !request || request.token !== info
      || (!request.fallingBack && request.accountId === accountId && this.workspaceSession?.accountId === accountId);
  }

  setWorkspaceAccount(accountId: string | null): void {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE) || !isAndroidWebView(this.documentRef.defaultView)) return;
    const previous = this.workspaceSession;
    this.workspaceSession = this.workspaceResume.accountChanged(accountId);

    if (previous && previous !== this.workspaceSession) {
      this.setHistoryAccount(null);
      this.workspaceDetail = this.nextWorkspaceDetail = null;
      this.fallbackFromWorkspaceRestore();
    }
  }

  /** The optional workspace must not hold startup past the normal recovery deadline. */
  fallbackFromWorkspaceRestore(): boolean {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return false;
    const request = this.workspaceRestore;

    if (!request || request.fallingBack) return false;
    request.fallingBack = true;
    this.workspacePending.set(true);
    queueMicrotask(() => {
      // Another navigation or explicit link may have already taken over.
      if (this.workspaceRestore !== request || this.destroyRef.destroyed) return;
      void this.router.navigateByUrl('/dashboard', { replaceUrl: true }).catch(() => undefined);
    });

    return true;
  }

  isRestoringWorkspaceDetail(workspace: AndroidWorkspaceTarget['workspace'], ownerID: string, detailId: string): boolean {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return false;
    const request = this.workspaceRestore;

    return !!request && !request.fallingBack && request.navigationId !== undefined && this.workspaceSession?.accountId === ownerID
      && request.target.workspace === workspace && request.target.detailId === detailId;
  }

  /** Details report the first readable record, independently of chart/source-file hydration. */
  reportWorkspaceDetail(workspace: AndroidWorkspaceTarget['workspace'], ownerID: string, detailId: string, available: boolean): boolean {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return false;
    const detail = this.pendingNavigation ? this.nextWorkspaceDetail : this.workspaceDetail;

    if (!detail || detail.session !== this.workspaceSession || detail.session.accountId !== ownerID
      || detail.target.workspace !== workspace || detail.target.detailId !== detailId
      || (this.workspaceRestore?.fallingBack && detail.path === this.workspaceRestore.path)) return false;
    const isRestore = this.isRestoringWorkspaceDetail(workspace, ownerID, detailId);
    detail.available = available;

    if (!this.pendingNavigation) this.finishWorkspaceDetail(detail);

    return isRestore;
  }

  private finishWorkspaceDetail(detail: WorkspaceDetail): void {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return;

    if (detail.available === undefined || detail.session !== this.workspaceSession) return;
    const request = this.workspaceRestore;

    if (request?.fallingBack && request.path === detail.path) return;

    if (detail.available) this.workspaceResume.capture(detail.session, detail.target, detail.session.accountId);

    if (!request || request.navigationId !== this.activeID || request.path !== detail.path) return;

    if (!detail.available) {
      this.fallbackFromWorkspaceRestore();

      return;
    }

    this.workspaceRestore = null;

    if (request.entry) this.installWorkspaceBackEntry(request);
    this.workspacePending.set(false);
    this.markWorkspaceReady();
  }

  private installWorkspaceBackEntry(request: WorkspaceRestore): void {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return;

    if (!request.entry) return;
    const location = this.injector.get(Location);
    const detailState = location.getState();

    if (!detailState || typeof detailState !== 'object' || !('navigationId' in detailState)
      || detailState.navigationId !== this.activeID) return;
    // Seed a real Back entry without mounting or reading the list. Preferences stay in shell memory.
    this.history.set(WORKSPACE_ORIGIN_ID, request.entry);
    location.replaceState(`/${request.target.workspace}`, '', { navigationId: WORKSPACE_ORIGIN_ID });
    location.go(request.path, '', detailState);
    this.parentPath = `/${request.target.workspace}`;
  }

  private workspaceListEntry(target: AndroidWorkspaceTarget, path: string): ScrollEntry | undefined {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return undefined;

    if (!target.list) return undefined;

    const views: HistoryListState = target.workspace === 'activities' ? {
      activityFilters: target.list,
      allActivityDates: target.list.period === 'all',
      eventTable: { search: target.list.search ?? '', page: target.list.pageIndex ?? 0, tags: [], untagged: false },
    } : {
      routes: {
        text: target.list.search ?? '', fileType: target.list.fileType ?? '', activityType: target.list.activityType ?? '',
        sort: target.list.sortBy ?? 'date', direction: target.list.sortDirection ?? 'desc',
      },
    };

    const list = target.list;

    return { top: list.scrollTop ?? 0, left: list.scrollLeft ?? 0, views, returnPath: path, workspace: true };
  }

  setHistoryAccount(accountID: string | null): void {
    if (this.accountID === accountID) return;
    this.accountID = accountID;
    this.history.clear();
    this.parentPath = undefined;
    this.restoredEntry = null;
    this.cancelScrollRestore();
  }

  /** Follow the same history entry as Android Back only for a known in-app parent. */
  returnToList(path: string): void {
    if (this.pendingNavigation) return;

    if (this.parentPath === path) {
      this.hapticsService.selection();
      this.injector.get(Location).back();

      return;
    }

    // A deep link has no trusted list behind it. Replace it to avoid a detail/list loop.
    void this.router.navigateByUrl(path, { replaceUrl: true });
  }

  registerHistoryState(read: () => HistoryListState): () => void {
    this.captureState.add(read);

    return () => this.captureState.delete(read);
  }

  getRestoredListState<K extends keyof HistoryListState>(key: K, viewerID?: string): HistoryListState[K] | undefined {
    if (viewerID && viewerID !== this.accountID) return undefined;

    const entry = this.pendingNavigation
      ? this.lookupEntry(this.pendingNavigation)
      : this.restoredEntry?.entry;

    if (key === 'activityFilters' && !entry?.workspace) return undefined;

    return entry?.views[key];
  }

  workspaceListReadOptions(viewerID: string): { preferFirstServerSnapshotMs: number } | undefined {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return undefined;

    if (this.accountID !== viewerID || this.listReady) return undefined;
    const entry = this.pendingNavigation ? this.lookupEntry(this.pendingNavigation) : this.restoredEntry?.entry;

    return entry?.workspace ? { preferFirstServerSnapshotMs: WORKSPACE_LIST_CACHE_GRACE_MS } : undefined;
  }

  get restoredNavigationId(): number | undefined {
    const pending = this.pendingNavigation;

    if (pending) return this.lookupEntry(pending) ? pending.id : undefined;

    return this.restoredEntry?.id;
  }

  /** Called after the returning list has applied its controls and received its rows. */
  markListReady(): void {
    if (this.restoredNavigationId === undefined || this.listReady) return;
    this.listReady = true;
    const request = this.workspaceRestore;
    const entry = this.pendingNavigation ? this.lookupEntry(this.pendingNavigation) : this.restoredEntry?.entry;

    if (entry?.workspace && (request?.entry === entry || this.activeID === this.restoredEntry?.id)) this.markWorkspaceReady();

    if (!this.pendingNavigation) this.scheduleRestoration();
  }

  private markWorkspaceReady(): void {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return;

    if (this.workspaceReadyMarked) return;
    this.workspaceReadyMarked = true;
    this.documentRef.defaultView?.performance.mark?.('qs-startup:workspace-ready');
  }

  constructor() {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE) && isAndroidWebView(this.documentRef.defaultView)) {
      const cleanup = this.injector.get(AuthSessionCleanupService);
      this.destroyRef.onDestroy(cleanup.register(async () => this.setWorkspaceAccount(null)));
      fromEvent(this.documentRef, 'qs-android-workspace-link').pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
        this.workspaceLinkReceived = true;
        this.fallbackFromWorkspaceRestore();
      });
      fromEvent(this.documentRef, 'visibilitychange').pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
        if (this.documentRef.visibilityState !== 'hidden' || this.pendingNavigation) return;
        this.captureWorkspaceList(this.readCurrentEntry(''));
        const detail = this.workspaceDetail;

        if (detail?.available) this.workspaceResume.capture(detail.session, detail.target, detail.session.accountId);
      });
    }

    this.router.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event instanceof NavigationStart) {
        if ((typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE) && this.workspaceRestore) {
          if (event.url === this.workspaceRestore.path && this.router.currentNavigation?.()?.extras.info === this.workspaceRestore.token) {
            this.workspaceRestore.navigationId = event.id;
          } else {
            this.workspaceRestore = null;
          }
        }

        const source = this.captureCurrentEntry(event.url);

        if ((typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE)) {
          const list = this.captureWorkspaceList(source);
          this.navigationWorkspaceSession = this.workspaceSession;
          this.nextWorkspaceDetail = this.matchWorkspaceDetail(event.url, list);
        }

        this.cancelScrollRestore();
        this.restoredEntry = null;
        this.listReady = false;
        this.pendingNavigation = event;
        this.shouldTriggerNavigationHaptics = this.hasNavigationPathChanged(event.url)
          && event.navigationTrigger === 'imperative' && !this.workspacePending();

        return;
      }

      if (event instanceof NavigationCancel || event instanceof NavigationError || event instanceof NavigationSkipped) {
        if (!(event instanceof NavigationError) && this.workspaceRestore?.navigationId === event.id) this.workspaceRestore = null;

        if (this.pendingNavigation?.id === event.id) {
          this.pendingNavigation = null;
          this.navigationWorkspaceSession = null;
          this.nextWorkspaceDetail = null;
          this.shouldTriggerNavigationHaptics = false;
        }

        return;
      }

      if (!(event instanceof NavigationEnd)) return;
      const previousPath = this.lastNavigationPath;
      this.lastNavigationPath = this.readNavigationPath(event.urlAfterRedirects);
      const previousId = this.activeID;
      this.activeID = event.id;
      const navigation = this.pendingNavigation;
      this.pendingNavigation = null;

      // Reusing an old route for a query-only change does not establish a new owner for its controls.
      if (previousPath !== this.lastNavigationPath) this.activeWorkspaceSession = this.navigationWorkspaceSession;
      this.navigationWorkspaceSession = null;

      const entry = navigation?.id === event.id && event.urlAfterRedirects === navigation.url
        ? this.lookupEntry(navigation) : undefined;

      if (this.workspaceRestore?.navigationId === event.id && !this.workspaceRestore.fallingBack
        && !this.workspaceRestore.target.detailId) this.workspaceRestore = null;

      const extras = this.router.currentNavigation?.()?.extras;

      if (navigation?.navigationTrigger !== 'imperative') {
        this.parentPath = entry?.parentPath;
      } else if (!extras?.replaceUrl && !extras?.skipLocationChange) {
        this.parentPath = previousId !== null && this.history.has(previousId) ? previousPath ?? undefined : undefined;
      }

      if (this.shouldTriggerNavigationHaptics) this.hapticsService.selection();
      this.shouldTriggerNavigationHaptics = false;

      if (entry) {
        this.restoredEntry = { id: event.id, entry };
        this.armRestoration();

        if (this.listReady || !(entry.views.eventTable || entry.views.routes)) this.scheduleRestoration();
      } else if (previousPath !== null && previousPath !== this.lastNavigationPath && this.shellScroller) {
        this.shellScroller.scrollTop = 0;
        this.shellScroller.scrollLeft = 0;
      }

      if ((typeof QS_DISABLE_ANDROID_WORKSPACE === 'undefined' || !QS_DISABLE_ANDROID_WORKSPACE)) {
        const detail = this.nextWorkspaceDetail;
        this.nextWorkspaceDetail = null;
        this.workspaceDetail = detail?.path === this.lastNavigationPath ? detail : null;

        if (!this.workspaceRestore) this.workspacePending.set(false);

        if (this.workspaceDetail) this.finishWorkspaceDetail(this.workspaceDetail);

        if (this.workspaceSession && !this.workspaceDetail && !this.workspaceRestore?.fallingBack) this.captureWorkspaceList(this.readCurrentEntry(''));
      }

      this.navigationEndSubject.next();
    });
  }

  private lookupEntry(navigation: NavigationStart): ScrollEntry | undefined {
    const workspace = this.workspaceRestore;

    if (workspace?.navigationId === navigation.id && !workspace.fallingBack && !workspace.target.detailId) return workspace.entry;
    const id = navigation.restoredState?.navigationId;

    return navigation.navigationTrigger === 'popstate' && id !== undefined ? this.history.get(id) : undefined;
  }

  private captureCurrentEntry(nextUrl: string): ScrollEntry | undefined {
    const id = this.activeID;

    if (!this.accountID || id === null || (this.workspaceSession && this.activeWorkspaceSession !== this.workspaceSession)) return undefined;
    const entry = this.readCurrentEntry(nextUrl);
    this.history.set(id, entry);

    if (this.history.size > MAX_HISTORY_ENTRIES) {
      const oldest = this.history.keys().next().value;

      if (oldest !== undefined) this.history.delete(oldest);
    }

    return entry;
  }

  private readCurrentEntry(nextUrl: string): ScrollEntry {
    const id = this.activeID;
    const pending = this.scrollRestore && this.restoredEntry?.id === id ? this.restoredEntry.entry : undefined;

    // Leaving an unfinished restoration should not save the loading list's default controls.
    const views = pending && !this.listReady ? pending.views
      : Object.assign({}, ...Array.from(this.captureState, read => read()));

    return {
      top: pending?.top ?? this.shellScroller?.scrollTop ?? 0,
      left: pending?.left ?? this.shellScroller?.scrollLeft ?? 0,
      views,
      returnPath: this.readNavigationPath(nextUrl),
      parentPath: this.parentPath,
      workspace: this.restoredEntry?.id === id && this.restoredEntry.entry.workspace,
    };
  }

  private captureWorkspaceList(entry?: ScrollEntry): AndroidWorkspaceTarget | undefined {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return undefined;
    const session = this.workspaceSession;

    if (!entry || !session || this.activeWorkspaceSession !== session || this.accountID !== session.accountId) return undefined;
    const { top: scrollTop, left: scrollLeft, views } = entry;
    let target: AndroidWorkspaceTarget;

    if (this.lastNavigationPath === '/activities') {
      target = { workspace: 'activities', list: {
        ...views.activityFilters, scrollTop, scrollLeft, search: views.eventTable?.search, pageIndex: views.eventTable?.page,
      } };
    } else if (this.lastNavigationPath === '/routes') {
      const route = views.routes;
      target = { workspace: 'routes', list: {
        search: route?.text, fileType: route?.fileType, activityType: route?.activityType,
        sortBy: route?.sort, sortDirection: route?.direction, scrollTop, scrollLeft,
      } };
    } else return undefined;
    this.workspaceResume.capture(session, target);

    return target;
  }

  private matchWorkspaceDetail(url: string, list: AndroidWorkspaceTarget | undefined): WorkspaceDetail | null {
    if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return null;
    const session = this.workspaceSession;

    if (!session) return null;
    const path = this.readNavigationPath(url);
    const parts = path.split('/');

    if (parts.length !== 5 || parts[1] !== 'user' || parts[2] !== encodeURIComponent(session.accountId)) return null;
    const workspace = parts[3] === 'event' ? 'activities' : parts[3] === 'route' ? 'routes' : null;

    if (!workspace || !parts[4]) return null;

    if (this.workspaceDetail?.path === path && this.workspaceDetail.session === session) return this.workspaceDetail;
    const restored = this.workspaceRestore;

    if (restored?.target.detailId && restored.path === path) return { session, path, target: restored.target };

    try {
      const detailId = decodeURIComponent(parts[4]);
      const target: AndroidWorkspaceTarget = list?.workspace === workspace ? { ...list, detailId } : { workspace, detailId };

      return { session, path, target };
    } catch {
      return null;
    }
  }

  private armRestoration(): void {
    const controller = new AbortController();
    this.scrollRestore = controller;
    const cancel = () => this.cancelScrollRestore();
    const options = { signal: controller.signal, passive: true };
    this.shellScroller?.addEventListener('wheel', cancel, options);
    this.shellScroller?.addEventListener('touchmove', cancel, options);
    this.documentRef.addEventListener('keydown', event => {
      if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) cancel();
    }, options);
  }

  private scheduleRestoration(): void {
    const restore = this.scrollRestore;
    const entry = this.restoredEntry?.entry;
    const scroller = this.shellScroller;

    if (!restore || !entry || !scroller) return;
    this.documentRef.defaultView?.requestAnimationFrame(() => {
      if (restore.signal.aborted || scroller !== this.shellScroller) return;
      scroller.scrollTop = Math.min(entry.top, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
      scroller.scrollLeft = Math.min(entry.left, Math.max(0, scroller.scrollWidth - scroller.clientWidth));

      const row = Array.from(scroller.querySelectorAll<HTMLElement>('[data-history-row]'))
        .find(item => item.dataset.historyRow === entry.returnPath);

      row?.focus({ preventScroll: true });
      this.cancelScrollRestore();
    });
  }

  private cancelScrollRestore(): void {
    this.scrollRestore?.abort();
    this.scrollRestore = null;
  }

  /** Reset the active page, including wizard steps that do not change routes. */
  scrollToTop(): void {
    const windowRef = this.documentRef.defaultView;

    if (!windowRef) {
      return;
    }

    const shellScroller = this.shellScroller;

    if (shellScroller) {
      shellScroller.scrollTop = 0;
      shellScroller.scrollLeft = 0;
    }

    try {
      windowRef.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    } catch {
      windowRef.scrollTo(0, 0);
    }
  }

  private hasNavigationPathChanged(url: string): boolean {
    const nextPath = this.readNavigationPath(url);

    return this.lastNavigationPath !== null && this.lastNavigationPath !== nextPath;
  }

  private readNavigationPath(url: string): string {
    return url.split(/[?#]/, 1)[0] || '/';
  }
}
