import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { FormControl, FormGroup } from '@angular/forms';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { MaterialModule } from '../../../modules/material.module';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { TableDateFilterComponent } from './table-date-filter.component';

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
}

@NgModule({
  imports: [BrowserModule, MaterialModule, TableDateFilterComponent],
  declarations: [TableDateFilterBrowserFixture],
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
