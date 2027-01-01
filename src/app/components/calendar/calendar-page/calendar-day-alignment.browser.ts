import { NgComponentOutlet } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, provideRouter, RouterOutlet } from '@angular/router';
import { ActivityTypes, AppThemes, FileType, Privacy, TileTypes, User } from '@sports-alliance/sports-lib';
import { AppEventSummary } from '@shared/event-summary';
import { buildTrainingLoadPoints } from '@shared/training-load';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { Auth } from 'app/firebase/auth';
import { NEVER, Subject, of } from 'rxjs';
import { BenchmarkModule } from '../../../modules/benchmark.module';
import { DashboardLibraryModule } from '../../../modules/dashboard-library.module';
import { DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE } from '../../../helpers/dashboard-special-chart-types';
import { ActivityCalendarService } from '../../../services/activity-calendar.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppBenchmarkFlowService } from '../../../services/app.benchmark-flow.service';
import { AppEventMergeService } from '../../../services/app.event-merge.service';
import { AppEventService } from '../../../services/app.event.service';
import { AppFileService } from '../../../services/app.file.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppOriginalFileDownloadService } from '../../../services/app.original-file-download.service';
import { AppProcessingService } from '../../../services/app.processing.service';
import { AppThemeService } from '../../../services/app.theme.service';
import { AppTimelineNotesService } from '../../../services/app.timeline-notes.service';
import { AppUserService } from '../../../services/app.user.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { CalendarDayDetailsNavigationService } from '../../../services/calendar-day-details-navigation.service';
import { CalendarDayHealthService } from '../../../services/calendar-day-health.service';
import { DashboardConfigurationService } from '../../../services/dashboard-configuration.service';
import { DayWorkoutService } from '../../../services/day-workout.service';
import { EventTagCatalogService } from '../../../services/event-tag-catalog.service';
import { EventTagService } from '../../../services/event-tag.service';
import { LoggerService } from '../../../services/logger.service';
import { TrainingGoalsService } from '../../../services/training-goals.service';
import { TrainingImpactService } from '../../../services/training-impact.service';
import { TrainingPlansService, type CurrentTrainingScheduleV1 } from '../../../services/training-plans.service';
import { TrainingWorkoutDuplicateService } from '../../../services/training-workout-duplicate.service';
import { TrainingSnapshotPreviewComponent } from '../../shared/training-summary/training-snapshot-preview.component';
import { TileChartComponent } from '../../tile/chart/tile.chart.component';
import { ActivityCalendarTileComponent } from '../activity-calendar-tile/activity-calendar-tile.component';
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

@Component({
  selector: 'app-calendar-tile-alignment-browser',
  standalone: true,
  imports: [ActivityCalendarTileComponent],
  template: `
    <main class="qs-workspace-page">
      <app-activity-calendar-tile [user]="tileUser" [view]="view" [dayContextEnabled]="true"
        [fillHeight]="false" [initialDateKey]="'2026-12-28'" [showPeriodTotals]="true" />
    </main>
  `,
})
class CalendarTileAlignmentBrowserRoute {
  readonly tileUser = Object.assign(new User(user.uid), { settings: user.settings });
  readonly view = inject(ActivatedRoute).snapshot.data['view'] === '30d' ? '30d' : 'month';
}

@Component({
  selector: 'app-calendar-tile-save-browser',
  standalone: true,
  imports: [DashboardLibraryModule, NgComponentOutlet],
  template: '<main class="qs-workspace-page"><ng-container *ngComponentOutlet="chart; inputs: inputs" /></main>',
})
class CalendarTileSaveBrowserRoute {
  readonly chart = TileChartComponent;
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;
  readonly inputs = {
    user: Object.assign(new User(user.uid), { settings: { ...user.settings, dashboardSettings: { tiles: [] } } }),
    chartType: DASHBOARD_ACTIVITY_CALENDAR_CHART_TYPE,
    type: TileTypes.Chart,
    size: { columns: 4, rows: 1 },
    order: 0,
    showActions: true,
    calendarView: '30d',
    calendarViewSaving: this.params.has('saving'),
    enableDesktopDrag: this.params.has('drag'),
  };
}

@Component({
  selector: 'app-training-preview-alignment-browser',
  standalone: true,
  imports: [TrainingSnapshotPreviewComponent],
  template: '<main class="qs-workspace-page"><app-training-snapshot-preview /></main>',
})
class TrainingPreviewAlignmentBrowserRoute {}

bootstrapApplication(CalendarDayAlignmentBrowserFixture, {
  providers: [
    provideAnimations(), provideHttpClient(),
    provideRouter([
      { path: 'calendar/day/:date', component: CalendarPageComponent, data: { calendarMode: 'day' } },
      { path: 'calendar', component: CalendarPageComponent },
      { path: 'calendar-tile-month', component: CalendarTileAlignmentBrowserRoute, data: { view: 'month' } },
      { path: 'calendar-tile-30d', component: CalendarTileAlignmentBrowserRoute, data: { view: '30d' } },
      { path: 'calendar-tile-save', component: CalendarTileSaveBrowserRoute },
      { path: 'training-preview', component: TrainingPreviewAlignmentBrowserRoute },
      { path: '', redirectTo: 'calendar/day/2026-12-28', pathMatch: 'full' },
    ]),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: Auth, useValue: { currentUser: user } },
    { provide: AppUserService, useValue: { user: signal(user), user$: of(user) } },
    { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
    { provide: ActivityCalendarService, useValue: { watchEvents: () => of(events), watchSummaryEvents: () => of({ events, complete: true }) } },
    { provide: DashboardConfigurationService, useValue: {} },
    { provide: AppEventService, useValue: { getEventSummariesBy: () => of([]) } },
    { provide: AppEventMergeService, useValue: {} },
    { provide: AppFileService, useValue: {} },
    { provide: AppOriginalFileDownloadService, useValue: {} },
    { provide: AppProcessingService, useValue: {} },
    { provide: AppBenchmarkFlowService, useValue: {} },
    { provide: AppAnalyticsService, useValue: { logEvent: () => undefined } },
    { provide: EventTagService, useValue: { getTags: () => [] } },
    { provide: EventTagCatalogService, useValue: { listAllTags: async () => [] } },
    { provide: TrainingPlansService, useValue: {
      watchSchedule: () => of(schedule), watchCalendarSchedule: () => of(schedule),
      watchWorkoutCompletions: () => of([]), watchWorkoutCompletionsForWorkouts: () => of([]),
    } },
    { provide: TrainingImpactService, useValue: { watch: () => of({ status: 'ready', formPoints }) } },
    { provide: CalendarDayHealthService, useValue: {
      watch: () => new URLSearchParams(location.search).has('holdHealth')
        ? NEVER
        : of({ sessions: [], hrvSeries: [], derived: null, sleepError: false, hrvError: false, readinessError: false, recoveryError: false }),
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
