import { provideHttpClient } from '@angular/common/http';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { ApplicationRef, Component, DoBootstrap, NgModule, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { MatBottomSheetModule } from '@angular/material/bottom-sheet';
import { MatDialogModule } from '@angular/material/dialog';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { map } from 'rxjs';
import { buildHistoryImportProgress } from '../../helpers/history-import-progress.helper';
import { AppShellModule } from '../../modules/app-shell.module';
import { SharedModule } from '../../modules/shared.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppIconService } from '../../services/app.icon.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppUserService } from '../../services/app.user.service';
import { HistoryImportProgressService } from '../../services/history-import-progress.service';
import { GracePeriodBannerComponent } from '../grace-period-banner/grace-period-banner.component';
import { ProcessingIndicatorComponent } from '../notifications/processing-indicator/processing-indicator.component';
import { AppShellHeaderComponent } from './app-shell-header.component';

const historyView = signal(buildHistoryImportProgress([], Date.now()));
const gracePeriodUntil = signal<Date | null>(null);

@Component({
  selector: 'app-shell-header-layout-browser',
  standalone: false,
  template: `
    <div class="fixture-shell" [class.has-banner]="bannerHeight() > 0" [style.--qs-banner-height]="bannerHeight() + 'px'">
      <app-grace-period-banner (heightChanged)="bannerHeight.set($event)" />
      <app-shell-header [authState]="true" [context]="context" [isHandset]="handset()" [sidenavOpen]="drawerOpen()"
        [bannerHeight]="bannerHeight()" (toggleSidenav)="drawerOpen.set(!drawerOpen())" (heightChanged)="headerHeight.set($event)" />
      <main [style.paddingTop.px]="headerHeight() + bannerHeight()">
        <h1>Saved comparisons</h1>
        <button mat-button id="start-processing" type="button" (click)="startProcessing()">Start processing fixture</button>
        <button mat-button id="show-grace-period" type="button" (click)="showGracePeriod()">Show grace period fixture</button>
        @if (drawerOpen()) { <nav aria-label="Fixture navigation">Main navigation</nav> }
      </main>
    </div>
  `,
})
class AppShellHeaderLayoutBrowserFixture {
  readonly context = { parents: ['Tools', 'Compare'], title: 'Saved comparisons' };
  readonly handset = toSignal(inject(BreakpointObserver).observe([Breakpoints.XSmall, Breakpoints.Small])
    .pipe(map(result => result.matches)), { initialValue: false });
  readonly drawerOpen = signal(false);
  readonly headerHeight = signal(64);
  readonly bannerHeight = signal(0);
  private readonly processing = inject(AppProcessingService);

  startProcessing(): void {
    this.processing.addJob('process', 'Synthetic recording');
    historyView.set(buildHistoryImportProgress([{ serviceName: ServiceNames.GarminAPI, unavailable: true }], Date.now()));
  }

  showGracePeriod(): void {
    gracePeriodUntil.set(new Date(2030, 0, 15));
  }
}

@NgModule({
  imports: [BrowserModule, AppShellModule, SharedModule, MatDialogModule, MatBottomSheetModule, RouterModule.forRoot([])],
  declarations: [AppShellHeaderLayoutBrowserFixture, AppShellHeaderComponent, ProcessingIndicatorComponent, GracePeriodBannerComponent],
  providers: [
    provideHttpClient(),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: AppUserService, useValue: { gracePeriodUntil } },
    { provide: HistoryImportProgressService, useValue: { owner: signal(null), view: historyView, refreshing: signal(false) } },
  ],
})
class AppShellHeaderLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.injector.get(AppIconService).registerIcons();
    app.bootstrap(AppShellHeaderLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(AppShellHeaderLayoutBrowserModule).catch(error => console.error(error));
