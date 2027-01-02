import { ApplicationRef, Component, DoBootstrap, Injectable, NgModule, signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { BrowserModule, platformBrowser } from '@angular/platform-browser';
import { RouterModule } from '@angular/router';
import { AppThemes, User, encodeRoutePolyline5 } from '@sports-alliance/sports-lib';
import { EMPTY, defer, of, throwError } from 'rxjs';
import type { FirestoreRouteJSON } from '@shared/app-route.interface';
import { AppAuthService } from '../../authentication/app.auth.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { AppFileService } from '../../services/app.file.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppOriginalFileDownloadService } from '../../services/app.original-file-download.service';
import { AppProcessingService } from '../../services/app.processing.service';
import { AppRouteGPXExportService } from '../../services/app.route-gpx-export.service';
import { AppRouteReprocessService } from '../../services/app.route-reprocess.service';
import { AppRouteSendService } from '../../services/app.route-send.service';
import { AppRouteService } from '../../services/app.route.service';
import { AppRouteUploadService } from '../../services/app.route-upload.service';
import { AppThemeService } from '../../services/app.theme.service';
import { AppEventColorService } from '../../services/color/app.event.color.service';
import { AppUserService } from '../../services/app.user.service';
import { LoggerService } from '../../services/logger.service';
import { MapboxLoaderService } from '../../services/mapbox-loader.service';
import { ShellNavigationEffectsService } from '../../services/shell-navigation-effects.service';
import { RoutesPageComponent } from './routes-page.component';

// Let Mapbox load a missing local style on the first attempt, then render the saved lines on Retry.
@Injectable()
class OfflineRouteMapLoader extends MapboxLoaderService {
  private attempts = 0;

  override async createMap(container: HTMLElement) {
    if (!new URLSearchParams(location.search).has('styleFailure')) throw new Error('Offline fixture');
    const attempt = ++this.attempts;

    const map = await super.createMap(container, {
      testMode: true,
      style: attempt === 1 ? new URL('missing-style.json', location.href).href : {
        version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#203540' } }],
      },
    });

    container.dataset['attempt'] = String(attempt);
    map.on('idle', () => {
      if (map.queryRenderedFeatures().some(feature => feature.layer.type === 'line')) container.dataset['ready'] = 'true';
    });

    return map;
  }
}

let failFirstRead = new URLSearchParams(location.search).has('retry');

const user = new User('synthetic-route-owner');

const routes: FirestoreRouteJSON[] = Array.from({ length: 25 }, (_, index) => ({
  id: 'route-' + index,
  userID: user.uid,
  name: 'Synthetic route ' + (index + 1),
  srcFileType: 'gpx',
  createdAt: new Date(Date.UTC(2026, 8, index + 1)),
  stats: { Distance: 10000, Ascent: 120, Descent: 100 },
  routes: [],
  previewReady: index !== 0,
  preview: index === 0 ? undefined : {
    version: 1, encoding: 'polyline5', precision: 5, pointCount: 3, sourcePointCount: 3,
    segments: [{ id: 'synthetic-segment', name: 'Synthetic route', pointCount: 3, sourcePointCount: 3,
      encodedPolyline: encodeRoutePolyline5([
        { latitudeDegrees: 39, longitudeDegrees: 20 },
        { latitudeDegrees: 39.05, longitudeDegrees: 20.02 },
        { latitudeDegrees: 39.02, longitudeDegrees: 20.08 },
      ]) }],
  },
  routeCount: 1,
  waypointCount: 0,
  pointCount: 200,
  activityTypes: ['Running'],
  streamTypes: [],
  originalFiles: [],
}));

@Component({
  selector: 'app-routes-page-browser-fixture',
  standalone: false,
  template: '<app-routes-page />',
})
class RoutesPageBrowserFixture {}

@NgModule({
  imports: [BrowserModule, RoutesPageComponent, RouterModule.forRoot([], { initialNavigation: 'disabled' })],
  declarations: [RoutesPageBrowserFixture],
  providers: [
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: AppAuthService, useValue: { getUser: async () => user } },
    { provide: AppUserService, useValue: {
      hasProAccessSignal: signal(true),
      watchSuuntoRouteCatchUpPromptContext: () => EMPTY,
      watchGarminRouteSendContext: () => EMPTY,
      watchActivityServiceConnectionState: () => of({}),
    } },
    { provide: AppRouteService, useValue: {
      getAllRoutes: () => defer(() => {
        if (!failFirstRead) return of(routes);
        failFirstRead = false;

        return throwError(() => new Error('Offline fixture'));
      }),
      getRouteCount: async () => routes.length,
      getOriginalRouteFiles: (route: FirestoreRouteJSON) => route.originalFiles,
    } },
    { provide: AppAnalyticsService, useValue: { logRoutesPageView: () => undefined, logSavedRouteAction: () => undefined } },
    { provide: AppEventColorService, useValue: { getColorForActivityTypeByActivityTypeGroup: () => '#16B4EA' } },
    { provide: AppHapticsService, useValue: { selection: () => undefined } },
    { provide: AppFileService, useValue: { getExtensionFromPath: () => 'gpx' } },
    { provide: AppOriginalFileDownloadService, useValue: {} },
    { provide: AppProcessingService, useValue: {} },
    { provide: AppRouteGPXExportService, useValue: {} },
    { provide: AppRouteReprocessService, useValue: {} },
    { provide: AppRouteSendService, useValue: {} },
    { provide: AppRouteUploadService, useValue: {} },
    { provide: AppThemeService, useValue: { appTheme: signal(AppThemes.Normal) } },
    { provide: MapboxLoaderService, useClass: OfflineRouteMapLoader },
    { provide: LoggerService, useValue: { warn: console.warn, error: console.warn, log: console.log, info: console.info } },
    { provide: ShellNavigationEffectsService, useValue: {
      getRestoredListState: () => undefined,
      registerHistoryState: () => () => undefined,
      workspaceListReadOptions: () => undefined,
      markListReady: () => undefined,
    } },
  ],
})
class RoutesPageBrowserModule implements DoBootstrap {
  ngDoBootstrap(app: ApplicationRef): void {
    app.bootstrap(RoutesPageBrowserFixture);
  }
}

platformBrowser().bootstrapModule(RoutesPageBrowserModule).catch(error => console.error(error));
