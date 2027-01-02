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
  });
}, 120_000);
