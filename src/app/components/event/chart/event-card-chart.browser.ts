import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { ApplicationRef, DoBootstrap, NgModule, signal } from '@angular/core';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { of } from 'rxjs';
import {
  ActivityTypes, ChartCursorBehaviours, EventImporterJSON, FileType, Stream, type User, XAxisTypes,
} from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { AppAuthService } from '../../../authentication/app.auth.service';
import { MaterialModule } from '../../../modules/material.module';
import { SharedModule } from '../../../modules/shared.module';
import { AppActivityCursorService } from '../../../services/activity-cursor/app-activity-cursor.service';
import { AppAnalyticsService } from '../../../services/app.analytics.service';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { AppUserSettingsQueryService } from '../../../services/app.user-settings-query.service';
import { AppDeviceColorPreferenceService } from '../../../services/color/app-device-color-preference.service';
import { AppEventColorService } from '../../../services/color/app.event.color.service';
import { LoggerService } from '../../../services/logger.service';
import { AppChartSettingsLocalStorageService } from '../../../services/storage/app.chart.settings.local.storage.service';
import {
  REVIEWER_BENCHMARK_ALTITUDE_PANEL,
  REVIEWER_BENCHMARK_DURATION_SECONDS,
  REVIEWER_BENCHMARK_HEART_RATE_PANEL,
} from '../../shared/reviewer-benchmark-preview/reviewer-benchmark-chart-preview.data';
import { EventCardChartActionsComponent } from './actions/event.card.chart.actions.component';
import { EventCardChartComponent } from './event.card.chart.component';

const panels = [REVIEWER_BENCHMARK_HEART_RATE_PANEL, REVIEWER_BENCHMARK_ALTITUDE_PANEL];
const exportScenario = new URLSearchParams(location.search).has('export');
const startDate = Date.UTC(2026, 0, 1);
const exportDurationSeconds = 4 * 60 * 60;
const endDate = startDate + (exportScenario ? exportDurationSeconds : REVIEWER_BENCHMARK_DURATION_SECONDS) * 1000;

const times = exportScenario
  ? Array.from({ length: exportDurationSeconds + 1 }, (_, index) => startDate + index * 1000)
  : panels[0].series[0].points!.map(point => point.x);

const recordingNames = exportScenario ? ['OHR', 'Flex'] : ['Benchmark preview'];

const event = EventImporterJSON.getEventFromJSON({
  name: 'Benchmark preview', startDate, endDate, srcFileType: FileType.FIT, description: null,
  isMerge: exportScenario, stats: {},
  activities: recordingNames.map((name, recording) => ({
    name, startDate, endDate, type: ActivityTypes.Running,
    creator: { name, devices: [] },
    stats: {}, laps: [], events: [], intensityZones: [],
    streams: panels.map(panel => ({
      type: panel.dataType,
      data: exportScenario
        ? times.map((_, index) => {
          const samples = panel.series[0].points!;
          const point = samples[Math.floor(index / exportDurationSeconds * (samples.length - 1))];
          return Number(point.y) + recording * Math.sin(index / 100) * 4;
        })
        : panel.series[0].points!.map(point => point.y),
    })),
  })),
} as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID('benchmark');

const activities = event.getActivities();

for (const [index, activity] of activities.entries()) {
  activity.setID(recordingNames[index]);
  activity.addStream(new Stream(XAxisTypes.Time, times));
}

const settings = signal({
  chartCursorBehaviour: ChartCursorBehaviours.ZoomX,
  xAxisType: XAxisTypes.Duration,
  showLaps: false,
  showSwimLengths: false,
  useAnimations: false,
  dataTypeSettings: Object.fromEntries(panels.map(panel => [panel.dataType, { enabled: true }])),
});

const user = { uid: 'browser-test', settings: { chartSettings: settings() } } as User;

@NgModule({
  imports: [BrowserModule, MaterialModule, SharedModule],
  declarations: [EventCardChartComponent, EventCardChartActionsComponent],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: { user$: of(user) } },
    { provide: AppActivityCursorService, useValue: { setCursor() {} } },
    { provide: AppAnalyticsService, useValue: { logEvent() {} } },
    { provide: AppHapticsService, useValue: {
      selection() { document.body.dataset['exportHaptic'] = 'selection'; },
      success() { document.body.dataset['exportHaptic'] = 'success'; },
      error() {
        document.body.dataset['exportHaptic'] = 'error';
        const count = Number(document.body.dataset['exportErrors'] || 0);
        document.body.dataset['exportErrors'] = String(count + 1);
      },
    } },
    { provide: AppUserSettingsQueryService, useValue: { chartSettings: settings, unitSettings: signal(getDefaultUserUnitSettings()) } },
    { provide: AppEventColorService, useValue: { getActivityColor: () => panels[0].series[0].color } },
    { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: signal({}) } },
    { provide: AppChartSettingsLocalStorageService, useValue: {
      getEventChartVisibilityPreference: () => ({ mode: 'custom', selectionKeys: panels.map(panel => panel.dataType) }),
    } },
    { provide: LoggerService, useValue: console },
  ],
})
class EventCardChartBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    const view = app.bootstrap(EventCardChartComponent);
    view.setInput('event', event);
    view.setInput('selectedActivities', activities);
    view.setInput('user', user);
    view.setInput('targetUserID', user.uid);
  }
}

platformBrowser().bootstrapModule(EventCardChartBrowserModule).catch(error => console.error(error));
