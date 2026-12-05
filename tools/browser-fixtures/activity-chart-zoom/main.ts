import { Component, NgModule, ViewChild, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { of } from 'rxjs';
import { ActivityTypes, ChartCursorBehaviours, DataDistance, DataHeartRate, DataPower, EventImporterJSON, Stream, XAxisTypes, type User } from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { AppAuthService } from '../../../src/app/authentication/app.auth.service';
import { EventCardChartActionsComponent } from '../../../src/app/components/event/chart/actions/event.card.chart.actions.component';
import { EventCardChartComponent } from '../../../src/app/components/event/chart/event.card.chart.component';
import { MaterialModule } from '../../../src/app/modules/material.module';
import { SharedModule } from '../../../src/app/modules/shared.module';
import { AppActivityCursorService } from '../../../src/app/services/activity-cursor/app-activity-cursor.service';
import { AppAnalyticsService } from '../../../src/app/services/app.analytics.service';
import { AppHapticsService } from '../../../src/app/services/app.haptics.service';
import { AppShareService } from '../../../src/app/services/app.share.service';
import { AppUserSettingsQueryService } from '../../../src/app/services/app.user-settings-query.service';
import { AppDeviceColorPreferenceService } from '../../../src/app/services/color/app-device-color-preference.service';
import { AppEventColorService } from '../../../src/app/services/color/app.event.color.service';
import { LoggerService } from '../../../src/app/services/logger.service';
import { AppChartSettingsLocalStorageService } from '../../../src/app/services/storage/app.chart.settings.local.storage.service';

const settings = signal({
  chartCursorBehaviour: ChartCursorBehaviours.ZoomX,
  xAxisType: XAxisTypes.Duration,
  showAllData: false,
  showLaps: false,
  showSwimLengths: false,
  useAnimations: false,
  dataTypeSettings: {
    [DataPower.type]: { enabled: true },
    [DataHeartRate.type]: { enabled: true },
  },
});
const user = { uid: 'synthetic', settings: { chartSettings: settings() } } as User;
const start = Date.UTC(2026, 0, 1, 8);
const end = start + 3600000;
const values = (base: number, variance: number) => Array.from(
  { length: 3601 }, (_, index) => Math.round(base + variance * Math.sin(index / 73) + 6 * Math.cos(index / 13)),
);

function makeEvent(id: string) {
  const json = {
    name: 'Synthetic ride',
    startDate: start,
    endDate: end,
    srcFileType: 'fit',
    description: null,
    isMerge: false,
    stats: {},
    activities: [{
      name: 'Synthetic cycling',
      startDate: start,
      endDate: end,
      type: ActivityTypes.Cycling,
      creator: { name: 'Synthetic device', devices: [] },
      stats: {}, laps: [], events: [], intensityZones: [],
      streams: [
        { type: DataPower.type, data: values(185, 29) },
        { type: DataHeartRate.type, data: values(139, 17) },
        { type: DataDistance.type, data: Array.from({ length: 3601 }, (_, index) => index * 6.25) },
      ],
    }],
  };
  const event = EventImporterJSON.getEventFromJSON(json as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID(id);
  const activity = event.getActivities()[0];
  activity.setID(id + '-ride');
  activity.addStream(new Stream(XAxisTypes.Time, Array.from({ length: 3601 }, (_, index) => index)));
  return event;
}

let selectionCount = 0;
@Component({
  selector: 'qs-pilot',
  standalone: false,
  templateUrl: './pilot.html',
})
class PilotComponent {
  @ViewChild(EventCardChartComponent) chart!: EventCardChartComponent;
  readonly user = user;
  event = makeEvent('synthetic-1');
  selectedActivities = this.event.getActivities();
  darkTheme = false;

  ngAfterViewInit() {
    Object.assign(window, { zoomPilot: { chart: this.chart, selectionCount: () => selectionCount } });
  }

  changeEvent() {
    this.event = makeEvent('synthetic-2');
    this.selectedActivities = this.event.getActivities();
  }

  changeTheme() {
    this.darkTheme = !this.darkTheme;
    document.body.classList.toggle('dark-theme', this.darkTheme);
  }
}

@NgModule({
  imports: [BrowserModule, MaterialModule, SharedModule],
  declarations: [PilotComponent, EventCardChartComponent, EventCardChartActionsComponent],
  bootstrap: [PilotComponent],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: { user$: of(user) } },
    { provide: AppActivityCursorService, useValue: { setCursor() {} } },
    { provide: AppAnalyticsService, useValue: { logEvent() {} } },
    { provide: AppHapticsService, useValue: { selection() { selectionCount++; } } },
    { provide: AppShareService, useValue: {} },
    { provide: AppUserSettingsQueryService, useValue: {
      chartSettings: settings,
      unitSettings: signal(getDefaultUserUnitSettings()),
      async updateChartSettings(patch: Partial<ReturnType<typeof settings>>) {
        settings.update(value => ({ ...value, ...patch }));
      },
    } },
    { provide: AppEventColorService, useValue: { getActivityColor: () => '#2280bc' } },
    { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: signal({}) } },
    { provide: AppChartSettingsLocalStorageService, useValue: {
      getEventChartVisibilityPreference: () => ({ mode: 'automatic', selectionKeys: [] }),
    } },
    { provide: LoggerService, useValue: console },
  ],
})
class PilotModule {}

platformBrowser().bootstrapModule(PilotModule).catch(error => console.error(error));
