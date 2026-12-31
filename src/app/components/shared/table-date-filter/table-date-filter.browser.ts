import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { FormControl, FormGroup } from '@angular/forms';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { MaterialModule } from '../../../modules/material.module';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { TableDateFilterComponent } from './table-date-filter.component';
import { AppChartsModule } from '../../../modules/app-charts.module';
import { SharedModule } from '../../../modules/shared.module';
import { DashboardTileEventFiltersComponent } from '../../tile/event-filters/dashboard-tile-event-filters.component';

@Component({
  selector: 'app-table-date-filter-browser-fixture',
  standalone: false,
  template: `
    <app-table-date-filter
      [options]="options" value="month" customValue="custom" allValue="all"
      [rangeForm]="range" [navigation]="true" [currentPeriod]="false"
      (rangeShift)="lastShift.set($event)">
    </app-table-date-filter>
    <output>{{ lastShift() }}</output>
    <div><app-dashboard-tile-event-filters [eventFilters]="chartFilters" [canNavigateNewer]="true" /></div>
  `,
})
class TableDateFilterBrowserFixture {
  readonly options = [
    { value: 'month', label: '30 days' },
    { value: 'custom', label: 'Custom dates' },
    { value: 'all', label: 'All dates' },
  ];
  readonly range = new FormGroup({
    start: new FormControl(null),
    end: new FormControl(null),
  });
  readonly lastShift = signal(0);
  readonly chartFilters = { range: '90d' as const, activityTypes: [] };
}

@NgModule({
  imports: [BrowserModule, MaterialModule, TableDateFilterComponent, AppChartsModule, SharedModule],
  declarations: [TableDateFilterBrowserFixture, DashboardTileEventFiltersComponent],
  providers: [
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
  ],
})
class TableDateFilterBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(TableDateFilterBrowserFixture);
  }
}

platformBrowser().bootstrapModule(TableDateFilterBrowserModule).catch(error => console.error(error));
