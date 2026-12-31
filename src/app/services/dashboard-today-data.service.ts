import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  LOCALE_ID,
  inject,
  signal,
} from '@angular/core';
import { Subscription, defer, fromEvent } from 'rxjs';
import { HEALTH_METRIC_IDS } from '@shared/health';
import { formatCanonicalHealthMetricSportsLibValue } from '@shared/sports-lib-health-data';
import type {
  AppUserInterface,
  AppDashboardTodaySettings,
} from '../models/app-user.interface';
import { ActivityCalendarService } from './activity-calendar.service';
import { HealthMetricQueryService } from './health-metric-query.service';
import { AppUserService } from './app.user.service';
import { dashboardTodayDependencies } from '../helpers/dashboard-today-settings.helper';
import {
  buildTodayActivityMetrics,
  TODAY_ACTIVITY_METRICS,
  type DashboardTodayMetricValues,
} from '../helpers/dashboard-today-metrics.helper';
import { selectLatestHealthReading } from '../helpers/health-latest-reading.helper';
import { getDateTimeFormatter } from '../helpers/date-time-format.helper';

import { buildCalendarActivityRow, type CalendarActivityRow } from '../helpers/calendar-activity-row.helper';
import { DashboardRefresh } from '../components/dashboard/dashboard-refresh';
import { freshDashboardRead, watchDashboardRead } from '../components/dashboard/dashboard-refresh-read';

export interface TodayRecordedActivities {
  ownerUid: string | null;
  date: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  rows: CalendarActivityRow[];
  complete: boolean;
}

const emptyActivities = (): TodayRecordedActivities => ({ ownerUid: null, date: null, status: 'idle', rows: [], complete: false });

/** One activity listener and bounded cached Health reads for the optional Today metrics. */
@Injectable()
export class DashboardTodayDataService {
  private readonly calendar = inject(ActivityCalendarService);
  private readonly health = inject(HealthMetricQueryService);
  private readonly users = inject(AppUserService);
  private readonly document = inject(DOCUMENT);
  private readonly locale = inject(LOCALE_ID);
  private readonly destroy = inject(DestroyRef);
  private readonly dashboardRefresh = inject(DashboardRefresh, { optional: true });
  readonly metrics = signal<DashboardTodayMetricValues>({});
  readonly activities = signal<TodayRecordedActivities>(emptyActivities());
  private key = '';
  private generation = 0;
  private activity?: Subscription;
  private healthAbort?: AbortController;
  private readonly healthRefreshRevision = { weight: 0, steps: 0 };
  private releaseHealthReads: (() => void)[] = [];
  private current: {
    user: AppUserInterface;
    settings: AppDashboardTodaySettings;
    date: string;
  } | null = null;
  constructor() {
    const invalidation = this.health.invalidated$.subscribe((uid) => {
      if (this.current?.user.uid === uid) this.refreshHealth();
    });

    const visibility = fromEvent(this.document, 'visibilitychange').subscribe(
      () => {
        if (this.document.visibilityState === 'visible') this.refreshHealth();
      }
    );

    this.destroy.onDestroy(() => {
      this.generation++;
      this.activity?.unsubscribe();
      this.healthAbort?.abort();
      this.releaseHealthReads.forEach(release => release());
      invalidation.unsubscribe();
      visibility.unsubscribe();
    });
  }
  connect(
    user: AppUserInterface | null,
    settings: AppDashboardTodaySettings,
    date: string
  ): void {
    const activeUid = this.users.user()?.uid;

    const key = JSON.stringify([
      activeUid,
      user?.uid,
      settings.recordedActivities === true,
      settings.metrics
        .filter(
          (id) =>
            TODAY_ACTIVITY_METRICS.includes(id) ||
            id === 'weight' ||
            id === 'steps'
        )
        .sort(),
      date,
      user?.settings?.unitSettings,
      user?.settings?.summariesSettings,
      user?.settings?.appSettings?.healthWorkspace?.metricSources,
    ]);

    if (key === this.key) return;
    this.key = key;
    this.generation++;
    this.activity?.unsubscribe();
    this.healthAbort?.abort();
    this.releaseHealthReads.forEach(release => release());
    this.releaseHealthReads = [];
    this.metrics.set({});
    this.activities.set(emptyActivities());
    this.current =
      user && user.uid === activeUid && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? { user, settings, date }
        : null;

    if (!this.current) return;

    if (dashboardTodayDependencies(settings).activities) this.watchActivities();
    const scope = this.current;
    const version = this.generation;

    if (this.dashboardRefresh) for (const id of ['weight', 'steps'] as const) {
      if (!settings.metrics.includes(id)) continue;
      this.releaseHealthReads.push(this.dashboardRefresh.register(scope.user.uid, 'Today', async attempt => {
        const { request, preferred } = this.readHealth(scope, id, attempt.signal, true);
        const value = await request;

        if (!value.complete) return 'failed';

        if (attempt.isCurrent() && this.valid(version)) {
          this.applyHealth(scope, id, value, preferred);
          this.healthRefreshRevision[id]++;
        }

        return 'fresh';
      }));
    }

    this.refreshHealth();
  }

  /** Explicit retry affects only the activity query, leaving Health reads alone. */
  retryActivities(): boolean {
    const state = this.activities();

    if (!this.current || !this.valid(this.generation) || !dashboardTodayDependencies(this.current.settings).activities
      || !(state.status === 'error' || (state.status === 'ready' && !state.complete))) return false;
    this.watchActivities();

    return true;
  }

  private watchActivities(): void {
    const { user, settings, date } = this.current;
    const version = this.generation;
    const start = new Date(`${date}T00:00:00`), end = new Date(start);
    end.setDate(end.getDate() + 1);
    this.activity?.unsubscribe();
    this.activities.set({ ownerUid: user.uid, date, status: 'loading', rows: [], complete: false });
    this.patch(Object.fromEntries(TODAY_ACTIVITY_METRICS.map(id => [id,
      { value: '—', detail: 'Loading activities…', status: 'loading' },
    ])));

    const window = {
      startMs: start.getTime(), endExclusiveMs: end.getTime(),
    };

    const live$ = defer(() => this.calendar.watchSummaryEvents(user, window));

    const onError = () => {
      if (!this.valid(version)) return;
      this.activities.set({ ownerUid: user.uid, date, status: 'error', rows: [], complete: false });
      this.patch(Object.fromEntries(TODAY_ACTIVITY_METRICS.map(id => [id,
        { value: '—', detail: 'Unable to load activities', status: 'error' },
      ])));
    };

    const events$: ReturnType<ActivityCalendarService['watchSummaryEvents']> = this.dashboardRefresh
      ? watchDashboardRead(this.dashboardRefresh, user.uid, 'Today', live$, async attempt => {
      const read = await freshDashboardRead(attempt, ['calendar-summary', user.uid, window.startMs, window.endExclusiveMs],
        () => this.calendar.watchSummaryEvents(user, window));

      return read.status === 'fresh' && !read.value.complete ? { status: 'failed' } : read;
    }, () => { onError();

        return undefined; }) : live$;

    this.activity = events$.subscribe({
      next: result => {
        if (!this.valid(version)) return;
        this.patch(buildTodayActivityMetrics(result.events, result.complete, user.settings.unitSettings,
          user.settings.summariesSettings, this.locale, settings.metrics));
        this.activities.set({ ownerUid: user.uid, date, status: 'ready', complete: result.complete,
          rows: settings.recordedActivities ? [...new Map(result.events.map(event => [event.getID(), event])).values()]
            .map(event => buildCalendarActivityRow(event, user.uid)) : [],
        });
      },
      error: onError,
    });
  }
  private patch(values: DashboardTodayMetricValues) {
    this.metrics.update((current) => ({ ...current, ...values }));
  }
  private valid(version: number) {
    return (
      version === this.generation &&
      this.current?.user.uid === this.users.user()?.uid &&
      !this.destroy.destroyed
    );
  }
  private refreshHealth(): void {
    const scope = this.current;

    if (
      !scope ||
      this.dashboardRefresh?.state().status === 'pending' ||
      this.document.visibilityState === 'hidden' ||
      this.users.user()?.uid !== scope.user.uid
    )
      return;
    this.healthAbort?.abort();
    this.healthAbort = new AbortController();

    const signal = this.healthAbort.signal,
      version = this.generation;

    for (const id of ['weight', 'steps'] as const) {
      if (!scope.settings.metrics.includes(id)) continue;
      // An unsuccessful refresh must not cancel initial hydration. A confirmed
      // result, however, takes precedence over that older request for this metric.
      const revision = this.healthRefreshRevision[id];
      const isCurrent = () => !signal.aborted && this.valid(version) && revision === this.healthRefreshRevision[id];
      this.patch({
        [id]: {
          value: '—',
          detail: id === 'weight' ? 'Loading weight…' : 'Loading steps…',
          status: 'loading',
        },
      });
      const { request, preferred } = this.readHealth(scope, id, signal);
      void request
        .then((value) => {
          if (!isCurrent()) return;
          this.applyHealth(scope, id, value, preferred);
        })
        .catch(() => {
          if (isCurrent())
            this.patch({
              [id]: {
                value: '—',
                detail:
                  id === 'weight'
                    ? 'Unable to load weight'
                    : 'Unable to load steps',
                status: 'error',
              },
            });
        });
    }
  }

  private readHealth(scope: NonNullable<DashboardTodayDataService['current']>, id: 'weight' | 'steps', signal: AbortSignal, fresh = false) {
    const preferred = scope.user.settings?.appSettings?.healthWorkspace?.metricSources?.[id === 'weight' ? 'body_weight' : 'steps'] ?? null;

    const request = id === 'weight' ? this.health.loadLatestMeasurement(scope.user.uid, preferred, signal, fresh)
      : this.health.loadMetricRange(scope.user.uid, {
        metricId: HEALTH_METRIC_IDS.Steps, startDate: scope.date, endDate: scope.date, includeSamples: false,
      }, 10, signal, fresh).then(value => ({ results: [value.result], complete: !value.limitReached }));

    return { request, preferred };
  }

  private applyHealth(scope: NonNullable<DashboardTodayDataService['current']>, id: 'weight' | 'steps',
    value: Awaited<ReturnType<DashboardTodayDataService['readHealth']>['request']>, preferred: string | null): void {
    const selected = selectLatestHealthReading(value.results, preferred);

    const display = selected ? formatCanonicalHealthMetricSportsLibValue(
      id === 'weight' ? HEALTH_METRIC_IDS.BodyWeight : HEALTH_METRIC_IDS.Steps,
      selected.point.value, scope.user.settings?.unitSettings,
    ) : null;

    const date = selected ? getDateTimeFormatter(this.locale, {
      dateStyle: 'medium', timeZone: id === 'steps' ? 'UTC' : undefined,
    }).format(
      // Daily totals belong to a calendar day; their interval end can be the next day.
      id === 'steps' ? Date.parse(`${selected.point.calendarDate}T12:00:00Z`) : selected.point.timestampMs,
    ) : '';

    this.patch({ [id]: {
      hasData: !!selected,
      value: display ? [display.value, display.unit].filter(Boolean).join(' ') : '—',
      detail: selected ? `${selected.series.sourceLabel} · ${date}${value.complete ? '' : ' · Some history is unavailable'}`
        : !value.complete ? 'Some readings are unavailable'
          : preferred ? id === 'weight' ? 'No weigh-in recorded for the selected source' : 'No step count recorded for the selected source today'
            : id === 'weight' ? 'No weigh-in recorded' : 'No steps recorded today',
      status: !value.complete ? 'error' : selected ? 'ready' : 'empty',
    } });
  }
}
