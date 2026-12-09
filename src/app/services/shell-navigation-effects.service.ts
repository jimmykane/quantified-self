import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  NavigationSkipped,
  Router,
} from '@angular/router';
import { Subject } from 'rxjs';
import { AppHapticsService } from './app.haptics.service';

interface HistoryListState {
  eventTable?: { search: string; page: number; tags: string[]; untagged: boolean };
  routes?: { text: string; fileType: string; activityType: string; sort: string; direction: 'asc' | 'desc' };
  allActivityDates?: boolean;
}

interface ScrollEntry {
  top: number;
  left: number;
  views: HistoryListState;
  returnPath: string;
}

const MAX_HISTORY_ENTRIES = 50;

@Injectable({ providedIn: 'root' })
export class ShellNavigationEffectsService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly documentRef = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly hapticsService = inject(AppHapticsService);

  private readonly navigationEndSubject = new Subject<void>();
  readonly navigationEnd$ = this.navigationEndSubject.asObservable();

  private shouldTriggerNavigationHaptics = false;
  private shellScroller: HTMLElement | null = null;
  private lastNavigationPath: string | null = null;

  private accountID: string | null = null;
  private activeID: number | null = null;
  private pendingNavigation: NavigationStart | null = null;
  private readonly history = new Map<number, ScrollEntry>();
  private readonly captureState = new Set<() => HistoryListState>();
  private restoredEntry: { id: number; entry: ScrollEntry } | null = null;
  private scrollRestore: AbortController | null = null;
  private listReady = false;

  setShellScroller(shellScroller: HTMLElement | null): void {
    this.shellScroller = shellScroller;
  }

  setHistoryAccount(accountID: string | null): void {
    if (this.accountID === accountID) return;
    this.accountID = accountID;
    this.history.clear();
    this.restoredEntry = null;
    this.cancelScrollRestore();
  }

  registerHistoryState(read: () => HistoryListState): () => void {
    this.captureState.add(read);
    return () => this.captureState.delete(read);
  }

  getRestoredListState<K extends keyof HistoryListState>(key: K, viewerID?: string): HistoryListState[K] | undefined {
    if (viewerID && viewerID !== this.accountID) return undefined;
    return (this.pendingNavigation
      ? this.lookupEntry(this.pendingNavigation)
      : this.restoredEntry?.entry)?.views[key];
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
    if (!this.pendingNavigation) this.scheduleRestoration();
  }

  constructor() {
    this.router.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(event => {
      if (event instanceof NavigationStart) {
        this.captureCurrentEntry(event.url);
        this.cancelScrollRestore();
        this.restoredEntry = null;
        this.listReady = false;
        this.pendingNavigation = event;
        this.shouldTriggerNavigationHaptics = this.hasNavigationPathChanged(event.url)
          && event.navigationTrigger === 'imperative';
        return;
      }

      if (event instanceof NavigationCancel || event instanceof NavigationError || event instanceof NavigationSkipped) {
        if (this.pendingNavigation?.id === event.id) {
          this.pendingNavigation = null;
          this.shouldTriggerNavigationHaptics = false;
        }
        return;
      }

      if (!(event instanceof NavigationEnd)) return;
      const previousPath = this.lastNavigationPath;
      this.lastNavigationPath = this.readNavigationPath(event.urlAfterRedirects);
      this.activeID = event.id;
      const navigation = this.pendingNavigation;
      this.pendingNavigation = null;
      const entry = navigation?.id === event.id && event.urlAfterRedirects === navigation.url
        ? this.lookupEntry(navigation) : undefined;

      if (this.shouldTriggerNavigationHaptics) this.hapticsService.selection();
      this.shouldTriggerNavigationHaptics = false;
      if (entry && this.shellScroller) {
        this.restoredEntry = { id: event.id, entry };
        this.armRestoration();
        if (this.listReady || !(entry.views.eventTable || entry.views.routes)) this.scheduleRestoration();
      } else if (previousPath !== null && previousPath !== this.lastNavigationPath && this.shellScroller) {
        this.shellScroller.scrollTop = 0;
        this.shellScroller.scrollLeft = 0;
      }
      this.navigationEndSubject.next();
    });
  }

  private lookupEntry(navigation: NavigationStart): ScrollEntry | undefined {
    const id = navigation.restoredState?.navigationId;
    return navigation.navigationTrigger === 'popstate' && id !== undefined ? this.history.get(id) : undefined;
  }

  private captureCurrentEntry(nextUrl: string): void {
    const scroller = this.shellScroller;
    const id = this.activeID;
    if (!this.accountID || !scroller || id === null) return;
    const pending = this.scrollRestore && this.restoredEntry?.id === id ? this.restoredEntry.entry : undefined;
    // Leaving an unfinished restoration should not save the loading list's default controls.
    const views = pending && !this.listReady ? pending.views
      : Object.assign({}, ...Array.from(this.captureState, read => read()));
    this.history.set(id, {
      top: pending?.top ?? scroller.scrollTop,
      left: pending?.left ?? scroller.scrollLeft,
      views,
      returnPath: this.readNavigationPath(nextUrl),
    });
    if (this.history.size > MAX_HISTORY_ENTRIES) {
      const oldest = this.history.keys().next().value;
      if (oldest !== undefined) this.history.delete(oldest);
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
