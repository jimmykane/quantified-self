// Buffer (dependency of FIT parser) uses global to check against typed arrays
(window as any).global = window;

import { enableProdMode } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';
import { bootstrapApplication } from '@angular/platform-browser';
import { environment } from './environments/environment';
import { AppThemes } from '@sports-alliance/sports-lib';
import * as Sentry from '@sentry/angular';
import { registerAppLocale } from './app/shared/adapters/date-locale.config';
import { redirectFromFirebaseHostingAlias } from './app/shared/adapters/firebase-hosting-redirect';
import { SYSTEM_THEME_PREFERENCE } from './app/models/app-theme-preference.type';
import { appCheckBeforeBreadcrumb } from './app/helpers/app-check-console-diagnostics.helper';
import { appCheckBeforeSend } from './app/helpers/app-check-sentry-filter.helper';
import { scrubSentryOAuthEvent } from './app/helpers/sentry-oauth-url.helper';
import { filterPushRemovalLog } from './app/helpers/push-removal-log.helper';
import { isAndroidBeta } from './environments/android-beta-profile';
import { cacheFirstVisitChunks } from './app/shared/adapters/first-visit-chunks';
import { getSentryBuildTags } from './app/helpers/sentry-build-tags.helper';
import { handleAndroidProviderBrowserReturn } from './app/authentication/android-provider-browser-return';

// Navigation is asynchronous: do not start App Check on the alias while leaving it.
if (!handleAndroidProviderBrowserReturn() && !redirectFromFirebaseHostingAlias(environment.localhost, environment.appUrl)) {
  if (!isAndroidBeta && (environment.production || environment.beta)) cacheFirstVisitChunks();

  // Only initialize Sentry in non-localhost environments
  if (!environment.localhost && !isAndroidBeta) {
    Sentry.init({
      dsn: 'https://e6aa6074f13d49c299f8c81bf162d88c@o147925.ingest.sentry.io/1194244',
      environment: environment.production ? 'Production' : environment.beta ? 'Beta' : 'Development',
      release: environment.appVersion,
      initialScope: { tags: getSentryBuildTags() },
      debug: false,
      enableLogs: true,
      beforeSendLog: filterPushRemovalLog,
      beforeBreadcrumb: appCheckBeforeBreadcrumb,
      beforeSend: appCheckBeforeSend,
      beforeSendTransaction: scrubSentryOAuthEvent,
      integrations: [
        Sentry.browserTracingIntegration(),
      ],
      // ResizeObserver loop limit exceeded is a benign warning in browsers
      ignoreErrors: [
        'ResizeObserver loop limit exceeded',
        'Network Error',
        'Non-Error promise rejection captured'
      ],

      // We recommend adjusting this value in production, or using tracesSampler
      // for finer control
      tracesSampleRate: 0.2,
    });
  }

  if (environment.production) {
    enableProdMode();
  }

  // Set the theme before app is running
  const storedThemePreference = localStorage.getItem('appTheme');
  const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const followsSystem = !storedThemePreference || storedThemePreference === SYSTEM_THEME_PREFERENCE;
  const shouldUseDarkTheme = storedThemePreference === AppThemes.Dark || (followsSystem && systemPrefersDark);
  document.body.classList.toggle('dark-theme', shouldUseDarkTheme);

  const prepareNativeFirebase = isAndroidBeta
    ? import('./app/firebase/android-beta').then(({ prepareAndroidBeta }) => prepareAndroidBeta())
    : undefined;
  Promise.all([registerAppLocale(), import('./app/app.module'), prepareNativeFirebase])
    .then(([, appModule]) => platformBrowserDynamic().bootstrapModule(appModule.AppModule))
    .catch(async (error: unknown) => {
      if (!isAndroidBeta) {
        console.error(error);
        return;
      }
      const appCheck = typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'android-beta/app-check';
      if (appCheck) {
        try {
          const { AndroidAppCheckErrorComponent } = await import('./app/components/loading/android-app-check-error.component');
          await bootstrapApplication(AndroidAppCheckErrorComponent);
          return;
        } catch (renderError) {
          console.error(renderError);
        }
      }
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = appCheck
        ? 'Device verification failed. Check your connection, then reopen the app.'
        : 'Android Firebase setup required. Provision this device, then reopen the app.';
      document.querySelector('app-root')?.replaceChildren(message);
    });
}
