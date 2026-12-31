import { provideHttpClient } from '@angular/common/http';
import { ApplicationRef, Component, DoBootstrap, NgModule, inject, signal } from '@angular/core';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { MatDialog } from '@angular/material/dialog';
import { ActivityTypes, DataJumpEvent, DateRanges, DaysOfTheWeek, EventImporterJSON, FileType, Privacy, ServiceNames } from '@sports-alliance/sports-lib';
import { getDefaultUserUnitSettings } from '@shared/unit-aware-display';
import { MaterialModule } from '../../modules/material.module';
import { SharedModule } from '../../modules/shared.module';
import { AppIconService } from '../../services/app.icon.service';
import { AppEventService } from '../../services/app.event.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppWindowService } from '../../services/app.window.service';
import { DeferredLoadDiagnosticsService } from '../../services/deferred-load-diagnostics.service';
import { LoggerService } from '../../services/logger.service';
import { ConfirmationDialogComponent } from '../confirmation-dialog/confirmation-dialog.component';
import { EventDiveGasTanksComponent } from '../event/dive-gas-tanks/event.dive-gas-tanks.component';
import { EventCardJumpsComponent } from '../event/jumps/event.card.jumps.component';
import { HealthSourceObservationTableComponent } from '../health/health-source-observation-table.component';
import { ConnectionsDirectoryComponent, type DirectoryStatus, type ServiceSectionOption } from '../services/connections-directory/connections-directory.component';
import { DeferredLoadErrorComponent } from './deferred-load-error/deferred-load-error.component';
import type { HealthObservationTableRow, HealthSleepObservationRow } from '../../helpers/health-workspace.helper';
import type { ProviderDataFlowSummary } from './provider-data-flow-matrix/provider-data-flow-matrix.helper';

@Component({
  selector: 'app-workspace-consistency-browser',
  standalone: false,
  template: `
    <app-connections-directory [sections]="sections" [statuses]="statuses" [imports]="[]" [flow]="flow" [pro]="true" />
    <app-page-header title="My Tracks" subtitle="Activity map filters" />
    <app-event-search class="compact-filter-layout" [compact]="true" [startOfTheWeek]="weekStart"
      [selectedDateRange]="selectedRange" [selectedActivityTypes]="sports" [availableActivityTypes]="sports"
      (searchChange)="searchCount.set(searchCount() + 1)" />
    <output id="search-count" hidden>{{ searchCount() }}</output>
    <app-health-source-observation-table [sleep]="false" detailTitle="Heart rate" [metricRows]="metricRows" [sleepRows]="[]" />
    <app-health-source-observation-table [sleep]="true" detailTitle="Sleep" [metricRows]="[]" [sleepRows]="sleepRows" />
    <app-event-card-jumps [event]="event" [selectedActivities]="jumpActivities" [unitSettings]="units" />
    <app-event-dive-gas-tanks [selectedActivities]="diveActivities" />
    <app-bottom-sheet-header title="Recorded activity details and training summary" icon="fitness_center">
      <button mat-icon-button aria-label="Close details" (click)="closeCount.set(closeCount() + 1)"><mat-icon>close</mat-icon></button>
    </app-bottom-sheet-header>
    <output id="close-count" hidden>{{ closeCount() }}</output>
    <app-status-info type="warning" title="History import needs attention" description="Review the connection before retrying the import." />
    <app-deferred-load-error area="training-settings" />
    <button mat-stroked-button id="open-dialog" (click)="openDialog()">Review import</button>
    <output id="dialog-result" hidden>{{ dialogResult() }}</output>
  `,
})
class WorkspaceConsistencyBrowserFixture {
  private readonly dialog = inject(MatDialog);
  readonly weekStart = DaysOfTheWeek.Monday;
  readonly selectedRange = DateRanges.lastThirtyDays;
  readonly sports = [ActivityTypes.Running, ActivityTypes.Cycling];
  readonly searchCount = signal(0);
  readonly closeCount = signal(0);
  readonly dialogResult = signal('');
  readonly units = getDefaultUserUnitSettings();
  readonly start = Date.UTC(2026, 8, 16, 10);
  readonly end = this.start + 3600000;
  readonly jumpActivities = [this.buildActivity('jump-1', ActivityTypes.MountainBiking)];
  readonly event = EventImporterJSON.getEventFromJSON({
    name: 'Synthetic ride', startDate: this.start, endDate: this.end, srcFileType: FileType.FIT,
    description: null, isMerge: false, privacy: Privacy.Private, stats: {}, activities: [],
  });
  readonly diveActivities = [this.buildActivity('dive-1', ActivityTypes.ScubaDiving)];
  readonly sections: ServiceSectionOption[] = [
    { id: 'garmin', providerId: 'garmin', label: 'Garmin', serviceName: ServiceNames.GarminAPI, href: '/services?serviceName=Garmin', requiresPro: true },
    { id: 'suunto', providerId: 'suunto', label: 'Suunto', serviceName: ServiceNames.SuuntoApp, href: '/services?serviceName=Suunto', requiresPro: true },
  ];
  readonly statuses: Record<'garmin' | 'suunto', DirectoryStatus> = {
    garmin: { state: 'connected', account: 'Synthetic account' },
    suunto: { state: 'reconnect' },
  };
  readonly flow: ProviderDataFlowSummary = { connectedServiceCount: 1, checkingServiceCount: 0, matrixRows: [] };
  readonly metricRows: HealthObservationTableRow[] = [
    { id: 'a', dateText: '16 Sep 2026', sourceLabel: 'Garmin Connect', deviceLabel: 'Forerunner 965', valueText: '72 bpm',
      semanticsText: 'Resting heart rate', coverageText: 'Complete', freshnessText: 'Today', conflict: false, manualMeasurement: null },
    { id: 'b', dateText: '16 Sep 2026', sourceLabel: 'Suunto App', deviceLabel: 'Race S', valueText: '108 bpm',
      semanticsText: 'Resting heart rate', coverageText: 'Complete', freshnessText: 'Today', conflict: true, manualMeasurement: null },
  ];
  readonly sleepRows: HealthSleepObservationRow[] = [
    { id: 'a', dateText: '16 Sep 2026', sourceLabel: 'Garmin Connect', durationText: '8h 2m', scoreText: '91', hrvText: '51 ms', heartRateText: '48 bpm' },
    { id: 'b', dateText: '16 Sep 2026', sourceLabel: 'Suunto App', durationText: '7h 54m', scoreText: '82', hrvText: '54 ms', heartRateText: '108 bpm' },
  ];

  constructor() {
    this.jumpActivities[0].addEvent(new DataJumpEvent(this.start + 10000, { distance: 3.2, score: 8.2 }));
    this.jumpActivities[0].addEvent(new DataJumpEvent(this.start + 35000, { distance: 12.4, score: 7.5 }));
    this.event.addActivities(this.jumpActivities);
    this.diveActivities[0].setDiveSourceRecords({
      gases: [{ messageIndex: { value: 2, selected: true }, oxygenContent: 32, heliumContent: 15, status: 'enabled', mode: 'open_circuit' }],
      tankSummaries: [{ timestamp: new Date('2026-09-16T10:00:00Z'), sensor: 3, startPressure: 199.46, endPressure: 74.67, volumeUsed: 1396.01 }],
      tankUpdates: [{ timestamp: new Date('2026-09-16T10:01:00Z'), sensor: 3, pressure: 198.4 }],
    });
  }

  private buildActivity(id: string, type: ActivityTypes) {
    return EventImporterJSON.getActivityFromJSON({
      id, name: null, type, startDate: this.start, endDate: this.end, powerMeter: false, trainer: false,
      stats: {}, streams: [], laps: [], creator: { name: 'Synthetic device', devices: [] }, intensityZones: [], events: [],
    });
  }

  openDialog(): void {
    this.dialog.open(ConfirmationDialogComponent, {
      data: { title: 'Review connection and import history', message: 'Reconnect the provider before retrying the historical activity import.', confirmLabel: 'Review connection', cancelLabel: 'Cancel' },
    }).afterClosed().subscribe(result => this.dialogResult.set(String(result)));
  }
}

@NgModule({
  imports: [BrowserModule, MaterialModule, SharedModule, ConnectionsDirectoryComponent, HealthSourceObservationTableComponent, DeferredLoadErrorComponent],
  declarations: [WorkspaceConsistencyBrowserFixture, EventDiveGasTanksComponent, EventCardJumpsComponent],
  providers: [
    provideHttpClient(),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppHapticsService, useValue: { selection: () => undefined, error: () => undefined } },
    { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#16B4EA' } },
    { provide: AppEventService, useValue: {} },
    { provide: AppWindowService, useValue: { windowRef: { location: { reload: () => undefined } } } },
    { provide: DeferredLoadDiagnosticsService, useValue: { report: () => undefined } },
    { provide: LoggerService, useValue: console },
  ],
})
class WorkspaceConsistencyBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.injector.get(AppIconService).registerIcons();
    app.bootstrap(WorkspaceConsistencyBrowserFixture);
  }
}

platformBrowser().bootstrapModule(WorkspaceConsistencyBrowserModule).catch(error => console.error(error));
