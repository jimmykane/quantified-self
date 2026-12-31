import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

const root = 'app-mapbox-style-ready-browser';

it('renders a symbol layer requested by styledata without an uncaught placement error', async () => {
  await withAngularBrowser(new URL('./mapbox-style-ready.browser.ts', import.meta.url), root, async ({ send, evaluate, url, errors }) => {
    await send('Page.navigate', { url });
    await waitFor(() => evaluate(`document.querySelector('${root}').dataset.layerAdded === 'true'`), 'the deferred symbol layer');
    await waitFor(() => evaluate(`Number(document.querySelector('${root}').dataset.renderedSymbols) > 0 &&
      document.querySelector('${root}').dataset.styleReady === 'true'`), 'the rendered symbols and loaded style');
    assert.deepEqual(errors, [], 'Mapbox must not throw during symbol placement');
  }, { softwareWebGL: true });
}, 120_000);
