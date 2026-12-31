import { catchError, firstValueFrom, fromEvent, Observable, of, takeUntil, type Subscription } from 'rxjs';
import type { DashboardReadResult, DashboardRefresh, DashboardRefreshArea, DashboardRefreshAttempt } from './dashboard-refresh';
import type { AppEventService } from '../../services/app.event.service';
import type { EventRead } from '@shared/event-read';

export type DashboardRead<T> = { status: 'fresh'; value: T } | { status: Exclude<DashboardReadResult, 'fresh'> };

export function firstDashboardRead<T>(read$: Observable<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);

  return firstValueFrom(read$.pipe(takeUntil(fromEvent(signal, 'abort')), catchError(() => of(undefined))), { defaultValue: undefined });
}

export async function freshDashboardRead<T>(attempt: DashboardRefreshAttempt, key: unknown[], read: () => Observable<T>): Promise<DashboardRead<T>> {
  const value = await attempt.once(JSON.stringify(key), () => firstDashboardRead(read(), attempt.signal));

  return value === undefined ? { status: 'failed' } : { status: 'fresh', value };
}

export async function readDashboardEventSummaries(
  attempt: DashboardRefreshAttempt, service: AppEventService,
  owner: Parameters<AppEventService['getEventSummariesOnceByWithMeta']>[0],
  where: NonNullable<Parameters<AppEventService['getEventSummariesOnceByWithMeta']>[1]>,
): Promise<DashboardRead<EventRead[]>> {
  const result = await freshDashboardRead(attempt, ['event-summaries', owner.uid, where],
    () => service.getEventSummariesOnceByWithMeta(owner, where, 'startDate', false, 0, { confirmFreshness: true }));

  if (result.status !== 'fresh') return result;

  return result.value.source === 'server' ? { status: 'fresh', value: result.value.events } : { status: 'cached' };
}

/** Use the existing projection and keep the live view mounted, even if an explicit read fails. */
export function watchDashboardRead<T>(
  refresh: DashboardRefresh | null, uid: string, area: DashboardRefreshArea, live$: Observable<T>,
  fresh: (attempt: DashboardRefreshAttempt) => Promise<DashboardRead<T>>,
  onLiveError: (error: unknown) => T | undefined,
  enabled?: () => boolean,
): Observable<T> {
  return new Observable<T>(subscriber => {
    let failed = false;
    let live: Subscription;
    let revision = 0;

    const listen = () => live$.subscribe({
      next: value => { revision++; subscriber.next(value); },
      error: error => {
        failed = true;
        const fallback = onLiveError(error);

        if (fallback !== undefined) subscriber.next(fallback);

        if (!refresh) subscriber.complete();
      },
    });

    live = listen();

    const unregister = refresh?.register(uid, area, async attempt => {
      const before = revision;
      const result = await fresh(attempt);

      if (result.status === 'fresh' && attempt.isCurrent()) {
        // The first live emission can be an initial cache bootstrap. After the
        // live view is established, don't overwrite a concurrent live update.
        if (before === 0 || revision === before) subscriber.next(result.value);

        if (failed && !subscriber.closed) {
          failed = false;
          live = listen();
        }
      }

      return result.status;
    }, enabled);

    return () => { unregister?.(); live.unsubscribe(); };
  });
}