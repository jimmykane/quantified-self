import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../../tools/angular-browser-test.mjs';

const root = 'app-table-date-filter-browser-fixture';
const dateButton = '.table-date-filter-button';
const nextButton = '[aria-label="Next period"]';

type Point = { x: number; y: number };

it('keeps date selector and Next period boundary taps separate above 768px', async () => {
  await withAngularBrowser(new URL('./table-date-filter.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const coarse of [false, true]) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 1024, height: 768, mobile: coarse, deviceScaleFactor: 1,
      });
      await send('Emulation.setTouchEmulationEnabled', { enabled: coarse, maxTouchPoints: 1 });

      async function openFilter(): Promise<{ range: Point; next: Point }> {
        await send('Page.navigate', { url });
        await waitFor(() => evaluate(`Boolean(document.querySelector('${root} ${nextButton}:not([disabled])'))`), 'enabled Next period');
        assert.equal(await evaluate("matchMedia('(pointer: coarse)').matches"), coarse);
        assert.ok(await evaluate('innerWidth > 768'));
        assert.equal(await evaluate(`document.querySelector('${nextButton}').getBoundingClientRect().width`), coarse ? 48 : 40);

        return evaluate(`(() => {
          const range = document.querySelector('${dateButton}').getBoundingClientRect();
          const next = document.querySelector('${nextButton}').getBoundingClientRect();
          return {
            range: {x: range.right - 2, y: range.y + range.height / 2},
            next: {x: next.left + 2, y: next.y + next.height / 2},
          };
        })()`);
      }

      async function activate(point: Point) {
        if (coarse) {
          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
        }
      }

      const { range } = await openFilter();
      assert.equal(await evaluate(`document.elementFromPoint(${range.x}, ${range.y}).closest('button')?.matches('${dateButton}')`), true, 'range edge belongs to the range trigger');
      await activate(range);
      await waitFor(() => evaluate(`document.querySelector('${dateButton}').getAttribute('aria-expanded') === 'true'`), 'range menu opens');
      assert.equal(await evaluate(`document.querySelector('${root} output').textContent.trim()`), '0');

      const { next } = await openFilter();
      assert.equal(await evaluate(`document.elementFromPoint(${next.x}, ${next.y}).closest('button')?.matches('${nextButton}')`), true, 'Next edge belongs to Next period');
      await activate(next);
      await waitFor(() => evaluate(`document.querySelector('${root} output').textContent.trim() === '1'`), 'Next period receives the tap');
      assert.equal(await evaluate(`document.querySelector('${dateButton}').getAttribute('aria-expanded')`), 'false');
      console.log(`${version} verified ${coarse ? 'touch' : 'mouse'} date-range and Next divider taps at 1024px`);
    }
  });
}, 90_000);
