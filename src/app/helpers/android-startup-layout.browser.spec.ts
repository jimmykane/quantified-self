import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../tools/angular-browser-test.mjs';

const indexHtml = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const startupMarkup = indexHtml.slice(indexHtml.indexOf('<app-root>'), indexHtml.indexOf('<noscript>')).trim();
const nativeShift = -6;

it('aligns the Android native splash before centering the whole startup composition and recovery', async () => {
  await withAngularBrowser(new URL('./android-startup-layout.browser.ts', import.meta.url), 'app-android-startup-layout-fixture', async ({ send, evaluate, url, version }) => {
    for (const [width, height, dark] of [[360, 804, true], [390, 844, false], [804, 360, false]] as const) {
      const reducedMotion = width !== 360;
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] });
      await send('Emulation.setDeviceMetricsOverride', { width, height, mobile: true, deviceScaleFactor: 1 });
      await send('Page.navigate', { url: `${url}?view=${width}-${height}` });
      await waitFor(() => evaluate(`location.search === '?view=${width}-${height}' && document.documentElement.dataset.startupLayoutFixture === 'ready'`), 'fresh startup fixture');
      await evaluate(`document.body.className = 'qs-android-app ${dark ? 'dark-theme' : ''}';
        document.body.innerHTML = ${JSON.stringify(startupMarkup)};
        document.body.style.setProperty('--qs-android-splash-shift', '${nativeShift}px');
        document.dispatchEvent(new Event('qs-startup-layout-fixture'));
        document.fonts.ready.then(() => true)`);

      const nativeMark = await evaluate(`(() => {
        const mark = document.querySelector('.qs-app-boot-mark').getBoundingClientRect();
        return { center: (mark.top + mark.bottom) / 2, height: mark.height, viewport: innerHeight };
      })()`);

      assert.ok(Math.abs(nativeMark.center - (nativeMark.viewport / 2 + nativeShift)) <= 1, 'Native mark handoff remains aligned');
      assert.equal(nativeMark.height, 168);
      await evaluate(`document.documentElement.classList.add('qs-android-splash-released')`);
      await waitFor(() => evaluate(`getComputedStyle(document.querySelector('.qs-android-startup-message')).visibility === 'visible' && getComputedStyle(document.querySelector('.qs-startup-metrics')).visibility === 'visible'`), 'startup details visible');

      const settled = await evaluate(`(() => {
        const mark = document.querySelector('.qs-app-boot-mark').getBoundingClientRect();
        const brand = document.querySelector('.qs-app-boot-brand').getBoundingClientRect();
        const message = document.querySelector('.qs-android-startup-message').getBoundingClientRect();
        const metrics = document.querySelector('.qs-startup-metrics').getBoundingClientRect();
        return {
          viewport: innerHeight, groupTop: mark.top, groupBottom: metrics.bottom,
          groupCenter: (mark.top + metrics.bottom) / 2,
          markBottom: mark.bottom, brandTop: brand.top, messageBottom: message.bottom, metricsTop: metrics.top,
          pageWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
          transitionDuration: parseFloat(getComputedStyle(document.querySelector('.qs-app-boot-screen')).transitionDuration),
        };
      })()`);

      assert.ok(Math.abs(settled.groupCenter - (settled.viewport / 2 + nativeShift)) <= 3, `Full startup group centered at ${width}×${height}`);
      assert.ok(settled.groupTop >= 0 && settled.groupBottom <= settled.viewport, 'Full startup group fits on screen');
      assert.ok(settled.markBottom <= settled.brandTop && settled.messageBottom < settled.metricsTop, 'Startup content remains separated');
      assert.ok(settled.pageWidth <= settled.viewportWidth + 1, 'No horizontal page overflow');
      assert.equal(settled.transitionDuration > 0, !reducedMotion, 'Native handoff honors reduced motion');
      await evaluate(`document.dispatchEvent(new Event('qs-startup-layout-recovery'))`);

      const recovery = await evaluate(`(() => {
        const mark = document.querySelector('.qs-app-boot-mark').getBoundingClientRect();
        const button = document.querySelector('.qs-device-startup-status button').getBoundingClientRect();
        const metrics = document.querySelector('.qs-startup-metrics');
        return { markTop: mark.top, buttonBottom: button.bottom, viewport: innerHeight, metricsHidden: getComputedStyle(metrics).display === 'none' };
      })()`);

      assert.equal(recovery.metricsHidden, true, 'Recovery replaces the decorative metrics');
      assert.ok(recovery.markTop >= 0 && recovery.buttonBottom <= recovery.viewport + 1, 'Retry stays visible in the centered recovery');
      console.log(`${version} verified centered native and web startup at ${width}×${height}`);
    }
  });
}, 90_000);
