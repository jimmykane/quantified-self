import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('uses the responsive Settings directory, scoped saves, profile dialog, and notification shortcut', async () => {
  const root = 'app-account-settings-layout-browser';
  await withAngularBrowser(new URL('./account-settings-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [390, false], [1280, false], [1280, true]] as const) {
      const touch = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile: touch, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });

      const activate = async (selector: string, label?: string) => {
        const target = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(element => ${label === undefined ? 'true' : `element.textContent.trim() === ${JSON.stringify(label)}`})`;
        await evaluate(`(() => {
          const element = ${target};
          if (!element.closest('[role=menu]')) element.scrollIntoView({ block: 'center', behavior: 'instant' });
          return true;
        })()`);

        const point = await waitFor(() => evaluate(`(() => {
          const element = ${target};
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

        if (!touch) {
          // Keep the native scrollbar in the desktop fixture, including on overlay-scrollbar platforms.
          await evaluate(`(() => {
            const style = document.createElement('style');
            style.textContent = 'html { overflow-y: scroll; scrollbar-gutter: stable; } html::-webkit-scrollbar { width: 15px; }';
            document.head.append(style);
            return true;
          })()`);
        }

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

      await waitFor(() => evaluate(`(() => {
        const panel = document.querySelector('.settings-management-panel');
        const rect = panel.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        return panel.classList.contains('mat-drawer-opened') && Math.abs(rect.right - viewportWidth) <= 1
          && Math.abs(rect.width - Math.min(viewportWidth, 608)) <= 1;
      })()`), `notification drawer width at ${width}px`).catch(async error => {
        const detail = await evaluate(`(() => {
          const rect = document.querySelector('.settings-management-panel').getBoundingClientRect();
          return { right: rect.right, width: rect.width, clientWidth: document.documentElement.clientWidth, innerWidth };
        })()`);

        throw new Error(JSON.stringify(detail), { cause: error });
      });

      if (!touch) assert.ok(await evaluate(`innerWidth > document.documentElement.clientWidth`), 'Desktop fixture reserves scrollbar space');

      await activate('button[aria-label="Back to settings"]');
      await waitFor(() => evaluate(`location.pathname + location.search === '/settings'
        && !document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'return to settings');
      await waitFor(() => evaluate(`document.activeElement?.id === 'settings-notifications-title'`), 'notification shortcut returns focus to its directory row');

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
          sections: [...document.querySelectorAll('.settings-group')].map(group => {
            const style = getComputedStyle(group);
            const heading = group.querySelector('app-page-header');
            const accent = getComputedStyle(heading, '::after');
            return {
              framed: style.borderTopWidth === '1px' && style.backgroundColor !== getComputedStyle(group.closest('main')).backgroundColor,
              emphasis: heading.dataset.sectionDivider,
              strip: accent.width === '40px' && accent.height === '2px' && accent.backgroundImage.startsWith('linear-gradient(')
                && !accent.maskImage.startsWith('url(') && getComputedStyle(heading, '::before').maskImage === 'none',
            };
          }),
          profileTop: rect(profile).top,
          profileBottom: rect(profile).bottom,
          editBottom: rect(edit).bottom,
          editHeight: rect(edit).height,
          themeTop: rect(theme).top,
          innerHeight,
          innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          directoriesFit: [...document.querySelectorAll('.settings-directory')].every(directory => directory.scrollWidth <= directory.clientWidth + 1),
          name: profile.querySelector('.user-display-name').textContent.trim(),
          email: profile.querySelector('.user-email').textContent.trim(),
          plan: profile.querySelector('.pro-badge').textContent.trim(),
          editorClosed: !document.querySelector('mat-dialog-container #settings-account-content'),
          headersVisible: getComputedStyle(document.querySelector('.settings-directory-labels')).display !== 'none',
          regionHeight: rect(document.querySelector('.settings-regional-format .mat-mdc-text-field-wrapper')).height,
          regionText: getComputedStyle(document.querySelector('.settings-regional-format .mat-mdc-select-value')).fontSize,
          compactText: getComputedStyle(theme.querySelector('app-compact-select button')).fontSize,
          manageTargets: [...document.querySelectorAll('.settings-manage-row .settings-manage')].every(button => rect(button).width >= 48 && rect(button).height >= 48),
        };
      })()`);

      assert.deepEqual(layout.sections, [
        { framed: true, emphasis: 'primary', strip: true },
        { framed: true, emphasis: 'secondary', strip: true },
        { framed: true, emphasis: 'secondary', strip: true },
      ], 'Each directory has a framed surface and a thin colour strip over a continuous rule');
      assert.ok(layout.profileTop >= 0 && layout.profileBottom < layout.innerHeight, `Identity fits on the first screen at ${width}px`);
      assert.ok(layout.editBottom <= layout.themeTop && layout.editHeight >= 47, 'Edit profile is above preferences and has a full tap target');
      assert.ok(layout.pageWidth <= layout.innerWidth + 1, 'Settings fits the viewport');
      assert.equal(layout.directoriesFit, true, 'Directory contents fit within their surfaces');
      assert.ok(layout.name.includes('Alexandra Longdistance Athlete') && layout.email.includes('alexandra.athlete@example.test') && layout.plan.includes('PRO'));
      assert.equal(layout.editorClosed, true);
      assert.equal(layout.headersVisible, !touch);
      assert.equal(layout.regionHeight, touch ? 48 : 40, 'Regional format follows compact control density with a full touch target');
      assert.equal(layout.regionText, layout.compactText, 'Regional format uses the same text size as adjacent compact selects');
      assert.equal(layout.manageTargets, true, 'Management actions have full tap targets');

      const capture = async (name: string) => {
        const evidence = process.env.QS_SETTINGS_EVIDENCE_DIR;

        if (!evidence) return;
        const result = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(evidence, `${name}-${width}${dark ? '-dark' : ''}.png`), Buffer.from(result.data, 'base64'));
      };

      await capture('after');

      const currentPageSize = await evaluate(`document.querySelector('button[aria-label^="Activities per page:"]').getAttribute('aria-label')`);
      const nextPageSize = currentPageSize.endsWith(': 100') ? '25' : '100';
      await activate('button[aria-label^="Activities per page:"]');
      await waitFor(() => evaluate(`!!document.querySelector('[role=menu] [role=menuitemradio]')`), 'page size menu');
      await waitFor(() => evaluate(`document.querySelector('[role=menu]').getAnimations({ subtree: true }).every(animation => animation.playState !== 'running')`), 'page size menu animation');
      await activate('[role=menu] [role=menuitemradio]', nextPageSize);
      const save = '[data-save-scope="preferences"] button';
      await waitFor(() => evaluate(`document.querySelector('${save}')?.disabled === false`), `scoped preference Save after changing ${currentPageSize} to ${nextPageSize}`).catch(async error => {
        const detail = await evaluate(`({ value: document.querySelector('button[aria-label^="Activities per page:"]')?.getAttribute('aria-label'), menuOpen: !!document.querySelector('[role=menu]'), footer: document.querySelector('[data-save-scope="preferences"]')?.textContent })`);
        throw new Error(JSON.stringify(detail), { cause: error });
      });
      await activate(save);
      await waitFor(() => evaluate(`document.querySelector('[data-save-scope="preferences"] [role=alert]')?.textContent.includes('Try again')`), 'failed save retains draft');
      assert.ok(await evaluate(`document.querySelector('button[aria-label^="Activities per page:"]').textContent.includes(${JSON.stringify(nextPageSize)})`));
      await activate(save);
      await waitFor(() => evaluate(`document.querySelector('[data-save-scope="preferences"] [role=status]')?.textContent.includes('Settings saved.')`), 'retry success');

      await activate('#settings-account-title');
      await waitFor(() => evaluate(`!!document.querySelector('mat-dialog-container #settings-account-content')`), 'profile dialog opens');
      assert.equal(await evaluate(`!!document.querySelector('mat-dialog-container button.qs-mat-warn')`), false);
      assert.ok(await evaluate(`(() => { const rect = document.querySelector('mat-dialog-container').getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; })()`));
      const draftName = 'Alexandra Updated';
      await activate('#settings-account-content input');
      await evaluate(`(() => {
        const input = document.querySelector('#settings-account-content input');
        input.focus(); input.select(); return true;
      })()`);
      await send('Input.insertText', { text: draftName });
      await waitFor(() => evaluate(`document.querySelector('#settings-profile-name').textContent.includes(${JSON.stringify(draftName)})`), 'staged name appears in the summary');
      await waitFor(() => evaluate(`Array.from(document.querySelectorAll('mat-dialog-container button')).some(button => button.textContent.trim() === 'Save changes' && !button.disabled)`), 'profile save enabled');
      await activate('mat-dialog-container button', 'Close');
      await waitFor(() => evaluate(`!document.querySelector('mat-dialog-container')`), 'profile dialog closes');
      assert.ok(await evaluate(`document.querySelector('.settings-profile-shell').textContent.includes('Unsaved profile changes')`));
      await activate('#settings-account-title');
      await waitFor(() => evaluate(`document.querySelector('#settings-account-content input')?.value === ${JSON.stringify(draftName)}`), 'retained profile draft');
      await activate('mat-dialog-container button', 'Save changes');
      await waitFor(() => evaluate(`!document.querySelector('mat-dialog-container') && !document.querySelector('.settings-profile-shell').textContent.includes('Unsaved profile changes')`), 'profile save completes');

      await activate('#settings-charts-title');
      await waitFor(() => evaluate(`(() => {
        const panel = document.querySelector('.settings-management-panel');
        const body = document.querySelector('.settings-management-body');
        const rect = panel.getBoundingClientRect();
        return panel.classList.contains('mat-drawer-opened') && Math.abs(rect.right - document.documentElement.clientWidth) <= 1
          && document.querySelector('#settings-drawer-title').textContent.includes('Charts & summaries')
          && body.scrollHeight > body.clientHeight && body.scrollWidth <= body.clientWidth + 1;
      })()`), `bounded, horizontally fitting Charts management panel at ${width}px`);
      await capture('after-charts');

      const chartLayout = await evaluate(`(() => {
        const grid = document.querySelector('.settings-slider-grid');
        const inputs = [...grid.querySelectorAll('input[type=range]')];
        const dashboard = document.querySelector('#settings-dashboard-content');
        return {
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          labels: inputs.map(input => input.getAttribute('aria-label')),
          values: [...grid.querySelectorAll('output')].map(output => output.textContent.trim()),
          standardFields: dashboard.querySelectorAll('mat-form-field.activity-picker-field:not(.activity-picker-field--filter)').length,
          normalHints: [...dashboard.querySelectorAll('mat-hint')].every(hint => getComputedStyle(hint).fontStyle === 'normal' && getComputedStyle(hint).opacity === '1'),
        };
      })()`);

      assert.equal(chartLayout.columns, touch ? 1 : 2);
      assert.deepEqual(chartLayout.labels, ['Chart line width in pixels', 'Chart fill opacity']);
      assert.match(chartLayout.values[0], /px$/);
      assert.match(chartLayout.values[1], /%$/);
      assert.equal(chartLayout.standardFields, 2);
      assert.ok(chartLayout.normalHints, 'Nested picker hints have the same supporting typography');

      if (!dark && !touch) {
        await evaluate('history.back(); true');
        await waitFor(() => evaluate(`location.search === '' && !document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'browser Back closes management drawer');
        await evaluate('history.forward(); true');
        await waitFor(() => evaluate(`location.search === '?section=charts' && document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'browser Forward restores management drawer');
      }

      await activate('#settings-charts-content mat-slide-toggle[formControlName="useAnimations"] button');
      await waitFor(() => evaluate(`document.querySelector('[data-save-scope="charts"] button')?.disabled === false`), 'scoped chart Save');
      await waitFor(() => evaluate(`(() => { const rect = document.querySelector('[data-save-scope="charts"] button').getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight + 1; })()`), 'scoped Save is reachable without scrolling to the end of the editor');
      await activate('button[aria-label="Back to settings"]');
      await waitFor(() => evaluate(`!document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'charts panel closed');
      await waitFor(() => evaluate(`document.activeElement?.id === 'settings-charts-title'`), 'focus returns to the directory row');
      assert.ok(await evaluate(`document.querySelector('#settings-charts-title').closest('article').textContent.includes('Unsaved changes')`));
      await activate('#settings-charts-title');
      await waitFor(() => evaluate(`document.querySelector('[data-save-scope="charts"] button')?.disabled === false`), 'retained chart draft');
      await activate('[data-save-scope="charts"] button');
      await waitFor(() => evaluate(`document.querySelector('[data-save-scope="charts"] [role=status]')?.textContent.includes('Settings saved.')`), 'chart save completed');

      await activate('button[aria-label="Back to settings"]');
      await waitFor(() => evaluate(`!document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'charts closed after save');
      await activate('#settings-training-title');
      await waitFor(() => evaluate(`(() => {
        const panel = document.querySelector('.settings-management-panel');
        return panel.classList.contains('mat-drawer-opened') && Math.abs(panel.getBoundingClientRect().right - document.documentElement.clientWidth) <= 1
          && document.querySelector('.load-settings-grid .load-settings-family')?.getBoundingClientRect().width > 0;
      })()`), 'training settings load for an account without saved settings');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.load-settings-grid')).gridTemplateColumns.split(' ').length`), 1, 'Training fields respond to drawer width');
      assert.ok(await evaluate(`document.querySelector('.settings-management-body').scrollWidth <= document.querySelector('.settings-management-body').clientWidth + 1`));
      await capture('after-training');

      const drawerHeader = await evaluate(`(() => {
        const header = document.querySelector('.settings-management-header');
        const body = document.querySelector('.settings-management-body');
        const rect = header.getBoundingClientRect();
        return { border: getComputedStyle(header).borderBottomWidth, height: rect.height,
          bodyGap: body.getBoundingClientRect().top - rect.bottom, overflow: getComputedStyle(body).overflowY };
      })()`);

      assert.deepEqual(drawerHeader, { border: '0px', height: 64, bodyGap: 0, overflow: 'auto' }, 'The management drawer header and scroll body meet without a decorative separator');
      await activate('button[aria-label="Back to settings"]');
      await waitFor(() => evaluate(`!document.querySelector('.settings-management-panel').classList.contains('mat-drawer-opened')`), 'training closed');
      await activate('#settings-workout-power-title');
      await waitFor(() => evaluate(`(() => {
        const panel = document.querySelector('.settings-management-panel');
        return panel.classList.contains('mat-drawer-opened') && Math.abs(panel.getBoundingClientRect().right - document.documentElement.clientWidth) <= 1
          && !!document.querySelector('app-workout-power-settings app-activity-filter-picker');
      })()`), 'workout power settings load');
      await activate('app-workout-power-settings button', 'Add a source-specific override');
      await waitFor(() => evaluate(`document.querySelector('.power-fields mat-form-field')?.getBoundingClientRect().width > 0`), 'power override fields');

      const powerLayout = await evaluate(`(() => {
        const fields = [...document.querySelectorAll('.power-fields mat-form-field')];
        return { count: fields.length,
          noEmptySubscript: fields.filter(field => !field.querySelector('mat-hint')).every(field => field.querySelector('.mat-mdc-form-field-subscript-wrapper').getBoundingClientRect().height === 0),
          fits: document.querySelector('.settings-management-body').scrollWidth <= document.querySelector('.settings-management-body').clientWidth + 1 };
      })()`);

      assert.deepEqual(powerLayout, { count: 6, noEmptySubscript: true, fits: true });
      await capture('after-workout-power');
      await activate('button[aria-label="Back to settings"]');
      await waitFor(() => evaluate("location.search === '' && !document.querySelector('.mat-drawer-opened')"), 'directory restored');
      await evaluate('history.back(); true');
      await waitFor(() => evaluate("location.pathname === '/'"), 'one Back leaves Settings after repeated edits');

      console.log(`${version} verified Settings at ${width}px in ${dark ? 'dark' : 'light'} mode`);
    }
  });
}, 180_000);
