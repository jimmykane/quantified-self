import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('keeps the route context, navigation actions and grace-period banner usable without growing the toolbar', async () => {
  const root = 'app-shell-header-layout-browser';
  await withAngularBrowser(new URL('./app-shell-header-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    // Disabling touch emulation restores the host's pointer, which can be absent on Linux CI.
    // Exercise the configured desktop pointer before switching to touch.
    for (const [width, dark] of [[960, true], [1280, false], [320, true], [390, false]] as const) {
      const mobile = width < 960;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile, deviceScaleFactor: 1 });

      if (mobile) {
        await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      }

      await send('Page.navigate', { url });
      await waitFor(() => evaluate('!!document.querySelector(".route-title")'), 'route context');

      const pointer = mobile ? '(hover: none) and (pointer: coarse)' : '(hover: hover) and (pointer: fine)';
      assert.ok(await evaluate(`matchMedia('${pointer}').matches`), `Expected ${pointer} at ${width}px`);
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
      await waitFor(() => evaluate('!!document.querySelector(".mobile-context-logo svg")'), 'brand mark loads');

      const layout = () => evaluate(`(() => {
        const toolbar = document.querySelector('.custom-header');
        const title = document.querySelector('.route-title');
        const rect = element => element.getBoundingClientRect();
        const visible = element => !!element && rect(element).width > 0 && rect(element).height > 0;
        const logo = document.querySelector('.mobile-context-logo');
        const artwork = logo.querySelector('svg');
        return {
          height: rect(toolbar).height,
          bottomBorder: getComputedStyle(toolbar).borderBottomWidth,
          titleFits: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1,
          title: title.textContent.trim(),
          accessibleLocation: document.querySelector('.route-context').getAttribute('aria-label'),
          parent: document.querySelector('.route-parents-mobile').textContent.trim(),
          desktopTrail: visible(document.querySelector('.route-parents-desktop')),
          mobileParent: visible(document.querySelector('.route-parents-mobile')),
          brand: visible(document.querySelector('.brand-wordmark')),
          brandControl: visible(document.querySelector('.brand-link')),
          contextLogo: visible(logo),
          logoFits: visible(logo) && visible(artwork) && rect(artwork).width >= 28 &&
            rect(artwork).top >= rect(logo).top - 1 && rect(artwork).bottom <= rect(logo).bottom + 1 &&
            rect(logo).top >= rect(toolbar).top && rect(logo).bottom <= rect(toolbar).bottom &&
            rect(logo).left >= rect(toolbar).left && rect(logo).right <= rect(toolbar).right &&
            (rect(logo).right <= rect(title).left || rect(logo).bottom <= rect(title).top),
          buttonsFit: [...toolbar.querySelectorAll('button')].filter(visible).every(button => {
            const bounds = rect(button);
            return bounds.left >= rect(toolbar).left - 1 && bounds.right <= rect(toolbar).right + 1 && bounds.bottom <= rect(toolbar).bottom + 1;
          }),
          pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      })()`);

      const initial = await layout();
      await waitFor(() => evaluate('!document.querySelector(".route-loading-bar")'), 'idle route loader is absent');
      const evidence = process.env.QS_HEADER_EVIDENCE_DIR;

      if (evidence) {
        const screenshot = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(evidence, `shell-header-${width}-${dark ? 'dark' : 'light'}.png`), Buffer.from(screenshot.data, 'base64'));
      }

      assert.equal(initial.bottomBorder, '0px', `No idle toolbar separator at ${width}px`);
      assert.equal(initial.height, 64);
      assert.equal(initial.title, 'Saved comparisons');
      assert.equal(initial.accessibleLocation, 'Current location: Tools / Compare / Saved comparisons');
      assert.equal(initial.parent, 'Tools / Compare');
      assert.equal(initial.desktopTrail, !mobile);
      assert.equal(initial.mobileParent, mobile);
      assert.equal(initial.brand, !mobile);
      assert.equal(initial.brandControl, !mobile);
      assert.equal(initial.contextLogo, mobile);
      assert.equal(initial.logoFits, mobile);
      assert.ok(initial.titleFits && initial.buttonsFit && initial.pageFits, `Idle toolbar fits at ${width}px`);

      if (!mobile) {
        const brandState = () => evaluate(`(() => {
          const button = document.querySelector('.brand-link');
          const bounds = button.getBoundingClientRect();
          const logo = button.querySelector('.header-logo').getBoundingClientRect();
          const wordmark = button.querySelector('.brand-wordmark');
          const text = getComputedStyle(wordmark);
          const layer = getComputedStyle(button.querySelector('.mat-mdc-button-persistent-ripple'), '::before');
          return {
            x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2,
            effects: button.dataset.brandEffects, hovered: button.matches(':hover'),
            background: getComputedStyle(button).backgroundColor, layer: layer.backgroundColor,
            logoWidth: logo.width, logoCenter: logo.top + logo.height / 2,
            textLeft: wordmark.getBoundingClientRect().left, gradient: text.backgroundImage,
            color: text.color, clip: text.backgroundClip,
            moving: button.getAnimations({ subtree: true }).some(animation => animation.playState === 'running'),
          };
        })()`);

        const idle = await brandState();
        const transparent = 'rgba(0, 0, 0, 0)';
        const variants = ['lift', 'tint', 'lift tint'];

        assert.ok(variants.includes(idle.effects));
        assert.equal(idle.background, transparent);
        assert.equal(idle.gradient, 'none');
        assert.notEqual(idle.color, transparent);
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: idle.x, y: idle.y });

        for (const effects of variants) {
          await evaluate(`document.querySelector('.brand-link').dataset.brandEffects = ${JSON.stringify(effects)}`);

          const hover = await waitFor(async () => {
            const state = await brandState();

            return state.hovered && !state.moving && state;
          }, `settled ${effects} hover`);

          assert.equal(hover.background, transparent);
          assert.equal(hover.layer, transparent);
          assert.equal(hover.textLeft, idle.textLeft);
          assert.equal(hover.logoWidth > idle.logoWidth, effects.includes('lift'));
          assert.equal(hover.logoCenter < idle.logoCenter, effects.includes('lift'));
          assert.equal(hover.gradient.startsWith('linear-gradient'), effects.includes('tint'));
          assert.equal(hover.color, effects.includes('tint') ? transparent : idle.color);
          assert.equal(hover.clip, effects.includes('tint') ? 'text' : idle.clip);
        }

        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await waitFor(async () => (await brandState()).logoWidth === idle.logoWidth, 'reduced motion keeps the logo still');
        assert.equal((await brandState()).logoCenter, idle.logoCenter);
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
        await waitFor(async () => (await brandState()).gradient === 'none', 'forced colors use the system text color');
        assert.notEqual((await brandState()).color, transparent);
        await send('Emulation.setEmulatedMedia', { features: [] });
        await evaluate(`document.querySelector('.brand-link').dataset.brandEffects = ${JSON.stringify(idle.effects)}`);

        const menu = await evaluate(`(() => {
          const bounds = document.querySelector('.hamburger-link').getBoundingClientRect();
          return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
        })()`);

        const menuOpacity = () => evaluate(`getComputedStyle(document.querySelector('.hamburger-link .mat-mdc-button-persistent-ripple'), '::before').opacity`);

        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...menu });
        await waitFor(async () => (await menuOpacity()) === '0.08', 'menu hover state');
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width / 2, y: 200 });
        await waitFor(async () => !(await brandState()).moving && (await menuOpacity()) === '0', 'toolbar returns to idle');
        assert.deepEqual(await brandState(), idle);
      }

      await evaluate('document.querySelector("#toggle-route-read").click()');
      await waitFor(() => evaluate(`(() => {
        const bar = document.querySelector('.route-loading-bar');
        const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
        return !!bar && getComputedStyle(bar).visibility === 'visible' &&
          bar.getBoundingClientRect().height === 3 && Math.abs(bar.getBoundingClientRect().top - toolbar.bottom) <= 1;
      })()`), 'real destination progress is visible directly below the toolbar');
      await evaluate('document.querySelector("#toggle-route-read").click()');
      await waitFor(() => evaluate('!document.querySelector(".route-loading-bar")'), 'completed destination progress is removed');
      assert.equal((await layout()).height, initial.height, 'Progress retains the toolbar height');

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
      assert.equal(busy.height, initial.height, 'Background activity must not increase the toolbar height');
      assert.equal(busy.logoFits, mobile, 'The brand mark and title remain visible without overlap');
      assert.ok(busy.titleFits, `The complete route title fits at ${width}px`);

      if (mobile) {
        await evaluate('document.querySelector(".fixture-shell").style.setProperty("--qs-safe-top", "20px")');
        await waitFor(() => evaluate('document.querySelector(".custom-header").getBoundingClientRect().height === 84'), 'toolbar clears the top safe area');
      }

      await evaluate('document.querySelector("#show-grace-period").click()');
      await waitFor(() => evaluate(`(() => {
        const banner = document.querySelector('.grace-period-banner');
        const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
        const offset = parseFloat(document.querySelector('${root} main').style.paddingTop);
        return !!banner && Math.abs(toolbar.top - banner.getBoundingClientRect().bottom) <= 1 &&
          toolbar.height === 64 && offset === Math.ceil(banner.getBoundingClientRect().height) + Math.ceil(toolbar.height);
      })()`), 'banner and toolbar offsets settle');

      const withBanner = await layout();
      assert.equal(withBanner.bottomBorder, '0px');
      assert.equal(withBanner.logoFits, mobile);
      assert.ok(withBanner.buttonsFit && withBanner.pageFits && withBanner.titleFits, 'The banner does not crowd route context or toolbar actions');
      assert.ok(await evaluate(`(() => {
        const banner = document.querySelector('.grace-period-banner');
        const link = banner.querySelector('a[href="/subscriptions"]');
        const dismiss = banner.querySelector('button[aria-label="Dismiss notification"]');
        const inset = parseFloat(getComputedStyle(banner).paddingTop);
        return !!link && !!dismiss && link.getBoundingClientRect().width > 0 && dismiss.getBoundingClientRect().width > 0 &&
          banner.textContent.includes('Your grace period ends on') && banner.textContent.includes('existing activities stay in your account') &&
          inset >= ${mobile ? 20 : 0};
      })()`), 'The complete grace-period notice, upgrade link and dismiss action remain visible with the safe area');

      if (mobile) {
        const bannerHeight = await evaluate('document.querySelector(".grace-period-banner").getBoundingClientRect().height');
        await evaluate('document.querySelector(".fixture-shell").style.setProperty("--qs-safe-top", "28px")');
        await waitFor(() => evaluate(`(() => {
          const banner = document.querySelector('.grace-period-banner').getBoundingClientRect();
          const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
          const offset = parseFloat(document.querySelector('${root} main').style.paddingTop);
          return Math.abs(banner.height - (${bannerHeight} + 8)) <= 1 && Math.abs(toolbar.top - banner.bottom) <= 1 &&
            toolbar.height === 64 && offset === Math.ceil(banner.height) + Math.ceil(toolbar.height);
        })()`), 'safe-area change remeasures the visible banner without increasing toolbar height');
      }

      await evaluate('document.querySelector(".grace-period-banner .banner-close-btn").click()');
      await waitFor(() => evaluate(`(() => {
        const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
        const offset = parseFloat(document.querySelector('${root} main').style.paddingTop);
        return !document.querySelector('.grace-period-banner') && Math.abs(toolbar.top) <= 1 &&
          toolbar.height === ${mobile ? 92 : 64} && offset === Math.ceil(toolbar.height);
      })()`), 'dismissal restores the correct toolbar and safe-area offset');

      console.log(`${version} verified the 64px Context header at ${width}px, including concurrent status actions and a measured grace banner`);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, mobile: true, deviceScaleFactor: 1 });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await send('Page.navigate', { url });
    await waitFor(() => evaluate('!!document.querySelector("#show-guest-help")'), 'signed-out fixture control');
    await evaluate('document.querySelector("button[aria-label=Dashboard]").click()');
    await waitFor(() => evaluate('location.pathname === "/dashboard" && document.querySelector(".route-title").textContent.trim() === "Dashboard"'), 'Dashboard shortcut loads the flat context');
    await waitFor(() => evaluate('!!document.querySelector(".mobile-context-logo svg")'), 'Dashboard brand mark loads');
    assert.ok(await evaluate(`(() => {
      const logo = document.querySelector('.mobile-context-logo').getBoundingClientRect();
      const title = document.querySelector('.route-title').getBoundingClientRect();
      const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
      return logo.width > 0 && logo.height > 0 && logo.right <= title.left && toolbar.height === 64;
    })()`), 'Dashboard shows the logo and flat page title within 64px');

    const flatCenters = () => evaluate(`(() => {
      const center = selector => {
        const bounds = document.querySelector(selector).getBoundingClientRect();
        return bounds.top + bounds.height / 2;
      };
      const hamburger = center('.hamburger-link');
      return {
        logoOffset: center('.mobile-context-logo') - hamburger,
        titleOffset: center('.route-title') - hamburger,
        notificationOffset: center('button[aria-label^="View updates"]') - hamburger,
      };
    })()`);

    for (const width of [320, 390]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 800, mobile: true, deviceScaleFactor: 1 });
      await waitFor(() => evaluate(`innerWidth === ${width}`), 'Dashboard viewport settles');
      const offsets = await flatCenters();
      assert.ok(Math.abs(offsets.logoOffset) <= 1, `Logo center offset at ${width}px: ${offsets.logoOffset}px`);
      assert.ok(Math.abs(offsets.titleOffset) <= 1, `Title center offset at ${width}px: ${offsets.titleOffset}px`);
      assert.ok(Math.abs(offsets.notificationOffset) <= 1, `Notification center offset at ${width}px: ${offsets.notificationOffset}px`);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, mobile: true, deviceScaleFactor: 1 });
    await waitFor(() => evaluate('innerWidth === 320'), 'Guest viewport settles');

    await evaluate('document.querySelector("#show-guest-help").click()');
    await waitFor(() => evaluate('location.pathname === "/help" && document.querySelector(".route-title").textContent.trim() === "Help & support"'), 'guest Help route and context');
    await evaluate('document.fonts.ready.then(() => true)');

    const home = await evaluate(`(() => {
      const button = document.querySelector('button[aria-label="Quantified Self home"]');
      const title = document.querySelector('.route-title');
      const toolbar = document.querySelector('.custom-header').getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2;
      const y = bounds.top + bounds.height / 2;
      return {
        x, y,
        fits: bounds.width > 0 && bounds.height > 0 && bounds.left >= toolbar.left && bounds.right <= toolbar.right,
        hit: button.contains(document.elementFromPoint(x, y)),
        titleFits: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1,
        height: toolbar.height,
        pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
      };
    })()`);

    assert.ok(home.fits && home.hit && home.titleFits && home.pageFits, 'Guest Home and Help title both fit at 320px and the Home tap reaches its control');
    assert.equal(home.height, 64);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: home.x, y: home.y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => evaluate('location.pathname === "/" && document.querySelector(".route-title").textContent.trim() === "Home"'), 'Home shortcut navigates from Help to the home route');
    console.log(`${version} verified the signed-out 320px Home shortcut and one-tap navigation from Help`);
  }, { desktopPointer: true });
}, 120_000);
