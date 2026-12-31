import { describe, expect, it, vi } from 'vitest';
import { DashboardRefresh, type DashboardRefreshAttempt } from './dashboard-refresh';
import { Subject } from 'rxjs';
import { watchDashboardRead, type DashboardRead } from './dashboard-refresh-read';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });

  return { promise, resolve };
}

describe('Dashboard refresh', () => {
  it('does not let the first cache-backed live response hide a completed server refresh', async () => {
    const refresh = new DashboardRefresh();
    refresh.setOwner('owner');
    const live = new Subject<string>();
    const server = deferred<DashboardRead<string>>();
    const values: string[] = [];

    const subscription = watchDashboardRead(refresh, 'owner', 'Activities', live,
      () => server.promise, () => undefined).subscribe(value => values.push(value));

    const run = refresh.start();
    live.next('initial cache');
    server.resolve({ status: 'fresh', value: 'server' });
    await run;
    expect(values).toEqual(['initial cache', 'server']);
    subscription.unsubscribe();
  });

  it('coalesces repeated input and shares an equivalent read across participants', async () => {
    const refresh = new DashboardRefresh();
    refresh.setOwner('owner');
    const response = deferred<string>();
    const read = vi.fn(() => response.promise);

    const work = vi.fn(async (attempt: DashboardRefreshAttempt) => {
      await attempt.once('same owner and query', read);

      return 'fresh' as const;
    });

    refresh.register('owner', 'Activities', work);
    refresh.register('owner', 'Tiles', work);

    const run = refresh.start();
    expect(refresh.state()).toEqual({ status: 'pending', areas: [] });
    expect(refresh.start()).toBeNull();
    response.resolve('server data');
    await run;
    expect(work).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledOnce();
    expect(refresh.state().status).toBe('fresh');
  });

  it('distinguishes cached results from partial failure and lets Retry recover', async () => {
    const refresh = new DashboardRefresh();
    refresh.setOwner('owner');
    const activityRead = vi.fn().mockResolvedValueOnce('cached').mockResolvedValue('fresh');
    refresh.register('owner', 'Activities', activityRead);
    await refresh.start();
    expect(refresh.state()).toEqual({ status: 'cached', areas: ['Activities'] });
    refresh.register('owner', 'Today', vi.fn().mockRejectedValueOnce(Error('read failed')).mockResolvedValue('fresh'));
    await refresh.start();
    expect(refresh.state()).toEqual({ status: 'partial', areas: ['Today'] });
    await refresh.start();
    expect(refresh.state()).toEqual({ status: 'fresh', areas: [] });
  });

  it('reports offline and times out a hung read without allowing it to finish the refresh later', async () => {
    vi.useFakeTimers();

    try {
      const refresh = new DashboardRefresh(50);
      refresh.setOwner('owner');
      const response = deferred<'fresh'>();

      const work = vi.fn((attempt: DashboardRefreshAttempt) => { expect(attempt.signal.aborted).toBe(false);

        return response.promise; });

      refresh.register('owner', 'Tiles', work);
      await refresh.start(false);
      expect(refresh.state()).toEqual({ status: 'offline', areas: ['Tiles'] });
      expect(work).not.toHaveBeenCalled();
      const run = refresh.start();
      await vi.advanceTimersByTimeAsync(50);
      await run;
      expect(work.mock.calls[0][0].signal.aborted).toBe(true);
      expect(refresh.state()).toEqual({ status: 'timeout', areas: ['Tiles'] });
      response.resolve('fresh');
      await response.promise;
      expect(refresh.state().status).toBe('timeout');
    } finally { vi.useRealTimers(); }
  });

  it.each([null, 'new-owner'])('ignores a late result when the active owner becomes %s', async uid => {
    const refresh = new DashboardRefresh();
    refresh.setOwner('owner');
    const response = deferred<'fresh'>();
    const work = vi.fn(() => response.promise);
    refresh.register('owner', 'Activities', work);
    const run = refresh.start();
    expect(work).toHaveBeenCalledOnce();
    refresh.setOwner(uid);
    await run;
    response.resolve('fresh');
    await response.promise;
    expect(refresh.state().status).toBe('idle');
    expect(refresh.start()).toBeNull();
  });
});