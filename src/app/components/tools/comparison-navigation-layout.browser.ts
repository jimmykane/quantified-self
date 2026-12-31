import { ApplicationRef, Component, DoBootstrap, NgModule, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouteReuseStrategy, RouterModule } from '@angular/router';
import { ActivityTypes, AppThemes, EventImporterJSON, FileType, Privacy, User } from '@sports-alliance/sports-lib';
import { delay, of } from 'rxjs';
import { AppAuthService } from '../../authentication/app.auth.service';
import { normalizeDeviceColorKey } from '../../helpers/device-color-preferences.helper';
import { BenchmarkModule } from '../../modules/benchmark.module';
import { ComparisonRouteReuseStrategy } from '../../resolvers/comparison-route-reuse.strategy';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppBenchmarkFlowService } from '../../services/app.benchmark-flow.service';
import { AppEventService } from '../../services/app.event.service';
import { AppEventSharingService } from '../../services/app.event-sharing.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppShareService } from '../../services/app.share.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppToolsComparisonService } from '../../services/app.tools-comparison.service';
import { AppUserService } from '../../services/app.user.service';
import { BenchmarkReviewService } from '../../services/benchmark-review.service';
import { AppDeviceColorPreferenceService } from '../../services/color/app-device-color-preference.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { DeferredLoadDiagnosticsService } from '../../services/deferred-load-diagnostics.service';
import { EChartsLoaderService } from '../../services/echarts-loader.service';
import { LoggerService } from '../../services/logger.service';
import { ToolsComparePageComponent } from './tools-compare-page.component';

const user = new User('synthetic-comparison-owner');
const start = Date.UTC(2026, 8, 16, 10);
const end = start + 3600000;

const events = Array.from({ length: 25 }, (_, comparisonIndex) => {
  const event = EventImporterJSON.getEventFromJSON({
    name: 'Synthetic GPS comparison ' + (comparisonIndex + 1), startDate: start, endDate: end, srcFileType: FileType.FIT,
    description: '', isMerge: true, privacy: Privacy.Private, stats: {}, activities: [],
  }).setID('comparison-' + comparisonIndex);

  event.addActivities(['Synthetic watch A', 'Synthetic watch B'].map((name, index) => EventImporterJSON.getActivityFromJSON({
    id: `recording-${comparisonIndex}-${index}`, name: null, type: ActivityTypes.Running, startDate: start, endDate: end,
    powerMeter: false, trainer: false, stats: {}, streams: [], laps: [], creator: { name, devices: [] }, intensityZones: [], events: [],
  })));

  return event;
});

const requests = signal(0);
const routeData = { toolsCompareAuth: { authResolved: true, signedIn: true } };

@Component({
  selector: 'app-comparison-navigation-layout-browser',
  standalone: false,
  template: '<router-outlet /><output hidden>{{ requests() }}</output>',
})
class ComparisonNavigationLayoutBrowserFixture {
  readonly requests = requests;
}

@NgModule({
  imports: [BrowserModule, BenchmarkModule, ToolsComparePageComponent, RouterModule.forRoot([
    { path: 'tools/compare', loadComponent: () => Promise.resolve(ToolsComparePageComponent), data: routeData },
    { path: 'tools/compare/saved', loadComponent: () => Promise.resolve(ToolsComparePageComponent), data: { ...routeData, defaultTab: 'saved' } },
    { path: '**', redirectTo: 'tools/compare' },
  ])],
  declarations: [ComparisonNavigationLayoutBrowserFixture],
  providers: [
    { provide: RouteReuseStrategy, useClass: ComparisonRouteReuseStrategy },
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: { user$: of(user) } },
    { provide: AppUserService, useValue: { profileReadState: signal({ status: 'ready', uid: user.uid, profileExists: true }) } },
    { provide: AppToolsComparisonService, useValue: {
      validateFiles: () => null,
      getBenchmarkComparisonCount: () => of(events.length),
      getBenchmarkComparisonPage: () => {
        requests.update(value => value + 1);

        return of({ events, nextCursor: null, hasMore: false }).pipe(delay(700));
      },
    } },
    { provide: AppAnalyticsService, useValue: { logToolCompareView: () => undefined, logToolCompareFileSelection: () => undefined, logToolCompareSavedAction: () => undefined } },
    { provide: AppBenchmarkFlowService, useValue: {} },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: AppProcessingService, useValue: {} },
    { provide: BenchmarkReviewService, useValue: { getEventTags: (event: { getID: () => string }) => event.getID() === 'comparison-0' ? ['Firmware', 'Outdoor'] : [] } },
    { provide: AppEventSharingService, useValue: {} },
    { provide: AppEventService, useValue: { getActivitiesOnceByEventsWithOptions: () => of(new Map()) } },
    { provide: AppEventColorService, useValue: {
      getActivityColor: () => '#16B4EA', getAutomaticActivityColor: () => '#16B4EA', getColorForActivityTypeByActivityTypeGroup: () => '#16B4EA',
    } },
    { provide: AppDeviceColorPreferenceService, useValue: { deviceColorByName: () => ({}), normalizeDeviceColorKey } },
    { provide: LoggerService, useValue: console },
    { provide: DeferredLoadDiagnosticsService, useValue: { report: () => undefined } },
    { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
    { provide: AppShareService, useValue: {} },
    { provide: EChartsLoaderService, useValue: {} },
  ],
})
class ComparisonNavigationLayoutBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(ComparisonNavigationLayoutBrowserFixture);
  }
}

platformBrowser().bootstrapModule(ComparisonNavigationLayoutBrowserModule).catch(error => console.error(error));
