import { TrainingGoalsService, type TrainingGoalsState } from '../../../services/training-goals.service';
import type { TrainingGoalV1 } from '@shared/training-goals';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { provideRouter } from '@angular/router';
import { Router } from '@angular/router';
import { ActivityTypes, AppThemes, DataDuration, DaysOfTheWeek, type EventInterface } from '@sports-alliance/sports-lib';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { AppUserService } from '../../../services/app.user.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import type { TimelineNote, TimelineNoteRange } from '@shared/timeline-notes';
import type { TimelineNoteChartContext } from '../../../helpers/timeline-notes-chart.helper';
import type { CalendarDayDetailsData } from '../calendar-day-details/calendar-day-details.component';
import type { WorkoutStructureV1 } from '@shared/planned-workout';
import { ActivityCalendarService } from '../../../services/activity-calendar.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { CalendarDayHealthService } from '../../../services/calendar-day-health.service';
import { TrainingWorkoutDuplicateService } from '../../../services/training-workout-duplicate.service';
import { ActivityCalendarTileComponent } from './activity-calendar-tile.component';
import { STANDALONE_WORKOUT_COLOR, trainingPlanAppearance } from '../../../helpers/training-plan-appearance.helper';
import { TrainingImpactService } from '../../../services/training-impact.service';
import { requireTestElement, queryTestElements } from '../../../test-support/dom-elements';

describe('ActivityCalendarTileComponent', () => {
  const planningUserUid = 'planning-user';

  const user = {
    uid: planningUserUid,
    settings: { unitSettings: { startOfTheWeek: DaysOfTheWeek.Monday } },
  };

  let watchEvents: ReturnType<typeof vi.fn>;
  let openBottomSheet: ReturnType<typeof vi.fn>;
  let watchSchedule: ReturnType<typeof vi.fn>;
  let watchWorkoutCompletions: ReturnType<typeof vi.fn>;
  let watchHealth: ReturnType<typeof vi.fn>;
  let haptics: { selection: ReturnType<typeof vi.fn> };
  let viewer: ReturnType<typeof signal<{ uid: string } | null>>;
  let viewer$: BehaviorSubject<{ uid: string } | null>;

  let dayDetailsNavigation: {
    restorationFor: ReturnType<typeof vi.fn>;
    consumeRestoration: ReturnType<typeof vi.fn>;
    prepareWorkoutDestination: ReturnType<typeof vi.fn>;
  };

  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    viewer = signal<{ uid: string } | null>(user);
    viewer$ = new BehaviorSubject<{ uid: string } | null>(user);
    watchEvents = vi.fn().mockReturnValue(of([createEvent()]));
    watchSchedule = vi.fn().mockReturnValue(of(emptySchedule()));
    watchWorkoutCompletions = vi.fn().mockReturnValue(of([]));
    watchHealth = vi.fn(() => of({ sessions: [], hrvSeries: [], derived: null, sleepError: false, hrvError: false, readinessError: false, recoveryError: false }));
    haptics = { selection: vi.fn() };
    openBottomSheet = vi.fn().mockReturnValue({ afterDismissed: () => of(undefined) });
    dayDetailsNavigation = {
      restorationFor: vi.fn().mockReturnValue(null),
      consumeRestoration: vi.fn().mockReturnValue(true),
      prepareWorkoutDestination: vi.fn().mockReturnValue(true),
    };
    await TestBed.configureTestingModule({
      imports: [ActivityCalendarTileComponent],
      providers: [
        { provide: TrainingGoalsService, useValue: { watch: () => of({ status: 'ready', goals: [] }), isOwner: () => false, open: vi.fn(), invalidateProgress: vi.fn() } },
        { provide: DayWorkoutService, useValue: { canGenerate: () => false, open: vi.fn() } },
        provideRouter([]),
        { provide: AppUserService, useValue: { user: viewer, user$: viewer$ } },
        { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
        { provide: AppHapticsService, useValue: haptics },
        { provide: AppEventColorService, useValue: {
          getActivityColor: vi.fn(), getColorForActivityTypeByActivityTypeGroup: vi.fn(),
        } },
        { provide: ActivityCalendarService, useValue: { watchEvents } },
        { provide: TrainingPlansService, useValue: { watchSchedule, watchCalendarSchedule: vi.fn(uid => watchSchedule(uid)), watchWorkoutCompletions } },
        { provide: CalendarDayHealthService, useValue: { watch: watchHealth } },
        { provide: TrainingImpactService, useValue: { watch: vi.fn(() => of({ status: 'private', formPoints: null })) } },
        { provide: TrainingWorkoutDuplicateService, useValue: { duplicate: vi.fn() } },
        { provide: CalendarDayDetailsNavigationService, useValue: dayDetailsNavigation },
      ],
    }).compileComponents();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('offers one owner-only Goals action alongside optional totals (day context: %s, totals: %s)', async (dayContext, showTotals) => {
    const goals = TestBed.inject(TrainingGoalsService);
    vi.spyOn(goals, 'isOwner').mockImplementation(uid => uid === viewer()?.uid);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', dayContext);
    fixture.componentRef.setInput('showPeriodTotals', showTotals);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('app-training-goals-button button') as NodeListOf<HTMLButtonElement>;
    expect(buttons).toHaveLength(1);
    expect(!!fixture.nativeElement.querySelector('.calendar-period-totals-strip')).toBe(showTotals);
    expect(buttons[0].getAttribute('aria-label')).toBe('Goals');

    if (dayContext) expect(buttons[0].closest('.activity-calendar-view-controls')).toBeTruthy();
    buttons[0].click(); fixture.detectChanges();
    expect(goals.open).toHaveBeenCalledExactlyOnceWith(planningUserUid);
    expect(haptics.selection).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('user', { ...user, uid: 'another-user' });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-training-goals-button button')).toBeNull();
  });

  it('keeps live goals, selected-day details and recorded totals together without extra reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 30, 12));
    const race = createGoal('race', 'Autumn race', '2026-10-30');

    const weekly: TrainingGoalV1 = { ...createGoal('weekly', 'Weekly consistency', '2026-10-01'),
      kind: 'ongoing', targetLocalDate: null, weeklyTarget: { kind: 'duration', value: 10800 } };

    const goalState = new BehaviorSubject<TrainingGoalsState>({ status: 'ready', goals: [race, weekly] });
    const goals = TestBed.inject(TrainingGoalsService);
    vi.spyOn(goals, 'isOwner').mockImplementation(uid => uid === viewer()?.uid);
    const watchGoals = vi.spyOn(goals, 'watch').mockReturnValue(goalState);

    const events = new BehaviorSubject([
      createEvent(new Date(2026, 8, 30), 'context'),
      createEvent(new Date(2026, 9, 1), 'first'),
      createEvent(new Date(2026, 9, 31), 'last'),
    ]);

    watchEvents.mockReturnValue(events);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-period-totals-strip')).toBeNull();
    expect(fixture.componentInstance.periodTotals()).toEqual([]);
    const selectedDayPanel = fixture.nativeElement.querySelector('app-calendar-day-context');

    const markers = () => Array.from(fixture.nativeElement.querySelectorAll('.activity-calendar-goal-name'))
      .map((element: Element) => element.textContent?.trim());

    expect(markers()).toEqual(['Weekly consistency', 'Autumn race']);
    expect(selectedDayPanel.querySelector('.goal-title')?.textContent).toBe('Autumn race');
    const readCount = watchEvents.mock.calls.length;
    const goalReadCount = watchGoals.mock.calls.length;
    fixture.componentRef.setInput('showPeriodTotals', true);
    fixture.detectChanges();

    const values = () => Array.from(fixture.nativeElement.querySelectorAll('.calendar-period-totals-strip dd'))
      .map((element: Element) => element.textContent?.trim());

    expect(values()).toEqual(['2', '2h', '--', '--', '--']);
    expect(fixture.nativeElement.querySelector('app-calendar-day-context')).toBe(selectedDayPanel);
    expect(watchEvents).toHaveBeenCalledTimes(readCount);
    const renamedRace = { ...race, name: 'Autumn 10K', revision: 2 };
    goalState.next({ status: 'ready', goals: [renamedRace, weekly] });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(markers()).toEqual(['Weekly consistency', 'Autumn 10K']);
    expect(selectedDayPanel.querySelector('.goal-title')?.textContent).toBe('Autumn 10K');
    expect(values()).toEqual(['2', '2h', '--', '--', '--']);
    expect(watchEvents).toHaveBeenCalledTimes(readCount);
    expect(haptics.selection).not.toHaveBeenCalled();
    requireTestElement(selectedDayPanel.querySelector('[aria-label="Edit goal Autumn 10K"]'), HTMLButtonElement).click();
    expect(goals.open).toHaveBeenCalledExactlyOnceWith(planningUserUid, undefined, renamedRace);
    expect(haptics.selection).toHaveBeenCalledOnce();
    const invalidationCount = vi.mocked(goals.invalidateProgress).mock.calls.length;
    events.next([...events.value, createEvent(new Date(2026, 9, 30), 'today')]);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['3', '3h', '--', '--', '--']);
    expect(markers()).toEqual(['Weekly consistency', 'Autumn 10K']);
    expect(goals.invalidateProgress).toHaveBeenCalledTimes(invalidationCount + 1);
    expect(watchEvents).toHaveBeenCalledTimes(readCount);
    fixture.componentInstance.selectView('30d');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['2', '2h', '--', '--', '--']);
    expect(markers()).toEqual(['Weekly consistency', 'Autumn 10K']);
    fixture.componentInstance.navigateMonth(-1);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['1', '1h', '--', '--', '--']);
    // Adjacent grid dates keep their goal markers but do not contribute to this period's totals.
    expect(markers()).toEqual(['Weekly consistency']);
    expect(fixture.nativeElement.querySelector('.activity-calendar-day--outside .activity-calendar-goal-name')?.textContent)
      .toBe('Weekly consistency');
    expect(fixture.componentInstance.calendarModel().periodLabel).not.toContain('30 Oct');
    fixture.componentInstance.navigateMonth(1);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['2', '2h', '--', '--', '--']);
    expect(markers()).toEqual(['Weekly consistency', 'Autumn 10K']);
    expect(fixture.nativeElement.querySelectorAll('app-training-goals-button button')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('app-calendar-day-context')).toBe(selectedDayPanel);
    expect(watchGoals).toHaveBeenCalledTimes(goalReadCount);
    vi.useRealTimers();
  });

  it('isolates goal and totals failures, recovers activity reads, and drops the old account data', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 30, 12));
    const race = createGoal('race', 'Autumn race', '2026-10-30');
    const goalState = new BehaviorSubject<TrainingGoalsState>({ status: 'loading', goals: [] });
    const goals = TestBed.inject(TrainingGoalsService);
    vi.spyOn(goals, 'isOwner').mockImplementation(uid => uid === viewer()?.uid);
    vi.spyOn(goals, 'watch').mockImplementation(uid => uid === user.uid ? goalState : of({ status: 'ready', goals: [] }));
    const pendingEvents = new Subject<EventInterface[]>();
    const retryEvents = new BehaviorSubject<EventInterface[]>([]);
    watchEvents.mockReturnValueOnce(pendingEvents).mockReturnValueOnce(retryEvents)
      .mockReturnValue(of([createEvent(new Date(2026, 9, 30), 'other-user-event')]));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.componentRef.setInput('showPeriodTotals', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    const values = () => Array.from(fixture.nativeElement.querySelectorAll('.calendar-period-totals-strip dd'))
      .map((element: Element) => element.textContent?.trim());

    expect(values()).toEqual(['--', '--', '--', '--', '--']);
    expect(fixture.nativeElement.querySelector('app-training-goals-day')?.textContent).toContain('Loading goals');

    pendingEvents.next([createEvent(new Date(2026, 9, 30))]);
    goalState.next({ status: 'error', goals: [] });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['1', '1h', '--', '--', '--']);
    expect(fixture.nativeElement.querySelector('app-training-goals-day')?.textContent).toContain('Goals are unavailable');
    expect(fixture.nativeElement.querySelector('app-training-goals-button button')).toBeTruthy();

    goalState.next({ status: 'ready', goals: [race] });
    pendingEvents.error(new Error('offline'));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['--', '--', '--', '--', '--']);
    expect(fixture.nativeElement.querySelector('.activity-calendar-goal-name')?.textContent).toBe('Autumn race');
    expect(fixture.nativeElement.querySelector('app-training-goals-day .goal-title')?.textContent).toBe('Autumn race');
    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Retry loading calendar"]'), HTMLButtonElement).click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['0', '0m', '0.0 m', '0 m', '--']);
    expect(fixture.nativeElement.querySelector('.activity-calendar-goal-name')?.textContent).toBe('Autumn race');
    expect(watchEvents).toHaveBeenCalledTimes(2);

    fixture.componentRef.setInput('user', { ...user, uid: 'another-user' });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['1', '1h', '--', '--', '--']);
    expect(fixture.nativeElement.querySelector('app-training-goals-button button')).toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar-goal-name')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-training-goals-day .goal-title')).toBeNull();
    goalState.next({ status: 'ready', goals: [{ ...race, name: 'Old account update' }] });
    retryEvents.next(['old-1', 'old-2', 'old-3'].map(id => createEvent(new Date(2026, 9, 30), id)));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(values()).toEqual(['1', '1h', '--', '--', '--']);
    expect(fixture.nativeElement.textContent).not.toContain('Old account update');
    expect(watchEvents).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('does not present unloaded or failed period totals as zero', async () => {
    const events = new Subject<EventInterface[]>();
    watchEvents.mockReturnValue(events.asObservable());
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showPeriodTotals', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const strip = requireTestElement(fixture.nativeElement.querySelector('.calendar-period-totals-strip'), HTMLElement);
    expect(strip.getAttribute('aria-busy')).toBe('true');
    expect(fixture.componentInstance.periodTotals().every(metric => metric.value === '--')).toBe(true);
    events.next([]);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.periodTotals()[0].value).toBe('0');
    expect(strip.getAttribute('aria-busy')).toBe('false');
    events.error(new Error('offline'));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.periodTotals().every(metric => metric.value === '--')).toBe(true);
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Calendar unavailable');
  });

  it('switches the visible Month / 30 days buttons once and disables them during a preference save', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const emitted = vi.spyOn(fixture.componentInstance.viewChange, 'emit');
    const buttons = queryTestElements(fixture.nativeElement, 'mat-button-toggle button', HTMLButtonElement);
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Month', '30 days']);
    expect(buttons.map(button => button.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(haptics.selection).not.toHaveBeenCalled();
    buttons[0].click(); fixture.detectChanges();
    expect(emitted).not.toHaveBeenCalled(); expect(haptics.selection).not.toHaveBeenCalled();
    buttons[1].click(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(emitted).toHaveBeenCalledExactlyOnceWith('30d');
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(buttons.map(button => button.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    fixture.componentRef.setInput('viewSaving', true); fixture.detectChanges();
    expect(buttons.every(button => button.disabled)).toBe(true);
    expect(fixture.nativeElement.querySelector('mat-button-toggle-group').getAttribute('aria-busy')).toBe('true');
    expect(fixture.nativeElement.querySelector('.activity-calendar-view-controls mat-spinner')).toBeNull();
    buttons[0].click();
    expect(emitted).toHaveBeenCalledTimes(1); expect(haptics.selection).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('view', '30d'); fixture.detectChanges();
    fixture.componentRef.setInput('view', 'month'); fixture.componentRef.setInput('viewSaving', false); fixture.detectChanges();
    expect(buttons.map(button => button.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(buttons.every(button => !button.disabled)).toBe(true);
    expect(fixture.nativeElement.querySelector('mat-button-toggle-group').getAttribute('aria-busy')).toBe('false');
    expect(haptics.selection).toHaveBeenCalledOnce();
  });

  it('hydrates the saved mode silently, pages exactly 30 local days, and resets on Today', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('view', '30d');
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedView()).toBe('30d');
    expect(haptics.selection).not.toHaveBeenCalled();
    const latest = fixture.componentInstance.calendarModel().months[0].days.filter(day => day.inPrimaryPeriod);
    expect(latest).toHaveLength(30);
    const selected = fixture.componentInstance.selectedDay()!.date;
    fixture.componentInstance.navigateMonth(-1);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const previous = new Date(selected); previous.setDate(previous.getDate() - 30);
    expect(fixture.componentInstance.selectedDay()!.date.getTime()).toBe(previous.getTime());
    const today = fixture.nativeElement.querySelector('.activity-calendar-view-actions button[aria-label="Go to today"]');

    expect(today).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-navigation [aria-label="Go to today"]')).toBeNull();
    today.click();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()!.isToday).toBe(true);
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.calendarModel().months[0].days.filter(day => day.inPrimaryPeriod).map(day => day.dateKey))
      .toEqual(latest.map(day => day.dateKey));
    expect(watchEvents.mock.calls.every(([, range]) => Math.round((range.endExclusiveMs - range.startMs) / 86400000) <= 42)).toBe(true);
  });

  it.each(['month', '30d'] as const)('keeps the untouched %s calendar on today when resuming after midnight', async view => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 8, 30, 23, 59));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('view', view);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    vi.setSystemTime(new Date(2026, 9, 1, 8));
    fixture.componentInstance.refreshCalendarDate();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe('2026-10-01');
    expect(fixture.componentInstance.selectedDay()?.isToday).toBe(true);
    expect(haptics.selection).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('keeps a deliberately selected historical day and its month on resume', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 8, 30, 23, 59));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    fixture.componentInstance.openDay(fixture.componentInstance.calendarModel().months[0].days.find(day => day.dateKey === '2026-09-16')!, false);
    fixture.detectChanges();
    const calls = watchEvents.mock.calls.length;
    vi.setSystemTime(new Date(2026, 9, 1, 8));
    fixture.componentInstance.refreshCalendarDate();
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.calendarModel().periodLabel).toContain('September');
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe('2026-09-16');
    expect(watchEvents).toHaveBeenCalledTimes(calls);
    vi.useRealTimers();
  });

  it('selects an adjoining date without changing the month or restarting the activity read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 1));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const before = fixture.componentInstance.calendarModel();
    const adjoining = before.months[0].days.find(day => !day.inPrimaryPeriod)!;
    fixture.componentInstance.openDay(adjoining, false);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe(adjoining.dateKey);
    expect(fixture.componentInstance.calendarModel().periodLabel).toBe(before.periodLabel);
    expect(watchEvents).toHaveBeenCalledOnce();
    fixture.componentInstance.selectView('30d');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedView()).toBe('30d');
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe(adjoining.dateKey);
    expect(haptics.selection).toHaveBeenCalledOnce();
    fixture.componentRef.setInput('view', '30d'); fixture.detectChanges();
    fixture.componentRef.setInput('view', 'month'); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.selectedView()).toBe('month');
    vi.useRealTimers();
  });

  it('restores a browsed 30-day period and selection without persisting its anchor', async () => {
    dayDetailsNavigation.restorationFor.mockReturnValue({ sourceUrl: '/', dateKey: '2026-08-03',
      calendarReturn: { view: '30d', anchor: '2026-08-15' } });
    dayDetailsNavigation.consumeRestoration.mockImplementation(() => { dayDetailsNavigation.restorationFor.mockReturnValue(null);

      return true; });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('view', '30d');
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe('2026-08-03');
    expect(fixture.componentInstance.calendarModel().months[0].days.filter(day => day.inPrimaryPeriod).at(-1)?.dateKey).toBe('2026-08-15');
    expect(fixture.componentInstance.selectedDayData()?.calendarReturn).toEqual({ view: '30d', anchor: '2026-08-15' });
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('loads the current month with its own query and renders compact concentric markers', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(watchEvents).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-progress')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.activity-calendar--compact')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.activity-calendar-marker-stage--concentric')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('Activity calendar');
  });

  it('keeps a selected day inline and offers one date-specific full-day link for the owner', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const day = fixture.componentInstance.calendarModel().months[0].days.find(candidate => candidate.inPrimaryPeriod && candidate.dateKey !== fixture.componentInstance.selectedDay()?.dateKey)!;
    const selectedDates: string[] = [];
    fixture.componentInstance.selectedDateKeyChange.subscribe(dateKey => selectedDates.push(dateKey));
    fixture.componentInstance.openDay(day);
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()?.dateKey).toBe(day.dateKey);
    expect(selectedDates).toEqual([day.dateKey]);
    expect(fixture.nativeElement.querySelector('.activity-calendar-day--selected')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-calendar-day-context')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-totals')).toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar--dashboard-context')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-header')).toBeNull();
    expect(fixture.nativeElement.querySelector('mat-button-toggle-group')?.getAttribute('aria-label')).toBe('Calendar view');
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile')?.getAttribute('aria-label')).toBe('Calendar');
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-navigation > span')?.textContent.trim())
      .toBe(fixture.componentInstance.calendarModel().periodLabel);
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile > .activity-calendar-tile-navigation')).toBeTruthy();
    const fullDayLink = fixture.nativeElement.querySelector('a[aria-label="Open selected day page"]');
    expect(fullDayLink?.getAttribute('href')).toBe(`/calendar/day/${day.dateKey}?from=dashboard&calendarView=month&calendarAnchor=${fixture.componentInstance.selectedDayData()!.calendarReturn!.anchor}`);
    expect(openBottomSheet).not.toHaveBeenCalled();
    fixture.componentRef.setInput('privateHealthEnabled', false); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[aria-label="Open selected day page"]')).toBeNull();
  });

  it('hides absent notes in the day preview but reports note load errors', async () => {
    const notesStatus = signal<'loading' | 'ready' | 'error'>('loading');
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.componentRef.setInput('timelineNotesStatus', notesStatus);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const noteGroup = () => fixture.nativeElement.querySelector('[aria-label="Timeline notes on selected day"]')?.textContent as string | undefined;
    expect(noteGroup()).toBeUndefined();
    notesStatus.set('error'); fixture.detectChanges();
    expect(noteGroup()).toContain('Timeline notes could not be loaded.');
    notesStatus.set('ready'); fixture.detectChanges();
    expect(noteGroup()).toBeUndefined();
  });

  it('shows only populated day preview groups when a day has a planned workout but no activity', async () => {
    const plannedDate = currentLocalDate(2);
    watchEvents.mockReturnValue(of([]));
    watchSchedule.mockReturnValue(of(scheduleForDate(plannedDate)));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const day = fixture.componentInstance.calendarModel().months[0].days.find(candidate => candidate.dateKey === plannedDate)!;
    fixture.componentInstance.openDay(day);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Timeline notes on selected day"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned workouts on selected day"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-preview-add')).toBeTruthy();
  });

  it('uses Calm month only for the inline tile and returns to today with one haptic tap', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.activity-calendar--calm-month')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.activity-calendar-calm-legend')).toBeTruthy();
    expect(haptics.selection).not.toHaveBeenCalled();
    fixture.componentInstance.navigateMonth(-1);
    fixture.detectChanges();
    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Go to today"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedDay()?.isToday).toBe(true);
    expect(haptics.selection).toHaveBeenCalledOnce();
  });

  it('reads past day health without repeating Today health at the start of a month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    expect(fixture.componentInstance.selectedDay()?.isToday).toBe(true);
    expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeNull();
    expect(watchHealth).not.toHaveBeenCalled();

    const futureDay = fixture.componentInstance.calendarModel().months[0].days
      .find(day => day.dateKey === '2026-12-02')!;

    fixture.componentInstance.openDay(futureDay, false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeNull();
    expect(watchHealth).not.toHaveBeenCalled();

    fixture.componentInstance.navigateMonth(-1);
    fixture.detectChanges();

    const earlierDay = fixture.componentInstance.calendarModel().months[0].days
      .find(day => day.dateKey === '2026-11-30')!;

    fixture.componentInstance.openDay(earlierDay, false);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeTruthy();
    expect(watchHealth).toHaveBeenLastCalledWith(user.uid, earlierDay.dateKey, expect.any(Number), expect.any(AbortSignal));
  });

  it('shows every planned workout in the scrollable dashboard day panel', async () => {
    const dateKey = currentLocalDate(2);
    const schedule = scheduleForDate(dateKey);
    const structure = schedule.workouts[0].structure;
    watchSchedule.mockReturnValue(of({ ...schedule, workouts: [
      ...schedule.workouts,
      plannedWorkout('extra-standalone-1', null, dateKey, structure),
      plannedWorkout('extra-standalone-2', null, dateKey, structure),
    ] }));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    const day = fixture.componentInstance.calendarModel().months[0].days.find(candidate => candidate.dateKey === dateKey)!;
    fixture.componentInstance.openDay(day);
    fixture.detectChanges();

    expect(fixture.componentInstance.selectedDayPlanned()).toHaveLength(4);
    expect(fixture.nativeElement.querySelectorAll('.calendar-day-context-preview-plan')).toHaveLength(4);
    expect(fixture.nativeElement.textContent).not.toContain('more on the full day');
    expect(fixture.nativeElement.querySelector('a[aria-label="Open selected day page"]')?.getAttribute('href'))
      .toBe(`/calendar/day/${dateKey}?from=dashboard&calendarView=month&calendarAnchor=${fixture.componentInstance.selectedDayData()!.calendarReturn!.anchor}`);
  });

  it('restores the inline selected date while its month activities are still loading', async () => {
    const dateKey = currentLocalDate(1);
    const pendingEvents = new Subject<EventInterface[]>();
    watchEvents.mockReturnValue(pendingEvents.asObservable());
    dayDetailsNavigation.restorationFor.mockReturnValue({ sourceUrl: '/', dateKey });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges();

    expect(fixture.componentInstance.eventState().status).toBe('loading');
    expect(fixture.componentInstance.selectedDateKey()).toBe(dateKey);
    expect(dayDetailsNavigation.consumeRestoration).not.toHaveBeenCalled();

    pendingEvents.next([]);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(dayDetailsNavigation.consumeRestoration).toHaveBeenCalled();
  });

  it('opens an initial Today-sheet day even if its activities are still loading', async () => {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() - 1, 5);
    const dateKey = [target.getFullYear(), `${target.getMonth() + 1}`.padStart(2, '0'), '05'].join('-');
    const pendingEvents = new Subject<EventInterface[]>();
    watchEvents.mockReturnValue(pendingEvents.asObservable());
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    const componentBottomSheet = (fixture.componentInstance as unknown as { bottomSheet: MatBottomSheet }).bottomSheet;
    vi.spyOn(componentBottomSheet, 'open').mockImplementation(openBottomSheet);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('initialDateKey', dateKey);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    expect(openBottomSheet).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({ day: expect.objectContaining({ dateKey }) }),
    }));
    expect(openBottomSheet).toHaveBeenCalledOnce();
  });

  it('restores the mini-calendar period when the selected day adjoins its month', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    vi.spyOn((fixture.componentInstance as unknown as { bottomSheet: MatBottomSheet }).bottomSheet, 'open')
      .mockImplementation(openBottomSheet);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('initialDateKey', '2026-09-28');
    fixture.componentRef.setInput('initialPeriodContext', { view: 'month', anchor: '2026-10-01' });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.calendarModel().periodLabel).toContain('October');
    expect(openBottomSheet).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({ day: expect.objectContaining({ dateKey: '2026-09-28' }),
        calendarReturn: { view: 'month', anchor: '2026-10-01' } }),
    }));
  });

  it('leaves Today-sheet restoration for the dashboard owner to reopen', async () => {
    dayDetailsNavigation.restorationFor.mockReturnValue({ sourceUrl: '/', dateKey: currentLocalDate(1), surface: 'today-sheet' });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();

    expect(dayDetailsNavigation.consumeRestoration).not.toHaveBeenCalled();
    expect(fixture.componentInstance.selectedDateKey()).toBe(currentLocalDate(new Date().getDate()));
  });

  it.each([false, true])('keeps the selected day when its navigation-only sheet closes (navigation: %s)', async showNavigation => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showNavigation', showNavigation);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const selectedDate = fixture.componentInstance.selectedDateKey();
    fixture.componentInstance.openDay(fixture.componentInstance.calendarModel().months[0].days[5]);
    expect(dayDetailsNavigation.prepareWorkoutDestination).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(fixture.componentInstance.selectedDateKey()).toBe(selectedDate);
  });

  it.each([false, true])('hides planning for a different displayed account (mini calendar: %s)', async showNavigation => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    watchSchedule.mockReturnValue(of(scheduleForDate(currentLocalDate(2))));
    fixture.componentRef.setInput('user', { ...user, uid: 'another-user' });
    fixture.componentRef.setInput('showNavigation', showNavigation);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(watchSchedule).not.toHaveBeenCalled();
    expect(watchEvents).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.plannedWorkoutsByDate()).toEqual({});
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(watchSchedule).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeTruthy();
    fixture.componentRef.setInput('user', null);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.plannedWorkoutsByDate()).toEqual({});
    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeNull();
  });

  it.each([null, { uid: 'another-user' }])('hides planning for live viewer %s while the popup retains its original user input', async currentViewer => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    const schedule$ = new BehaviorSubject(scheduleForDate(currentLocalDate(2)));
    watchSchedule.mockReturnValue(schedule$);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showNavigation', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeTruthy();
    expect(schedule$.observed).toBe(true);
    viewer.set(currentViewer); viewer$.next(currentViewer);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.user()).toBe(user);
    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label*="planned workout"]')).toBeNull();
    expect(schedule$.observed).toBe(false);
    expect(watchSchedule).toHaveBeenCalledOnce();
  });

  it('stops the retained day-sheet planning listener on sign-out after the tile is destroyed', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    const dateKey = currentLocalDate(2);
    const schedule$ = new BehaviorSubject(scheduleForDate(dateKey));
    const dismissed$ = new Subject<string>();
    watchSchedule.mockReturnValue(schedule$);
    openBottomSheet.mockReturnValue({ afterDismissed: () => dismissed$ });
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const day = fixture.componentInstance.calendarModel().months.flatMap(month => month.days).find(day => day.dateKey === dateKey)!;
    fixture.componentInstance.openDay(day);
    const data = openBottomSheet.mock.calls[0][1].data as CalendarDayDetailsData;
    expect(data.plannedWorkoutsSource?.()).not.toHaveLength(0);
    fixture.destroy();
    expect(schedule$.observed).toBe(true);
    viewer.set(null); viewer$.next(null);
    expect(schedule$.observed).toBe(false);
    expect(data.plannedWorkoutsSource?.()).toEqual([]);
    schedule$.next(scheduleForDate(dateKey));
    expect(data.plannedWorkoutsSource?.()).toEqual([]);
    dismissed$.next(''); dismissed$.complete();
  });

  it('opens the shared day details sheet from an activity day', async () => {
    vi.spyOn(TestBed.inject(Router), 'url', 'get').mockReturnValue('/dashboard');
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const componentBottomSheet = (fixture.componentInstance as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;

    vi.spyOn(componentBottomSheet, 'open').mockImplementation(openBottomSheet);
    requireTestElement(fixture.nativeElement.querySelector('.activity-calendar-day-button'), HTMLButtonElement).click();

    expect(openBottomSheet).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({
        userId: planningUserUid,
        returnToDashboard: true,
        unitSettings: user.settings.unitSettings,
      }),
    }));
  });

  it.each([false, true])('keeps note-only days live after the tile / month popup is destroyed (navigation: %s)', async showNavigation => {
    const note: TimelineNote = { id: 'a'.repeat(64), title: 'Trip', category: 'travel', color: 'purple', startDate: currentLocalDate(2), endDate: currentLocalDate(2), timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
    const ranges = new Map<object, TimelineNoteRange>();
    const reportRange = vi.fn((key, range) => range ? ranges.set(key, range) : ranges.delete(key));
    const select = vi.fn();
    const source = signal<TimelineNoteChartContext | null>({ ownerUid: user.uid, notes: [note], select, reportRange });
    const dismissed$ = new Subject<string>();
    openBottomSheet.mockReturnValue({ afterDismissed: () => dismissed$ });
    watchEvents.mockReturnValue(of([]));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showNavigation', showNavigation);
    fixture.componentRef.setInput('timelineNotes', source);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const calendarRange = [...ranges.values()][0];
    expect(calendarRange.startDate <= note.startDate && calendarRange.endDate >= note.endDate!).toBe(true);
    const button = requireTestElement(fixture.nativeElement.querySelector('[aria-label*="1 Timeline note"]'), HTMLButtonElement);
    expect(button.querySelector('.activity-calendar-note-indicator')?.textContent).toBe('flight');
    expect(fixture.nativeElement.querySelector('.activity-calendar-marker')).toBeNull();
    button.click();
    const data = openBottomSheet.mock.calls[0][1].data as CalendarDayDetailsData;
    expect(data.timelineNotes?.()).toEqual([note]);
    fixture.destroy();
    expect([...ranges.values()]).toEqual([{ startDate: note.startDate, endDate: note.endDate }]);
    const edited = { ...note, title: 'Changed trip', revision: 2 };
    source.set({ ...source()!, notes: [edited] });
    expect(data.timelineNotes?.()).toEqual([edited]);
    dismissed$.next(note.id); dismissed$.complete();
    expect(select).toHaveBeenCalledExactlyOnceWith([edited]);
    expect(ranges.size).toBe(0);
  });

  it.each([false, true])('finishes loading a note day after its tile / month popup closes without duplicate queries (navigation: %s)', async showNavigation => {
    const dateKey = currentLocalDate(2);
    const events$ = new Subject<EventInterface[]>();
    const plans$ = new Subject<CurrentTrainingScheduleV1>();
    const dismissed$ = new Subject<string>();
    const note: TimelineNote = { id: 'a'.repeat(64), title: 'Rest day', category: 'other', startDate: dateKey, endDate: dateKey, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
    watchEvents.mockReturnValue(events$);
    watchSchedule.mockReturnValue(plans$);
    openBottomSheet.mockReturnValue({ afterDismissed: () => dismissed$ });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showNavigation', showNavigation);
    fixture.componentRef.setInput('timelineNotes', signal({ ownerUid: user.uid, notes: [note], select: vi.fn(), reportRange: vi.fn() }));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    requireTestElement(fixture.nativeElement.querySelector('[aria-label*="1 Timeline note"]'), HTMLButtonElement).click();
    const data = openBottomSheet.mock.calls[0][1].data as CalendarDayDetailsData;
    expect(data.timelineNotes?.()).toEqual([note]);
    expect(data.activities?.().status).toBe('loading');
    expect(data.plannedWorkoutsStatusSource?.()).toBe('loading');
    expect(watchEvents).toHaveBeenCalledOnce();
    expect(watchSchedule).toHaveBeenCalledOnce();
    expect(events$.observers).toHaveLength(1);
    expect(plans$.observers).toHaveLength(1);
    fixture.destroy();
    expect(events$.observed).toBe(true);
    expect(plans$.observed).toBe(true);
    const now = new Date();
    const event = createEvent(new Date(now.getFullYear(), now.getMonth(), 2, 8));
    events$.next([event]);
    plans$.next(scheduleForDate(dateKey));
    expect(data.activities?.()).toMatchObject({ status: 'ready', day: { dateKey, events: [event], eventCount: 1 } });
    expect(data.plannedWorkoutsStatusSource?.()).toBe('ready');
    expect(data.plannedWorkoutsSource?.().map(entry => entry.workout.id)).toEqual(['active-workout', 'standalone-workout']);
    dismissed$.next(undefined); dismissed$.complete();
    expect(events$.observed).toBe(false);
    expect(plans$.observed).toBe(false);
  });

  it('preserves activity and schedule failures in note day details instead of reporting empty results', async () => {
    const events$ = new Subject<EventInterface[]>();
    watchEvents.mockReturnValue(events$);
    watchSchedule.mockReturnValue(throwError(() => new Error('offline')));
    const dismissed$ = new Subject<string>();
    openBottomSheet.mockReturnValue({ afterDismissed: () => dismissed$ });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges(); await fixture.whenStable();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const day = fixture.componentInstance.calendarModel().months[0].days.find(day => day.dateKey === currentLocalDate(2))!;
    fixture.componentInstance.openDay(day);
    const data = openBottomSheet.mock.calls[0][1].data as CalendarDayDetailsData;
    expect(data.activities?.().status).toBe('loading');
    expect(data.plannedWorkoutsStatusSource?.()).toBe('error');
    fixture.destroy();
    events$.error(new Error('offline'));
    expect(data.activities?.().status).toBe('error');
    dismissed$.next(undefined); dismissed$.complete();
  });

  it('releases the selected day range and retained subscriptions if opening the sheet fails', async () => {
    const events$ = new Subject<EventInterface[]>();
    const plans$ = new Subject<CurrentTrainingScheduleV1>();
    const ranges = new Map<object, TimelineNoteRange>();
    const reportRange = (key: object, range: TimelineNoteRange | null) => range ? ranges.set(key, range) : ranges.delete(key);
    watchEvents.mockReturnValue(events$); watchSchedule.mockReturnValue(plans$);
    openBottomSheet.mockImplementation(() => { throw new Error('Sheet could not open'); });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('timelineNotes', signal({ ownerUid: user.uid, notes: [], select: vi.fn(), reportRange }));
    fixture.detectChanges(); await fixture.whenStable();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const day = fixture.componentInstance.calendarModel().months[0].days.find(day => day.dateKey === currentLocalDate(2))!;
    expect(() => fixture.componentInstance.openDay(day)).toThrow('Sheet could not open');
    expect(ranges.size).toBe(1); // Only the mounted calendar remains registered.
    fixture.destroy();
    expect(ranges.size).toBe(0);
    expect(events$.observed).toBe(false);
    expect(plans$.observed).toBe(false);
  });

  it('clears private notes on visibility/account changes and rejects a stale day selection', async () => {
    const note: TimelineNote = { id: 'a'.repeat(64), title: 'Private', category: 'other', startDate: currentLocalDate(2), endDate: currentLocalDate(2), timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
    const select = vi.fn();
    const source = signal<TimelineNoteChartContext | null>({ ownerUid: 'another-owner', notes: [note], select, reportRange: vi.fn() });
    const dismissed$ = new Subject<string>();
    openBottomSheet.mockReturnValue({ afterDismissed: () => dismissed$ });
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('timelineNotes', source);
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.notesByDate().size).toBe(0);
    source.set({ ...source()!, ownerUid: user.uid }); fixture.detectChanges();
    vi.spyOn(fixture.debugElement.injector.get(MatBottomSheet), 'open').mockImplementation(openBottomSheet);
    const day = fixture.componentInstance.calendarModel().months[0].days.find(day => day.dateKey === note.startDate)!;
    fixture.componentInstance.openDay(day);
    const data = openBottomSheet.mock.calls[0][1].data as CalendarDayDetailsData;
    source.set({ ...source()!, notes: [{ ...note, showOnCharts: false }] });
    expect(data.timelineNotes?.()).toEqual([]);
    expect(fixture.componentInstance.notesByDate().size).toBe(0);
    source.set({ ...source()!, ownerUid: 'another-owner', notes: [note] });
    expect(data.timelineNotes?.()).toEqual([]);
    dismissed$.next(note.id); dismissed$.complete();
    expect(select).not.toHaveBeenCalled();
  });

  it('updates the registered month while notes remain usable when activities fail', async () => {
    const note: TimelineNote = { id: 'a'.repeat(64), title: 'Travel', category: 'travel', startDate: currentLocalDate(2), endDate: currentLocalDate(2), timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
    const reportRange = vi.fn();
    const source = signal<TimelineNoteChartContext | null>({ ownerUid: user.uid, notes: [note], select: vi.fn(), reportRange });
    watchEvents.mockReturnValue(throwError(() => new Error('offline')));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user); fixture.componentRef.setInput('timelineNotes', source);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label*="1 Timeline note"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Calendar unavailable');
    const firstRange = reportRange.mock.calls.at(-1)?.[1];
    fixture.componentInstance.navigateMonth(-1); fixture.detectChanges(); await fixture.whenStable();
    expect(reportRange.mock.calls.at(-1)?.[1].startDate < firstRange.startDate).toBe(true);
    fixture.destroy();
    expect(reportRange).toHaveBeenLastCalledWith(fixture.componentInstance, null);
  });

  it.each(['month', '30d'] as const)('updates calendar-only rest days live in the dashboard %s grid and day preview', async view => {
    const localDate = currentLocalDate(new Date().getDate());
    const schedule = new BehaviorSubject<CurrentTrainingScheduleV1>({ ...emptySchedule(), restDays: [] });
    watchSchedule.mockReturnValue(schedule);
    watchEvents.mockReturnValue(of([]));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('view', view);
    fixture.componentRef.setInput('dayContextEnabled', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.planned-rest-day-marker')).toBeNull();

    schedule.next({ ...emptySchedule(), restDays: [{ schemaVersion: 1, localDate, isRestDay: true, revision: 1 }] });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const cell = requireTestElement(fixture.nativeElement.querySelector('[aria-label*="Rest day, Calendar"]'), HTMLElement);
    expect(cell.querySelector('.planned-rest-day-marker')).toBeTruthy();
    expect(cell.querySelector('.activity-calendar-workout-preview--rest')?.textContent).toBe('Rest day');
    expect(fixture.nativeElement.querySelector('.activity-calendar-calm-legend-rest')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')?.textContent).toContain('Rest day');

    schedule.next({ ...emptySchedule(), restDays: [{ schemaVersion: 1, localDate, isRestDay: false, revision: 2 }] });
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.planned-rest-day-marker')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar-calm-legend-rest')).toBeNull();
    expect(watchSchedule).toHaveBeenCalledOnce();
    expect(watchEvents).toHaveBeenCalledOnce();
    expect(haptics.selection).not.toHaveBeenCalled();
  });

  it('shows active-plan and standalone workouts and passes them to empty-day details', async () => {
    const plannedDate = currentLocalDate(2);
    watchSchedule.mockReturnValue(of(scheduleForDate(plannedDate)));
    watchWorkoutCompletions.mockReturnValue(of([{ workoutId: 'active-workout' }]));
    watchEvents.mockReturnValue(of([]));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const componentBottomSheet = (fixture.componentInstance as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;

    const componentOpen = vi.spyOn(componentBottomSheet, 'open').mockImplementation(openBottomSheet);

    const day = fixture.componentInstance.calendarModel().months[0].days
      .find(candidate => candidate.dateKey === plannedDate)!;

    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeTruthy();
    fixture.componentInstance.openDay(day);

    const plannedWorkouts = (componentOpen.mock.calls[0][1] as {
      data: { plannedWorkouts: Array<{ workout: { id: string }; completed?: boolean }> };
    }).data.plannedWorkouts;

    expect(plannedWorkouts.map(entry => entry.workout.id)).toEqual(['active-workout', 'standalone-workout']);
    expect(plannedWorkouts.find(entry => entry.workout.id === 'active-workout')?.completed).toBe(true);
    expect(fixture.nativeElement.querySelector('.planned-workout-marker--completed')?.textContent?.trim()).toBe('task_alt');
  });

  it.each([false, true])('updates saved plan colors in the tile / Today picker (navigation: %s) without changing activities', async showNavigation => {
    const plannedDate = currentLocalDate(2);
    const schedule = scheduleForDate(plannedDate);
    const scheduleChanges = new BehaviorSubject(schedule);
    watchSchedule.mockReturnValue(scheduleChanges);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showNavigation', showNavigation);
    fixture.componentRef.setInput('showHeading', !showNavigation);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const originalModel = fixture.componentInstance.calendarModel();
    const activity = requireTestElement(fixture.nativeElement.querySelector('.activity-calendar-marker'), HTMLElement);
    const originalActivityStyle = activity.getAttribute('style');
    const colors = () => fixture.componentInstance.plannedWorkoutsByDate()[plannedDate].visibleEntries.map(entry => entry.color);
    expect(colors()).toEqual([trainingPlanAppearance(null).color, STANDALONE_WORKOUT_COLOR]);

    scheduleChanges.next({ ...schedule, plans: schedule.plans.map(plan => ({ ...plan, color: 'purple' as const })) });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(colors()).toEqual([trainingPlanAppearance({ color: 'purple' }).color, STANDALONE_WORKOUT_COLOR]);
    expect(fixture.nativeElement.querySelectorAll('.planned-workout-markers mat-icon')).toHaveLength(2);
    expect(fixture.componentInstance.calendarModel()).toBe(originalModel);
    expect(activity.getAttribute('style')).toBe(originalActivityStyle);
    expect(watchEvents).toHaveBeenCalledOnce();
  });

  it('pages the compact month picker without rendering the tile heading', async () => {
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.componentRef.setInput('showHeading', false);
    fixture.componentRef.setInput('showNavigation', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const initialPeriod = fixture.componentInstance.calendarModel().periodLabel;
    const previousMonth = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Previous month"]'), HTMLButtonElement);
    expect(fixture.nativeElement.querySelector('#activity-calendar-tile-title')).toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-navigation')?.textContent).toContain(initialPeriod);

    previousMonth.click();
    fixture.detectChanges();

    expect(watchEvents).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.calendarModel().periodLabel).not.toBe(initialPeriod);
  });

  it('shows a retry action when the month query fails', async () => {
    watchEvents.mockReturnValue(throwError(() => new Error('offline')));
    watchSchedule.mockReturnValue(of(scheduleForDate(currentLocalDate(2))));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Calendar unavailable');
    expect(fixture.nativeElement.querySelector('.activity-calendar-day-button')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.planned-workout-markers')).toBeTruthy();
    expect(fixture.nativeElement.textContent).not.toContain('No completed activities this month');
  });

  it('shows the empty state when query results only belong to an adjacent month', async () => {
    const now = new Date();
    watchEvents.mockReturnValue(of([createEvent(new Date(now.getFullYear(), now.getMonth() + 1, 1, 8))]));
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No completed activities this month');
    expect(fixture.nativeElement.querySelector('.activity-calendar-day-button')).toBeTruthy();
  });

  it('refreshes the today marker without re-querying during the same month', () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date(2026, 7, 3, 10));
      watchEvents.mockReturnValue(of([createEvent(new Date(2026, 7, 3, 8))]));
      const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
      fixture.componentRef.setInput('user', user);
      fixture.detectChanges();

      vi.setSystemTime(new Date(2026, 7, 4, 10));
      fixture.componentInstance.refreshCalendarDate();

      expect(fixture.componentInstance.calendarModel().months[0].days
        .find(day => day.dateKey === '2026-08-04')?.isToday).toBe(true);
      expect(watchEvents).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('extends ongoing notes to today when a background tab returns after midnight', () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');

    try {
      vi.setSystemTime(new Date(2026, 8, 11, 12));
      const note: TimelineNote = { id: 'a'.repeat(64), title: 'Rest', category: 'other', startDate: '2026-09-11', endDate: null, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
      const fixture = TestBed.createComponent(ActivityCalendarTileComponent);
      fixture.componentRef.setInput('user', user);
      fixture.componentRef.setInput('timelineNotes', signal({ ownerUid: user.uid, notes: [note], select: vi.fn(), reportRange: vi.fn() }));
      fixture.detectChanges();
      expect(fixture.componentInstance.notesByDate().has('2026-09-11')).toBe(true);
      expect(fixture.componentInstance.notesByDate().has('2026-09-12')).toBe(false);
      vi.setSystemTime(new Date(2026, 8, 12, 12));
      visibility.mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange'));
      expect(fixture.componentInstance.notesByDate().has('2026-09-12')).toBe(false);
      visibility.mockReturnValue('visible'); document.dispatchEvent(new Event('visibilitychange'));
      expect(fixture.componentInstance.notesByDate().has('2026-09-12')).toBe(true);
      expect(fixture.componentInstance.notesByDate().has('2026-09-13')).toBe(false);
      fixture.destroy();
    } finally { visibility.mockRestore(); vi.useRealTimers(); }
  });

  it('reopens day details after returning from an event route', async () => {
    const now = new Date();

    const dateKey = [
      now.getFullYear(),
      `${now.getMonth() + 1}`.padStart(2, '0'),
      `${Math.max(1, now.getDate())}`.padStart(2, '0'),
    ].join('-');

    const restoration = { sourceUrl: '/', dateKey };
    dayDetailsNavigation.restorationFor.mockReturnValue(restoration);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);

    const componentBottomSheet = (fixture.componentInstance as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;

    vi.spyOn(componentBottomSheet, 'open').mockImplementation(openBottomSheet);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(dayDetailsNavigation.consumeRestoration).toHaveBeenCalledWith(restoration);
    expect(openBottomSheet).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({ day: expect.objectContaining({ dateKey }) }),
    }));
  });

  it('waits for a deleted event to leave the live day before restoring its remaining activities', async () => {
    const now = new Date();
    const eventDate = new Date(now.getFullYear(), now.getMonth(), Math.max(1, now.getDate()), 8);

    const dateKey = [
      eventDate.getFullYear(),
      `${eventDate.getMonth() + 1}`.padStart(2, '0'),
      `${eventDate.getDate()}`.padStart(2, '0'),
    ].join('-');

    const deletedEvent = createEvent(eventDate, 'event-1');
    const remainingEvent = createEvent(new Date(eventDate.getTime() + 60 * 60 * 1000), 'event-2');
    const events = new BehaviorSubject<EventInterface[]>([deletedEvent, remainingEvent]);
    watchEvents.mockReturnValue(events.asObservable());
    const restoration = { sourceUrl: '/', dateKey, deletedEventId: 'event-1' };
    dayDetailsNavigation.restorationFor.mockReturnValue(restoration);
    const fixture = TestBed.createComponent(ActivityCalendarTileComponent);

    const componentBottomSheet = (fixture.componentInstance as unknown as {
      bottomSheet: MatBottomSheet;
    }).bottomSheet;

    vi.spyOn(componentBottomSheet, 'open').mockImplementation(openBottomSheet);
    fixture.componentRef.setInput('user', user);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dayDetailsNavigation.consumeRestoration).not.toHaveBeenCalled();
    expect(openBottomSheet).not.toHaveBeenCalled();

    events.next([remainingEvent]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(dayDetailsNavigation.consumeRestoration).toHaveBeenCalledWith(restoration);
    expect(openBottomSheet).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
      data: expect.objectContaining({
        day: expect.objectContaining({ events: [remainingEvent] }),
      }),
    }));
  });

  it('constrains the compact grid to the tile content area', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/activity-calendar-tile/activity-calendar-tile.component.scss'),
      'utf8',
    );

    const gridRule = styles.match(/app-activity-calendar-grid\s*\{([^}]*)\}/)?.[1];

    expect(gridRule).toContain('min-height: 0;');
    expect(gridRule).toContain('flex: 1 1 0;');
    expect(gridRule).toContain('overflow: hidden;');
  });
});

function emptySchedule(): CurrentTrainingScheduleV1 {
  return {
    state: { schemaVersion: 1, activePlanId: null, revision: 0, currentWorkoutCount: 0, updatedAtMs: 0 },
    plans: [],
    workouts: [],
  };
}

function scheduleForDate(localDate: string): CurrentTrainingScheduleV1 {
  const rangeStart = currentLocalDate(1);
  const rangeEnd = currentLocalDate(28);

  const structure = {
    version: 1 as const,
    sport: ActivityTypes.Running,
    nodes: [{
      kind: 'step' as const,
      id: 'steady',
      purpose: 'work' as const,
      ending: { kind: 'time' as const, seconds: 1800 },
      targets: [],
    }],
  };

  return {
    state: { schemaVersion: 1, activePlanId: 'active-plan', revision: 1, currentWorkoutCount: 3, updatedAtMs: 1 },
    plans: [
      {
        schemaVersion: 1,
        id: 'active-plan',
        name: 'Active build',
        lifecycle: 'active',
        startLocalDate: rangeStart,
        endLocalDate: rangeEnd,
        revision: 1,
        lastCheckpointRevision: 1,
        workoutCount: 1,
        createdAtMs: 1,
        updatedAtMs: 1,
      },
      {
        schemaVersion: 1,
        id: 'inactive-plan',
        name: 'Paused build',
        lifecycle: 'paused',
        startLocalDate: rangeStart,
        endLocalDate: rangeEnd,
        revision: 1,
        lastCheckpointRevision: 1,
        workoutCount: 1,
        createdAtMs: 2,
        updatedAtMs: 2,
      },
    ],
    workouts: [
      plannedWorkout('active-workout', 'active-plan', localDate, structure),
      plannedWorkout('standalone-workout', null, localDate, structure),
      plannedWorkout('inactive-workout', 'inactive-plan', localDate, structure),
    ],
  };
}

function plannedWorkout(
  id: string,
  planId: string | null,
  localDate: string,
  structure: WorkoutStructureV1,
) {
  return {
    schemaVersion: 1 as const,
    id,
    planId,
    localDate,
    lifecycle: 'planned' as const,
    title: id,
    structure,
    revision: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

function currentLocalDate(day: number): string {
  const now = new Date();

  return [now.getFullYear(), `${now.getMonth() + 1}`.padStart(2, '0'), `${day}`.padStart(2, '0')].join('-');
}

function createGoal(id: string, name: string, targetLocalDate: string): TrainingGoalV1 {
  return { schemaVersion: 1, id, name, kind: 'event', lifecycle: 'active', priority: 'normal',
    startLocalDate: '2026-10-01', targetLocalDate, sportScope: 'all', sport: null, objective: '',
    planId: null, weeklyTarget: null, revision: 1, createdAtMs: 1, updatedAtMs: 1 };
}

function createEvent(startDate?: Date, eventId = 'event-1'): EventInterface {
  const now = new Date();

  return {
    name: 'Morning run',
    startDate: startDate || new Date(now.getFullYear(), now.getMonth(), Math.max(1, now.getDate()), 8),
    getID: () => eventId,
    getActivityTypesAsArray: () => [ActivityTypes.Running],
    getActivityTypesAsString: () => 'Running',
    getStat: (type: string) => type === DataDuration.type ? { getValue: () => 3600 } : null,
  } as unknown as EventInterface;
}
