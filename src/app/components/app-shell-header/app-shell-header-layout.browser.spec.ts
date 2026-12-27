import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('keeps the route context and existing navigation actions usable at phone and desktop widths', async () => {
  const root = 'app-shell-header-layout-browser';
  await withAngularBrowser(new URL('./app-shell-header-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [390, false], [960, true], [1280, false]] as const) {
      const mobile = width < 960;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate('!!document.querySelector(".route-title")'), 'route context');
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);

      const layout = () => evaluate(`(() => {
        const toolbar = document.querySelector('.custom-header');
        const title = document.querySelector('.route-title');
        const rect = element => element.getBoundingClientRect();
        const visible = element => !!element && rect(element).width > 0 && rect(element).height > 0;
        return {
          height: rect(toolbar).height,
          titleFits: title.scrollWidth <= title.clientWidth + 1,
          title: title.textContent.trim(),
          parent: document.querySelector('.route-parents-mobile').textContent.trim(),
          desktopTrail: visible(document.querySelector('.route-parents-desktop')),
          mobileParent: visible(document.querySelector('.route-parents-mobile')),
          brand: visible(document.querySelector('.brand-wordmark')),
          buttonsFit: [...toolbar.querySelectorAll('button')].filter(visible).every(button => {
            const bounds = rect(button);
            return bounds.left >= rect(toolbar).left - 1 && bounds.right <= rect(toolbar).right + 1 && bounds.bottom <= rect(toolbar).bottom + 1;
          }),
          pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      })()`);

      const initial = await layout();
      assert.equal(initial.title, 'Saved comparisons');
      assert.equal(initial.parent, 'Tools / Compare');
      assert.equal(initial.desktopTrail, !mobile);
      assert.equal(initial.mobileParent, mobile);
      assert.equal(initial.brand, !mobile);
      assert.ok(initial.titleFits && initial.buttonsFit && initial.pageFits, `Idle toolbar fits at ${width}px`);

      await evaluate('document.querySelector(".hamburger-link").click()');
      await waitFor(() => evaluate('document.querySelector(".hamburger-link").getAttribute("aria-expanded") === "true"'), 'drawer opens');
      assert.ok(await evaluate('!!document.querySelector("nav[aria-label=\\"Fixture navigation\\"]")'));
      await evaluate('document.querySelector(".hamburger-link").click()');
      await waitFor(() => evaluate('document.querySelector(".hamburger-link").getAttribute("aria-expanded") === "false"'), 'drawer closes');

      await evaluate('document.querySelector("#start-processing").click()');
      await waitFor(() => evaluate('!!document.querySelector(".history-import-header-action") && !!document.querySelector("app-processing-indicator button")'), 'both status actions appear');
      await waitFor(() => evaluate(`parseFloat(document.querySelector('${root} main').style.paddingTop) === Math.ceil(document.querySelector('.custom-header').getBoundingClientRect().height)`), 'measured toolbar height updates content offset');
      const busy = await layout();

      assert.ok(busy.buttonsFit && busy.pageFits, `All status and navigation actions fit at ${width}px`);

      if (width === 320) assert.ok(busy.height > initial.height && busy.titleFits, 'The busy phone toolbar wraps while retaining the complete route title');
      console.log(`${version} verified the Context header at ${width}px (${initial.height}px idle, ${busy.height}px busy)`);
    }
  });
}, 120_000);
