import { provideHttpClient } from '@angular/common/http';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { ApplicationRef, Component, DoBootstrap, NgModule, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { MatBottomSheetModule } from '@angular/material/bottom-sheet';
import { MatDialogModule } from '@angular/material/dialog';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { ServiceNames } from '@sports-alliance/sports-lib';
import { filter, map } from 'rxjs';
import { buildHistoryImportProgress } from '../../helpers/history-import-progress.helper';
import { readShellHeaderContext } from '../../helpers/shell-header-context.helper';
import { AppShellModule } from '../../modules/app-shell.module';
import { SharedModule } from '../../modules/shared.module';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppIconService } from '../../services/app.icon.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppUserService } from '../../services/app.user.service';
import { HistoryImportProgressService } from '../../services/history-import-progress.service';
import { RouteProgressService } from '../../services/route-progress.service';
import { GracePeriodBannerComponent } from '../grace-period-banner/grace-period-banner.component';
import { ProcessingIndicatorComponent } from '../notifications/processing-indicator/processing-indicator.component';
import { RouteLoaderComponent } from '../route-loader/route-loader.component';
import { AppShellHeaderComponent } from './app-shell-header.component';

const historyView = signal(buildHistoryImportProgress([], Date.now()));
const gracePeriodUntil = signal<Date | null>(null);

@Component({ selector: 'app-shell-header-fixture-route', standalone: true, template: '' })
class AppShellHeaderFixtureRoute {}

@Component({
  selector: 'app-shell-header-layout-browser',
  standalone: false,
  template: `
    <div class="fixture-shell" [class.has-banner]="bannerHeight() > 0" [style.--qs-banner-height]="bannerHeight() + 'px'"
      [style.--qs-visible-top-offset]="(headerHeight() + bannerHeight()) + 'px'">
      <app-grace-period-banner (heightChanged)="bannerHeight.set($event)" />
      <app-route-loader />
      <app-shell-header [authState]="authState()" [context]="context()" [isHandset]="handset()" [isDashboardRoute]="isDashboardRoute()" [sidenavOpen]="drawerOpen()"
        [bannerHeight]="bannerHeight()" (toggleSidenav)="drawerOpen.set(!drawerOpen())" (heightChanged)="headerHeight.set($event)"
        (logoClick)="navigateByLogo()" (dashboardClick)="navigateByLogo()" />
      <main [style.paddingTop.px]="headerHeight() + bannerHeight()">
        <h1>{{ context()?.title }}</h1>
        <button mat-button id="start-processing" type="button" (click)="startProcessing()">Start processing fixture</button>
        <button mat-button id="toggle-route-read" type="button" (click)="toggleRouteRead()">Toggle pending route read</button>
        <button mat-button id="show-grace-period" type="button" (click)="showGracePeriod()">Show grace period fixture</button>
        <button mat-button id="show-guest-help" type="button" (click)="showGuestHelp()">Show signed-out Help fixture</button>
        @if (drawerOpen()) { <nav aria-label="Fixture navigation">Main navigation</nav> }
        <router-outlet />
      </main>
    </div>
  `,
})
class AppShellHeaderLayoutBrowserFixture {
  private readonly router = inject(Router);
  readonly authState = signal(true);
  private readonly guestContext = toSignal(this.router.events.pipe(
    filter(event => event instanceof NavigationEnd),
    map(() => readShellHeaderContext(this.router.routerState.snapshot.root)),
  ), { initialValue: readShellHeaderContext(this.router.routerState.snapshot.root) });
  readonly isDashboardRoute = computed(() => this.authState() && this.guestContext()?.title === 'Dashboard');
  readonly context = computed(() => this.authState() && !this.isDashboardRoute()
    ? { parents: ['Tools', 'Compare'], title: 'Saved comparisons' }
    : this.guestContext());
  readonly handset = toSignal(inject(BreakpointObserver).observe([Breakpoints.XSmall, Breakpoints.Small])
    .pipe(map(result => result.matches)), { initialValue: false });
  readonly drawerOpen = signal(false);
  readonly headerHeight = signal(64);
  readonly bannerHeight = signal(0);
  private readonly processing = inject(AppProcessingService);
  private readonly routeProgress = inject(RouteProgressService);
  private endRouteRead?: () => void;

  toggleRouteRead(): void {
    if (this.endRouteRead) {
      this.endRouteRead();
      this.endRouteRead = undefined;

      return;
    }

    this.endRouteRead = this.routeProgress.beginRead();
  }

  startProcessing(): void {
    this.processing.addJob('process', 'Synthetic recording');
    historyView.set(buildHistoryImportProgress([{ serviceName: ServiceNames.GarminAPI, unavailable: true }], Date.now()));
  }

  showGracePeriod(): void {
    gracePeriodUntil.set(new Date(2030, 0, 15));
  }

  showGuestHelp(): void {
    this.authState.set(false);
    void this.router.navigate(['/help']);
  }

  navigateByLogo(): void {
    void this.router.navigate([this.authState() ? '/dashboard' : '/']);
  }
}

@NgModule({
  imports: [BrowserModule, AppShellModule, SharedModule, MatDialogModule, MatBottomSheetModule, RouterModule.forRoot([
    { path: '', pathMatch: 'full', component: AppShellHeaderFixtureRoute, data: { shellHeader: ['Home'] } },
    { path: 'help', component: AppShellHeaderFixtureRoute, data: { shellHeader: ['Help & support'] } },
    { path: 'dashboard', component: AppShellHeaderFixtureRoute, data: { shellHeader: ['Dashboard'] } },
  ])],
  declarations: [AppShellHeaderLayoutBrowserFixture, AppShellHeaderComponent, ProcessingIndicatorComponent, GracePeriodBannerComponent, RouteLoaderComponent],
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
