import { Component, computed, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { catchError, distinctUntilChanged, map, of, startWith, switchMap } from 'rxjs';
import { DataDistance, User } from '@sports-alliance/sports-lib';
import type { EventRead } from '@shared/event-read';
import { resolveUnitAwareDisplayStat } from '@shared/unit-aware-display';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppEventService } from '../../services/app.event.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { buildCalendarActivityRow } from '../../helpers/calendar-activity-row.helper';
import { CalendarActivityRowComponent } from '../calendar/calendar-activity-row/calendar-activity-row.component';
import { PublicFeaturePreviewComponent } from '../public-seo/public-feature-preview.component';

export function latestRecordings(events: EventRead[]) {
  const unique = new Map<string, EventRead>();

  for (const event of events) {
    const id = event.getID();

    if (!id || !Number.isFinite(+event.startDate) || event.isMerge || event.mergeType || event.toolSource
      || event.isBenchmark || event.hasBenchmark || event.benchmarkResult || event.benchmarkResults
      || event.benchmarkDevices?.length || event.activitiesCount === 0) continue;

    if (event.originalFile?.path || event.originalFiles?.some(file => file?.path)) unique.set(id, event);
  }

  return [...unique.values()].sort((a, b) => +b.startDate - +a.startDate).slice(0, 3);
}

@Component({
  selector: 'app-first-workout',
  standalone: true,
  imports: [CalendarActivityRowComponent, PublicFeaturePreviewComponent, MatButtonModule, RouterLink],
  templateUrl: './first-workout.component.html',
  styleUrl: './first-workout.component.scss',
})
export class FirstWorkoutComponent {
  readonly user = input.required<User>();
  readonly includeHistory = input(true);
  readonly importNotice = input<string | null>();
  readonly showSample = signal(false);
  readonly haptics = inject(AppHapticsService);
  private readonly events = inject(AppEventService);
  private readonly analytics = inject(AppAnalyticsService);
  private readonly refresh = signal(0);
  private readonly result = toSignal(toObservable(computed(() => ({ user: this.user(), refresh: this.refresh() }))).pipe(
    distinctUntilChanged((a, b) => a.user.uid === b.user.uid && a.refresh === b.refresh),
    switchMap(({ user }) => {
      let logged = false;

      return this.events.getEventSummariesBy(user, [], 'startDate', false, 10).pipe(
        map(events => {
          const recordings = latestRecordings(events);

          if (recordings.length && !logged && this.user().uid === user.uid) {
            logged = this.analytics.logAnalyzeSetup(user.uid, 'first_workout_available');
          }

          return { uid: user.uid, recordings, failed: false };
        }),
        startWith(null),
        catchError(() => of({ uid: user.uid, recordings: [], failed: true })),
      );
    }),
  ));
  readonly current = computed(() => this.result()?.uid === this.user().uid ? this.result() : null);
  readonly activities = computed(() => (this.current()?.recordings ?? []).map(event => ({
    ...buildCalendarActivityRow(event, this.user().uid),
    recorded: {
      start: event.startDate,
      distance: resolveUnitAwareDisplayStat(event.getStat(DataDistance.type), this.user().settings?.unitSettings,
        { stripRepeatedUnit: true })?.text,
    },
  })));

  retry(): void {
    this.haptics.selection();
    this.refresh.update(value => value + 1);
  }
}
