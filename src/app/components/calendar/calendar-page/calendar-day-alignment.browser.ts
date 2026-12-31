import { provideHttpClient } from '@angular/common/http';
import { Component, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter, RouterOutlet } from '@angular/router';
import { ActivityTypes, AppThemes, FileType, Privacy } from '@sports-alliance/sports-lib';
import { AppEventSummary } from '@shared/event-summary';
import { buildTrainingLoadPoints } from '@shared/training-load';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { Auth } from 'app/firebase/auth';
import { Subject, of } from 'rxjs';
import { BenchmarkModule } from '../../../modules/benchmark.module';
import { ActivityCalendarService } from '../../../services/activity-calendar.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppTimelineNotesService } from '../../../services/app.timeline-notes.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import { CalendarDayHealthService } from '../../../services/calendar-day-health.service';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { LoggerService } from '../../../services/logger.service';
import { TrainingGoalsService } from '../../../services/training-goals.service';
import { TrainingImpactService } from '../../../services/training-impact.service';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { TrainingWorkoutDuplicateService } from '../../../services/training-workout-duplicate.service';
import { CalendarPageComponent } from './calendar-page.component';

const user = { uid: 'synthetic-calendar-athlete', settings: { unitSettings: getDefaultUserUnitSettings() } };
const startDate = new Date(2026, 11, 28, 12).getTime();
const utcDate = new Date(startDate);
const trainingDay = Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());

const event = new AppEventSummary({
  id: 'synthetic-calendar-ride', name: 'Afternoon ride', startDate, endDate: startDate + 4_800_000,
  srcFileType: FileType.FIT, privacy: Privacy.Private, description: null, isMerge: false,
  stats: { Distance: 33000, Duration: 4800, Ascent: 0, 'Training Stress Score': 76.5, 'Activity Types': [ActivityTypes.Cycling] },
});

const events = [event];

const schedule: CurrentTrainingScheduleV1 = {
  state: { schemaVersion: 1, activePlanId: null, revision: 0, currentWorkoutCount: 0, updatedAtMs: 0 },
  plans: [], workouts: [],
};

const formPoints = buildTrainingLoadPoints([
  { dayMs: trainingDay - 86_400_000, load: 68 },
  { dayMs: trainingDay, load: 76.5 },
]).map(point => ({
  time: point.dayMs, trainingStressScore: point.load, ctl: point.ctl, atl: point.atl,
  formSameDay: point.formSameDay, formPriorDay: point.formPriorDay,
}));

@Component({
  selector: 'app-calendar-day-alignment-browser',
  standalone: true,
  imports: [RouterOutlet, BenchmarkModule],
  template: '<router-outlet />',
})
class CalendarDayAlignmentBrowserFixture {
  constructor() {
    // The real Calendar route owns the workspace padding.
    document.querySelector('body > main')?.classList.remove('qs-workspace-page');
  }
}

bootstrapApplication(CalendarDayAlignmentBrowserFixture, {
  providers: [
    provideAnimations(), provideHttpClient(),
    provideRouter([
      { path: 'calendar/day/:date', component: CalendarPageComponent, data: { calendarMode: 'day' } },
      { path: '', redirectTo: 'calendar/day/2026-12-28', pathMatch: 'full' },
    ]),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: Auth, useValue: { currentUser: user } },
    { provide: AppUserService, useValue: { user: signal(user), user$: of(user) } },
    { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
    { provide: ActivityCalendarService, useValue: { watchEvents: () => of(events), watchSummaryEvents: () => of({ events, complete: true }) } },
    { provide: TrainingPlansService, useValue: {
      watchSchedule: () => of(schedule), watchCalendarSchedule: () => of(schedule),
      watchWorkoutCompletions: () => of([]), watchWorkoutCompletionsForWorkouts: () => of([]),
    } },
    { provide: TrainingImpactService, useValue: { watch: () => of({ status: 'ready', formPoints }) } },
    { provide: CalendarDayHealthService, useValue: {
      watch: () => of({ sessions: [], hrvSeries: [], derived: null, sleepError: false, hrvError: false, readinessError: false, recoveryError: false }),
    } },
    { provide: CalendarDayDetailsNavigationService, useValue: {
      restorationFor: () => null, workoutDestinationFor: () => null, consumeRestoration: () => true,
      consumeWorkoutDestination: () => true, prepareReturn: () => true, prepareWorkoutDestination: () => true,
    } },
    { provide: AppTimelineNotesService, useValue: {
      uid: signal(user.uid), showOnCharts: signal(true), changes$: new Subject<void>(),
      loadRange: async () => ({ notes: [], incomplete: null }), cachedRange: () => null, isOwner: () => true,
    } },
    { provide: TrainingGoalsService, useValue: { watch: () => of({ status: 'ready', goals: [] }), isOwner: () => true, invalidateProgress: () => undefined } },
    { provide: DayWorkoutService, useValue: { canGenerate: () => false, isOwner: () => true } },
    { provide: TrainingWorkoutDuplicateService, useValue: {} },
    { provide: AppEventColorService, useValue: { getActivityColor: () => 'var(--mat-sys-primary)', getColorForActivityTypeByActivityTypeGroup: () => 'var(--mat-sys-primary)' } },
    { provide: AppHapticsService, useValue: { selection: () => undefined, success: () => undefined, error: () => undefined } },
    { provide: LoggerService, useValue: { error: console.error, captureMessage: () => undefined } },
  ],
}).catch(error => console.error(error));
