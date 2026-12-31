import { describe, expect, it } from 'vitest';
import { ANDROID_STARTUP_SCREEN_ID, keepAndroidStartupScreen, prepareAndroidStartupRecovery } from './android-startup-screen';

function createStartupDocument(): Document {
  const page = document.implementation.createHTMLDocument();
  page.body.innerHTML = `
    <app-root>
      <div class="qs-app-boot-screen qs-app-boot-screen--pending">
        <span class="qs-app-boot-brand">Quantified Self</span>
      </div>
    </app-root>
    <div class="qs-startup-metrics" hidden aria-hidden="true"></div>`;

  return page;
}

describe('Android startup screen', () => {
  it('keeps the original marked-up screen and metrics through Angular root replacement', () => {
    const page = createStartupDocument();
    const screen = page.querySelector('.qs-app-boot-screen');
    const brand = screen.querySelector('.qs-app-boot-brand');
    const metrics = page.querySelector('.qs-startup-metrics');
    const appRoot = page.querySelector('app-root');

    expect(keepAndroidStartupScreen(page)).toBe(screen);
    appRoot.replaceChildren(page.createElement('app-shell'));

    expect(page.getElementById(ANDROID_STARTUP_SCREEN_ID)).toBe(screen);
    expect(screen.parentElement).toBe(page.body);
    expect(screen.querySelector('.qs-app-boot-brand')).toBe(brand);
    expect(page.querySelector('.qs-startup-metrics')).toBe(metrics);
    expect(screen.textContent).toContain('Starting Quantified Self…');
    expect(screen.textContent).not.toContain('Verifying this device');
  });

  it('places recovery controls beside the same wordmark and ends the pending visuals', () => {
    const screen = keepAndroidStartupScreen(createStartupDocument());
    const brand = screen.querySelector('.qs-app-boot-brand');

    const host = prepareAndroidStartupRecovery(screen);

    expect(host.matches('app-android-startup-recovery')).toBe(true);
    expect(host.parentElement).toBe(screen);
    expect(screen.querySelector('.qs-app-boot-brand')).toBe(brand);
    expect(screen.classList.contains('qs-device-startup')).toBe(true);
    expect(screen.classList.contains('qs-app-boot-screen--pending')).toBe(false);
    expect(screen.getAttribute('role')).toBeNull();
    expect(screen.querySelector('.qs-android-startup-message')).toBeNull();
  });
});
