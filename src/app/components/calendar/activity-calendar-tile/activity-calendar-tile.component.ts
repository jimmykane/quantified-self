import { TrainingGoalsService } from '../../../services/training-goals.service';
import { TrainingGoalsButtonComponent } from '../../training-goals/training-goals-button.component';
import { trainingGoalMarkers } from '@shared/training-goals';
import type { EventRead } from '@shared/event-read';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  LOCALE_ID,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { Router } from '@angular/router';
import type { User } from '@sports-alliance/sports-lib';
import { catchError, defer, distinctUntilChanged, finalize, map, of, shareReplay, startWith, Subscription, switchMap, take } from 'rxjs';
import { isTimelineNoteVisible, timelineNoteOverlaps } from '@shared/timeline-notes';
import type { TimelineNoteChartContext } from '../../../helpers/timeline-notes-chart.helper';
import { calendarTimelineNoteRange, calendarTimelineNotesByDate, calendarTimelineNoteRangesEqual } from '../../../helpers/calendar-timeline-notes.helper';
import { revealCalendarDayContext } from '../../../helpers/reveal-calendar-day-context.helper';
import { formatActivityCalendarPeriodTotals } from '../../../helpers/activity-calendar-period-totals.helper';
import {
  type ActivityCalendarDayViewModel,
  type ActivityCalendarPeriodContext,
  buildActivityCalendarViewModel,
  buildActivityCalendarSelectedDay,
  navigateActivityCalendarPeriod,
  parseActivityCalendarDate,
  resolveActivityCalendarQueryWindow,
  resolveActivityCalendarViewAnchor,
  formatActivityCalendarDateParam,
} from '../../../helpers/activity-calendar.helper';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { SharedModule } from '../../../modules/shared.module';
import { ActivityCalendarService } from '../../../services/activity-calendar.service';
import { AppUserService } from '../../../services/app.user.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import {
  TrainingPlansService,
  selectCalendarVisibleScheduledWorkouts,
  type CurrentTrainingScheduleV1,
} from '../../../services/training-plans.service';
import { ActivityCalendarGridComponent } from '../activity-calendar-grid/activity-calendar-grid.component';
import { CalendarDayContextComponent } from '../calendar-day-context/calendar-day-context.component';
import {
  CalendarDayDetailsComponent,
  type CalendarDayDetailsData,
  type CalendarDayDetailsResult,
} from '../calendar-day-details/calendar-day-details.component';
import {
  buildPlannedWorkoutCalendarOverlay,
  type PlannedWorkoutCalendarOverlay,
} from '../../../helpers/planned-workout-calendar.helper';
import { TrainingImpactService, type TrainingImpactSnapshotState } from '../../../services/training-impact.service';
import { DashboardRefresh } from '../../dashboard/dashboard-refresh';
import { freshDashboardRead, watchDashboardRead } from '../../dashboard/dashboard-refresh-read';

interface ActivityCalendarTileState {
  status: 'loading' | 'ready' | 'error';
  events: EventRead[];
}

interface ActivityCalendarTilePlansState {
  status: 'loading' | 'ready' | 'error';
  schedule: CurrentTrainingScheduleV1 | null;
  restoreInProgress?: boolean;
}

@Component({
  selector: 'app-activity-calendar-tile',
  standalone: true,
  imports: [TrainingGoalsButtonComponent, SharedModule, ActivityCalendarGridComponent, CalendarDayContextComponent],
  templateUrl: './activity-calendar-tile.component.html',
  styleUrls: ['./activity-calendar-tile.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.activity-calendar-tile--auto-height]': '!fillHeight()', '[class.activity-calendar-tile--day-context]': 'dayContextEnabled()' },
})
export class ActivityCalendarTileComponent {
  private readonly calendarService = inject(ActivityCalendarService);
  private readonly dashboardRefresh = inject(DashboardRefresh, { optional: true });
  private readonly plansService = inject(TrainingPlansService);
  private readonly users = inject(AppUserService);
  private readonly bottomSheet = inject(MatBottomSheet);
  private readonly router = inject(Router);
  private readonly dayDetailsNavigation = inject(CalendarDayDetailsNavigationService);
  private readonly trainingImpact = inject(TrainingImpactService);
  private readonly locale = inject(LOCALE_ID);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly anchorDate = signal(startOfCurrentMonth());
  private readonly followsCurrentMonth = signal(true);
  private readonly reloadSequence = signal(0);
  private readonly today = signal(new Date());

  private readonly haptics = inject(AppHapticsService);
  readonly view = input<'month' | '30d'>('month');
  readonly viewSaving = input(false);
  readonly viewChange = output<'month' | '30d'>();
  readonly stateChange = output<{ view: 'month' | '30d'; anchor: string; date: string }>();
  private readonly mode = signal<'month' | '30d'>('month');
  readonly periodUnitLabel = computed(() => this.mode() === '30d' ? '30-day period' : 'month');
  readonly selectedView = this.mode.asReadonly();
  private readonly modeEffect = effect(() => {
    const mode = this.view() === '30d' ? '30d' : 'month';
    untracked(() => {
      if (mode !== this.mode()) {
        this.mode.set(mode);
        this.anchorDate.set(resolveActivityCalendarViewAnchor(mode, parseActivityCalendarDate(this.selectedDateKey()), this.today()));
      }
    });
  });
  private previousOwnerUid: string | null = null;
  private readonly ownerEffect = effect(() => {
    const uid = this.user()?.uid ?? null;

    if (uid === this.previousOwnerUid) return;
    this.previousOwnerUid = uid;
    this.anchorDate.set(untracked(() => this.view()) === '30d' ? parseActivityCalendarDate(localDateKey(new Date())) : startOfCurrentMonth());
    this.selectedDateKey.set(localDateKey(new Date()));
    this.followsCurrentMonth.set(true);
  });
  private readonly stateEffect = effect(() => {
    this.stateChange.emit({ view: this.mode(), anchor: formatActivityCalendarDateParam(this.anchorDate()), date: this.selectedDateKey() });
  });
  readonly user = input<User | null | undefined>(null);
  readonly hasTrainingPlanningUIAccess = computed(() => {
    const viewerUid = this.users.user()?.uid;

    return !!viewerUid && this.user()?.uid === viewerUid;
  });
  /** Keep the workspace signal live even when the month popup is replaced by a day sheet. */
  readonly timelineNotes = input<Signal<TimelineNoteChartContext | null> | null>(null);
  readonly timelineNotesStatus = input<Signal<'loading' | 'ready' | 'error'> | null>(null);
  private readonly notesContext = computed(() => {
    const context = this.timelineNotes()?.();

    return this.user()?.uid && context?.ownerUid === this.user()?.uid ? context : null;
  });
  private readonly reportNotesRange = computed(() => this.notesContext()?.reportRange);
  readonly showHeading = input(true);
  readonly fillHeight = input(true);
  readonly showNavigation = input(false);
  readonly dayContextEnabled = input(false);
  readonly showPeriodTotals = input(false);
  /** Keep the Today sheet's month cells in step with the dashboard and Calendar route. */
  readonly calmMonth = input(false);
  readonly privateHealthEnabled = input(true);
  readonly initialDateKey = input<string | null>(null);
  readonly initialPeriodContext = input<ActivityCalendarPeriodContext | null>(null);
  readonly selectedDateKey = signal(localDateKey(new Date()));
  readonly selectedDateKeyChange = output<string>();
  private openedInitialDateKey: string | null = null;
  // Share each concrete query with an open day sheet. Material destroys the month popup when
  // replacing it, but the selected day's pending data must continue until its own sheet closes.
  private readonly eventsSource = computed(() => {
    const user = this.user();
    const anchorDate = this.anchorDate();
    this.reloadSequence();

    if (!user?.uid) return of<ActivityCalendarTileState>({ status: 'ready', events: [] });

    const queryWindow = resolveActivityCalendarQueryWindow(
      this.mode(), anchorDate, user.settings?.unitSettings?.startOfTheWeek,
    );

    const live$ = defer(() => this.calendarService.watchEvents(user, queryWindow)).pipe(
      map((events): ActivityCalendarTileState => ({ status: 'ready', events })),
    );

    const source$ = this.dashboardRefresh && this.dayContextEnabled() && !this.calmMonth()
      ? watchDashboardRead<ActivityCalendarTileState>(this.dashboardRefresh, user.uid, 'Tiles', live$,
        async attempt => {
          const result = await freshDashboardRead(attempt, ['calendar', user.uid, queryWindow.startMs, queryWindow.endExclusiveMs],
            () => this.calendarService.watchEvents(user, queryWindow, { waitForServer: true }));

          return result.status === 'fresh' ? { status: 'fresh', value: { status: 'ready', events: result.value } } : result;
        }, () => ({ status: 'error', events: [] }))
      : live$;

    return source$.pipe(
      startWith<ActivityCalendarTileState>({ status: 'loading', events: [] }),
      catchError(() => of<ActivityCalendarTileState>({ status: 'error', events: [] })),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  });
  readonly goalsService = inject(TrainingGoalsService);
  readonly goalOwner = computed(() => this.hasTrainingPlanningUIAccess() ? this.user()?.uid : null);
  readonly goalsState = toSignal(toObservable(this.goalOwner).pipe(switchMap(uid => this.goalsService.watch(uid))),
    { initialValue: { status: 'loading' as const, goals: [] } });
  readonly goalsByDate = computed(() => trainingGoalMarkers(this.goalsState().goals));
  readonly eventState = toSignal<ActivityCalendarTileState, ActivityCalendarTileState>(toObservable(this.eventsSource).pipe(switchMap(source => source)),
    { initialValue: { status: 'loading', events: [] } });
  private readonly plansSource = computed(() => {
    const user = this.user();

    if (!user?.uid) return of<ActivityCalendarTilePlansState>({ status: 'ready', schedule: null });
    const window = resolveActivityCalendarQueryWindow(this.mode(), this.anchorDate(), user.settings?.unitSettings?.startOfTheWeek);

    // A popup's user input is a snapshot. Keep the live viewer fence inside the shared
    // stream so it also cancels a day-sheet listener after Material destroys this tile.
    return this.users.user$.pipe(
      map(viewer => viewer?.uid ?? null),
      distinctUntilChanged(),
      switchMap(viewerUid => viewerUid === user.uid ? this.plansService.watchCalendarSchedule(user.uid, formatActivityCalendarDateParam(new Date(window.startMs)),
        formatActivityCalendarDateParam(new Date(window.endExclusiveMs - 1))).pipe(
        map((schedule): ActivityCalendarTilePlansState => schedule.restoreUnavailable
          ? { status: 'error', schedule: null, restoreInProgress: true }
          : { status: 'ready', schedule }),
        startWith<ActivityCalendarTilePlansState>({ status: 'loading', schedule: null }),
        catchError(() => of<ActivityCalendarTilePlansState>({ status: 'error', schedule: null })),
      ) : of<ActivityCalendarTilePlansState>({ status: 'ready', schedule: null })),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  });
  readonly plansState = toSignal<ActivityCalendarTilePlansState, ActivityCalendarTilePlansState>(toObservable(this.plansSource).pipe(switchMap(source => source)),
    { initialValue: { status: 'loading', schedule: null } });
  private readonly completionsSource = computed(() => {
    const user = this.user();

    if (!user?.uid) return of([]);

    return this.users.user$.pipe(
      map(viewer => viewer?.uid ?? null),
      distinctUntilChanged(),
      switchMap(viewerUid => viewerUid === user.uid
        ? this.plansService.watchWorkoutCompletions(user.uid).pipe(
          startWith([]),
          catchError(() => of([])),
        )
        : of([])),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  });
  readonly workoutCompletions = toSignal(toObservable(this.completionsSource).pipe(switchMap(source => source)),
    { initialValue: [] });
  readonly plannedWorkoutsByDate = computed<PlannedWorkoutCalendarOverlay>(() => {
    const schedule = this.plansState().schedule;

    if (!this.hasTrainingPlanningUIAccess() || !schedule) return {};

    return buildPlannedWorkoutCalendarOverlay(
      selectCalendarVisibleScheduledWorkouts(schedule),
      schedule.plans,
      schedule.state.activePlanId,
      this.workoutCompletions().map(completion => completion.workoutId), true, schedule.restDays,
    );
  });
  readonly calendarModel = computed(() => buildActivityCalendarViewModel(this.eventState().events, {
    view: this.mode(),
    anchorDate: this.anchorDate(),
    startOfWeek: this.user()?.settings?.unitSettings?.startOfTheWeek,
    summariesSettings: this.user()?.settings?.summariesSettings,
    locale: this.locale,
    now: this.today(),
  }));
  readonly periodTotals = computed(() => this.showPeriodTotals() ? formatActivityCalendarPeriodTotals(
    this.eventState().status === 'ready' ? this.calendarModel() : null,
    this.user()?.settings?.unitSettings,
    this.locale,
  ) : []);
  readonly isLoading = computed(() => this.eventState().status === 'loading');
  readonly selectedDay = computed(() => this.calendarModel().months.flatMap(month => month.days)
    .find(day => day.dateKey === this.selectedDateKey())
    ?? buildActivityCalendarSelectedDay(this.eventState().events, parseActivityCalendarDate(this.selectedDateKey()), this.locale, this.today()));
  readonly selectedDayActivities = computed(() => ({
    day: this.selectedDay()!, status: this.eventState().status,
  }));
  private readonly trainingImpactSource = computed(() => {
    const uid = this.user()?.uid;

    return uid
      ? this.trainingImpact.watch(uid, this.selectedDay()?.events ?? [])
      : of<TrainingImpactSnapshotState>({ status: 'private', formPoints: null });
  });
  readonly trainingImpactState = toSignal<TrainingImpactSnapshotState, TrainingImpactSnapshotState>(
    toObservable(this.trainingImpactSource).pipe(switchMap(source => source)),
    { initialValue: { status: 'private', formPoints: null } },
  );
  readonly selectedDayNotes = computed(() => this.notesByDate().get(this.selectedDay()?.dateKey || '')?.notes ?? []);
  readonly selectedDayPlanned = computed(() => this.plannedWorkoutsByDate()[this.selectedDay()?.dateKey || '']?.entries ?? []);
  readonly selectedDayData = computed<CalendarDayDetailsData | null>(() => {
    const day = this.selectedDay();
    const user = this.user();

    if (!day || !user?.uid) return null;

    return {
      day, userId: user.uid, locale: this.locale,
      calendarReturn: { view: this.mode(), anchor: formatActivityCalendarDateParam(this.anchorDate()) },
      privateHealthEnabled: this.privateHealthEnabled(),
      planningEnabled: this.hasTrainingPlanningUIAccess(),
      unitSettings: user.settings?.unitSettings ?? null,
      summariesSettings: user.settings?.summariesSettings ?? null,
      timelineNotes: this.selectedDayNotes,
      timelineNotesStatusSource: () => this.timelineNotesStatus()?.() ?? 'ready',
      activities: this.selectedDayActivities,
      plannedWorkoutsSource: this.selectedDayPlanned,
      plannedWorkoutsStatusSource: () => this.plansState().status,
      plannedWorkoutsCompleteSource: () => this.plansState().schedule?.workoutsComplete !== false,
      scheduleSource: () => this.users.user()?.uid === user.uid ? this.plansState().schedule : null,
      trainingImpact: this.trainingImpactState,
    };
  });
  selectDayNote(noteId: string): void {
    const note = this.selectedDayNotes().find(candidate => candidate.id === noteId);
    const context = this.notesContext();

    if (note && context?.ownerUid === this.users.user()?.uid) context.select([note]);
  }
  readonly notesByDate = computed(() => calendarTimelineNotesByDate(this.calendarModel(), this.notesContext()?.notes ?? [], this.today().getTime(), this.selectedDay()));
  private readonly notesRange = computed(() => calendarTimelineNoteRange(this.calendarModel(), this.selectedDay()), { equal: calendarTimelineNoteRangesEqual });
  private readonly notesRangeEffect = effect(onCleanup => {
    const report = this.reportNotesRange();

    if (!report) return;
    report(this, this.notesRange());
    onCleanup(() => report(this, null));
  });
  private readonly goalProgressInvalidation = effect(() => {
    const events = this.eventState();
    const uid = this.goalOwner();

    if (uid && events.status === 'ready') this.goalsService.invalidateProgress(uid);
  });
  readonly hasError = computed(() => this.eventState().status === 'error');
  readonly hasEvents = computed(() => this.calendarModel().months.some(month => (
    month.days.some(day => day.inPrimaryPeriod && day.eventCount > 0)
  )));
  private readonly restoreDayDetailsEffect = effect(() => {
    const restoration = this.dayDetailsNavigation.restorationFor(this.router.url);

    if (!restoration || restoration.surface === 'today-sheet') {
      return;
    }

    if (this.dayContextEnabled() && this.selectedDateKey() !== restoration.dateKey) {
      this.selectDate(restoration.dateKey);
    }

    const returnState = restoration.calendarReturn;

    if (returnState && this.mode() !== returnState.view) this.mode.set(returnState.view === '30d' ? '30d' : 'month');

    const restoredMonth = returnState ? parseActivityCalendarDate(returnState.anchor)
      : resolveActivityCalendarViewAnchor(this.mode(), parseActivityCalendarDate(restoration.dateKey), this.today());

    if (restoredMonth.getTime() !== this.anchorDate().getTime()) {
      this.followsCurrentMonth.set(false);
      this.anchorDate.set(restoredMonth);

      return;
    }

    if (this.eventState().status !== 'ready') {
      return;
    }

    const day = this.calendarModel().months
      .flatMap(month => month.days)
      .find(candidate => candidate.dateKey === restoration.dateKey);

    if (restoration.deletedEventId && day?.events.some(event => event.getID() === restoration.deletedEventId)) {
      return;
    }

    if (!this.dayDetailsNavigation.consumeRestoration(restoration)) {
      return;
    }

    if (day) {
      this.openDay(day, false);
    }
  });
  private readonly openInitialDayEffect = effect(() => {
    const dateKey = this.initialDateKey();

    if (!dateKey || !this.user()?.uid || this.dayContextEnabled() || this.openedInitialDateKey === dateKey) return;
    const date = parseActivityCalendarDate(dateKey);

    const month = this.initialPeriodContext()?.anchor
      ? parseActivityCalendarDate(this.initialPeriodContext()!.anchor, date)
      : startOfCurrentMonth(date);

    if (month.getTime() !== this.anchorDate().getTime()) {
      this.followsCurrentMonth.set(false);
      this.anchorDate.set(month);

      return;
    }

    const day = this.calendarModel().months.flatMap(value => value.days)
      .find(candidate => candidate.dateKey === dateKey);

    if (!day) return;
    this.openedInitialDateKey = dateKey;
    this.openDay(day, false);
  });

  @HostListener('window:focus')
  refreshCalendarDate(): void {
    const now = new Date();
    this.today.set(now);

    if (!this.followsCurrentMonth()) {
      return;
    }

    const currentMonth = this.mode() === '30d' ? parseActivityCalendarDate(localDateKey(now)) : startOfCurrentMonth(now);

    if (currentMonth.getTime() !== this.anchorDate().getTime()) {
      this.anchorDate.set(currentMonth);
    }

    this.selectDate(localDateKey(now));
  }

  @HostListener('document:visibilitychange')
  refreshVisibleCalendarDate(): void {
    if (document.visibilityState === 'visible') this.refreshCalendarDate();
  }

  retry(): void {
    this.reloadSequence.update(value => value + 1);
  }

  navigateMonth(direction: -1 | 1): void {
    this.followsCurrentMonth.set(false);

    const target = navigateActivityCalendarPeriod({ view: this.mode(), anchorDate: this.anchorDate(),
      selectedDate: parseActivityCalendarDate(this.selectedDateKey()) }, direction);

    this.anchorDate.set(target.anchorDate);
    this.selectDate(localDateKey(target.selectedDate));
  }

  goToToday(): void {
    const today = new Date();
    this.today.set(today);
    this.anchorDate.set(this.mode() === '30d' ? parseActivityCalendarDate(localDateKey(today)) : startOfCurrentMonth(today));
    this.followsCurrentMonth.set(true);
    this.selectDate(localDateKey(today));
  }

  selectView(value: unknown): void {
    const mode = value === '30d' ? '30d' : 'month';

    if (this.viewSaving() || mode === this.mode()) return;
    this.mode.set(mode);
    this.anchorDate.set(resolveActivityCalendarViewAnchor(mode, parseActivityCalendarDate(this.selectedDateKey()), this.today()));
    this.followsCurrentMonth.set(false);
    this.haptics.selection();
    this.viewChange.emit(mode);
  }

  private selectDate(dateKey: string): void {
    if (this.selectedDateKey() === dateKey) return;
    this.selectedDateKey.set(dateKey);
    this.selectedDateKeyChange.emit(dateKey);
  }

  openDay(day: ActivityCalendarDayViewModel, revealDay = true): void {
    if (this.dayContextEnabled()) {
      if (day.dateKey !== localDateKey(this.today())) this.followsCurrentMonth.set(false);
      this.selectDate(day.dateKey);

      if (revealDay) requestAnimationFrame(() => revealCalendarDayContext(this.elementRef.nativeElement));

      return;
    }

    const user = this.user();
    const userId = `${user?.uid || ''}`.trim();

    if (!userId) {
      return;
    }

    const source = this.timelineNotes();
    const range = { startDate: day.dateKey, endDate: day.dateKey };
    const context = source?.();
    const report = context?.ownerUid === userId ? context.reportRange : undefined;
    const rangeKey = {};
    // The month sheet is destroyed when Material opens the day sheet. Retain its selected day's
    // range and the workspace signal until that sheet closes, independently of this tile's lifetime.
    report?.(rangeKey, range);

    const timelineNotes = computed(() => {
      const current = source?.();

      return current?.ownerUid === userId
        ? current.notes.filter(note => isTimelineNoteVisible(note) && timelineNoteOverlaps(note, range)) : [];
    });

    const subscriptions = new Subscription();
    const eventState = signal(this.eventState());
    const plansState = signal(this.plansState());
    const workoutCompletions = signal(this.workoutCompletions());

    const monthOptions = {
      view: 'month' as const,
      anchorDate: day.date,
      startOfWeek: user.settings?.unitSettings?.startOfTheWeek,
      locale: this.locale,
      now: this.today(),
    };

    const activities = computed(() => {
      const state = eventState();

      const currentDay = buildActivityCalendarViewModel(state.events, monthOptions).months
        .flatMap(month => month.days).find(candidate => candidate.dateKey === day.dateKey);

      return { status: state.status, day: currentDay ?? day };
    });

    const plannedWorkouts = computed(() => {
      const schedule = plansState().schedule;

      return schedule ? buildPlannedWorkoutCalendarOverlay(
        selectCalendarVisibleScheduledWorkouts(schedule), schedule.plans, schedule.state.activePlanId,
        workoutCompletions().map(completion => completion.workoutId), true, schedule.restDays,
      )[day.dateKey]?.entries ?? [] : [];
    });

    const release = () => {
      subscriptions.unsubscribe();
      report?.(rangeKey, null);
    };

    try {
      subscriptions.add(this.eventsSource().subscribe(state => eventState.set(state)));
      subscriptions.add(this.plansSource().subscribe(state => plansState.set(state)));
      subscriptions.add(this.completionsSource().subscribe(completions => workoutCompletions.set(completions)));

      const sheet = this.bottomSheet.open<CalendarDayDetailsComponent, CalendarDayDetailsData, CalendarDayDetailsResult>(CalendarDayDetailsComponent, {
        data: {
          day,
          userId,
          calendarReturn: { view: this.mode(), anchor: formatActivityCalendarDateParam(this.anchorDate()) },
          returnToDashboard: this.router.url.startsWith('/dashboard'),
          privateHealthEnabled: this.privateHealthEnabled(),
          planningEnabled: this.hasTrainingPlanningUIAccess(),
          timelineNotes,
          activities,
          locale: this.locale,
          unitSettings: user.settings?.unitSettings ?? null,
          summariesSettings: user.settings?.summariesSettings ?? null,
          plannedWorkouts: plannedWorkouts(),
          plannedWorkoutsSource: plannedWorkouts,
          plannedWorkoutsStatusSource: () => plansState().status,
          plannedWorkoutsCompleteSource: () => plansState().schedule?.workoutsComplete !== false,
          scheduleSource: () => this.users.user()?.uid === userId ? plansState().schedule : null,
          trainingImpact: this.trainingImpactState,
        },
      });

      sheet.afterDismissed().pipe(take(1), finalize(release)).subscribe(result => {
        const note = timelineNotes().find(note => note.id === result);

        if (note) source?.()?.select([note]);
      });
    } catch (error) {
      release();
      throw error;
    }
  }
}

function startOfCurrentMonth(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;
}
