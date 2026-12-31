import { TrainingGoalsService, type TrainingGoalsState } from '../../../services/training-goals.service';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { signal } from '@angular/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ActivityTypes, AppThemes, DistanceUnits, type EventInterface } from '@sports-alliance/sports-lib';
import { buildTrainingLoadPoints } from '@shared/training-load';
import { normalizeUserUnitSettings } from '@shared/unit-aware-display';
import type { TimelineNote } from '@shared/timeline-notes';
import { TestBed } from '@angular/core/testing';
import { ViewportScroller } from '@angular/common';
import { provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { vi, expect, it, describe } from 'vitest';
import { buildActivityCalendarViewModel } from '../../../helpers/activity-calendar.helper';
import { AppUserService } from '../../../services/app.user.service';
import { CalendarDayHealthService } from '../../../services/calendar-day-health.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { TrainingWorkoutDuplicateService } from '../../../services/training-workout-duplicate.service';
import { EChartsLoaderService } from '../../../services/echarts-loader.service';
import { LoggerService } from '../../../services/logger.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import type { CalendarDayDetailsData } from '../calendar-day-details/calendar-day-details.component';
import { CalendarDayContextComponent } from './calendar-day-context.component';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import type { TrainingRestDayV1 } from '@shared/training-rest-days';
import { requireTestElement, optionalTestElement } from '../../../test-support/dom-elements';

function data(dateKey: string): CalendarDayDetailsData {
  const model = buildActivityCalendarViewModel([], { view: 'month', anchorDate: new Date(`${dateKey}T12:00:00`), locale: 'en-US' });

  return { day: model.months[0].days.find(day => day.dateKey === dateKey)!, userId: 'owner', locale: 'en-US' };
}

const goalsProvider = { provide: TrainingGoalsService, useValue: { watch: () => of({ status: 'ready', goals: [] }), isOwner: () => false, invalidateProgress: vi.fn() } };

const restDayProviders = () => [goalsProvider,
  { provide: TrainingPlansService, useValue: { setCalendarRestDay: vi.fn() } },
  { provide: MatSnackBar, useValue: { open: vi.fn() } },
];

const emptyEvidence = { sessions: [], hrvSeries: [], derived: null, sleepError: false, hrvError: false, readinessError: false, recoveryError: false };

describe('CalendarDayContextComponent', () => {
  async function restDaySetup(testGoals?: unknown[], goalSource?: BehaviorSubject<TrainingGoalsState>, dateKey = '2026-10-25') {
    const viewer = signal<{ uid: string } | null>({ uid: 'owner' });

    const schedule = signal<CurrentTrainingScheduleV1>({
      state: { schemaVersion: 1, revision: 7, activePlanId: null, currentWorkoutCount: 0, updatedAtMs: 1 },
      plans: [], workouts: [], restDays: [],
    });

    const haptics = { selection: vi.fn(), success: vi.fn(), error: vi.fn() };

    const write = vi.fn(async (_uid: string, localDate: string, isRestDay: boolean, revision: number, _current: () => boolean) => {
      const record: TrainingRestDayV1 = { schemaVersion: 1, localDate, isRestDay, revision: revision + 1 };
      schedule.update(value => ({ ...value, restDays: [...value.restDays!.filter(item => item.localDate !== localDate), record] }));

      return record;
    });

    const open = vi.fn();
    const healthWatch = vi.fn((_uid: string, _date: string, _now: number, _signal: AbortSignal) => of(emptyEvidence));
    await TestBed.configureTestingModule({ imports: [CalendarDayContextComponent], providers: [provideRouter([]), testGoals || goalSource ? { provide: TrainingGoalsService, useValue: { ...goalsProvider.useValue,
        isOwner: (uid: string) => viewer()?.uid === uid, watch: () => goalSource ?? of({ status: 'ready', goals: testGoals }) } } : goalsProvider,
      { provide: DayWorkoutService, useValue: { canGenerate: () => false, isOwner: (uid: string) => viewer()?.uid === uid } },
      { provide: TrainingPlansService, useValue: { setCalendarRestDay: write } },
      { provide: MatSnackBar, useValue: { open } },
      { provide: ViewportScroller, useValue: {} }, { provide: AppUserService, useValue: { user: viewer } },
      { provide: CalendarDayHealthService, useValue: { watch: healthWatch } },
      { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
      { provide: LoggerService, useValue: { error: vi.fn() } }, { provide: TrainingWorkoutDuplicateService, useValue: {} },
      { provide: AppEventColorService, useValue: { getActivityColor: vi.fn(), getColorForActivityTypeByActivityTypeGroup: vi.fn() } },
      { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDayContextComponent);
    const notice = vi.spyOn(fixture.debugElement.injector.get(MatSnackBar), 'open').mockImplementation(open);
    fixture.componentRef.setInput('data', { ...data(dateKey), scheduleSource: schedule });
    fixture.componentRef.setInput('calmMonth', true); fixture.detectChanges(); await fixture.whenStable();

    return { fixture, component: fixture.componentInstance, viewer, schedule, haptics, write, healthWatch, open: notice };
  }

  it.each(['sheet', 'full', 'dashboard', 'calendar'])('omits future health reads and placeholders in the %s while preserving planning', async surface => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 7, 23, 30).getTime());

    try {
      const dateKey = '2026-11-08';

      const { fixture, component, schedule, healthWatch } = await restDaySetup([
        { id: 'event', name: 'Race day', kind: 'event', lifecycle: 'active', priority: 'high', targetLocalDate: dateKey },
      ], undefined, dateKey);

      fixture.componentRef.setInput('calmMonth', surface === 'calendar');
      fixture.componentRef.setInput('dashboardTile', surface === 'dashboard');
      fixture.componentRef.setInput('compact', surface === 'sheet');
      fixture.componentRef.setInput('standaloneDayPage', surface === 'full');
      const plannedStatus = signal<'loading' | 'ready'>('loading');

      const note: TimelineNote = { id: 'a'.repeat(64), category: 'travel', title: 'Travel plans', startDate: dateKey,
        endDate: dateKey, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };

      fixture.componentRef.setInput('data', { ...data(dateKey), scheduleSource: schedule, timelineNotes: signal([note]),
        plannedWorkoutsStatusSource: plannedStatus, plannedWorkouts: [{ workout: {
          schemaVersion: 1, id: 'workout', planId: null, localDate: dateKey, lifecycle: 'planned', title: 'Easy ride',
          structure: { version: 1, sport: ActivityTypes.Cycling, nodes: [] }, revision: 1, createdAtMs: 1, updatedAtMs: 1,
        } }] });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.calendar-day-context-loading-metrics')).toBeNull();
      expect(fixture.nativeElement.querySelector('.calendar-day-context-loading-stage')).toBeNull();
      expect(healthWatch).not.toHaveBeenCalled();
      schedule.update(value => ({ ...value, restDays: [{ schemaVersion: 1, localDate: dateKey, isRestDay: true, revision: 1 }] }));
      plannedStatus.set('ready'); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
      expect(component.healthState().status).toBe('hidden'); expect(component.fullDayReady()).toBe(true);
      expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeNull();
      expect(fixture.nativeElement.querySelector('app-health-sleep-stage-summary')).toBeNull();
      expect(fixture.nativeElement.textContent).toContain('Race day');
      expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).not.toBeNull();
      expect(component.plannedRows()[0].workout.title).toBe('Easy ride'); expect(component.noteRows()[0].note.title).toBe('Travel plans');

      if (surface !== 'sheet') {
        expect(fixture.nativeElement.textContent).toContain('Easy ride'); expect(fixture.nativeElement.textContent).toContain('Travel plans');
      }

      expect(healthWatch).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it.each(['2026-11-06', '2026-11-07'])('retains recovery and sleep for a past or current local day: %s', async dateKey => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 7, 0, 15).getTime());

    try {
      const { fixture, healthWatch } = await restDaySetup(undefined, undefined, dateKey);
      expect(healthWatch).toHaveBeenCalledOnce();
      expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).not.toBeNull();
      window.dispatchEvent(new Event('focus')); fixture.detectChanges();
      expect(healthWatch).toHaveBeenCalledOnce();
      now.mockReturnValue(new Date(2026, 10, 8, 0, 1).getTime());
      fixture.componentRef.setInput('data', data('2026-11-08')); fixture.detectChanges();
      expect(healthWatch).toHaveBeenCalledTimes(2);
      expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).not.toBeNull();
    } finally { now.mockRestore(); }
  });

  it('cancels a pending health read when navigating into the future and resumes when that day becomes today', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 7, 23, 30).getTime());

    try {
      const { fixture, component, healthWatch } = await restDaySetup();
      const pending = new Subject<typeof emptyEvidence>(); healthWatch.mockReturnValue(pending.asObservable());
      fixture.componentRef.setInput('data', data('2026-11-07')); fixture.detectChanges();
      const request = healthWatch.mock.calls.at(-1)![3]; expect(pending.observed).toBe(true);
      fixture.componentRef.setInput('data', data('2026-11-08')); fixture.detectChanges();
      expect(request.aborted).toBe(true); expect(pending.observed).toBe(false);
      pending.next(emptyEvidence); fixture.detectChanges(); expect(component.healthState().status).toBe('hidden');
      expect(component.dayStory().items.some(item => item.kind === 'sleep')).toBe(false);
      healthWatch.mockClear(); window.dispatchEvent(new Event('focus')); fixture.detectChanges();
      expect(healthWatch).not.toHaveBeenCalled();
      now.mockReturnValue(new Date(2026, 10, 8, 0, 1).getTime());
      window.dispatchEvent(new Event('focus')); fixture.detectChanges();
      expect(healthWatch).toHaveBeenCalledOnce(); expect(component.healthState().status).toBe('loading');
      pending.next(emptyEvidence); fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).not.toBeNull();
      window.dispatchEvent(new Event('focus')); fixture.detectChanges(); expect(healthWatch).toHaveBeenCalledOnce();
      fixture.destroy(); expect(pending.observed).toBe(false);
    } finally { now.mockRestore(); }
  });

  it('keeps a goal-only day visible instead of showing the empty-day message', async () => {
    const { fixture, component } = await restDaySetup([{ id: 'event', name: 'Race day', kind: 'event', lifecycle: 'active', priority: 'high', targetLocalDate: '2026-10-25' }]);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(component.dashboardDayIsEmpty()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Race day');
    expect(fixture.nativeElement.textContent).not.toContain('Nothing recorded yet');
  });
  it.each([false, true])('keeps unknown goal coverage distinct from an empty day (dashboard: %s)', async dashboard => {
    const goalSource = new BehaviorSubject<TrainingGoalsState>({ status: 'loading', goals: [] });
    const { fixture, component } = await restDaySetup(undefined, goalSource);
    fixture.componentRef.setInput('dashboardTile', dashboard); fixture.detectChanges();
    expect(component.dashboardDayIsEmpty()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Loading goals');
    expect(fixture.nativeElement.textContent).not.toContain('Nothing recorded yet');
    goalSource.next({ status: 'error', goals: [] }); fixture.detectChanges();
    expect(component.dashboardDayIsEmpty()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Goals are unavailable');
    goalSource.next({ status: 'ready', goals: [] }); fixture.detectChanges();
    expect(component.dashboardDayIsEmpty()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Nothing recorded yet');
  });
  it('marks and removes calendar rest without a plan, without changing schedule revisions or workouts', async () => {
    const { fixture, component, write, haptics, schedule } = await restDaySetup();
    const add = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent?.includes('Add workout')) as HTMLButtonElement;
    expect(haptics.success).not.toHaveBeenCalled(); add.click(); fixture.detectChanges(); await fixture.whenStable();
    const mark = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Mark as rest day'))!;

    // Optional test-data-only export of the real Material menu for light/dark, phone/desktop layout QA.
    if (process.env.TRAINING_DELIVERY_QA_DIR) {
      const overlay = document.querySelector('.cdk-overlay-container')!.cloneNode(true) as HTMLElement;
      overlay.querySelectorAll('.cdk-overlay-backdrop').forEach(element => element.remove());
      overlay.querySelectorAll('mat-icon').forEach(element => element.classList.replace('material-icons', 'material-symbols-rounded'));
      overlay.querySelectorAll<HTMLElement>('.cdk-overlay-pane, .cdk-overlay-connected-position-bounding-box')
        .forEach(element => { element.style.cssText = 'position:relative;inset:auto;transform:none;'; });

      const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">'
        + '<link rel="stylesheet" href="styles.css">' + [...document.head.querySelectorAll('style')].map(style => style.outerHTML).join('')
        + '<style>body{padding:16px}.cdk-overlay-container{position:relative;height:auto;width:100%}</style>'
        + '</head><body class="app-hydrated">' + overlay.outerHTML + '</body></html>';

      for (const dark of [false, true]) writeFileSync(join(process.env.TRAINING_DELIVERY_QA_DIR, `calendar-rest-day${dark ? '-dark' : ''}.html`),
        dark ? html.replace('class="app-hydrated"', 'class="app-hydrated dark-theme"') : html);
    }

    expect(mark).toBeDefined(); mark.click(); await fixture.whenStable(); fixture.detectChanges();
    expect(write).toHaveBeenCalledExactlyOnceWith('owner', '2026-10-25', true, 0, expect.any(Function));
    expect(component.plannedRestDay()?.planId).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).toBeTruthy();
    expect(haptics.success).toHaveBeenCalledOnce(); await component.markRestDay(); expect(write).toHaveBeenCalledOnce();
    await component.markRestDay(false); fixture.detectChanges();
    expect(write).toHaveBeenLastCalledWith('owner', '2026-10-25', false, 1, expect.any(Function));
    expect(component.plannedRestDay()).toBeNull(); expect(schedule().state.revision).toBe(7); expect(schedule().plans).toEqual([]);
  });

  it('keeps unavailable reads and other accounts from writing, while allowing dates outside any plan', async () => {
    const { fixture, component, schedule, write, viewer } = await restDaySetup();
    const original = schedule();

    for (const value of [{ ...original, restDays: undefined }, { ...original, restoreUnavailable: true as const }]) {
      schedule.set(value); fixture.detectChanges(); await component.markRestDay(); expect(write).not.toHaveBeenCalled();
    }

    schedule.set(original); viewer.set({ uid: 'other' }); fixture.detectChanges();
    await component.markRestDay(); expect(write).not.toHaveBeenCalled();
    viewer.set({ uid: 'owner' }); fixture.detectChanges(); await component.markRestDay(); expect(write).toHaveBeenCalledOnce();
  });

  it('does not remove plan rest intent when removing an overlapping calendar marker', async () => {
    const { fixture, component, schedule, open } = await restDaySetup();
    schedule.update(value => ({ ...value, state: { ...value.state, activePlanId: 'plan' },
      plans: [{ schemaVersion: 1, id: 'plan', name: 'Autumn', lifecycle: 'active', startLocalDate: '2026-10-01', endLocalDate: '2026-10-31',
        revision: 3, lastCheckpointRevision: 3, workoutCount: 0, createdAtMs: 1, updatedAtMs: 1, restDays: ['2026-10-25'] }],
      restDays: [{ schemaVersion: 1, localDate: '2026-10-25', isRestDay: true, revision: 1 }] }));
    fixture.detectChanges(); await component.markRestDay(false); fixture.detectChanges();
    expect(component.plannedRestDay()?.planId).toBe('plan'); expect(schedule().plans[0].restDays).toEqual(['2026-10-25']);
    expect(open).toHaveBeenCalledWith(expect.stringContaining('Your plan still marks'), 'Dismiss', { duration: 4000 });
  });

  it('retains existing workouts and reports failed writes without an optimistic marker', async () => {
    const { fixture, component, schedule, write, haptics } = await restDaySetup();

    const workout = { schemaVersion: 1 as const, id: 'standalone', planId: null, localDate: '2026-10-25', lifecycle: 'planned' as const,
      title: 'Workout', structure: { version: 1 as const, sport: ActivityTypes.Running, nodes: [] }, revision: 1, createdAtMs: 1, updatedAtMs: 1 };

    schedule.update(value => ({ ...value, workouts: [workout] })); fixture.detectChanges();
    write.mockRejectedValueOnce(new Error('offline')); await component.markRestDay(); fixture.detectChanges();
    expect(component.plannedRestDay()).toBeNull(); expect(haptics.error).toHaveBeenCalledOnce();
    await component.markRestDay(); fixture.detectChanges(); expect(schedule().workouts).toEqual([workout]);
    expect(component.plannedRestDay()).toBeTruthy();
  });

  it.each(['account', 'day', 'restore', 'destroy'] as const)('fences pending calendar-rest dispatch and feedback after %s changes', async change => {
    const { fixture, component, viewer, write, haptics, open, schedule } = await restDaySetup();
    let finish!: (value: TrainingRestDayV1) => void;
    write.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = component.markRestDay(); fixture.detectChanges();
    expect(component.restDaySaving()).toBe(true); await component.markRestDay(); expect(write).toHaveBeenCalledOnce();
    const guard = write.mock.calls[0][4];

    if (change === 'account') {
      viewer.set({ uid: 'other' }); fixture.detectChanges(); viewer.set({ uid: 'owner' }); fixture.detectChanges();
    } else if (change === 'day') {
      fixture.componentRef.setInput('data', { ...data('2026-10-26'), scheduleSource: schedule }); fixture.detectChanges();
    } else if (change === 'restore') {
      schedule.update(value => ({ ...value, restoreUnavailable: true })); fixture.detectChanges();
    } else fixture.destroy();
    expect(guard()).toBe(false);
    finish({ schemaVersion: 1, localDate: '2026-10-25', isRestDay: true, revision: 1 }); await pending;

    if (change !== 'destroy') expect(component.restDaySaving()).toBe(false);
    expect(haptics.success).not.toHaveBeenCalled(); expect(haptics.error).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled();
  });

  it('shows a rest-only day and navigates to its exact plan/date without changing the plan', async () => {
    const viewer = signal<{ uid: string } | null>({ uid: 'owner' }); const haptics = { selection: vi.fn() };
    await TestBed.configureTestingModule({ imports: [CalendarDayContextComponent], providers: [provideRouter([]),
      ...restDayProviders(),
      { provide: DayWorkoutService, useValue: { canGenerate: () => false } },
      { provide: ViewportScroller, useValue: {} }, { provide: AppUserService, useValue: { user: viewer } },
      { provide: CalendarDayHealthService, useValue: { watch: () => of(emptyEvidence) } },
      { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
      { provide: LoggerService, useValue: { error: vi.fn() } },
      { provide: TrainingWorkoutDuplicateService, useValue: {} },
      { provide: AppEventColorService, useValue: {} }, { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDayContextComponent);
    fixture.componentRef.setInput('data', { ...data('2026-10-25'), scheduleSource: () => ({ state: { activePlanId: 'plan' },
      plans: [{ id: 'plan', name: 'Autumn', lifecycle: 'active', restDays: ['2026-10-25'] }] }) as never });
    fixture.componentRef.setInput('calmMonth', true); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.dashboardDayIsEmpty()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Rest day'); expect(haptics.selection).not.toHaveBeenCalled();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const button = requireTestElement(fixture.nativeElement.querySelector('[aria-label="Manage this rest day in Plans"]'), HTMLButtonElement);
    button.click(); expect(navigate).toHaveBeenCalledWith(['/training/plans/plan', 'plan'], { queryParams: { date: '2026-10-25' } });
    expect(haptics.selection).toHaveBeenCalledOnce();
    viewer.set({ uid: 'other' }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).toBeNull();
  });
  it.each(['preview', 'dashboard', 'calendar', 'day'].flatMap(surface =>
    [false, true].map(hasPhase => ({ surface, hasPhase }))))(
    'opens AI generation and the library from the $surface day menu (phase: $hasPhase)', async ({ surface, hasPhase }) => {
    const viewer = signal<{ uid: string } | null>({ uid: 'owner' });
    const haptics = { selection: vi.fn() };
    const generationAllowed = signal(true);
    const dayWorkouts = { canGenerate: vi.fn(() => generationAllowed()), open: vi.fn() };
    await TestBed.configureTestingModule({ imports: [CalendarDayContextComponent], providers: [
      provideRouter([]),
      ...restDayProviders(),
      { provide: DayWorkoutService, useValue: dayWorkouts },
      { provide: ViewportScroller, useValue: { scrollToAnchor: vi.fn() } },
      { provide: AppUserService, useValue: { user: viewer } },
      { provide: CalendarDayHealthService, useValue: { watch: () => of(emptyEvidence) } },
      { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Dark) } },
      { provide: EChartsLoaderService, useValue: { init: vi.fn().mockResolvedValue(null), dispose: vi.fn() } },
      { provide: LoggerService, useValue: { error: vi.fn() } },
      { provide: TrainingWorkoutDuplicateService, useValue: { duplicate: vi.fn() } },
      { provide: AppEventColorService, useValue: { getActivityColor: vi.fn(), getColorForActivityTypeByActivityTypeGroup: vi.fn() } },
      { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDayContextComponent);
    const calendarReturn = { view: 'month' as const, anchor: '2026-10-01' };
    fixture.componentRef.setInput('data', { ...data('2026-10-25'), calendarReturn, scheduleSource: () => ({
      state: { activePlanId: hasPhase ? 'plan' : null }, plans: hasPhase ? [{ id: 'plan', name: 'Autumn', lifecycle: 'active',
        phases: { version: 1, items: [{ id: 'base', name: 'Base', startLocalDate: '2026-10-24', endLocalDate: '2026-10-25', description: 'Phase-only day' }] } }] : [],
    }) as never });

    if (surface === 'dashboard') fixture.componentRef.setInput('dashboardTile', true);

    if (surface === 'day') fixture.componentRef.setInput('standaloneDayPage', true);

    if (surface === 'calendar') fixture.componentRef.setInput('calmMonth', true);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent.includes('Phase-only day')).toBe(hasPhase);

    if (surface === 'dashboard' || surface === 'calendar') {
      expect(fixture.componentInstance.dashboardDayIsEmpty()).toBe(!hasPhase);
    }

    const addButton = () => [...fixture.nativeElement.querySelectorAll('button')]
      .find((button: HTMLButtonElement) => button.textContent?.includes('Add workout')) as HTMLButtonElement | undefined;

    const openMenu = async () => {
      expect(addButton()).toBeDefined();
      addButton()!.click(); fixture.detectChanges(); await fixture.whenStable();
    };

    const generateButton = () => [...document.querySelectorAll('button')]
      .find(button => button.textContent?.includes('Generate with AI'));

    await openMenu();
    expect(dayWorkouts.canGenerate).toHaveBeenCalledWith('2026-10-25');
    expect(generateButton()).toBeDefined();
    const library = optionalTestElement(document.querySelector('a[href="/training/plans/library?date=2026-10-25"]'), HTMLAnchorElement);
    expect(library?.textContent).toContain('Add from library');
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    haptics.selection.mockClear();
    library.click(); await fixture.whenStable();
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-10-25', undefined, calendarReturn);
    expect(haptics.selection).toHaveBeenCalledOnce();
    await openMenu();
    haptics.selection.mockClear();
    generateButton()!.click(); fixture.detectChanges(); await fixture.whenStable();
    expect(dayWorkouts.open).toHaveBeenCalledWith('owner', '2026-10-25', undefined);
    expect(prepareReturn).toHaveBeenLastCalledWith('/', '2026-10-25', undefined, calendarReturn);
    expect(haptics.selection).toHaveBeenCalledOnce();
    generationAllowed.set(false);
    fixture.detectChanges(); await openMenu();
    expect(generateButton()).toBeUndefined();
    expect(document.querySelector('a[href="/training/plans/library?date=2026-10-25"]')).not.toBeNull();
    generationAllowed.set(true);
    fixture.detectChanges();
    expect(generateButton()).toBeDefined();
    viewer.set({ uid: 'other' }); fixture.detectChanges();
    expect(fixture.componentInstance.canPlan()).toBe(false);
    expect(addButton()).toBeUndefined();
    expect(generateButton()).toBeUndefined();
    expect(fixture.nativeElement.textContent).not.toContain('Phase-only day');
    expect(fixture.nativeElement.querySelector('a[href*="/training/plans/library"]')).toBeNull();
    fixture.componentInstance.generateWorkout();
    expect(TestBed.inject(DayWorkoutService).open).toHaveBeenCalledOnce();
  });
  it('centers timeline time, mixed icons, and titles in a shared 44px row', () => {
    const styles = readFileSync(resolve(process.cwd(),
      'src/app/components/calendar/calendar-day-context/calendar-day-context.component.scss'), 'utf8');

    const rule = (selector: string) => styles.match(new RegExp(`(?:^|\\n)\\.${selector}\\s*\\{([^}]+)\\}`))?.[1] ?? '';

    expect(rule('calendar-day-timeline-time')).toContain('min-height: 44px; align-items: center;');
    expect(rule('calendar-day-timeline-icon')).toContain('height: 44px; align-items: center;');
    expect(rule('calendar-day-timeline-icon')).toContain('margin: 0;');
    expect(rule('calendar-day-timeline-content > a, .calendar-day-timeline-content > button')).toContain('box-sizing: border-box;');
    expect(rule('calendar-day-timeline-content > a, .calendar-day-timeline-content > button')).toContain('min-height: 44px;');
    expect(rule('calendar-day-timeline-content > a')).toContain('align-items: flex-start; padding: var(--space-3) 0 0;');
    expect(rule('calendar-day-timeline-content > strong')).toContain('min-height: 44px; align-items: center;');
  });

  it('uses the dashboard activity row in every route presentation, preserving timeline order and unlinked activities', async () => {
    const healthWatch = vi.fn();
    const haptics = { selection: vi.fn() };
    await TestBed.configureTestingModule({ imports: [CalendarDayContextComponent], providers: [
      provideRouter([]),
      ...restDayProviders(),
      { provide: DayWorkoutService, useValue: { canGenerate: () => false, open: vi.fn() } },
      { provide: AppUserService, useValue: { user: signal(null) } },
      { provide: CalendarDayHealthService, useValue: { watch: healthWatch } },
      { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Light) } },
      { provide: TrainingWorkoutDuplicateService, useValue: { duplicate: vi.fn() } },
      { provide: AppEventColorService, useValue: { getActivityColor: vi.fn(), getColorForActivityTypeByActivityTypeGroup: vi.fn() } },
      { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDayContextComponent);

    const events = [
      { id: 'ride', hour: 17, type: 'Cycling', seconds: 1200 },
      { id: '', hour: 9, type: 'Running', seconds: null },
    ].map(({ id, hour, type, seconds }) => ({
      tags: id ? [' Race ', 'race', 'Autumn   build', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', '<b>Team</b>', null] : undefined,
      benchmarkReviewTags: id ? ['Old tag'] : ['Easy'],
      startDate: new Date(2026, 8, 13, hour),
      getID: () => id,
      getActivityTypesAsArray: () => [type],
      getActivityTypesAsString: () => type,
      getStat: (stat: string) => stat === 'Duration' && seconds !== null ? { getValue: () => seconds } : null,
    }) as unknown as EventInterface);

    const model = buildActivityCalendarViewModel(events, { view: 'month', anchorDate: new Date(2026, 8, 13), locale: 'en-US' });
    fixture.componentRef.setInput('data', {
      ...data('2026-09-13'), day: model.months[0].days.find(day => day.dateKey === '2026-09-13')!,
    });
    fixture.componentRef.setInput('privateHealthEnabled', false);
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');

    for (const presentation of [
      { dashboardTile: true, calmMonth: true, standaloneDayPage: false },
      { dashboardTile: false, calmMonth: true, standaloneDayPage: false },
      { dashboardTile: false, calmMonth: false, standaloneDayPage: false },
      { dashboardTile: false, calmMonth: false, standaloneDayPage: true },
    ]) {
      haptics.selection.mockClear();

      for (const [inputName, value] of Object.entries(presentation)) fixture.componentRef.setInput(inputName, value);
      fixture.detectChanges();
      const rows = [...fixture.nativeElement.querySelectorAll('.calendar-day-context-preview-entry')];
      expect(rows).toHaveLength(2);
      expect(rows.map(row => row.querySelector('app-activity-type-icon')?.getAttribute('size'))).toEqual(['20px', '20px']);
      expect(rows.map(row => row.querySelector('.calendar-day-context-preview-title')?.textContent).sort()).toEqual(['Cycling', 'Running']);
      const ride = rows.find(row => row.querySelector('.calendar-day-context-preview-title')?.textContent === 'Cycling')!;
      const run = rows.find(row => row.querySelector('.calendar-day-context-preview-title')?.textContent === 'Running')!;
      expect(ride.querySelector('small')?.textContent).toBe('20m');
      expect(ride.getAttribute('href')).toBe('/user/owner/event/ride');
      expect([...ride.querySelectorAll('.calendar-activity-tag-label')].map(tag => tag.textContent))
        .toEqual(['Race', 'Autumn build', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', '<b>Team</b>']);
      expect(ride.querySelector('b')).toBeNull();
      expect([...run.querySelectorAll('.calendar-activity-tag-label')].map(tag => tag.textContent)).toEqual(['Easy']);
      expect(ride.querySelector('button, [tabindex="0"]')).toBeNull();
      expect(haptics.selection).not.toHaveBeenCalled();
      expect(run.querySelector('small')?.textContent).toBe('Duration unavailable');
      expect(run.tagName).toBe('DIV');
      expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"] [mat-list-item]')).toBeNull();
      expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();
      haptics.selection.mockClear(); prepareReturn.mockClear();
      requireTestElement(ride.querySelector('.calendar-activity-tag-label'), HTMLElement).click();
      expect(haptics.selection).toHaveBeenCalledOnce();
      expect(prepareReturn).toHaveBeenCalledOnce();

      if (presentation.standaloneDayPage) {
        expect(rows.map(row => row.querySelector('.calendar-day-context-preview-title')?.textContent)).toEqual(['Running', 'Cycling']);
        expect([...fixture.nativeElement.querySelectorAll('.calendar-day-timeline-time')].map((time: HTMLElement) => time.textContent))
          .toEqual(['9:00 AM', '5:00 PM']);
      }
    }

    expect(healthWatch).not.toHaveBeenCalled();
    fixture.componentRef.setInput('standaloneDayPage', false);
    const emptyDay = data('2026-09-13');
    const activities = signal({ status: 'ready' as 'ready' | 'loading' | 'error', day: emptyDay.day });
    fixture.componentRef.setInput('data', { ...emptyDay, activities });

    for (const calmMonth of [false, true]) {
      fixture.componentRef.setInput('calmMonth', calmMonth);
      activities.set({ status: 'ready', day: emptyDay.day }); fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-calendar-activity-tags')).toBeNull();
      expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"]')).toBeNull();
      activities.set({ status: 'loading', day: emptyDay.day }); fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"] [role="status"]')?.textContent)
        .toBe('Loading activities…');
      activities.set({ status: 'error', day: emptyDay.day }); fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"] [role="alert"]')?.textContent)
        .toBe('Activities could not be loaded.');
    }
  });

  it('keeps the calendar mounted, cancels an older day read, and fences private health on account change', async () => {
    const viewer = signal<{ uid: string } | null>({ uid: 'owner' });
    const pending: Array<Subject<typeof emptyEvidence>> = [];
    const haptics = { selection: vi.fn() };

    const watch = vi.fn((_uid, _date, _now, _signal) => {
      const subject = new Subject<typeof emptyEvidence>();
      pending.push(subject);

      return subject.asObservable();
    });

    await TestBed.configureTestingModule({ imports: [CalendarDayContextComponent], providers: [
      provideRouter([]),
      ...restDayProviders(),
      { provide: DayWorkoutService, useValue: { canGenerate: () => false, open: vi.fn() } },
      { provide: ViewportScroller, useValue: { scrollToAnchor: vi.fn() } },
      { provide: AppUserService, useValue: { user: viewer } },
      { provide: CalendarDayHealthService, useValue: { watch } },
      { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Dark) } },
      { provide: EChartsLoaderService, useValue: { init: vi.fn().mockResolvedValue(null), dispose: vi.fn() } },
      { provide: LoggerService, useValue: { error: vi.fn() } },
      { provide: TrainingWorkoutDuplicateService, useValue: { duplicate: vi.fn() } },
      { provide: AppEventColorService, useValue: { getActivityColor: vi.fn(), getColorForActivityTypeByActivityTypeGroup: vi.fn() } },
      { provide: AppHapticsService, useValue: haptics },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CalendarDayContextComponent);
    fixture.componentRef.setInput('data', data('2026-09-10'));
    fixture.componentRef.setInput('showFullDayLink', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('calendar-day-context--compact')).toBe(false);
    fixture.componentRef.setInput('compact', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('calendar-day-context--compact')).toBe(true);
    expect(fixture.nativeElement.querySelector('.calendar-day-context-header')).toBeNull();
    fixture.componentRef.setInput('compact', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('calendar-day-context--compact')).toBe(false);
    expect(fixture.nativeElement.querySelector('.calendar-day-context-header a')?.getAttribute('href'))
      .toBe('/calendar/day/2026-09-10');
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    fixture.componentInstance.prepareNavigation();
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-09-10', undefined, undefined);
    expect(watch).toHaveBeenCalledWith('owner', '2026-09-10', expect.any(Number), expect.any(AbortSignal));
    const oldSignal = watch.mock.calls[0][3] as AbortSignal;
    fixture.componentRef.setInput('data', data('2026-09-11'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-header a')?.getAttribute('href'))
      .toBe('/calendar/day/2026-09-11');
    expect(oldSignal.aborted).toBe(true);
    expect(pending[0].observed).toBe(false);
    pending[0].next(emptyEvidence); fixture.detectChanges();
    expect(fixture.componentInstance.healthState().status).toBe('loading');
    fixture.componentRef.setInput('standaloneDayPage', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Loading day details"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-timeline')).toBeNull();
    fixture.componentRef.setInput('standaloneDayPage', false);
    pending[1].next(emptyEvidence); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No HRV reading for this day');
    expect(fixture.nativeElement.querySelector('app-health-sleep-stage-summary')).toBeNull();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-timeline')).toBeNull();
    fixture.componentRef.setInput('standaloneDayPage', true);
    pending[1].next({ ...emptyEvidence, sessions: [{
      id: 'night', sleepDate: '2026-09-11', startTimeMs: new Date(2026, 8, 10, 23).getTime(),
      endTimeMs: new Date(2026, 8, 11, 7).getTime(), durationSeconds: 8 * 3600,
      score: { value: 74 }, stageDurationsSeconds: { deep: 7200, light: 14_400, rem: 5400, awake: 1800 },
      vitals: { averageHeartRateBpm: 58 },
      source: { provider: 'SuuntoApp' },
    }] } as typeof emptyEvidence); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-health-sleep-stage-summary')?.textContent).toContain('Sleep stages');
    expect(fixture.nativeElement.querySelector('.calendar-day-context-sleep-stages')?.textContent).toContain('Suunto · overnight sleep');
    expect(fixture.nativeElement.querySelector('#day-sleep-stages')?.getAttribute('aria-label'))
      .toContain('Suunto overnight sleep for');
    expect(fixture.nativeElement.querySelector('.calendar-day-context-sleep-facts')?.getAttribute('role'))
      .toBe('group');
    expect(fixture.nativeElement.querySelector('.calendar-day-context-sleep-facts')?.textContent)
      .toContain('Duration 08h 00m');
    expect(fixture.nativeElement.querySelector('.calendar-day-context-sleep-facts')?.textContent)
      .toContain('Average overnight HR 58 bpm');
    const currentHealth = fixture.componentInstance.healthState();
    fixture.componentInstance.healthState.set({ ...currentHealth, ownerUid: 'another-owner' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-sleep-facts')).toBeNull();
    fixture.componentInstance.healthState.set(currentHealth);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-timeline')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-health-heading')?.textContent).toContain('Recovery & sleep');
    expect(fixture.nativeElement.querySelector('#calendar-day-timeline-title')?.textContent).toContain('Your day');
    expect(fixture.nativeElement.textContent).not.toContain('sources kept separate');
    expect(haptics.selection).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"]')).toBeNull();
    const scrollToAnchor = vi.spyOn(TestBed.inject(ViewportScroller), 'scrollToAnchor');
    fixture.nativeElement.querySelector('.calendar-day-timeline-content button')?.click();
    expect(scrollToAnchor).toHaveBeenCalledWith('day-sleep-stages');
    expect(haptics.selection).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.healthState().sleepPoint?.sleepDate).toBe('2026-09-11');

    for (const unitSettings of [null, normalizeUserUnitSettings({ distanceUnits: DistanceUnits.Miles })]) {
      fixture.componentRef.setInput('data', { ...data('2026-09-11'), unitSettings });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.sleep-stage-legend')?.textContent).toContain('Deep02h 00m');
    }

    pending[1].next({ ...emptyEvidence, sleepError: true }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Sleep could not be loaded');
    expect(fixture.nativeElement.querySelector('app-health-sleep-stage-summary')).toBeNull();
    const notesStatus = signal<'loading' | 'ready' | 'error'>('loading');
    fixture.componentRef.setInput('data', { ...data('2026-09-11'), timelineNotesStatusSource: notesStatus });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Loading notes…');
    expect(fixture.nativeElement.textContent).not.toContain('No activities, plans, or notes for this day.');
    notesStatus.set('error'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Timeline notes could not be loaded.');
    expect(fixture.nativeElement.textContent).not.toContain('No activities, plans, or notes for this day.');
    notesStatus.set('ready'); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No activities, plans, or notes for this day.');
    fixture.componentRef.setInput('data', { ...data('2026-09-11'), userId: 'different-profile' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeNull();
    expect(watch).toHaveBeenCalledTimes(2);
    viewer.set({ uid: 'another' }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-context-health')).toBeNull();
    expect(watch).toHaveBeenCalledTimes(2);
    fixture.componentRef.setInput('privateHealthEnabled', false);
    viewer.set({ uid: 'owner' }); fixture.detectChanges();
    expect(watch).toHaveBeenCalledTimes(2);

    fixture.componentRef.setInput('dashboardTile', true);
    fixture.componentRef.setInput('data', data('2026-09-12'));
    fixture.detectChanges();
    const scrollBody = fixture.nativeElement.querySelector('.calendar-day-context-body');
    expect(scrollBody.getAttribute('tabindex')).toBeNull();
    fixture.componentRef.setInput('data', data('2026-09-12'));
    fixture.detectChanges();
    fixture.componentRef.setInput('data', data('2026-09-13'));
    fixture.detectChanges();

    const notes: TimelineNote[] = ['First note', 'Second note', 'Third note'].map((title, index) => ({
      id: `${index + 1}`.repeat(64), category: 'travel', title,
      startDate: '2026-09-13', endDate: '2026-09-13', timeZone: 'UTC',
      revision: 1, createdAtMs: 1, updatedAtMs: 1,
    }));

    fixture.componentRef.setInput('standaloneDayPage', false);
    fixture.componentRef.setInput('calmMonth', true);
    fixture.componentRef.setInput('data', { ...data('2026-09-13'), timelineNotes: signal(notes) });
    fixture.detectChanges();
    const previewNotes = () => fixture.nativeElement.querySelectorAll('[aria-label="Timeline notes on selected day"] button');
    expect(previewNotes()).toHaveLength(3);
    expect(previewNotes()[0].querySelector('.calendar-day-context-preview-icon')?.textContent?.trim()).toBe('flight');
    expect(previewNotes()[0].querySelector('.calendar-day-context-preview-title')?.textContent).toBe('First note');
    expect(previewNotes()[0].querySelector('.calendar-day-context-preview-copy small')?.textContent).toContain('Travel');
    expect(fixture.nativeElement.querySelectorAll('.calendar-day-context-preview-group')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned workouts on selected day"]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('2026-09-13 · 2026-09-13');
    expect(fixture.nativeElement.textContent).not.toContain('more on the full day');
    expect(scrollBody.getAttribute('tabindex')).toBe('0');
    fixture.componentRef.setInput('dashboardTile', false);
    fixture.detectChanges();
    expect(previewNotes()).toHaveLength(3);
    expect(previewNotes()[0].textContent).toContain('First note');
    expect(fixture.nativeElement.textContent).not.toContain('more on the full day');
    expect(fixture.nativeElement.querySelector('a[aria-label="Open selected day page"]')?.textContent).toContain('Full day');
    fixture.componentRef.setInput('calmMonth', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[aria-label="Timeline notes on selected day"] button')).toHaveLength(3);
    fixture.componentRef.setInput('calmMonth', true);
    const emptyDay = data('2026-09-13');
    fixture.componentRef.setInput('data', {
      ...emptyDay,
      timelineNotes: signal([]),
      activities: signal({ status: 'error' as const, day: emptyDay.day }),
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Timeline notes on selected day"]')).toBeNull();

    const trainingEvent = {
      startDate: new Date('2026-09-13T20:00:00.000Z'),
      getID: () => 'training-event',
      getActivityTypesAsArray: () => ['Running'],
      getActivityTypesAsString: () => 'Running',
      getStat: (type: string) => type === 'Training Stress Score'
        ? { getValue: () => 42 }
        : type === 'Duration' ? { getValue: () => 3600 } : null,
    } as unknown as EventInterface;

    const model = buildActivityCalendarViewModel([trainingEvent], {
      view: 'month', anchorDate: new Date('2026-09-13T12:00:00'), locale: 'en-US',
    });

    const trainingDay = model.months[0].days.find(day => day.dateKey === '2026-09-13')!;

    const formPoints = buildTrainingLoadPoints([{
      dayMs: Date.UTC(2026, 8, 13), load: 42,
    }]).map(point => ({
      time: point.dayMs, trainingStressScore: point.load, ctl: point.ctl, atl: point.atl,
      formSameDay: point.formSameDay, formPriorDay: point.formPriorDay,
    }));

    fixture.componentRef.setInput('privateHealthEnabled', true);
    fixture.componentRef.setInput('calmMonth', true);
    fixture.componentRef.setInput('data', {
      ...data('2026-09-13'), day: trainingDay,
      trainingImpact: signal({ status: 'ready' as const, formPoints }),
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('app-training-impact')).toHaveLength(2);
    expect(fixture.nativeElement.textContent).toContain('+1 CTL · +6 ATL · −5 Form');

    fixture.componentRef.setInput('showActivityTotals', true);
    fixture.componentRef.setInput('data', {
      ...data('2026-09-13'), day: trainingDay,
      activities: signal({ status: 'ready' as const, day: trainingDay, complete: false }),
      trainingImpact: signal({ status: 'ready' as const, formPoints }),
      plannedWorkoutsCompleteSource: () => false,
    });
    fixture.detectChanges();
    expect(fixture.componentInstance.activityGroups()).toEqual([]);
    expect(fixture.componentInstance.activityTotals().every(metric => metric.value === '--')).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('app-training-impact')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Day totals are unknown');
    expect(fixture.nativeElement.textContent).not.toContain('Nothing recorded yet');
    fixture.componentRef.setInput('data', {
      ...data('2026-09-13'), day: trainingDay,
      trainingImpact: signal({ status: 'ready' as const, formPoints }),
    });

    fixture.componentRef.setInput('calmMonth', false);
    fixture.componentRef.setInput('standaloneDayPage', true);
    fixture.componentInstance.healthState.set({
      status: 'ready', dateKey: '2026-09-13', ownerUid: 'owner', summary: null, sleepPoint: null,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-training-impact .training-impact')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-timeline-activity app-training-impact')).toBeTruthy();

    fixture.componentRef.setInput('standaloneDayPage', false);
    fixture.componentRef.setInput('data', {
      ...data('2026-09-13'), day: trainingDay, plannedWorkouts: [{ workout: {
        schemaVersion: 1, id: 'workout-1', planId: 'plan-1', localDate: '2026-09-13',
        lifecycle: 'planned', title: 'Recovery ride',
        structure: { version: 1, sport: ActivityTypes.Cycling, nodes: [] },
        revision: 1, createdAtMs: 1, updatedAtMs: 1,
      } }],
    });
    fixture.detectChanges();
    const activityLink = optionalTestElement(fixture.nativeElement.querySelector('[aria-label="Activities on selected day"] a.calendar-day-context-preview-entry'), HTMLAnchorElement);
    const workoutLink = optionalTestElement(fixture.nativeElement.querySelector('[aria-label="Planned workouts on selected day"] .calendar-day-context-plan a'), HTMLAnchorElement);
    expect(activityLink?.getAttribute('href')).toContain('/event/training-event');
    expect(workoutLink?.getAttribute('href')).toBe('/training/plans/workout/workout-1');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);

    for (const dashboardTile of [true, false]) {
      fixture.componentRef.setInput('dashboardTile', dashboardTile);
      fixture.componentRef.setInput('calmMonth', true);
      fixture.detectChanges();
      const icons = [...fixture.nativeElement.querySelectorAll('.calendar-day-context-preview-entry app-activity-type-icon')];
      expect(icons).toHaveLength(2);
      expect(icons.every(icon => icon.getAttribute('size') === '20px' && icon.getAttribute('aria-hidden') === 'true')).toBe(true);
      expect(icons.map(icon => icon.querySelector('mat-icon')?.textContent?.trim())).toEqual(['directions_run', 'directions_bike']);
      expect(fixture.nativeElement.querySelector('.calendar-day-context-plan-mark')).toBeNull();
      expect(fixture.nativeElement.querySelector('.calendar-day-context-activity-dot')).toBeNull();
      const links = [...fixture.nativeElement.querySelectorAll('a.calendar-day-context-preview-entry')];
      expect(links.map(link => link.getAttribute('href'))).toEqual(['/user/owner/event/training-event', '/training/plans/workout/workout-1']);
      haptics.selection.mockClear();
      links.forEach(link => link.click());
      expect(haptics.selection).toHaveBeenCalledTimes(2);
      let finish: (value: null) => void;
      const duplicate = vi.fn(() => new Promise<null>(resolve => { finish = resolve; }));
      fixture.componentRef.setInput('data', { ...fixture.componentInstance.data(), scheduleSource: () => null });
      TestBed.inject(TrainingWorkoutDuplicateService).duplicate = duplicate;
      fixture.detectChanges();
      const duplicateButton = requireTestElement(fixture.nativeElement.querySelector('.calendar-day-context-preview-plan > button'), HTMLButtonElement);
      expect(duplicateButton.querySelector('.calendar-day-context-duplicate-icon mat-icon')?.textContent?.trim()).toBe('content_copy');
      duplicateButton.click(); fixture.detectChanges();
      expect(duplicateButton.disabled).toBe(true);
      expect(duplicateButton.querySelector('.calendar-day-context-duplicate-icon mat-spinner')).toBeTruthy();
      duplicateButton.click();
      expect(duplicate).toHaveBeenCalledOnce();
      expect(haptics.selection).toHaveBeenCalledTimes(3);
      finish!(null); await fixture.whenStable(); fixture.detectChanges();
    }

    fixture.componentRef.setInput('calmMonth', false);
    fixture.componentRef.setInput('dashboardTile', false);
    fixture.detectChanges();
    haptics.selection.mockClear();
    fixture.nativeElement.querySelector('[aria-label="Activities on selected day"] a.calendar-day-context-preview-entry').click();
    fixture.nativeElement.querySelector('[aria-label="Planned workouts on selected day"] .calendar-day-context-plan a').click();
    expect(haptics.selection).toHaveBeenCalledTimes(2);
  });
});
