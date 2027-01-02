import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('aligns the account content with navigation rows and keeps the account menu reachable', async () => {
  const root = 'app-sidenav-profile-layout-browser';
  await withAngularBrowser(new URL('./sidenav-profile-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [1280, false]] as const) {
      const touch = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile: touch, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });
      await send('Page.navigate', { url: `${url}?width=${width}` });
      await waitFor(() => evaluate('!!document.querySelector(".sidenav-profile .sidenav-pro-badge")'), 'signed-in account row');
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

      await evaluate(`document.querySelector('a[href="/dashboard"]').click()`);
      await waitFor(() => evaluate(`!!document.querySelector('a[href="/dashboard"][aria-current="page"]')`), 'active dashboard link');

      const active = await evaluate(`(() => {
        const link = document.querySelector('a[href="/dashboard"]');
        const style = getComputedStyle(link);
        return { accent: style.backgroundImage, radius: parseFloat(style.borderRadius),
          height: link.getBoundingClientRect().height, current: document.querySelectorAll('mat-nav-list [aria-current="page"]').length };
      })()`);

      assert.equal(active.current, 1);
      assert.ok(active.accent.includes('linear-gradient') && active.radius > 0 && active.height >= 48, 'Inset active link retains its touch area');

      const layout = await evaluate(`(() => {
        const profile = document.querySelector('.sidenav-profile');
        profile.scrollIntoView({ block: 'center', behavior: 'instant' });
        const support = document.querySelector('button[aria-label="Help & support, 12 unread release notes"]');
        const badge = support.querySelector('.mat-badge-content');
        const avatar = profile.querySelector('.sidenav-avatar');
        const name = profile.querySelector('.sidenav-user-name');
        const subtitle = profile.querySelector('.sidenav-profile-subtitle, [matListItemLine]');
        const pro = profile.querySelector('.sidenav-pro-badge');
        const rect = element => element.getBoundingClientRect();
        const centerX = element => rect(element).left + rect(element).width / 2;
        const centerY = element => rect(element).top + rect(element).height / 2;
        const textStart = element => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().left;
        };
        const chevron = profile.querySelector('.sidenav-menu-chevron mat-icon');
        return {
          avatarInset: centerX(avatar) - centerX(support.querySelector('[matListItemIcon]')),
          nameInset: textStart(name) - textStart(support.querySelector('[matListItemTitle]')),
          subtitleInset: textStart(subtitle) - textStart(support.querySelector('[matListItemTitle]')),
          avatarCenter: centerY(avatar) - centerY(profile),
          chevronCenter: centerY(chevron) - centerY(profile),
          chevronInset: centerX(chevron) - centerX(support.querySelector('.sidenav-menu-chevron mat-icon')),
          subtitleFits: subtitle.scrollWidth <= subtitle.clientWidth + 1 && rect(pro).right <= rect(subtitle).right + 1,
          accessibleName: profile.getAttribute('aria-label'),
          height: rect(profile).height,
          badge: { text: badge.textContent.trim(), fontSize: parseFloat(getComputedStyle(badge).fontSize),
            width: parseFloat(getComputedStyle(badge).width), height: parseFloat(getComputedStyle(badge).height) },
          point: { x: centerX(profile), y: centerY(profile) },
        };
      })()`);

      assert.ok(Math.abs(layout.avatarInset) <= 1, `Avatar shares the navigation icon column at ${width}px`);
      assert.ok(Math.abs(layout.nameInset) <= 1, `Account name shares the navigation text column at ${width}px`);
      assert.ok(Math.abs(layout.subtitleInset) <= 1, `Account subtitle shares the navigation text column at ${width}px`);
      assert.ok(Math.abs(layout.avatarCenter) <= 1 && Math.abs(layout.chevronCenter) <= 1, 'Avatar and chevron are centered vertically');
      assert.ok(Math.abs(layout.chevronInset) <= 1, 'Chevron shares the utility-row chevron column');
      assert.ok(layout.subtitleFits, 'Personal account and plan status remain visible');
      assert.ok(layout.height >= 48, 'Account row retains its touch target');
      assert.ok(layout.accessibleName.includes('Alexandra Longdistance Athlete'), 'Full account name remains available to assistive technology');
      assert.equal(layout.badge.text, '12');
      assert.ok(layout.badge.fontSize > 0 && layout.badge.width >= 16 && layout.badge.height >= 16,
        `Unread release count is readable at ${width}px: ${JSON.stringify(layout.badge)}`);

      await evaluate(`document.querySelector('button[aria-label="Help & support, 12 unread release notes"]').click()`);
      await waitFor(() => evaluate('!!document.querySelector(\'[role="menu"] a[href="/releases"] .mat-badge-content\')'), 'release notes menu count');

      const releaseBadge = await evaluate(`(() => {
        const badge = document.querySelector('[role="menu"] a[href="/releases"] .mat-badge-content');
        return { text: badge.textContent.trim(), fontSize: parseFloat(getComputedStyle(badge).fontSize) };
      })()`);

      assert.equal(releaseBadge.text, '12');
      assert.ok(releaseBadge.fontSize > 0, 'Release Notes menu displays the numeric count');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await waitFor(() => evaluate('!document.querySelector(\'[role="menu"] a[href="/releases"]\')'), 'release notes menu closes');

      if (touch) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [layout.point] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitFor(() => evaluate(`!!document.querySelector('[role=menu] a[href="/settings"]')`), 'account menu opens on touch');
      }

      console.log(`${version} verified account alignment at ${width}px`);
    }
  });
}, 90_000);
