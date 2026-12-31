import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatTooltip } from '@angular/material/tooltip';
import { ActivityTypes } from '@sports-alliance/sports-lib';
import type { ScheduledWorkoutV1, TrainingPlanV1 } from '@shared/training-plans';
import { AppHapticsService } from '../../services/app.haptics.service';
import { PlanScheduleCalendarComponent } from './plan-schedule-calendar.component';
import { trainingPlanAppearance } from '../../helpers/training-plan-appearance.helper';
import { requireTestElement } from '../../test-support/dom-elements';

describe('PlanScheduleCalendarComponent', () => {
  const plan: TrainingPlanV1 = {
    schemaVersion: 1, id: 'plan', name: 'Build', lifecycle: 'paused', startLocalDate: '2026-09-09', endLocalDate: '2026-10-06',
    revision: 1, lastCheckpointRevision: 1, workoutCount: 1, createdAtMs: 1, updatedAtMs: 1,
  };

  const workout: ScheduledWorkoutV1 = {
    schemaVersion: 1, id: 'workout', title: 'A long workout title '.repeat(6), localDate: '2026-09-12', planId: 'plan', lifecycle: 'skipped',
    structure: { version: 1, sport: ActivityTypes.Running, nodes: [] }, revision: 1, createdAtMs: 1, updatedAtMs: 1,
  };

  let selection: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    selection = vi.fn();
    await TestBed.configureTestingModule({
      imports: [PlanScheduleCalendarComponent],
      providers: [{ provide: AppHapticsService, useValue: { selection } }],
    }).compileComponents();
  });

  async function render() {
    const fixture = TestBed.createComponent(PlanScheduleCalendarComponent);
    fixture.componentRef.setInput('plan', plan);
    fixture.componentRef.setInput('workouts', [workout]);
    fixture.componentRef.setInput('selectedDate', '2026-09-09');
    fixture.componentRef.setInput('today', '2026-09-09');
    fixture.componentInstance.dateSelected.subscribe(date => fixture.componentRef.setInput('selectedDate', date));
    fixture.detectChanges();
    await fixture.whenStable();

    return fixture;
  }

  it('labels dates, disables outside days, retains complete workout labels, and keeps hydration/no-ops silent', async () => {
    const fixture = await render();
    const date = requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-09-08"]'), HTMLButtonElement);
    expect(date.disabled).toBe(true);
    expect(date.getAttribute('aria-label')).toContain('Outside this plan');
    const workoutButton = fixture.debugElement.query(By.css('.calendar-workout'));
    expect(fixture.componentInstance.workoutActionVerb()).toBe('Edit');
    expect(workoutButton.nativeElement.getAttribute('aria-label')).toBe(`Edit ${workout.title}, skipped`);
    expect(workoutButton.injector.get(MatTooltip).message).toBe(`${workout.title} · Skipped`);
    expect(fixture.nativeElement.querySelector('.calendar-workout--skipped')).toBeTruthy();
    fixture.componentInstance.selectDate('2026-09-09');
    fixture.componentInstance.selectDate(null);
    fixture.componentInstance.selectDate('2026-10-07');
    expect(selection).not.toHaveBeenCalled();
    requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-09-12"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedDate()).toBe('2026-09-12');
    expect(selection).toHaveBeenCalledOnce();
  });

  it('allows public previews to replace presentation copy without changing authenticated defaults', async () => {
    const fixture = await render();
    fixture.componentRef.setInput('workoutActionVerb', 'Preview');
    fixture.componentRef.setInput('calendarHint', 'Choose a sample date; nothing is saved.');
    fixture.detectChanges();

    const workoutButton = fixture.debugElement.query(By.css('.calendar-workout'));
    expect(workoutButton.nativeElement.getAttribute('aria-label')).toBe(`Preview ${workout.title}, skipped`);
    expect(workoutButton.injector.get(MatTooltip).message).toBe(`Preview ${workout.title} · Skipped`);
    expect(fixture.nativeElement.querySelector('.calendar-hint')?.textContent)
      .toContain('Choose a sample date; nothing is saved.');
    expect(fixture.nativeElement.querySelector('.calendar-hint')?.textContent)
      .toContain('Weeks start on Monday. Saturday and Sunday are tinted.');
  });

  it('navigates months within the range and keeps arrow-key selection and focus together across months', async () => {
    const fixture = await render();
    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Next plan month"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.selectedDate()).toBe('2026-10-01');
    expect(document.activeElement?.getAttribute('data-plan-date')).toBe('2026-10-01');
    expect(requireTestElement(fixture.nativeElement.querySelector('[aria-label="Next plan month"]'), HTMLButtonElement).disabled).toBe(true);
    const current = requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-10-01"]'), HTMLButtonElement);
    current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.selectedDate()).toBe('2026-09-30');
    expect(document.activeElement?.getAttribute('data-plan-date')).toBe('2026-09-30');
    expect(selection).toHaveBeenCalledTimes(2);
    fixture.componentInstance.onDayKeydown(new KeyboardEvent('keydown', { key: 'PageDown' }), '2026-09-30');
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedDate()).toBe(plan.endLocalDate);
  });

  it('keeps the full final month visible when the plan end is selected', async () => {
    const fixture = await render();
    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Next plan month"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    const end = requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-10-06"]'), HTMLButtonElement);
    end.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedDate()).toBe(plan.endLocalDate);
    expect(fixture.nativeElement.querySelectorAll('.calendar-day')).toHaveLength(35);
    expect(requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-10-07"]'), HTMLButtonElement).disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-plan-date="2026-11-01"]')).toBeTruthy();
    expect(selection).toHaveBeenCalledTimes(2);
  });

  it('updates its plan accent without changing dates, weekends, workouts or selection', async () => {
    const fixture = await render();
    const calendar = requireTestElement(fixture.nativeElement.querySelector('.plan-calendar'), HTMLElement);
    expect(calendar.style.getPropertyValue('--plan-calendar-color')).toBe(trainingPlanAppearance(plan).color);
    fixture.componentRef.setInput('plan', { ...plan, color: 'purple' });
    fixture.detectChanges();
    expect(calendar.style.getPropertyValue('--plan-calendar-color')).toBe(trainingPlanAppearance({ color: 'purple' }).color);
    expect(fixture.nativeElement.querySelectorAll('.calendar-day')).toHaveLength(35);
    expect(fixture.nativeElement.querySelectorAll('.calendar-day--weekend')).toHaveLength(10);
    expect(fixture.componentInstance.selectedDate()).toBe('2026-09-09');
    expect(fixture.nativeElement.querySelectorAll('.calendar-workout--skipped')).toHaveLength(1);
    expect(selection).not.toHaveBeenCalled();
  });

  it('shows a linked activity compactly without changing the scheduled workout state', async () => {
    const fixture = await render();
    fixture.componentRef.setInput('completedWorkoutIds', [workout.id]);
    fixture.detectChanges();
    const edit = requireTestElement(fixture.nativeElement.querySelector('.calendar-workout'), HTMLButtonElement);
    expect(edit.getAttribute('aria-label')).toBe(`Edit ${workout.title}, skipped, completed, activity linked`);
    expect(edit.textContent?.replace(/\s+/g, ' ').trim()).toBe(`Skipped · Completed · ${workout.title.trim()}`);
    expect(edit.classList).toContain('calendar-workout--completed');
    const count = fixture.nativeElement.querySelector('[data-plan-date="2026-09-12"] .calendar-day-count');
    expect(count?.querySelector('mat-icon')?.textContent?.trim()).toBe('task_alt');
    expect(workout.lifecycle).toBe('skipped');
    expect(selection).not.toHaveBeenCalled();
  });

  it('marks the configured first day and actual weekends without changing selection or disabled/today states', async () => {
    const fixture = await render();
    expect(fixture.nativeElement.querySelector('.calendar-weekday--week-start')?.textContent).toBe('Mon');

    for (const startOfWeek of [0, 6, 2, 1]) {
      fixture.componentRef.setInput('startOfWeek', startOfWeek);
      fixture.detectChanges();
      const headings = [...fixture.nativeElement.querySelectorAll('.calendar-weekdays span')];
      expect(headings[0].classList).toContain('calendar-weekday--week-start');
      expect(fixture.nativeElement.querySelectorAll('.calendar-weekday--week-start')).toHaveLength(1);
      expect(headings.filter(heading => heading.classList.contains('calendar-weekday--weekend'))
        .map(heading => heading.textContent).sort()).toEqual(['Sat', 'Sun']);
      expect(fixture.nativeElement.querySelector('.calendar-hint')?.textContent)
        .toContain(`Weeks start on ${fixture.componentInstance.month().weekStartLabel}. Saturday and Sunday are tinted.`);
      const saturday = requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-09-12"]'), HTMLButtonElement);
      expect(saturday.parentElement?.classList).toContain('calendar-day--weekend');
      expect(saturday.disabled).toBe(false);
      expect(fixture.nativeElement.querySelector('[data-plan-date="2026-09-11"]')?.parentElement.classList)
        .not.toContain('calendar-day--weekend');
      expect(fixture.nativeElement.querySelector('[aria-current="date"]')?.getAttribute('data-plan-date')).toBe('2026-09-09');
      expect(fixture.componentInstance.selectedDate()).toBe('2026-09-09');
    }

    expect(selection).not.toHaveBeenCalled();
    requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-09-12"]'), HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.calendar-day--selected')?.classList).toContain('calendar-day--weekend');
    const outsideWeekend = requireTestElement(fixture.nativeElement.querySelector('[data-plan-date="2026-09-05"]'), HTMLButtonElement);
    expect(outsideWeekend.disabled).toBe(true);
    expect(outsideWeekend.parentElement?.classList).toContain('calendar-day--weekend');
    expect(outsideWeekend.parentElement?.classList).toContain('calendar-day--outside');
    expect(selection).toHaveBeenCalledOnce();
  });

  it('opens a workout without a nested button and disables navigation and edits during mutation', async () => {
    const fixture = await render();
    const edit = vi.fn();
    fixture.componentInstance.workoutSelected.subscribe(edit);
    requireTestElement(fixture.nativeElement.querySelector('.calendar-workout'), HTMLButtonElement).click();
    expect(edit).toHaveBeenCalledWith(workout);
    expect(selection).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.querySelector('button button')).toBeNull();
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect([...fixture.nativeElement.querySelectorAll('button')].every((button: HTMLButtonElement) => button.disabled)).toBe(true);
    fixture.componentInstance.selectDate('2026-09-12');
    fixture.componentInstance.editWorkout(workout);
    fixture.componentInstance.onDayKeydown(new KeyboardEvent('keydown', { key: 'ArrowRight' }), '2026-09-09');
    expect(selection).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledOnce();
  });
});
