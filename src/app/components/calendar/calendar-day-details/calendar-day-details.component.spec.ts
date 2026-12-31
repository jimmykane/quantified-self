import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { TrainingGoalsService } from '../../../services/training-goals.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { CalendarDayContextComponent } from '../calendar-day-context/calendar-day-context.component';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { AppUserService } from '../../../services/app.user.service';
import { CalendarDayHealthService } from '../../../services/calendar-day-health.service';
import type { TimelineNote } from '@shared/timeline-notes';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { provideRouter, Router } from '@angular/router';
import {
  ActivityTypes,
  DataAscent,
  DataDescent,
  DataDistance,
  DataDuration,
  DaysOfTheWeek,
  type EventInterface,
} from '@sports-alliance/sports-lib';
import { buildActivityCalendarViewModel } from '../../../helpers/activity-calendar.helper';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import { TrainingWorkoutDuplicateService } from '../../../services/training-workout-duplicate.service';
import type { PlannedWorkoutCalendarEntry } from '../../../helpers/planned-workout-calendar.helper';
import { CalendarDayDetailsComponent, type CalendarDayDetailsData } from './calendar-day-details.component';
import { buildTrainingLoadPoints } from '@shared/training-load';
import { requireTestElement, optionalTestElement } from '../../../test-support/dom-elements';

const planningUserUid = 'planning-user';

function restSchedule(): CurrentTrainingScheduleV1 {
  return {
    state: { schemaVersion: 1, revision: 2, activePlanId: 'plan', currentWorkoutCount: 0, updatedAtMs: 1 },
    plans: [{ schemaVersion: 1, id: 'plan', name: 'Autumn', lifecycle: 'active', startLocalDate: '2026-08-01',
      endLocalDate: '2026-08-31', revision: 3, lastCheckpointRevision: 3, workoutCount: 0, createdAtMs: 1, updatedAtMs: 1 }], workouts: [], restDays: [],
  };
}

describe('CalendarDayDetailsComponent', () => {
  it('marks a rest day from the mobile sheet menu without navigating or closing the sheet', async () => {
    const schedule = signal(restSchedule());
    const fixture = await renderDayDetails([], { scheduleSource: schedule });
    const plans = TestBed.inject(TrainingPlansService);
    const response = { schemaVersion: 1 as const, localDate: '2026-08-03', isRestDay: true, revision: 1 };
    let finish!: (value: typeof response) => void;
    plans.setCalendarRestDay = vi.fn(() => new Promise<typeof response>(resolve => { finish = resolve; }));
    const child = fixture.debugElement.query(By.directive(CalendarDayContextComponent));
    vi.spyOn(child.injector.get(MatSnackBar), 'open').mockImplementation(vi.fn());
    await fixture.whenStable(); fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Add workout for selected day"]').click();
    fixture.detectChanges(); await fixture.whenStable();
    const mark = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Mark as rest day'));
    expect(mark).toBeDefined(); mark!.click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Add workout for selected day"]').disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Saving rest day');
    schedule.update(value => ({ ...value, restDays: [response] })); finish(response); await fixture.whenStable(); fixture.detectChanges();
    expect(plans.setCalendarRestDay).toHaveBeenCalledWith(planningUserUid, '2026-08-03', true, 0, expect.any(Function));
    expect(TestBed.inject(MatBottomSheetRef).dismiss).not.toHaveBeenCalled();
    expect(TestBed.inject(AppHapticsService).success).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).toBeTruthy();
  });

  it('shares Manage rest day and preserves the Today return date when leaving the sheet', async () => {
    const schedule = restSchedule(); schedule.plans[0].restDays = ['2026-08-03'];
    const fixture = await renderDayDetails([], { returnToDashboard: true, scheduleSource: () => schedule });
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await fixture.whenStable(); fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Add workout for selected day"]').click();
    fixture.detectChanges(); await fixture.whenStable();
    const actions = [...document.querySelectorAll('[role="menuitem"]')];
    expect(actions.some(item => item.textContent?.trim() === 'Plan workout')).toBe(false);
    const manage = actions.find(item => item.textContent?.trim() === 'Manage rest day') as HTMLButtonElement;
    expect(manage).toBeDefined(); vi.mocked(TestBed.inject(AppHapticsService).selection).mockClear(); manage.click();
    expect(navigate).toHaveBeenCalledWith(['/training/plans/plan', 'plan'], { queryParams: { date: '2026-08-03' } });
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', 'today-sheet', undefined);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
  });

  it('withholds the shared planning menu when planning is disabled for the day sheet', async () => {
    const fixture = await renderDayDetails([], { planningEnabled: false, scheduleSource: restSchedule });
    expect(fixture.nativeElement.querySelector('[aria-label="Add workout for selected day"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Planned rest day"]')).toBeNull();
  });

  it('opens AI generation from the owned day menu and dismisses the sheet with one action haptic', async () => {
    const fixture = await renderDayDetails([], { returnToDashboard: true });
    vi.spyOn(TestBed.inject(DayWorkoutService), 'canGenerate').mockReturnValue(true);
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Add workout for selected day"]').click();
    fixture.detectChanges(); await fixture.whenStable();
    const generate = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('Generate with AI'))!;
    vi.mocked(TestBed.inject(AppHapticsService).selection).mockClear(); generate.click();
    expect(TestBed.inject(DayWorkoutService).open).toHaveBeenCalledWith(planningUserUid, '2026-08-03', undefined);
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', 'today-sheet', undefined);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
  });
  it('shows read-only tags beneath linked and unlinked activity titles without adding tap targets', async () => {
    const fixture = await renderDayDetails([
      Object.assign(createEvent(), { tags: [' Race ', 'race', 'Autumn build'], benchmarkReviewTags: ['Old tag'] }),
      Object.assign(createEvent('Evening run', undefined, 'Running', {}, ''), { benchmarkReviewTags: ['Easy'] }),
      Object.assign(createEvent('Untagged run', undefined, 'Running', {}, 'untagged'), { tags: [], benchmarkReviewTags: ['Hidden legacy'] }),
    ]);

    const rows = [...fixture.nativeElement.querySelectorAll('.calendar-day-event-item')];
    expect(rows.map(row => [...row.querySelectorAll('.calendar-activity-tag-label')].map(tag => tag.textContent)))
      .toEqual([['Race', 'Autumn build'], ['Easy'], []]);
    expect(rows[0].querySelector('.calendar-day-entry-title')?.nextElementSibling?.tagName)
      .toBe('APP-CALENDAR-ACTIVITY-TAGS');
    expect(rows[0].querySelector('button, [tabindex="0"]')).toBeNull();
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    requireTestElement(rows[0].querySelector('.calendar-activity-tag-label'), HTMLElement).click();
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
  });

  it('offers the selected full day from the Today sheet and preserves the return date', async () => {
    const fixture = await renderDayDetails([]);
    const link = optionalTestElement(fixture.nativeElement.querySelector('.calendar-day-details-full-day'), HTMLAnchorElement);
    expect(link?.getAttribute('href')).toBe('/calendar/day/2026-08-03');
    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    const prepareReturn = vi.spyOn(navigation, 'prepareReturn');
    const dismiss = vi.spyOn(TestBed.inject(MatBottomSheetRef), 'dismiss');
    const haptics = vi.spyOn(TestBed.inject(AppHapticsService), 'selection');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    link.click();
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', 'today-sheet', undefined);
    expect(dismiss).toHaveBeenCalledOnce();
    expect(haptics).toHaveBeenCalledOnce();
  });

  it('marks a full day opened from the dashboard Today calendar for a dashboard return', async () => {
    const fixture = await renderDayDetails([], { returnToDashboard: true });
    const link = optionalTestElement(fixture.nativeElement.querySelector('.calendar-day-details-full-day'), HTMLAnchorElement);
    expect(link?.getAttribute('href')).toBe('/calendar/day/2026-08-03?from=dashboard&calendarSurface=today-sheet');
  });

  it('carries the mini-calendar displayed period into Full day', async () => {
    const fixture = await renderDayDetails([], { calendarReturn: { view: 'month', anchor: '2026-08-01' } });
    const link = requireTestElement(fixture.nativeElement.querySelector('.calendar-day-details-full-day'), HTMLAnchorElement);
    expect(link.getAttribute('href')).toBe('/calendar/day/2026-08-03?calendarView=month&calendarAnchor=2026-08-01');
  });

  it('keeps the full-day link out of public day sheets', async () => {
    const fixture = await renderDayDetails([], { privateHealthEnabled: false });
    expect(fixture.nativeElement.querySelector('.calendar-day-details-full-day')).toBeNull();
  });

  it('closes the day sheet with one selection haptic', async () => {
    const fixture = await renderDayDetails([]);
    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Close day details"]'), HTMLButtonElement).click();
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
  });

  it.each(['another-user', null])('hides all planning UI for viewer %s, including a retained day sheet', async uid => {
    const fixture = await renderDayDetails(createEvent(), { plannedWorkouts: [{ workout: createPlannedWorkout() }] });
    const users = TestBed.inject(AppUserService);
    (users.user as unknown as ReturnType<typeof signal>).set(uid ? { uid } : null);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-planned')).toBeNull();
    expect(fixture.nativeElement.querySelector('a[href*="/training/plans"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('.calendar-day-details-full-day')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Morning run');
  });
  it('shows plain-text notes with actual dates, supports note-only days, and clears stale selections', async () => {
    const note: TimelineNote = { id: 'a'.repeat(64), category: 'travel', color: 'purple', title: '<b>Trip</b>', startDate: '2026-08-01', endDate: null, timeZone: 'UTC', revision: 1, createdAtMs: 1, updatedAtMs: 1 };
    const notes = signal<readonly TimelineNote[]>([note]);
    const fixture = await renderDayDetails([], { timelineNotes: notes });
    expect(fixture.nativeElement.querySelector('#calendar-day-notes-title')?.textContent).toBe('Timeline notes');
    expect(fixture.nativeElement.textContent).not.toContain('No completed activities for this day');
    expect(fixture.nativeElement.querySelector('.calendar-day-total')).toBeNull();
    const button = requireTestElement(fixture.nativeElement.querySelector('mat-action-list button'), HTMLButtonElement);
    expect(button.textContent).toContain('<b>Trip</b>');
    expect(button.textContent).toContain('Travel');
    expect(button.querySelector('mat-icon')?.textContent).toBe('flight');
    expect(requireTestElement(button.querySelector('mat-icon'), HTMLElement).style.color).toBe('rgb(158, 108, 236)');
    expect([...button.querySelectorAll('.calendar-day-entry-supporting')].map(line => line.textContent?.trim()))
      .toEqual(['Travel', '2026-08-01 – ongoing']);
    expect(button.querySelector('.calendar-day-entry-title')?.textContent).toBe('<b>Trip</b>');
    expect(button.querySelector('.calendar-day-entry')?.tagName).toBe('SPAN');
    expect(button.querySelector('b')).toBeNull();
    expect(fixture.nativeElement.querySelector('#calendar-day-activities-title')).toBeNull();
    button.click();
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledExactlyOnceWith(note.id);
    notes.set([{ ...note, color: 'default' }]); fixture.detectChanges();
    expect(requireTestElement(button.querySelector('mat-icon'), HTMLElement).style.color).toBe('rgb(125, 125, 125)');
    notes.set([]); fixture.detectChanges();
    fixture.componentInstance.selectNote(note.id);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('mat-action-list')).toBeNull();
  });
  it('shows family totals and event detail links', async () => {
    const fixture = await renderDayDetails(createEvent());

    expect(fixture.nativeElement.textContent).toContain('Running');
    expect(fixture.nativeElement.textContent).toContain('Morning run');
    expect(fixture.nativeElement.querySelector('.calendar-day-event-item')?.getAttribute('href'))
      .toBe(`/user/${planningUserUid}/event/event-1`);
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-copy strong')?.textContent?.trim()).toBe('Running');
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-value')?.textContent?.trim()).toBe('1h');
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-row--link')?.getAttribute('href'))
      .toBe(`/user/${planningUserUid}/event/event-1`);
    expect(fixture.nativeElement.querySelector('.calendar-day-number')?.textContent?.trim()).toBe('1');
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-count-value')?.textContent?.trim()).toBe('1');
    expect(fixture.nativeElement.querySelector('app-bottom-sheet-header h2')?.textContent?.trim())
      .toBe('Mon, Aug 3');
    expect(fixture.nativeElement.querySelectorAll('.bottom-sheet-title-numeric')).toHaveLength(0);
    expect([...fixture.nativeElement.querySelectorAll('.calendar-day-event-metric')]
      .map((part: HTMLElement) => part.textContent?.trim())).toEqual(['8:30 AM', '1h']);
    expect([...fixture.nativeElement.querySelectorAll('h3')].map((heading: HTMLElement) => heading.textContent?.trim()))
      .toEqual(['Planned workouts', 'Completed activities', 'Completed activity details']);
  });

  it('shows the day total and per-activity Training impact in the Dashboard day sheet', async () => {
    const event = createEvent('Morning run', undefined, 'Running', {
      'Training Stress Score': 42,
    });

    const startDate = event.startDate as Date;
    const dayMs = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate());

    const formPoints = buildTrainingLoadPoints([{ dayMs, load: 42 }]).map(point => ({
      time: point.dayMs, trainingStressScore: point.load, ctl: point.ctl, atl: point.atl,
      formSameDay: point.formSameDay, formPriorDay: point.formPriorDay,
    }));

    const fixture = await renderDayDetails(event, {
      trainingImpact: signal({ status: 'ready', formPoints }),
    });

    const summary = fixture.nativeElement.querySelector('app-training-impact[title="Day training impact"]');
    expect(summary?.getAttribute('variant')).toBe('compact');
    expect(summary?.querySelector('.training-impact-metrics')).toBeNull();
    expect(summary?.querySelector('.training-impact-compact')?.getAttribute('aria-label'))
      .toContain('Fitness load (CTL) +1. Fatigue load (ATL) +6. Freshness (Form) −5');
    expect(summary?.textContent).toContain('Fitness load rose after normal decay');
    expect(fixture.nativeElement.querySelector('.calendar-day-event-item app-training-impact')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('+1 CTL · +6 ATL · −5 Form');
  });

  it.each(['updating', 'error', 'private'] as const)('keeps compact Training-impact state %s explicit', async status => {
    const fixture = await renderDayDetails(createEvent('Morning run', undefined, 'Running', {
      'Training Stress Score': 42,
    }), { trainingImpact: signal({ status, formPoints: null }) });

    const summary = fixture.nativeElement.querySelector('app-training-impact[title="Day training impact"]');

    if (status === 'private') {
      expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();

      return;
    }

    const compact = summary.querySelector('.training-impact-compact');
    expect(compact.getAttribute('role')).toBe(status === 'error' ? 'alert' : 'status');
    expect(compact.getAttribute('aria-busy')).toBe(status === 'updating' ? 'true' : 'false');
    expect(compact.textContent).toContain(status === 'error'
      ? 'Training impact could not be loaded.' : 'Updating Training impact…');
    expect(summary.textContent).not.toContain('CTL ·');
  });

  it('retains partial-coverage copy beside the compact total and labels the activity without TSS', async () => {
    const event = createEvent('Morning run', undefined, 'Running', { 'Training Stress Score': 42 });
    const dayMs = Date.UTC(2026, 7, 3);

    const formPoints = buildTrainingLoadPoints([{ dayMs, load: 42 }]).map(point => ({
      time: point.dayMs, trainingStressScore: point.load, ctl: point.ctl, atl: point.atl,
      formSameDay: point.formSameDay, formPriorDay: point.formPriorDay,
    }));

    const fixture = await renderDayDetails([
      event, createEvent('Evening run', undefined, 'Running', {}, 'event-2'),
    ], { trainingImpact: signal({ status: 'ready', formPoints }) });

    const summary = fixture.nativeElement.querySelector('app-training-impact[title="Day training impact"]');
    expect(summary.textContent).toContain('+1 CTL · +6 ATL · −5 Form');
    expect(summary.nextElementSibling?.getAttribute('role')).toBe('status');
    expect(summary.nextElementSibling?.textContent).toContain('Some completed activities have no available Training impact.');
    expect(fixture.nativeElement.textContent).toContain('Training impact unavailable — this activity has no TSS.');
  });

  it('keeps planned workouts separate and offers active-plan and standalone add paths', async () => {
    const fixture = await renderDayDetails([], { plannedWorkouts: [{
      workout: createPlannedWorkout(),
      planName: 'Autumn build',
      color: 'purple',
    }] });

    const addButton = optionalTestElement(fixture.nativeElement.querySelector('.calendar-day-plan-add'), HTMLButtonElement);

    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item')?.getAttribute('href'))
      .toBe('/training/plans/workout/workout-1');
    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item')?.textContent)
      .toContain('Autumn build · Planned');
    expect(fixture.nativeElement.querySelectorAll('.calendar-day-planned-item .calendar-day-entry-supporting')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item')?.textContent).not.toContain('30m 00s');
    expect(fixture.nativeElement.querySelector('.calendar-day-planned-accent')).toBeNull();
    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item app-activity-type-icon')).toBeTruthy();
    expect(addButton?.getAttribute('aria-label')).toBe('Add workout for selected day');
    addButton.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const actions = [...document.querySelectorAll('.mat-mdc-menu-panel a[mat-menu-item]')];
    expect(actions.map(action => action.getAttribute('href'))).toEqual([
      '/training/plans/new?date=2026-08-03',
      '/training/plans/standalone/new?date=2026-08-03',
      '/training/plans/library?date=2026-08-03',
    ]);
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    expect(actions[2].textContent).toContain('Add from library');
    const haptics = TestBed.inject(AppHapticsService).selection;
    vi.mocked(haptics).mockClear();
    actions[2].click();
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', undefined, undefined);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
    expect(haptics).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.textContent).not.toContain('No completed activities for this day.');
    expect(fixture.nativeElement.querySelector('.calendar-day-total')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-labelledby="calendar-day-family-title"]')).toBeNull();
  });

  it('keeps planned workout rows navigation-only, without duplicate buttons or calls', async () => {
    const fixture = await renderDayDetails([], {
      plannedWorkouts: [{ workout: createPlannedWorkout(), planName: 'Autumn build' }],
      scheduleSource: () => null,
    });

    const list = fixture.nativeElement.querySelector('.calendar-day-planned mat-nav-list');
    const link = requireTestElement(list.querySelector('a'), HTMLAnchorElement);
    expect(list.querySelector('button')).toBeNull();
    expect(list.textContent).not.toContain('content_copy');
    expect(link.parentElement?.tagName).toBe('MAT-NAV-LIST');
    expect(link.getAttribute('href')).toBe('/training/plans/workout/workout-1');
    expect(TestBed.inject(AppHapticsService).selection).not.toHaveBeenCalled();
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    link.click();
    await fixture.whenStable();
    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', undefined, undefined);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledExactlyOnceWith();
    expect(TestBed.inject(AppHapticsService).selection).toHaveBeenCalledOnce();
    expect(TestBed.inject(TrainingWorkoutDuplicateService).duplicate).not.toHaveBeenCalled();
  });

  it('shows exact completion links as completed without adding them to recorded activity totals', async () => {
    const fixture = await renderDayDetails([], { plannedWorkouts: [{
      workout: createPlannedWorkout(),
      planName: 'Autumn build',
      completed: true,
    }] });

    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item')?.textContent)
      .toContain('Autumn build · Completed · activity linked');
    expect(fixture.nativeElement.querySelector('.calendar-day-total')).toBeNull();
    expect(fixture.nativeElement.querySelector('#calendar-day-activities-title')).toBeNull();
    expect(fixture.componentInstance.day().eventCount).toBe(0);
  });

  it('keeps navigation icons decorative and workout links free of secondary actions', async () => {
    const fixture = await renderDayDetails(createEvent(), {
      plannedWorkouts: [{ workout: createPlannedWorkout(), planName: 'Autumn build' }],
    });

    const metaSlots = [...fixture.nativeElement.querySelectorAll('.calendar-day-item-meta')];
    expect(metaSlots).toHaveLength(2);
    expect(metaSlots.every(slot => slot.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(metaSlots.map(slot => slot.textContent?.trim()))
      .toEqual(['chevron_right', 'chevron_right']);
    const sportIcons = [...fixture.nativeElement.querySelectorAll('.calendar-day-entry app-activity-type-icon')];
    expect(sportIcons).toHaveLength(2);
    expect(sportIcons.every(icon => icon.getAttribute('size') === '20px' && icon.getAttribute('aria-hidden') === 'true')).toBe(true);
    const plannedRow = fixture.nativeElement.querySelector('.calendar-day-planned-item');
    expect(plannedRow.querySelector('button')).toBeNull();
    expect(plannedRow.querySelector('.calendar-day-planned-accent')).toBeNull();
  });

  it('updates an already-open day when the planned-workout listener finishes', async () => {
    const status = signal<'loading' | 'ready' | 'error'>('loading');
    const planned = signal<PlannedWorkoutCalendarEntry[]>([]);

    const fixture = await renderDayDetails([], {
      plannedWorkoutsSource: () => planned(),
      plannedWorkoutsStatusSource: () => status(),
    });

    expect(fixture.nativeElement.textContent).toContain('Loading planned workouts');

    planned.set([{ workout: createPlannedWorkout(), planName: 'Autumn build' }]);
    status.set('ready');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.calendar-day-planned-item')?.textContent)
      .toContain('Autumn build · Planned');
    expect(fixture.nativeElement.textContent).not.toContain('Loading planned workouts');
  });

  it('uses Barlow Condensed only for numeric day-detail content, not the date title', () => {
    const detailsStyles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/calendar-day-details/calendar-day-details.component.scss'),
      'utf8',
    );

    const listStyles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/activity-calendar-volume-list/activity-calendar-volume-list.component.scss'),
      'utf8',
    );

    const template = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/calendar-day-details/calendar-day-details.component.html'),
      'utf8',
    );

    expect(detailsStyles).toMatch(
      /\.calendar-day-number,\s*\.calendar-day-event-metric\s*\{[^}]*font-family:\s*var\(--qs-font-numeric\)/s,
    );
    expect(listStyles).toMatch(
      /\.calendar-family-volume-count-value\s*\{[^}]*font-family:\s*var\(--qs-font-numeric\)/s,
    );
    expect(template).toContain('<app-bottom-sheet-header [title]="compactTitle" icon="calendar_month">');
    expect(template).not.toContain('[titleSegments]');
  });

  it('keeps a family summary non-clickable when it contains multiple events', async () => {
    const fixture = await renderDayDetails([
      createEvent('Morning run', undefined, 'Running', {}, 'event-1'),
      createEvent('Evening run', undefined, 'Running', {}, 'event-2'),
    ]);

    expect(fixture.componentInstance.familyVolumeRows()[0].route).toBeNull();
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-row--link')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.calendar-day-event-item')).toHaveLength(2);
  });

  it('records the calendar day before opening an event and dismisses the sheet', async () => {
    const fixture = await renderDayDetails(createEvent());
    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    const bottomSheetRef = TestBed.inject(MatBottomSheetRef);
    const prepareReturn = vi.spyOn(navigation, 'prepareReturn');

    fixture.componentInstance.prepareEventNavigation(['/user', planningUserUid, 'event', 'event-1']);

    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', undefined, undefined);
    expect(bottomSheetRef.dismiss).toHaveBeenCalledOnce();
  });

  it('records the calendar day before opening a workout path and dismisses the sheet', async () => {
    const fixture = await renderDayDetails([], { plannedWorkouts: [{ workout: createPlannedWorkout() }] });
    const navigation = TestBed.inject(CalendarDayDetailsNavigationService);
    const bottomSheetRef = TestBed.inject(MatBottomSheetRef);
    const prepareReturn = vi.spyOn(navigation, 'prepareReturn');

    fixture.componentInstance.prepareWorkoutNavigation();

    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', undefined, undefined);
    expect(bottomSheetRef.dismiss).toHaveBeenCalledOnce();
  });

  it.each(['activity', 'workout'])('restores the Dashboard Today sheet after an %s visit', async destination => {
    const calendarReturn = { view: 'month' as const, anchor: '2026-08-01' };
    const fixture = await renderDayDetails(createEvent(), { returnToDashboard: true, calendarReturn });
    const prepareReturn = vi.spyOn(TestBed.inject(CalendarDayDetailsNavigationService), 'prepareReturn');

    if (destination === 'activity') {
      fixture.componentInstance.prepareEventNavigation(['/user', planningUserUid, 'event', 'event-1']);
    } else {
      fixture.componentInstance.prepareWorkoutNavigation();
    }

    expect(prepareReturn).toHaveBeenCalledWith('/', '2026-08-03', 'today-sheet', calendarReturn);
    expect(TestBed.inject(MatBottomSheetRef).dismiss).toHaveBeenCalledOnce();
  });

  it('replaces generic timestamp names without repeating the activity type', async () => {
    const fixture = await renderDayDetails(createEvent('2026-08-03T08:30:00.000Z', 'New Event'));
    const row = fixture.componentInstance.eventRows()[0];

    expect(row.label).toBe('Running');
    expect(row.detailLabel).not.toContain('Running');
    expect(fixture.nativeElement.textContent).not.toContain('2026-08-03T08:30:00.000Z');
    expect(fixture.nativeElement.querySelector('.calendar-day-details')?.getAttribute('aria-label'))
      .toBe('Monday, August 3, 2026');
  });

  it('renders each event with its resolved activity icon', async () => {
    const fixture = await renderDayDetails(createEvent('2026-08-03T08:30:00.000Z', 'Downhill ride', 'Downhill Cycling'));

    const eventIcon = fixture.nativeElement.querySelector('mat-nav-list app-activity-type-icon mat-icon');
    expect(eventIcon?.textContent?.trim()).toBe('terrain');
  });

  it('shows day and activity distance and descent while excluding downhill ascent', async () => {
    const fixture = await renderDayDetails(createEvent(
      'Downhill ride',
      undefined,
      'Downhill Cycling',
      {
        [DataDistance.type]: 20_000,
        [DataAscent.type]: 900,
        [DataDescent.type]: 1200,
      },
    ));

    const groupStats = [...fixture.nativeElement.querySelectorAll(
      '[aria-labelledby="calendar-day-family-title"] .calendar-family-volume-stat',
    )]
      .map((stat: HTMLElement) => stat.getAttribute('aria-label'));

    expect(groupStats).toEqual([
      'Distance 20.00 Km',
      'Descent 1,200 m',
    ]);

    const eventStats = [...fixture.nativeElement.querySelectorAll('.calendar-day-event-metrics .calendar-family-volume-stat')]
      .map((stat: HTMLElement) => stat.getAttribute('aria-label'));

    expect(eventStats).toEqual([
      'Distance 20.00 Km',
      'Descent 1,200 m',
    ]);
    const eventItem = fixture.nativeElement.querySelector('.calendar-day-event-item');
    expect(eventItem?.querySelector('.calendar-day-event-supporting .calendar-day-event-detail')?.textContent?.trim())
      .toBe('Downhill Cycling - 8:30 AM - 1h');
    expect(eventItem?.querySelector('.calendar-day-event-metrics')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.calendar-family-volume-track')?.getAttribute('role'))
      .toBe('progressbar');
  });

  it('uses the shared bottom-sheet surface without an inset background', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/calendar-day-details/calendar-day-details.component.scss'),
      'utf8',
    );

    expect(styles).not.toMatch(/\.calendar-day-details\s*\{[^}]*\bbackground\s*:/s);
  });
  it('does not call a note day empty while activities load or fail, and updates when they arrive', async () => {
    const day = buildActivityCalendarViewModel([createEvent()], { view: 'month', anchorDate: new Date(2026, 7, 3) })
      .months[0].days.find(day => day.eventCount)!;

    const activities = signal({ status: 'loading' as 'loading' | 'ready' | 'error', day });
    const fixture = await renderDayDetails([], { activities });
    expect(fixture.nativeElement.textContent).toContain('Loading activities');
    expect(fixture.nativeElement.querySelector('.calendar-day-details-content > p[role="status"]')?.classList.contains('calendar-day-empty')).toBe(true);
    expect(fixture.nativeElement.textContent).not.toContain('No activities on this day');
    activities.set({ status: 'error', day }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Activities could not be loaded');
    expect(fixture.nativeElement.querySelector('.calendar-day-details-content > p[role="status"]')?.classList.contains('calendar-day-empty')).toBe(true);
    expect(fixture.nativeElement.textContent).not.toContain('No activities on this day');
    activities.set({ status: 'ready', day }); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Morning run');
    expect(fixture.nativeElement.querySelector('.calendar-day-number')?.textContent).toBe('1');
    activities.set({ status: 'ready', day: { ...day, eventCount: 0, events: [] } }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day-total')).toBeNull();
    expect(fixture.nativeElement.querySelector('#calendar-day-activities-title')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-training-impact')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('No completed activities');
  });

  it('omits the entire completed section on an empty ready day but retains recovery and planning', async () => {
    const fixture = await renderDayDetails([]);
    expect(fixture.nativeElement.querySelector('.calendar-day-total')).toBeNull();
    expect(fixture.nativeElement.querySelector('#calendar-day-family-title')).toBeNull();
    expect(fixture.nativeElement.querySelector('#calendar-day-activities-title')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('No completed activities');
    expect(fixture.nativeElement.querySelector('app-calendar-day-context')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.calendar-day-plan-add')).toBeTruthy();
  });

  it('keeps the header outside the day-detail scroll region', () => {
    const componentStyles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/calendar-day-details/calendar-day-details.component.scss'),
      'utf8',
    );

    const globalStyles = readFileSync(resolve(process.cwd(), 'src/styles/_overlays.scss'), 'utf8');

    expect(componentStyles).toMatch(/:host\s*\{[^}]*display:\s*flex[^}]*min-height:\s*0/s);
    expect(componentStyles).toMatch(/:host\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0[^}]*overflow-x:\s*hidden/s);
    expect(componentStyles).toMatch(/\.calendar-day-details\s*\{[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/s);
    expect(componentStyles).toMatch(/\.calendar-day-details-content\s*\{[^}]*max-width:\s*100%[^}]*min-width:\s*0[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none[^}]*touch-action:\s*pan-y/s);
    expect(componentStyles).toMatch(/\.calendar-day-details-content > \*\s*\{[^}]*min-width:\s*0/s);
    expect(componentStyles).toMatch(/app-calendar-day-context\s*\{[^}]*container-type:\s*inline-size/s);
    expect(globalStyles).toMatch(/\.mat-bottom-sheet-container\s*\{[^}]*display:\s*flex !important/s);
    expect(componentStyles).toMatch(/@media \(max-width:\s*360px\)\s*\{[\s\S]*?\.calendar-day-section-heading\s*\{[^}]*flex-direction:\s*column/s);
  });

});

async function renderDayDetails(eventOrEvents: EventInterface | EventInterface[], overrides: Partial<CalendarDayDetailsData> = {}) {
  const events = Array.isArray(eventOrEvents) ? eventOrEvents : [eventOrEvents];

  const model = buildActivityCalendarViewModel(events, {
    view: 'month',
    anchorDate: new Date(2026, 7, 3),
    startOfWeek: DaysOfTheWeek.Monday,
    locale: 'en-US',
  });

  const data: CalendarDayDetailsData = {
    day: model.months[0].days.find(day => day.dateKey === '2026-08-03'),
    userId: planningUserUid,
    locale: 'en-US',
    ...overrides,
  } as CalendarDayDetailsData;

  await TestBed.configureTestingModule({
    imports: [CalendarDayDetailsComponent],
    providers: [
      provideRouter([]),
      { provide: TrainingPlansService, useValue: {} },
      { provide: TrainingGoalsService, useValue: { watch: () => of({ status: 'ready', goals: [] }), isOwner: () => false } },
      { provide: DayWorkoutService, useValue: { canGenerate: () => false, open: vi.fn(), isOwner: (uid: string) => uid === data.userId } },
      { provide: MAT_BOTTOM_SHEET_DATA, useValue: data },
      { provide: AppUserService, useValue: { user: signal({ uid: data.userId }) } },
      { provide: MatBottomSheetRef, useValue: { dismiss: vi.fn() } },
      { provide: AppHapticsService, useValue: { selection: vi.fn(), success: vi.fn(), error: vi.fn() } },
      { provide: AppThemeService, useValue: { appTheme: signal('normal') } },
      // The embedded context also serves previews, where duplication is retained.
      { provide: TrainingWorkoutDuplicateService, useValue: { duplicate: vi.fn() } },
      { provide: CalendarDayHealthService, useValue: { watch: vi.fn(() => of({ sessions: [], hrvSeries: [], derived: null, sleepError: false, hrvError: false, readinessError: false, recoveryError: false })) } },
      {
        provide: AppEventColorService,
        useValue: {
          getActivityColor: vi.fn().mockReturnValue(''),
          getColorForActivityTypeByActivityTypeGroup: vi.fn().mockReturnValue(''),
        },
      },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(CalendarDayDetailsComponent);
  fixture.detectChanges();

  return fixture;
}

function createPlannedWorkout() {
  return {
    schemaVersion: 1 as const,
    id: 'workout-1',
    planId: 'plan-1',
    localDate: '2026-08-03',
    lifecycle: 'planned' as const,
    title: 'Tempo intervals',
    structure: {
      version: 1 as const,
      sport: ActivityTypes.Running,
      nodes: [{
        kind: 'step' as const,
        id: 'steady',
        purpose: 'work' as const,
        ending: { kind: 'time' as const, seconds: 1800 },
        targets: [],
      }],
    },
    revision: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

function createEvent(
  name = 'Morning run',
  description?: string,
  activityType = 'Running',
  metricOverrides: Partial<Record<string, number | null>> = {},
  eventId = 'event-1',
): EventInterface {
  const metrics: Record<string, number | null> = {
    [DataDuration.type]: 3600,
    ...metricOverrides,
  };

  return {
    name,
    description,
    startDate: new Date(2026, 7, 3, 8, 30),
    getID: () => eventId,
    getActivityTypesAsArray: () => [activityType === 'Downhill Cycling' ? ActivityTypes.DownhillCycling : ActivityTypes.Running],
    getActivityTypesAsString: () => activityType,
    getStat: (type: string) => {
      const value = metrics[type];
      return value === null || value === undefined ? null : { getValue: () => value };
    },
  } as unknown as EventInterface;
}
