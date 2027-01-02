import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('keeps Assistant read and change permissions legible beside the landscape chat controls', async () => {
  const entry = new URL('./assistant-access.browser.ts', import.meta.url);

  await withAngularBrowser(entry, 'app-assistant-page', async ({ send, evaluate, url }) => {
    for (const [access, label] of [['read', 'Training read on'], ['change', 'Training read + 1 change'], ['all', 'Training read + 2 changes']]) {
      await send('Page.navigate', { url: url + '?access=' + access });
      await waitFor(() => evaluate('!!document.querySelector(".assistant-training-status")'), 'loaded scope labels');
      // Reserve the app toolbar space outside this standalone page.
      await evaluate('document.documentElement.style.setProperty("--qs-effective-top-offset", "56px"); document.fonts.ready.then(() => true)');

      for (const [width, height] of [[844, 390], [640, 360], [568, 320], [390, 844]]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });

        const layout = await evaluate(`(() => {
          const button = document.querySelector('.assistant-explore-trigger').getBoundingClientRect();
          const composer = document.querySelector('.composer-input').getBoundingClientRect();
          const statuses = [...document.querySelectorAll('.assistant-access-status')];
          const visible = statuses.every(status => {
            const range = document.createRange();
            range.selectNodeContents(status.lastChild);
            const rect = range.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.top >= button.top && rect.bottom <= button.bottom
              && rect.left >= 0 && rect.right <= innerWidth && rect.right <= button.right + 1;
          });
          return {
            training: document.querySelector('.assistant-training-status').innerText,
            visible,
            composerFits: composer.top >= button.bottom && composer.bottom <= document.querySelector('.assistant-workspace').getBoundingClientRect().bottom,
            labelCount: statuses.length,
          };
        })()`);

        assert.ok(layout.training.includes(label), label);
        assert.equal(layout.labelCount, access === 'all' ? 3 : 2);
        assert.ok(layout.visible && layout.composerFits, JSON.stringify({ width, height, access, layout }));
      }
    }

    for (const [width, height, size] of [[640, 220, 16], [320, 350, 21]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
      await evaluate(`(() => {
        const input = document.querySelector('.composer-input');
        input.value = 'How was my run?';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        return true;
      })()`);
      await waitFor(() => evaluate("!document.querySelector('.composer-submit').disabled"), 'enabled Send button');

      const usable = await evaluate(`(() => {
        document.documentElement.style.fontSize = '${size}px';
        const input = document.querySelector('.composer-input');
        input.focus();
        const workspace = document.querySelector('.assistant-workspace').getBoundingClientRect();
        const access = document.querySelector('.assistant-access-compact');
        return access.offsetHeight > 0 && access.textContent.includes('Read + changes')
          && document.querySelector('.assistant-empty-state').clientHeight > 12
          && [input, document.querySelector('.composer-submit')].every(control => {
            const box = control.getBoundingClientRect();
            return box.top >= workspace.top && box.bottom <= workspace.bottom &&
              control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          });
      })()`);

      assert.ok(usable, `Access and composer reachable at ${width} × ${height}`);
    }

    // Rotate with the Android keyboard open, 130% text, and a multiline draft.
    await evaluate(`(() => {
      const input = document.querySelector('.composer-input');
      input.value = 'How was my run?' + String.fromCharCode(10) + 'Compare last week.';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.documentElement.style.setProperty('--qs-effective-top-offset', '64px');
      document.body.querySelector(':scope > main').style.paddingTop = '64px';
      return true;
    })()`);
    await send('Emulation.setDeviceMetricsOverride', { width: 866, height: 127, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => evaluate(`(() => {
      const input = document.querySelector('.composer-input');
      const button = document.querySelector('.composer-submit');
      const workspace = document.querySelector('.assistant-workspace').getBoundingClientRect();
      return document.activeElement === input && input.value.endsWith('Compare last week.') && !button.disabled
        && input.scrollHeight > input.clientHeight && [input, button].every(control => {
          const box = control.getBoundingClientRect();
          return box.top >= workspace.top && box.bottom <= workspace.bottom + 1
            && control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        });
    })()`), 'focused draft and Send stay visible with the keyboard open after rotation');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => evaluate(`document.activeElement?.value?.endsWith('Compare last week.') &&
      document.activeElement.clientHeight > 40`), 'returning to portrait restores multiline editing');
  });
}, 120_000);
