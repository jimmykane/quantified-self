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
import { AppShareService } from '../../../services/app.share.service';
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
const startDate = Date.UTC(2026, 0, 1);
const endDate = startDate + REVIEWER_BENCHMARK_DURATION_SECONDS * 1000;
const event = EventImporterJSON.getEventFromJSON({
  name: 'Benchmark preview', startDate, endDate, srcFileType: FileType.FIT, description: null,
  isMerge: false, stats: {},
  activities: [{
    name: 'Benchmark preview', startDate, endDate, type: ActivityTypes.Running,
    creator: { name: 'Benchmark preview', devices: [] },
    stats: {}, laps: [], events: [], intensityZones: [],
    streams: panels.map(panel => ({ type: panel.dataType, data: panel.series[0].points!.map(point => point.y) })),
  }],
} as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID('benchmark');
const [activity] = event.getActivities();
activity.setID('benchmark');
activity.addStream(new Stream(XAxisTypes.Time, panels[0].series[0].points!.map(point => point.x)));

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
    { provide: AppHapticsService, useValue: { selection() {} } },
    { provide: AppShareService, useValue: {} },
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
    view.setInput('selectedActivities', [activity]);
    view.setInput('user', user);
    view.setInput('targetUserID', user.uid);
  }
}

platformBrowser().bootstrapModule(EventCardChartBrowserModule).catch(error => console.error(error));
