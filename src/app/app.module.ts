import { PreferencesSetupComponent } from './components/preferences-setup/preferences-setup.component';
import { DeferredLoadErrorComponent } from './components/shared/deferred-load-error/deferred-load-error.component';
import { connectFirestoreEmulator } from 'firebase/firestore';
import { connectStorageEmulator } from 'firebase/storage';
import { EnvironmentInjector, ErrorHandler, LOCALE_ID, NgModule, PLATFORM_ID, inject, provideAppInitializer } from '@angular/core';
import { GlobalErrorHandler } from './services/global-error-handler.service';
import { BrowserModule, provideClientHydration, withNoHttpTransferCache } from '@angular/platform-browser';
import { AppComponent } from './app.component';
import { AppShellComponent } from './app-shell.component';
import { AppRoutingModule } from './app.routing.module';
import { provideAnimations } from '@angular/platform-browser/animations';
import { SideNavComponent } from './components/sidenav/sidenav.component';
import { environment } from '../environments/environment';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { provideFirebaseApp, initializeApp } from 'app/firebase/app';
import { provideAuth, getAuth } from 'app/firebase/auth';
import { provideFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'app/firebase/firestore';
import { getApp } from 'app/firebase/app';
import { provideFunctions, getFunctions } from 'app/firebase/functions';
import { provideAppCheck, initializeAppCheck, ReCaptchaV3Provider } from 'app/firebase/app-check';
import { getAndroidBetaAppCheck, isAndroidBeta } from 'app/firebase/android-beta';
import { AndroidActivityShareService } from './services/android-activity-share.service';
import { providePerformance, getPerformance } from 'app/firebase/performance';
import { provideAnalytics, initializeAnalytics } from 'app/firebase/analytics';
import { provideRemoteConfig, getRemoteConfig } from 'app/firebase/remote-config';
import { provideStorage, getStorage } from 'app/firebase/storage';
import { AppShellModule } from './modules/app-shell.module';
import { ClipboardModule } from '@angular/cdk/clipboard';
import { FullscreenOverlayContainer, OverlayContainer } from '@angular/cdk/overlay';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { MAT_BOTTOM_SHEET_DEFAULT_OPTIONS } from '@angular/material/bottom-sheet';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { MAT_MENU_DEFAULT_OPTIONS, MatMenuDefaultOptions } from '@angular/material/menu';
import { ServiceWorkerModule } from '@angular/service-worker';
import { maybeConnectAuthEmulator } from './authentication/auth-emulator.config';
import { isolatedEmulatorsFor } from './firebase/local-emulator-profile';

import { AppUpdateService } from './services/app.update.service';
import { AppCheckDiagnosticsService } from './services/app-check-diagnostics.service';
import { MaintenanceComponent } from './components/maintenance/maintenance.component';
import { GracePeriodBannerComponent } from './components/grace-period-banner/grace-period-banner.component';
import { RouteLoaderComponent } from './components/route-loader/route-loader.component';
import { ProcessingIndicatorComponent } from './components/notifications/processing-indicator/processing-indicator.component';
import { ImpersonationBannerComponent } from './components/impersonation-banner/impersonation-banner.component';
import { AppShellHeaderComponent } from './components/app-shell-header/app-shell-header.component';
import { PublicFooterComponent } from './components/public-footer/public-footer.component';
import { PublicLayoutComponent } from './components/public-layout/public-layout.component';
import { AppRemoteConfigService } from './services/app.remote-config.service';
import { FirebaseAnalyticsTrackingService } from './services/firebase-analytics-tracking.service';

import { MAT_DATE_LOCALE_PROVIDER, getAppLocale } from './shared/adapters/date-locale.config';
import { APP_STORAGE } from './services/storage/app.storage.token';
import { MemoryStorage } from './services/storage/memory.storage';
import { shouldProvideClientHydrationForRuntime } from './shared/public-startup-route';
import { initializeProductionAnalytics } from './helpers/analytics-runtime.helper';

export const QS_MENU_DEFAULT_OPTIONS: MatMenuDefaultOptions = {
  overlayPanelClass: 'qs-menu-panel',
  hasBackdrop: true,
  overlapTrigger: false,
  xPosition: 'after',
  yPosition: 'below',
  backdropClass: 'cdk-overlay-transparent-backdrop'
};

const isolatedEmulators = isolatedEmulatorsFor(environment.firebase.projectId);
const enableAppCheck = !isolatedEmulators && (environment.production || environment.beta || environment.localhost);
// `useFetchStreams` is an internal/unsupported Firestore Web SDK option.
// We scope it behind this local type instead of `@ts-ignore` so usage is explicit and searchable.
// If Firebase drops or changes this flag in a future release, remove it and re-validate Firestore-heavy flows.
type FirestoreInitSettings = Parameters<typeof initializeFirestore>[1] & {
  useFetchStreams?: boolean;
};
const appDocument = typeof document === 'undefined' ? undefined : document;
const hydrationProviders = shouldProvideClientHydrationForRuntime(appDocument, typeof window !== 'undefined')
  ? [provideClientHydration(withNoHttpTransferCache())]
  : [];

@NgModule({
  declarations: [
    AppComponent,
    AppShellComponent,
    SideNavComponent,
    ProcessingIndicatorComponent,
    GracePeriodBannerComponent,
    RouteLoaderComponent,
    AppShellHeaderComponent,
    PublicFooterComponent,
    PublicLayoutComponent,
  ],
  bootstrap: [AppComponent],
  imports: [
    BrowserModule,
    PreferencesSetupComponent,
    DeferredLoadErrorComponent,
    AppRoutingModule,
    ClipboardModule,
    AppShellModule,
    ServiceWorkerModule.register('ngsw-worker.js', { enabled: !isAndroidBeta && (environment.production || environment.beta) }),
    MaintenanceComponent,
    ImpersonationBannerComponent
  ],
  providers: [
    ...hydrationProviders,
    provideAnimations(),
    {
      provide: ErrorHandler,
      useClass: GlobalErrorHandler,
    },
    provideHttpClient(withInterceptorsFromDi()),
    provideFirebaseApp(() => initializeApp(environment.firebase)),
    provideAppInitializer(() => {
      if (isAndroidBeta && isPlatformBrowser(inject(PLATFORM_ID))) {
        // Hosted Android bootstrap has already verified App Check and restored Auth.
        return inject(AndroidActivityShareService).prepareInitialUrl().catch(() => undefined);
      }
    }),
    provideAppInitializer(() => {
      if (!isolatedEmulators) return;
      const app = getApp();
      // Profile verification and payment recovery share a separate Lite client.
      // Connect it before authenticated services start reading during bootstrap.
      return import('firebase/firestore/lite').then(({ getFirestore, connectFirestoreEmulator }) => {
        connectFirestoreEmulator(getFirestore(app), '127.0.0.1', isolatedEmulators.firestore);
      });
    }),
    ...(enableAppCheck ? [provideAppCheck(() => {
      if (!isPlatformBrowser(inject(PLATFORM_ID))) {
        return null as unknown as ReturnType<typeof initializeAppCheck>;
      }

      if (!isAndroidBeta) (window as any).FIREBASE_APPCHECK_DEBUG_TOKEN = !environment.production && !environment.beta;
      const diagnostics = inject(AppCheckDiagnosticsService);
      diagnostics.observeInitialRejections();
      const appCheck = isAndroidBeta ? getAndroidBetaAppCheck() : initializeAppCheck(getApp(), {
        provider: new ReCaptchaV3Provider(environment.firebase.recaptchaSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
      diagnostics.monitor(appCheck);
      return appCheck;
    })] : []),
    provideAuth(() => {
      const auth = getAuth();
      return maybeConnectAuthEmulator(auth);
    }),
    // Use initializeFirestore with ignoreUndefinedProperties to handle undefined values
    // in activity/event data (e.g., TCX files may have undefined creator.manufacturer).
    // This is the official Firebase approach - undefined fields are silently skipped, not stored.
    provideFirestore(() => {
      const firestoreSettings: FirestoreInitSettings = {
        ignoreUndefinedProperties: true,
        // WebKit buffers the local emulator’s streaming responses. Polling lets demo listeners deliver snapshots.
        ...(isolatedEmulators ? { experimentalForceLongPolling: true } : { useFetchStreams: true }),
      };

      if (isPlatformBrowser(inject(PLATFORM_ID))) {
        firestoreSettings.localCache = persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
          cacheSizeBytes: 1073741824 // 1 GB
        });
      }

      const firestore = initializeFirestore(getApp(), firestoreSettings);
      if (isolatedEmulators) connectFirestoreEmulator(firestore, '127.0.0.1', isolatedEmulators.firestore);
      return firestore;
    }),
    provideStorage(() => {
      const storage = getStorage();
      if (isolatedEmulators) connectStorageEmulator(storage, '127.0.0.1', isolatedEmulators.storage);
      return storage;
    }),
    provideFunctions(() => {
      const functions = getFunctions(undefined, 'europe-west2');
      if (environment.localhost) {
        // connectFunctionsEmulator(functions, 'localhost', 5001); // Temp disable for now
      }
      return functions;
    }),
    providePerformance(() => {
      if (isolatedEmulators || isAndroidBeta || !isPlatformBrowser(inject(PLATFORM_ID))) {
        return null as unknown as ReturnType<typeof getPerformance>;
      }

      return getPerformance();
    }),
    provideAnalytics(() => {
      const browser = isPlatformBrowser(inject(PLATFORM_ID));
      const document = inject(DOCUMENT);
      return initializeProductionAnalytics(environment, {
        isBrowser: browser && !isolatedEmulators && !isAndroidBeta,
        href: browser ? document.location?.href ?? '' : '',
        referrer: browser ? document.referrer : '',
      }, settings => initializeAnalytics(getApp(), settings)) as ReturnType<typeof initializeAnalytics>;
    }),
    provideRemoteConfig(() => {
      if (isolatedEmulators || !isPlatformBrowser(inject(PLATFORM_ID))) {
        return null as unknown as ReturnType<typeof getRemoteConfig>;
      }

      const config = getRemoteConfig();
      config.defaultConfig = { ...config.defaultConfig, web_push_enabled: false, web_push_vapid_public_key: '' };
      return config;
    }),
    { provide: OverlayContainer, useClass: FullscreenOverlayContainer },
    { provide: MAT_FORM_FIELD_DEFAULT_OPTIONS, useValue: { appearance: 'outline' } },
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: MAT_MENU_DEFAULT_OPTIONS, useValue: QS_MENU_DEFAULT_OPTIONS },
    { provide: MAT_BOTTOM_SHEET_DEFAULT_OPTIONS, useValue: { autoFocus: 'dialog', panelClass: 'qs-bottom-sheet-container' } },
    MAT_DATE_LOCALE_PROVIDER,
    { provide: LOCALE_ID, useFactory: getAppLocale },
    {
      provide: APP_STORAGE,
      useFactory: () => {
        if (isPlatformBrowser(inject(PLATFORM_ID)) && typeof localStorage !== 'undefined') {
          return localStorage;
        }

        return new MemoryStorage();
      }
    },
    provideAppInitializer(() => {
      if (isolatedEmulators || isAndroidBeta || !isPlatformBrowser(inject(PLATFORM_ID))) {
        return;
      }

      // Just inject to ensure browser-only initialization
      const injector = inject(EnvironmentInjector);
      void import('./services/app.push.service').then(({ AppPushService }) => injector.get(AppPushService))
        .catch(() => { /* Optional notifications must not block app startup. */ });
      inject(AppRemoteConfigService);
      inject(AppUpdateService); // Check if we can move this from constructor
      inject(FirebaseAnalyticsTrackingService);
    }),
  ]
})
export class AppModule { }
