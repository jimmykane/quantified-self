import { BrowserCompatibilityService } from '../services/browser.compatibility.service';

interface PendingChart {
  element: HTMLElement;
  root: HTMLElement | null;
  observed: boolean;
  resolve: (render: boolean) => void;
  reject: (error: unknown) => void;
  prepare?: () => Promise<unknown>;
  preparing: boolean;
  prepared: boolean;
}

const CHART_PRELOAD_MARGIN = '600px 0px';
const BACKGROUND_CHART_PRELOAD_SELECTOR = '[data-chart-preload="background"]';

/** Dashboard charts warm in the background while other workspaces stay viewport-aware. */
export function shouldPreloadChartInBackground(element: HTMLElement): boolean {
  return element.closest(BACKGROUND_CHART_PRELOAD_SELECTOR) !== null;
}

/** Keep every viewport-aware chart aligned to the same scroll root and preload distance. */
export function chartViewportObserverOptions(element: HTMLElement): { root: HTMLElement | null; rootMargin: string } {
  return { root: chartScrollRoot(element), rootMargin: CHART_PRELOAD_MARGIN };
}

/** Prepare nearby plots one frame at a time, without hiding their Angular headers or controls. */
export class ChartViewportQueue {
  private readonly observers = new Map<HTMLElement | null, IntersectionObserver>();
  private readonly pending = new Set<PendingChart>();
  private readonly nearby = new Set<PendingChart>();
  private frame: number | null = null;

  wait(element: HTMLElement, prepare?: () => Promise<unknown>): { ready: Promise<boolean>; cancel: () => void } {
    if (!BrowserCompatibilityService.checkIntersectionObserverSupport()) {
      return { ready: Promise.resolve(true), cancel: () => undefined };
    }

    let resolve: PendingChart['resolve'];
    let reject: PendingChart['reject'];
    const ready = new Promise<boolean>((done, fail) => { resolve = done; reject = fail; });

    const job: PendingChart = {
      element, root: null, observed: false,
      resolve: resolve!, reject: reject!, prepare, preparing: false, prepared: !prepare,
    };

    this.pending.add(job);

    // Static view queries can request a chart before Angular attaches its view.
    // Let that synchronous render finish before choosing the scope/scroll root.
    if (element.isConnected) this.observe(job);
    else void Promise.resolve().then(() => this.observe(job));

    return { ready, cancel: () => this.finish(job, false) };
  }

  private observe(job: PendingChart): void {
    if (!this.pending.has(job)) return;
    const { element } = job;
    const { root, rootMargin } = chartViewportObserverOptions(element);
    job.root = root;

    if (shouldPreloadChartInBackground(element)) {
      this.nearby.add(job);
      this.prepare(job);
      this.schedule();

      return;
    }

    let observer = this.observers.get(root);

    try {
      if (!observer) observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          for (const job of this.pending) {
            if (job.element !== entry.target) continue;

            if (entry.isIntersecting) {
              this.nearby.add(job);
              this.prepare(job);
            }
            else this.nearby.delete(job);
          }
        }

        this.schedule();
      }, { root, rootMargin });
    } catch {
      this.finish(job, true);

      return;
    }

    this.observers.set(root, observer);
    job.observed = true;

    try { observer.observe(element); } catch { this.finish(job, true); }
  }

  private prepare(job: PendingChart): void {
    if (job.prepared || job.preparing) return;
    job.preparing = true;
    // Load the shared library before releasing a render frame. Otherwise every
    // frame released during a cold import would draw together when it completes.
    void Promise.resolve().then(() => job.prepare!()).then(() => {
      if (!this.pending.has(job)) return;
      job.prepared = true;
      this.schedule();
    }, error => {
      if (!this.pending.has(job)) return;
      job.reject(error);
      this.finish(job, false);
    });
  }

  private schedule(): void {
    if (this.frame !== null || ![...this.nearby].some(job => job.prepared)) return;

    if (typeof requestAnimationFrame === 'undefined') {
      for (const job of [...this.nearby]) if (job.prepared) this.finish(job, true);

      return;
    }

    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const job = [...this.nearby].find(candidate => candidate.prepared);

      if (job) this.finish(job, true);
      this.schedule();
    });
  }

  private finish(job: PendingChart, render: boolean): void {
    if (!this.pending.delete(job)) return;
    this.nearby.delete(job);

    if (job.observed) {
      const observer = this.observers.get(job.root);

      if (![...this.pending].some(other => other.observed && other.element === job.element)) {
        try { observer?.unobserve(job.element); } catch { /* An incomplete browser API must not strand ready/cancel promises. */ }
      }

      if (![...this.pending].some(other => other.observed && other.root === job.root)) {
        this.observers.delete(job.root);

        try { observer?.disconnect(); } catch { /* Release the job even if native cleanup fails. */ }
      }
    }

    job.resolve(render);

    if (this.pending.size) return;

    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}

function chartScrollRoot(element: HTMLElement): HTMLElement | null {
  // The app shell and bottom sheets scroll independently of the document. Using
  // their scrollport lets the preload margin reach beyond the currently visible plots.
  // Tabs and horizontal chart wrappers also compute overflow-y: auto, but must
  // not become roots when they don't scroll vertically: they can be far offscreen.
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)
      && parent.scrollHeight > parent.clientHeight) return parent;
  }

  return null;
}

export const chartViewportQueue = new ChartViewportQueue();
