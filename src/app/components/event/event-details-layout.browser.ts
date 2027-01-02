import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { FullscreenOverlayContainer, OverlayContainer } from '@angular/cdk/overlay';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { Subject } from 'rxjs';
import {
  ActivityTypes, AppThemes, DataLatitudeDegrees, DataLongitudeDegrees, DynamicDataLoader, EventImporterJSON,
  FileType, User, XAxisTypes,
} from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { handleAndroidBackOverlay } from '../../helpers/android-webview.helper';
import { AppActivityCursorService } from '../../services/activity-cursor/app-activity-cursor.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { AppDeviceColorPreferenceService } from '../../services/color/app-device-color-preference.service';
import { LoggerService } from '../../services/logger.service';
import { MapboxLoaderService } from '../../services/mapbox-loader.service';
import { AppChartSettingsLocalStorageService } from '../../services/storage/app.chart.settings.local.storage.service';
import { CompactSelectComponent } from '../shared/compact-select/compact-select.component';
import { EventCadencePowerComponent } from './cadence-power/event.cadence-power.component';
import { EventCardChartActionsComponent } from './chart/actions/event.card.chart.actions.component';
import { EventDurabilityCurveComponent } from './durability-curve/event.durability-curve.component';
import { EventCardMapComponent } from './map/event.card.map.component';
import { JumpMarkerPopupComponent } from './map/popups/jump-marker-popup/jump-marker-popup.component';
import { EventPerformanceChartsComponent } from './performance-charts/event.performance-charts.component';
import { EventPowerCurveComponent } from './power-curve/event.power-curve.component';

const start = Date.UTC(2026, 0, 1);

const zoneStats = Object.fromEntries(DynamicDataLoader.zoneStatsTypeMap.flatMap(metric =>
  metric.stats.map((type, index) => [type, (index + 1) * 40])));

// SAFETY: The fixture uses only the synthetic viewer UID for toolbar gating.
const user = { uid: 'browser-test' } as User;
const theme = signal(matchMedia('(prefers-color-scheme: dark)').matches ? AppThemes.Dark : AppThemes.Normal);

document.body.classList.toggle('dark-theme', theme() === AppThemes.Dark);

// The test uses the real Angular map UI with an offline rendering adapter. No map tiles or account data are requested.
class OfflineMap {
  private readonly callbacks = new Map<string, (() => void)[]>();
  constructor(private readonly container: HTMLElement) {
    container.style.background = 'var(--mat-sys-surface-container-high)';
    container.dataset['resizeCount'] = '0';
    setTimeout(() => this.callbacks.get('style.load')?.forEach(callback => callback()), 0);
  }
  on(name: string, callback: () => void): void {
    if (name !== 'style.load') return;

    this.callbacks.set(name, [...(this.callbacks.get(name) ?? []), callback]);
  }
  off(): void {}
  addControl(): void {}
  getSource(): null { return null; }
  addSource(): void {}
  getLayer(): null { return null; }
  addLayer(): void {}
  getConfigProperty(): string { return 'day'; }
  setConfigProperty(): void {}
  isStyleLoaded(): boolean { return true; }
  fitBounds(): void {}
  remove(): void {}
  resize(): void {
    this.container.dataset['resizeCount'] = String(Number(this.container.dataset['resizeCount']) + 1);
  }
}

class OfflineMarker {
  setLngLat(): this { return this; }
  addTo(): this { return this; }
  remove(): void {}
}

@Component({
  selector: 'app-event-details-layout-browser', standalone: false,
  host: { '(window:qs-android-back)': 'onAndroidBack($event)' },
  template: `
    <app-event-performance-charts [activities]="activities" [hasIntensity]="true" [hasPowerCurve]="true"
      [darkTheme]="dark()" />
    <app-event-card-map data-section-frame="inset" [event]="event" [selectedActivities]="activities" [user]="user" [targetUserID]="user.uid" />
    <div data-section-frame="inset">
      <app-event-section-header icon="show_chart" title="Charts">
        <app-event-card-chart-actions [event]="event" [user]="user" [xAxisType]="xAxis" [showPreviousZoom]="true"
          [showResetChartState]="true" [showSeriesMenu]="true" [seriesMenuItems]="series" />
      </app-event-section-header>
    </div>
  `,
})
class EventDetailsLayoutBrowserFixture {
  readonly user = user;
  readonly xAxis = XAxisTypes.Duration;
  readonly dark = () => theme() === AppThemes.Dark;
  readonly series = Array.from({ length: 15 }, (_, index) => ({
    dataType: String(index), label: `Metric ${index + 1}`, color: '#618ca2', visible: index < 4,
  }));
  // SAFETY: This fixture builds complete synthetic event and recording JSON for the importer.
  readonly event = EventImporterJSON.getEventFromJSON({
    name: 'Synthetic activity comparison', startDate: start, endDate: start + 3000, srcFileType: FileType.FIT,
    description: null, isMerge: false, stats: {},
    activities: [0, 1].map(index => ({
      name: 'Synthetic recording', startDate: start, endDate: start + 3000, type: ActivityTypes.Running,
      creator: { name: `Device ${index + 1}`, devices: [] }, stats: zoneStats, laps: [], events: [], intensityZones: [],
      streams: [
        { type: DataLatitudeDegrees.type, data: [51.1, 51.2, 51.25] },
        { type: DataLongitudeDegrees.type, data: [4.1 + index, 4.2 + index, 4.3 + index] },
      ],
    })),
  } as Parameters<typeof EventImporterJSON.getEventFromJSON>[0]).setID('layout-fixture');
  readonly activities = this.event.getActivities();

  constructor() {
    this.activities.forEach((activity, index) => activity.setID(`device-${index}`));
  }

  onAndroidBack(event: Event): void {
    // The production Android shell delegates its overlay Back action to this same handler.
    handleAndroidBackOverlay(document, event);
  }
}

@NgModule({
  imports: [BrowserModule, MaterialModule, SharedModule, CompactSelectComponent, EventDurabilityCurveComponent,
    EventCadencePowerComponent],
  declarations: [EventDetailsLayoutBrowserFixture, EventPerformanceChartsComponent, EventPowerCurveComponent,
    EventCardMapComponent, JumpMarkerPopupComponent, EventCardChartActionsComponent],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: OverlayContainer, useClass: FullscreenOverlayContainer },
    { provide: AppThemeService, useValue: { appTheme: theme } },
    { provide: AppActivityCursorService, useValue: { cursors: new Subject() } },
    { provide: AppAnalyticsService, useValue: { logEvent() {} } },
    { provide: AppHapticsService, useValue: { selection() {}, error() {}, success() {} } },
    { provide: AppDeviceColorPreferenceService, useValue: { getPreferredDeviceColor: () => null } },
    { provide: AppChartSettingsLocalStorageService, useValue: { getHiddenIntensityZoneMetrics: () => [] } },
    { provide: AppUserSettingsQueryService, useValue: {
      mapSettings: signal({}), chartSettings: signal({}), unitSettings: signal(getDefaultUserUnitSettings()),
      updateMapSettings() {},
    } },
    { provide: MapboxLoaderService, useValue: {
      createMap: async (container: HTMLElement) => new OfflineMap(container),
      loadMapbox: async () => ({ Marker: OfflineMarker, NavigationControl: class {}, ScaleControl: class {},
        LngLatBounds: class { extend() {} } }),
    } },
    { provide: LoggerService, useValue: console },
  ],
})
class EventDetailsLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(EventDetailsLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(EventDetailsLayoutBrowserModule).catch(error => console.error(error));
