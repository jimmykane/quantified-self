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
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.qs-startup-metrics')).display`), 'grid', 'Pending startup displays the metric grid');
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
          metricsWidth: metrics.width, metricsHeight: metrics.height,
          pageWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
          transitionDuration: parseFloat(getComputedStyle(document.querySelector('.qs-app-boot-screen')).transitionDuration),
        };
      })()`);

      assert.ok(Math.abs(settled.groupCenter - (settled.viewport / 2 + nativeShift)) <= 3, `Full startup group centered at ${width}×${height}`);
      assert.ok(settled.groupTop >= 0 && settled.groupBottom <= settled.viewport, 'Full startup group fits on screen');
      assert.ok(settled.markBottom <= settled.brandTop && settled.messageBottom < settled.metricsTop, 'Startup content remains separated');
      assert.ok(settled.metricsWidth > 0 && settled.metricsHeight > 0, 'Startup metrics have visible geometry');
      assert.ok(settled.pageWidth <= settled.viewportWidth + 1, 'No horizontal page overflow');
      assert.equal(settled.transitionDuration > 0, !reducedMotion, 'Native handoff honors reduced motion');
      const digitTransform = `getComputedStyle(document.querySelector('.qs-startup-digit-strip')).transform`;
      const initialTransform = await evaluate(digitTransform);

      if (reducedMotion) {
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('.qs-startup-digit-strip')).animationName`), 'none');
        assert.equal(initialTransform, 'none');
      } else {
        await waitFor(async () => await evaluate(digitTransform) !== initialTransform, 'rolling startup digits');
      }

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

it('shows the web mark only during startup and reserves its layout even when the image fails', async () => {
  await withAngularBrowser(new URL('./android-startup-layout.browser.ts', import.meta.url), 'app-android-startup-layout-fixture', async ({ send, evaluate, url, version }) => {
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });

    for (const [width, height, dark] of [[360, 804, true], [390, 844, false], [804, 360, false], [700, 240, true], [1280, 800, true]] as const) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 360 ? 'no-preference' : 'reduce' }] });
      await send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 1000, deviceScaleFactor: 1 });
      await send('Page.navigate', { url: `${url}?web=${width}` });
      await waitFor(() => evaluate(`location.search === '?web=${width}' && document.documentElement.dataset.startupLayoutFixture === 'ready'`), 'fresh web fixture');
      assert.equal(await evaluate(`performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/logo-mark.png')).length`), 0);
      await evaluate(`document.body.className = '${dark ? 'dark-theme' : ''}';
        document.body.innerHTML = ${JSON.stringify(startupMarkup)};`);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.qs-startup-metrics')).display`), 'grid', 'Web startup displays the metric grid');
      await waitFor(() => evaluate(`getComputedStyle(document.querySelector('.qs-startup-metrics')).visibility === 'visible' && performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/logo-mark.png') && entry.decodedBodySize > 0)`), 'web startup details and mark');

      const layout = await evaluate(`(() => {
        const mark = document.querySelector('.qs-app-boot-mark');
        const markBounds = mark.getBoundingClientRect();
        const brand = document.querySelector('.qs-app-boot-brand').getBoundingClientRect();
        const metrics = document.querySelector('.qs-startup-metrics').getBoundingClientRect();
        return { width: markBounds.width, height: markBounds.height, top: markBounds.top, bottom: metrics.bottom,
          markBottom: markBounds.bottom, brandTop: brand.top, brandBottom: brand.bottom, metricsTop: metrics.top,
          metricsWidth: metrics.width, metricsHeight: metrics.height,
          center: (markBounds.left + markBounds.right) / 2, viewportWidth: innerWidth, viewportHeight: innerHeight,
          background: getComputedStyle(mark).backgroundImage };
      })()`);

      assert.ok(layout.width > 0 && Math.abs(layout.height - layout.width * 0.56) <= 1, 'The trimmed mark reserves its full space');
      assert.match(layout.background, /\/assets\/logos\/app\/logo-mark\.png/);
      assert.ok(Math.abs(layout.center - layout.viewportWidth / 2) <= 1, 'The web mark is centered');
      assert.ok(layout.top >= 0 && layout.bottom <= layout.viewportHeight, `The ${width}×${height} composition fits the viewport (bottom ${layout.bottom}px)`);
      assert.ok(layout.markBottom < layout.brandTop && layout.brandBottom < layout.metricsTop, 'Startup content remains separated');
      assert.ok(layout.metricsWidth > 0 && layout.metricsHeight > 0, 'Web startup metrics have visible geometry');

      if (width === 360) {
        const digitTransform = `getComputedStyle(document.querySelector('.qs-startup-digit-strip')).transform`;
        const initialTransform = await evaluate(digitTransform);
        await waitFor(async () => await evaluate(digitTransform) !== initialTransform, 'web rolling startup digits');
      }
    }

    await send('Network.setBlockedURLs', { urls: ['*/logo-mark.png'] });
    await send('Page.navigate', { url });
    await waitFor(() => evaluate(`location.search === '' && document.documentElement.dataset.startupLayoutFixture === 'ready'`), 'returning home fixture');
    await evaluate(`document.body.replaceChildren();
      localStorage.setItem('qsReturningUser', '1');
      import('/assets/theme-init.js').then(() => {
        document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(startupMarkup)});
        document.querySelector('app-root').innerHTML = '<main>Public home content</main>';
        return true;
      })`);

    const pending = await evaluate(`(() => {
      const mark = document.querySelector('#qs-home-startup .qs-app-boot-mark');
      return { height: mark.getBoundingClientRect().height, publicVisibility: getComputedStyle(document.querySelector('app-root')).visibility };
    })()`);

    assert.ok(pending.height > 0, 'Image failure does not collapse the mark slot');
    assert.equal(pending.publicVisibility, 'hidden');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.qs-startup-metrics')).display`), 'grid', 'Returning home displays the metric grid');
    await waitFor(() => evaluate(`!document.getElementById('qs-home-startup') && getComputedStyle(document.querySelector('app-root')).visibility === 'visible'`), 'independent home startup deadline', 4000);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.qs-startup-metrics')).display`), 'none');
    console.log(`${version} verified web startup in five viewports and home recovery with the logo blocked`);
  });
}, 90_000);
