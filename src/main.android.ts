import { enableProdMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';
import { environment } from './environments/environment';
import { registerAppLocale } from './app/shared/adapters/date-locale.config';
import { waitForAndroidStartup } from './app/firebase/android-startup';

// The packaged WebView uses the same theme-init script as the browser.
// Buffer (used by the FIT parser) expects a global object.
Object.assign(window, { global: window });
if (environment.production) enableProdMode();

const nativeFirebase = import('./app/firebase/android-beta').then(({ prepareAndroidBeta }) => prepareAndroidBeta());
Promise.all([registerAppLocale(), import('./app/app.module'), waitForAndroidStartup(nativeFirebase)])
  .then(([, appModule]) => platformBrowserDynamic().bootstrapModule(appModule.AppModule))
  .catch(async (error: unknown) => {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    const canRetry = code === 'android-beta/app-check' || code === 'android-beta/startup-timeout';
    if (canRetry) {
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
    message.textContent = canRetry
      ? 'Couldn’t finish startup. Check your connection, then reopen the app.'
      : 'Android Firebase setup required. Provision this device, then reopen the app.';
    document.querySelector('app-root')?.replaceChildren(message);
  });
