import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

const root = 'app-event-details-layout-browser';

it('aligns Event Details toolbars and expands the live map on browsers without native fullscreen', async () => {
  await withAngularBrowser(new URL('./event-details-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [320, false], [360, true], [360, false], [1280, true], [1280, false]] as const) {
      const phone = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile: phone, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 1 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate(`!!document.querySelector('[aria-label="Open map fullscreen"]') &&
        !!document.querySelector('[aria-label="Choose intensity metrics"]') &&
        !!document.querySelector('app-event-intensity-zones canvas')`), 'the map and recorded zone controls');
      await evaluate('document.fonts.ready.then(() => true)');
      await waitFor(() => evaluate(`ng.getComponent(document.querySelector('app-event-intensity-zones'))
        ?.chartHost.getChart()?.getZr().storage.getDisplayList().some(item => item.type === 'tspan' && item.style.text?.endsWith('%'))`),
      'rendered intensity percentage labels');

      const layout = await evaluate(`(() => {
        const buttons = [...document.querySelectorAll('app-event-card-chart-actions section.container button, app-map-layers-actions button, .map-fullscreen-button')];
        const bounds = buttons.map(button => {
          const box = button.getBoundingClientRect();
          const icon = button.querySelector('mat-icon').getBoundingClientRect();
          return { label: button.getAttribute('aria-label'), width: box.width, height: box.height,
            center: Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2) };
        });
        const intensity = document.querySelector('app-event-intensity-zones');
        const chart = ng.getComponent(intensity).chartHost.getChart();
        const labels = chart.getZr().storage.getDisplayList()
          .filter(item => item.type === 'tspan' && item.style.text?.endsWith('%'))
          .map(item => {
            const box = item.getBoundingRect().clone();
            const transform = item.getComputedTransform();
            if (transform) box.applyTransform(transform);
            return box;
          });
        const collisions = labels.filter((box, index) => labels.slice(index + 1).some(other =>
          box.x - 4 < other.x + other.width + 4 && other.x - 4 < box.x + box.width + 4 &&
          box.y - 1 < other.y + other.height + 1 && other.y - 1 < box.y + box.height + 1));
        return { width: document.documentElement.scrollWidth, bounds,
          labelCount: labels.length, collisions: collisions.length,
          plotHeight: intensity.querySelector('.intensity-zones-plot').getBoundingClientRect().height,
          titleSize: parseFloat(getComputedStyle(document.querySelector('.chart-title')).fontSize),
          descriptionSize: parseFloat(getComputedStyle(document.querySelector('.chart-description')).fontSize) };
      })()`);

      assert.ok(layout.width <= width + 1, `No horizontal overflow at ${width}px`);
      assert.ok(layout.titleSize >= 14 && layout.descriptionSize >= 12, 'Event performance text is readable');
      assert.equal(layout.labelCount, 17, 'All nonempty recorded percentage labels render');
      assert.equal(layout.collisions, 0, 'Percentage badges fit without overlapping');
      assert.ok(layout.plotHeight <= (phone ? 280 : 301), 'The seven-zone comparison plot stays compact');

      for (const button of layout.bounds) {
        if (phone) {
          assert.ok(Math.abs(button.width - 48) < 1 && Math.abs(button.height - 48) < 1,
            `${button.label} has a 48px square target, got ${button.width}x${button.height}`);
        }

        assert.ok(button.center < 2, `${button.label} icon is vertically centered (${button.center}px)`);
      }

      if (width === 360 && dark) {
        // Use touch for both actions. A stationary mouse over the map can open an extra hover tooltip.
        const tap = async (label: string) => {
          const point = await evaluate(`(() => {
            const button = document.querySelector('.map-component-wrapper [aria-label="${label}"]');
            button.scrollIntoView({ block: 'center' });
            const box = button.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          })()`);

          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };

        const back = () => evaluate("window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))");

        await tap('Open map fullscreen');
        await waitFor(() => evaluate(`!!document.querySelector('[aria-label="Exit map fullscreen"]')`), 'fullscreen map');
        await tap('Map layers');
        await waitFor(() => evaluate("!!document.querySelector('[role=menu]')"), 'fullscreen Layers menu');
        assert.equal(await back(), false);
        await waitFor(() => evaluate(`!document.querySelector('[role=menu]') &&
          !!document.querySelector('[aria-label="Exit map fullscreen"]')`), 'menu closes before map');
        assert.equal(await back(), false);
        await waitFor(() => evaluate(`!document.fullscreenElement &&
          !!document.querySelector('[aria-label="Open map fullscreen"]')`), 'Back restores embedded map');
        assert.equal(await back(), true, 'only the next Back reaches the activity list');
      }

      if (width === 360 && !dark) {
        await evaluate(`Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
          history.replaceState({}, '', '/activities');
          history.pushState({}, '', '/user/browser-test/event/layout-fixture');
          window.originalMap = document.querySelector('.mapbox-map');
          window.originalMapInstance = ng.getComponent(document.querySelector('app-event-card-map')).mapInstance();
          document.querySelector('[aria-label="Open map fullscreen"]').click()`);
        await waitFor(() => evaluate(`document.querySelector('.cdk-overlay-pane [role="dialog"]')?.contains(window.originalMap) &&
          Number(window.originalMap.dataset.resizeCount) > 0`), 'the expanded map retains its rendering container and resizes');

        const expanded = await evaluate(`(() => { const map = window.originalMap.getBoundingClientRect();
          const wrapper = document.querySelector('.map-component-wrapper').getBoundingClientRect();
          return { width: wrapper.width, height: wrapper.height, mapHeight: map.height }; })()`);

        assert.ok(expanded.width >= width - 1 && expanded.height >= 899 && expanded.mapHeight > 800);
        // A menu opened from the fullscreen map must remain accessible and close before the map.
        await evaluate(`document.querySelector('.map-component-wrapper [aria-label="Map layers"]').click()`);
        await waitFor(() => evaluate(`!!document.querySelector('.cdk-overlay-pane [role="menu"]')`), 'Layers opens over the expanded map');
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await waitFor(() => evaluate(`!document.querySelector('.cdk-overlay-pane [role="menu"]') &&
          !!document.querySelector('.cdk-overlay-pane [role="dialog"]')`), 'Escape closes Layers first');

        // WebBackActivity dispatches this cancelable event, then uses WebView history if it is not consumed.
        const consumed = await evaluate(`(() => {
          const handled = !window.dispatchEvent(new Event('qs-android-back', { cancelable: true }));
          if (!handled) history.back();
          return handled;
        })()`);

        assert.equal(consumed, true, 'The map consumes Android Back before navigating to the previous activity page');
        await waitFor(() => evaluate(`location.pathname === '/user/browser-test/event/layout-fixture' &&
          document.querySelector('app-event-card-map .mapbox-map') === window.originalMap &&
          ng.getComponent(document.querySelector('app-event-card-map')).mapInstance() === window.originalMapInstance &&
          !!document.querySelector('[aria-label="Open map fullscreen"]')`), 'Android Back restores the same embedded map and URL');
      }

      if (width === 1280 && !dark) {
        const clickFullscreen = async () => {
          const point = await evaluate(`(() => {
            const button = document.querySelector('.map-fullscreen-button');
            button.scrollIntoView({ block: 'center' });
            const box = button.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          })()`);

          await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
        };

        await evaluate(`window.originalMap = document.querySelector('.mapbox-map')`);
        await clickFullscreen();
        await waitFor(() => evaluate(`(document.fullscreenElement === document.querySelector('.map-component-wrapper') ||
          !!document.querySelector('.cdk-overlay-pane [role="dialog"]')) &&
          !!document.querySelector('[aria-label="Exit map fullscreen"]')`), 'desktop fullscreen or browser fallback');

        await clickFullscreen();
        await waitFor(() => evaluate(`!document.fullscreenElement && !document.querySelector('.cdk-overlay-pane [role="dialog"]') &&
          document.querySelector('.mapbox-map') === window.originalMap &&
          !!document.querySelector('[aria-label="Open map fullscreen"]')`), 'desktop fullscreen exit restores the map');
      }

      console.log(`${version} checked Event Details at ${width}px (${dark ? 'dark' : 'light'})`, layout);
    }
  });
}, 90_000);
