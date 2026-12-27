import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import {
  ActivityTypes,
  DataAerobicTrainingEffect,
  DataDistance,
  DataDuration,
  DataEnergy,
  DataHeartRateAvg,
  DataHeartRateMax,
  DataHeartRateMin,
  DataPowerAvg,
  DataPowerMax,
  DataPowerMin,
  DataRecoveryTime,
  DataSpeedAvg,
  DataSpeedMax,
  DataSpeedMin,
  DynamicDataLoader,
} from '@sports-alliance/sports-lib';
import { HEALTH_METRIC_IDS, HEALTH_PROVIDERS } from '@shared/health';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { LoggerService } from '../../services/logger.service';
import { HeaderStatsComponent } from '../header-stats/header-stats.component';
import { HealthPrioritySummaryComponent, type HealthPriorityCardView } from '../health/health-priority-summary.component';
import { DetailLoadStatusComponent } from '../loading/detail-load-status.component';
import { TrainingSummaryCardsComponent } from './training-summary/training-summary-cards.component';
import type { TrainingSummaryCard } from './training-summary/training-summary.models';

@Component({
  selector: 'app-detail-layout-browser-fixture',
  standalone: false,
  template: `
    <app-detail-load-status heading="Map and charts" message="Could not load the activity map and charts."
      [failed]="true" [compact]="true" (retry)="retryCount.set(retryCount() + 1)" />
    <output hidden>{{ retryCount() }}</output>
    <app-training-summary-cards [cards]="cards" />
    <app-header-stats [stats]="stats" [statsToShow]="statTypes" [activityTypes]="activities" [unitSettings]="units" />
    <app-health-priority-summary [cards]="healthCards" [startTimeMs]="start" [endTimeMs]="end" [unitSettings]="units" />
  `,
})
class DetailLayoutBrowserFixture {
  readonly retryCount = signal(0);
  readonly units = getDefaultUserUnitSettings();
  readonly activities = [ActivityTypes.Running];
  readonly start = Date.UTC(2026, 8, 14);
  readonly end = Date.UTC(2026, 8, 16);
  readonly statTypes = [
    DataDistance.type, DataDuration.type, DataSpeedAvg.type, DataHeartRateAvg.type,
    DataPowerAvg.type, DataEnergy.type, DataRecoveryTime.type, DataAerobicTrainingEffect.type,
  ];
  readonly stats = ([
    [DataDistance.type, 100000], [DataDuration.type, 36453],
    [DataSpeedAvg.type, 3.2], [DataSpeedMin.type, 2.8], [DataSpeedMax.type, 6.7],
    [DataHeartRateAvg.type, 152], [DataHeartRateMin.type, 73], [DataHeartRateMax.type, 187],
    [DataPowerAvg.type, 234], [DataPowerMin.type, 89], [DataPowerMax.type, 1024],
    [DataEnergy.type, 12000], [DataRecoveryTime.type, 86400], [DataAerobicTrainingEffect.type, 4.5],
  ] satisfies [string, number][]).map(([type, value]) => DynamicDataLoader.getDataInstanceFromDataType(type, value));
  readonly cards: TrainingSummaryCard[] = [
    { id: 'state', label: 'Training state', valueText: 'Balanced', captionText: 'Stable load · TSS only', kind: 'state' },
    { id: 'readiness', label: 'Readiness', valueText: '78 / 100', captionText: 'Sleep and recovery context', qualifierText: 'Ready' },
    { id: 'load', label: 'Form', valueText: '+6', captionText: 'Stable load' },
  ];
  readonly healthCards: HealthPriorityCardView[] = [
    {
      id: 'heart_rate', label: 'Today’s heart rate', icon: 'favorite', metric: HEALTH_METRIC_IDS.HeartRate,
      available: true, loading: false, error: false, emptyText: 'No recorded heart rate today', chartSeries: [],
      rows: [{
        id: 'garmin', sourceLabel: 'Garmin Connect · Forerunner 965', providerLabel: 'Garmin Connect',
        provider: HEALTH_PROVIDERS.GarminAPI, valueText: '72 bpm',
        contextText: '16 Sep 2026 · Latest recorded resting heart rate · Garmin Connect', observedAtMs: this.end,
      }],
    },
    {
      id: 'heart_rate_variability', label: 'HRV', icon: 'monitor_heart', metric: HEALTH_METRIC_IDS.HeartRateVariability,
      available: true, loading: false, error: false, emptyText: 'No HRV readings', chartSeries: [],
      rows: [
        {
          id: 'garmin', sourceLabel: 'Garmin Connect · Forerunner 965', providerLabel: 'Garmin Connect',
          provider: HEALTH_PROVIDERS.GarminAPI, valueText: '51 ms',
          contextText: '16 Sep 2026 · Overnight HRV · Garmin Connect', observedAtMs: this.end,
        },
        {
          id: 'suunto', sourceLabel: 'Suunto App · Race S', providerLabel: 'Suunto App',
          provider: HEALTH_PROVIDERS.SuuntoApp, valueText: '54 ms',
          contextText: '16 Sep 2026 · Sleep HRV · Suunto App', observedAtMs: this.end,
        },
      ],
    },
    {
      id: 'sleep', label: 'Sleep', icon: 'bedtime', metric: HEALTH_METRIC_IDS.SleepDuration,
      available: true, loading: false, error: true, emptyText: 'No sleep data', chartSeries: [], rows: [],
    },
  ];
}

@NgModule({
  imports: [
    BrowserModule, MaterialModule, SharedModule, DetailLoadStatusComponent,
    HealthPrioritySummaryComponent, TrainingSummaryCardsComponent,
  ],
  declarations: [DetailLayoutBrowserFixture, HeaderStatsComponent],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: AppEventColorService, useValue: {} },
    { provide: LoggerService, useValue: console },
  ],
})
class DetailLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(DetailLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(DetailLayoutBrowserModule).catch(error => console.error(error));
