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

const bootScreen = document.querySelector<HTMLElement>('app-root .qs-app-boot-screen');
if (bootScreen) {
  bootScreen.classList.add('qs-device-startup');
  const status = document.createElement('div');
  status.className = 'qs-device-startup-status';
  status.setAttribute('role', 'status');
  const label = document.createElement('p');
  label.className = 'qs-device-startup-title';
  label.textContent = 'Verifying this device…';
  status.append(label);
  bootScreen.append(status);
}

const nativeFirebase = import('./app/firebase/android-beta').then(({ prepareAndroidBeta }) => prepareAndroidBeta());
Promise.all([registerAppLocale(), import('./app/app.module'), waitForAndroidStartup(nativeFirebase)])
  .then(([, appModule]) => platformBrowserDynamic().bootstrapModule(appModule.AppModule))
  .catch(async (error: unknown) => {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    const canRetry = code === 'android-beta/app-check' || code === 'android-beta/startup-timeout';
    if (canRetry) {
      try {
        const { AndroidAppCheckErrorComponent, ANDROID_STARTUP_ERROR_TITLE } = await import('./app/components/loading/android-app-check-error.component');
        const title = code === 'android-beta/app-check' ? 'Couldn’t verify this device' : 'Couldn’t finish startup';
        await bootstrapApplication(AndroidAppCheckErrorComponent, {
          providers: [{ provide: ANDROID_STARTUP_ERROR_TITLE, useValue: title }],
        });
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
