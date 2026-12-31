import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppUserService } from '../../../services/app.user.service';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheet, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { of } from 'rxjs';
import { ActivityCalendarService } from '../../../services/activity-calendar.service';
import { TrainingPlansService } from '../../../services/training-plans.service';
import { TrainingGoalsService } from '../../../services/training-goals.service';
import { TrainingImpactService } from '../../../services/training-impact.service';
import {
  CalendarMonthPickerBottomSheetComponent,
  type CalendarMonthPickerBottomSheetData,
} from './calendar-month-picker-bottom-sheet.component';
import { requireTestElement } from '../../../test-support/dom-elements';

describe('CalendarMonthPickerBottomSheetComponent', () => {
  const data: CalendarMonthPickerBottomSheetData = {
    user: { uid: 'user-1', settings: { unitSettings: {} } } as CalendarMonthPickerBottomSheetData['user'],
  };

  it('shows a pageable month grid with a stable header', async () => {
    const dismiss = vi.fn();
    const selection = vi.fn();
    const timelineNotes = signal(null);
    await TestBed.configureTestingModule({
      imports: [CalendarMonthPickerBottomSheetComponent],
      providers: [
        { provide: MAT_BOTTOM_SHEET_DATA, useValue: { ...data, timelineNotes } },
        { provide: AppHapticsService, useValue: { selection } },
        { provide: AppUserService, useValue: { user: signal(data.user), user$: of(data.user) } },
        { provide: MatBottomSheetRef, useValue: { dismiss } },
        { provide: MatBottomSheet, useValue: { open: vi.fn() } },
        { provide: ActivityCalendarService, useValue: { watchEvents: vi.fn().mockReturnValue(of([])) } },
        { provide: TrainingGoalsService, useValue: { watch: () => of({ status: 'ready', goals: [] }), isOwner: () => false, invalidateProgress: vi.fn() } },
        { provide: TrainingImpactService, useValue: { watch: vi.fn(() => of({ status: 'private', formPoints: null })) } },
        {
          provide: TrainingPlansService,
          useValue: {
            watchCalendarSchedule: vi.fn().mockReturnValue(of({
              state: { schemaVersion: 1, activePlanId: null, revision: 0, currentWorkoutCount: 0, updatedAtMs: 0 },
              plans: [],
              workouts: [],
              restDays: [],
            })),
            watchWorkoutCompletions: vi.fn().mockReturnValue(of([])),
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CalendarMonthPickerBottomSheetComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('app-bottom-sheet-header')?.textContent).toContain('Calendar');
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile-navigation')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Previous month"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Next month"]')).not.toBeNull();
    expect(fixture.debugElement.query(element => element.name === 'app-activity-calendar-tile').componentInstance.timelineNotes()).toBe(timelineNotes);
    const tile = fixture.debugElement.query(element => element.name === 'app-activity-calendar-tile').componentInstance;
    expect(tile.fillHeight()).toBe(false);
    expect(tile.calmMonth()).toBe(true);
    expect(fixture.nativeElement.querySelector('.activity-calendar--calm-month')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar--fill-height')).toBeNull();
    expect(fixture.nativeElement.querySelector('.activity-calendar-tile--auto-height')).not.toBeNull();
    expect(selection).not.toHaveBeenCalled();

    requireTestElement(fixture.nativeElement.querySelector('[aria-label="Close calendar"]'), HTMLButtonElement).click();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(selection).toHaveBeenCalledOnce();
  });

  it('keeps its header outside the scrollable month grid', () => {
    const styles = readFileSync(
      resolve(process.cwd(), 'src/app/components/calendar/calendar-month-picker-bottom-sheet/calendar-month-picker-bottom-sheet.component.scss'),
      'utf8',
    );

    expect(styles).toMatch(/:host\s*\{[^}]*display:\s*flex[^}]*min-height:\s*0/s);
    expect(styles).toMatch(/\.calendar-month-picker-bottom-sheet\s*\{[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden/s);
    expect(styles).toMatch(/\.calendar-month-picker-content\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/s);
    expect(styles).toMatch(/\.calendar-month-picker-content\s*\{[^}]*padding:\s*0;[^}]*overflow-y:\s*auto/s);
  });
});
