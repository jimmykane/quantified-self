import { signal } from '@angular/core';

export type DashboardRefreshArea = 'Today' | 'Tiles' | 'Activities';

export type DashboardReadResult = 'fresh' | 'cached' | 'failed';

type RefreshStatus = 'idle' | 'pending' | 'fresh' | 'cached' | 'offline' | 'partial' | 'timeout';

export interface DashboardRefreshAttempt {
  signal: AbortSignal;
  isCurrent(): boolean;
  once<T>(key: string, read: () => Promise<T>): Promise<T>;
}

type RefreshRead = (attempt: DashboardRefreshAttempt) => Promise<DashboardReadResult>;

/** Local to one Dashboard instance. Only mounted readers for the active UID can participate. */
export class DashboardRefresh {
  private readonly reads = new Set<{ uid: string; area: DashboardRefreshArea; work: RefreshRead; enabled: () => boolean }>();
  private readonly stateValue = signal<{ status: RefreshStatus; areas: DashboardRefreshArea[] }>({ status: 'idle', areas: [] });
  readonly state = this.stateValue.asReadonly();
  private owner: string | null = null;
  private running: AbortController | null = null;

  constructor(private readonly timeoutMs = 15_000, private readonly ownerIsCurrent = (_uid: string) => true) {}

  setOwner(uid: string | null): void {
    if (uid === this.owner) return;
    this.owner = uid;
    this.running?.abort();
    this.running = null;
    this.stateValue.set({ status: 'idle', areas: [] });
  }

  register(uid: string, area: DashboardRefreshArea, work: RefreshRead, enabled = () => true): () => void {
    const entry = { uid, area, work, enabled };
    this.reads.add(entry);

    return () => { this.reads.delete(entry); };
  }

  start(online = true): Promise<void> | null {
    if (!this.owner || !this.ownerIsCurrent(this.owner) || this.running) return null;
    const activeReads = () => [...this.reads].filter(read => read.uid === this.owner && read.enabled());
    const reads = activeReads();

    if (!reads.length) return null;

    if (!online) {
      this.stateValue.set({ status: 'offline', areas: [...new Set(reads.map(read => read.area))] });

      return Promise.resolve();
    }

    const controller = new AbortController();
    this.running = controller;
    this.stateValue.set({ status: 'pending', areas: [] });
    const requests = new Map<string, Promise<unknown>>();

    const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
      const existing = requests.get(key) as Promise<T> | undefined;

      if (existing) return existing;
      const started = read();
      requests.set(key, started);

      return started;
    };

    const results = new Map<(typeof reads)[number], DashboardReadResult>();
    let timer: ReturnType<typeof setTimeout>;

    const deadline = new Promise<'timeout' | 'cancelled'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), this.timeoutMs);
      controller.signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
    });

    const completed = Promise.all(reads.map(async entry => {
      try {
        const status = await entry.work({
          signal: controller.signal,
          isCurrent: () => this.running === controller && !controller.signal.aborted && this.reads.has(entry)
            && this.ownerIsCurrent(entry.uid) && entry.enabled(),
          once,
        });

        results.set(entry, status);
      } catch {
        results.set(entry, 'failed');
      }
    }));

    return Promise.race([deadline, completed]).then(outcome => {
      clearTimeout(timer);

      if (this.running !== controller) return;
      this.running = null;
      controller.abort();

      if (!this.owner || !this.ownerIsCurrent(this.owner)) {
        this.stateValue.set({ status: 'idle', areas: [] });

        return;
      }

      const unfinished = activeReads().filter(entry => results.get(entry) !== 'fresh');
      this.stateValue.set({
        status: !unfinished.length ? 'fresh' : outcome === 'timeout' ? 'timeout'
          : unfinished.every(entry => results.get(entry) === 'cached') ? 'cached' : 'partial',
        areas: [...new Set(unfinished.map(entry => entry.area))],
      });
    });
  }
}