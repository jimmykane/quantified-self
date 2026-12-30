import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('opens the settings overview and the adjacent notification bell independently', async () => {
  const root = 'app-account-settings-layout-browser';
  await withAngularBrowser(new URL('./account-settings-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [1280, false]] as const) {
      const touch = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 804, mobile: touch, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });

      const activate = async (selector: string) => {
        await evaluate(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element.closest('[role=menu]')) element.scrollIntoView({ block: 'center', behavior: 'instant' });
          return true;
        })()`);

        const point = await waitFor(() => evaluate(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          const rect = element.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          return element.contains(document.elementFromPoint(x, y)) ? { x, y } : false;
        })()`), `hit target for ${selector}`);

        if (touch) {
          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
        }
      };

      const openAccountMenu = async () => {
        await send('Page.navigate', { url: `${url}?width=${width}` });
        await waitFor(() => evaluate('!!document.querySelector(".sidenav-profile")'), 'account navigation');
        await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
        await activate('.sidenav-profile');
        await waitFor(() => evaluate(`!!document.querySelector('[role=menu] a[href="/settings"]')`), 'account menu');
        await waitFor(() => evaluate(`document.querySelector('[role=menu]').getAnimations({ subtree: true }).every(animation => animation.playState !== 'running')`), 'account menu animation to finish');
      };

      await openAccountMenu();
      const bell = '[role=menu] a[href="/settings?section=notifications"]';

      const row = await evaluate(`(() => {
        const account = document.querySelector('[role=menu] a[href="/settings"]').getBoundingClientRect();
        const shortcut = document.querySelector('${bell}').getBoundingClientRect();
        return {
          aligned: account.top === shortcut.top && account.right <= shortcut.left,
          fits: account.left >= 0 && shortcut.right <= innerWidth,
          target: shortcut.width >= 48 && shortcut.height >= 48,
        };
      })()`);

      assert.deepEqual(row, { aligned: true, fits: true, target: true }, `Separate settings targets at ${width}px`);

      if (touch) {
        await activate(bell);
      } else {
        await evaluate(`document.querySelector('[role=menu] a[href="/settings"]').focus(); true`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', windowsVirtualKeyCode: 40 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', windowsVirtualKeyCode: 40 });
        assert.ok(await evaluate(`document.activeElement.matches('${bell}')`));
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', windowsVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', windowsVirtualKeyCode: 13 });
      }

      await waitFor(() => evaluate(`location.pathname + location.search === '/settings?section=notifications'
        && document.querySelector('#settings-notifications-title')?.getAttribute('aria-expanded') === 'true'
        && document.querySelector('#notification-devices-title')
        && !document.querySelector('.sidenav-profile')`), 'bell opens Notifications and closes the drawer');

      await openAccountMenu();
      assert.ok(await evaluate(`document.querySelector('[role=menu] a[href="/settings"]').textContent.includes('Account & settings')`));
      await activate('[role=menu] a[href="/settings"]');
      await waitFor(() => evaluate('!!document.querySelector("app-user-settings .settings-overview")'), 'Settings route');
      await evaluate('window.scrollTo(0, 0); document.fonts.ready.then(() => true)');
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

      const layout = await evaluate(`(() => {
        const profile = document.querySelector('.settings-profile-shell');
        const edit = document.querySelector('#settings-account-title');
        const theme = document.querySelector('.settings-theme-control');
        const rect = element => element.getBoundingClientRect();
        return {
          profileTop: rect(profile).top,
          profileBottom: rect(profile).bottom,
          editBottom: rect(edit).bottom,
          editHeight: rect(edit).height,
          themeTop: rect(theme).top,
          innerHeight,
          innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          name: profile.querySelector('.user-display-name').textContent.trim(),
          email: profile.querySelector('.user-email').textContent.trim(),
          plan: profile.querySelector('.pro-badge').textContent.trim(),
          editorHidden: document.querySelector('#settings-account-content').hidden,
        };
      })()`);

      assert.ok(layout.profileTop >= 0 && layout.profileBottom < layout.innerHeight, `Identity fits on the first screen at ${width}px`);
      assert.ok(layout.editBottom <= layout.themeTop && layout.editHeight >= 47, 'Edit profile is above preferences and has a full tap target');
      assert.ok(layout.pageWidth <= layout.innerWidth + 1, 'Settings fits the viewport');
      assert.ok(layout.name.includes('Alexandra Longdistance Athlete') && layout.email.includes('alexandra.athlete@example.test') && layout.plan.includes('PRO'));
      assert.equal(layout.editorHidden, true);

      await activate('#settings-account-title');
      await waitFor(() => evaluate(`!document.querySelector('#settings-account-content').hidden`), 'name editor opens');
      assert.equal(await evaluate(`document.querySelector('#settings-data-management-content').hidden`), true);
      const draftName = 'Alexandra Updated';
      await activate('#settings-account-content input');
      await evaluate(`(() => {
        const input = document.querySelector('#settings-account-content input');
        input.focus(); input.select(); return true;
      })()`);
      await send('Input.insertText', { text: draftName });
      await waitFor(() => evaluate(`document.querySelector('#settings-profile-name').textContent.includes(${JSON.stringify(draftName)})`), 'staged name appears in the summary');
      assert.equal(await evaluate(`document.querySelector('.settings-save-bar button').disabled`), false);
      await activate('#settings-account-title');
      await waitFor(() => evaluate(`document.querySelector('#settings-account-content').hidden`), 'editor collapses');
      assert.ok(await evaluate(`document.querySelector('#settings-profile-name').textContent.includes(${JSON.stringify(draftName)}) && !!document.querySelector('.settings-save-bar button')`));

      console.log(`${version} verified the Account & settings flow at ${width}px`);
    }
  });
}, 120_000);
