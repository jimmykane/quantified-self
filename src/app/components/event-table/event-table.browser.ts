import { ApplicationRef, Component, DoBootstrap, NgModule } from '@angular/core';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { ActivityTypes, User, FileType, Privacy } from '@sports-alliance/sports-lib';
import { AppEventSummary } from '@shared/event-summary';
import { AppUserUtilities } from '../../utils/app.user.utilities';
import { EventTableModule } from '../../modules/event-table.module';
import { BenchmarkModule } from '../../modules/benchmark.module';
import { AppEventService } from '../../services/app.event.service';
import { AppEventMergeService } from '../../services/app.event-merge.service';
import { AppEventReprocessService } from '../../services/app.event-reprocess.service';
import { AppEventSharingService } from '../../services/app.event-sharing.service';
import { AppUserService } from '../../services/app.user.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppFileService } from '../../services/app.file.service';
import { LoggerService } from '../../services/logger.service';
import { AppOriginalFileDownloadService } from '../../services/app.original-file-download.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { CalendarDayDetailsNavigationService } from '../../services/calendar-day-details-navigation.service';
import { EventTagService } from '../../services/event-tag.service';
import { EventTagCatalogService } from '../../services/event-tag-catalog.service';

@Component({
  selector: 'app-event-table-browser-fixture',
  standalone: false,
  template: `
    <app-event-table [user]="user" [targetUser]="interactive ? null : user" [events]="events"
      [showActions]="interactive" [hideGeneratedNames]="true" [pageLayout]="layout === 'page'"
      [presentation]="interactive ? 'dashboard' : 'browse'"></app-event-table>
  `,
})
class EventTableBrowserFixture {
  readonly user = new User('synthetic');
  readonly layout = new URLSearchParams(location.search).get('layout');
  readonly interactive = this.layout === 'page' || this.layout === 'dashboard';
  readonly longList = new URLSearchParams(location.search).has('long');
  readonly sports = [
    ActivityTypes['Circuit Training'], ActivityTypes.Cycling, ActivityTypes.Hiking, ActivityTypes.IndoorCycling,
    ActivityTypes.IndoorRowing, ActivityTypes.MountainBiking, ActivityTypes.Running, ActivityTypes.StrengthTraining,
    ActivityTypes.TrailRunning, ActivityTypes.Walking,
  ];
  readonly events = (this.longList ? Array.from({ length: 36 }, (_, index) => 6000 + index * 1000) : [1000, 100000]).map((distance, index) => {
    const startDate = Date.UTC(2026, 8, this.longList ? 30 - index : 16 + index, 12);
    const activityType = this.longList ? this.sports[index % this.sports.length] : index === 0 ? ActivityTypes.Running : ActivityTypes.Cycling;

    return new AppEventSummary({
      id: 'activity-' + index,
      name: this.longList || index === 0 ? 'New Event' : 'Afternoon ride',
      startDate,
      endDate: startDate + 3_600_000,
      srcFileType: FileType.FIT,
      privacy: Privacy.Private,
      description: null,
      isMerge: false,
      stats: {
        Distance: distance,
        Duration: 3600,
        Ascent: 33,
        'Activity Types': [activityType],
      },
    });
  });

  constructor() {
    const settings = AppUserUtilities.fillMissingAppSettings(this.user);

    if (!settings.dashboardSettings || !settings.summariesSettings) {
      throw new Error('Missing default dashboard or summary settings');
    }

    settings.dashboardSettings.tableSettings = {
      selectedColumns: ['Activity Types', 'Distance', 'Duration', 'Ascent'],
      active: this.longList ? 'Start Date' : 'Distance',
      direction: 'desc',
      eventsPerPage: this.longList ? 50 : 10,
    };
    settings.summariesSettings.removeAscentForEventTypes = [ActivityTypes.Running];
    this.user.settings = settings;
  }
}

const activityColors = new Map<string, string>([
  [ActivityTypes['Circuit Training'], '#f63a80'],
  [ActivityTypes.Cycling, '#ff7842'],
  [ActivityTypes.Hiking, '#4dcc85'],
  [ActivityTypes.IndoorCycling, '#ff7842'],
  [ActivityTypes.IndoorRowing, '#f63a80'],
  [ActivityTypes.MountainBiking, '#c7dd27'],
  [ActivityTypes.Running, '#fdd300'],
  [ActivityTypes.StrengthTraining, '#f63a80'],
  [ActivityTypes.TrailRunning, '#c7dd27'],
  [ActivityTypes.Walking, '#4dcc85'],
]);

@NgModule({
  imports: [BrowserModule, RouterModule.forRoot([], { initialNavigation: 'disabled' }), EventTableModule, BenchmarkModule],
  declarations: [EventTableBrowserFixture],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppEventService, useValue: {} },
    { provide: AppEventMergeService, useValue: {} },
    { provide: AppEventReprocessService, useValue: {} },
    { provide: AppEventSharingService, useValue: {} },
    { provide: CalendarDayDetailsNavigationService, useValue: {} },
    { provide: AppUserService, useValue: {} },
    { provide: AppEventColorService, useValue: {
      getColorForActivityTypeByActivityTypeGroup: (sport: string) => activityColors.get(sport) || '#f63a80',
      getGradientForActivityTypeGroup: () => '',
    } },
    { provide: AppFileService, useValue: {} },
    { provide: LoggerService, useValue: console },
    { provide: AppOriginalFileDownloadService, useValue: {} },
    { provide: AppProcessingService, useValue: {} },
    { provide: AppBenchmarkFlowService, useValue: {} },
    { provide: AppAnalyticsService, useValue: { logEvent: () => undefined } },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: EventTagService, useValue: { getTags: () => [] } },
    { provide: EventTagCatalogService, useValue: { listAllTags: async () => [] } },
  ],
})
class EventTableBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(EventTableBrowserFixture);
  }
}

platformBrowser().bootstrapModule(EventTableBrowserModule).catch(error => console.error(error));
