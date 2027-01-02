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

      async function openFilter(action: 'range' | 'next'): Promise<Point> {
        const fixtureUrl = new URL(url);
        fixtureUrl.searchParams.set('case', `${coarse ? 'touch' : 'mouse'}-${action}`);
        await send('Page.navigate', { url: fixtureUrl.href });
        await waitFor(() => evaluate(`location.search === ${JSON.stringify(fixtureUrl.search)}
          && document.readyState === 'complete'
          && Boolean(document.querySelector('${root} ${nextButton}:not([disabled])'))
          && document.querySelector('${dateButton}').getAttribute('aria-expanded') === 'false'
          && document.querySelector('${root} output').textContent.trim() === '0'`), 'fresh date filter with the menu closed');
        await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))');
        assert.equal(await evaluate("matchMedia('(pointer: coarse)').matches"), coarse);
        assert.ok(await evaluate('innerWidth > 768'));
        assert.equal(await evaluate(`document.querySelector('${nextButton}').getBoundingClientRect().width`), coarse ? 48 : 40);

        const selector = action === 'range' ? dateButton : nextButton;

        const hit: { point: Point; belongs: boolean; target: string | null } = await evaluate(`(() => {
          const button = document.querySelector(${JSON.stringify(selector)});
          const bounds = button.getBoundingClientRect();
          const point = {
            x: ${action === 'range' ? 'bounds.right - 2' : 'bounds.left + 2'},
            y: bounds.y + bounds.height / 2,
          };
          const element = document.elementFromPoint(point.x, point.y);
          return {
            point,
            belongs: element?.closest('button') === button,
            target: element?.closest('button')?.getAttribute('aria-label') || element?.tagName || null,
          };
        })()`);

        assert.equal(hit.belongs, true, `${action} edge belongs to its control, hit ${hit.target}`);

        return hit.point;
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

      const range = await openFilter('range');
      await activate(range);
      await waitFor(() => evaluate(`document.querySelector('${dateButton}').getAttribute('aria-expanded') === 'true'`), 'range menu opens');
      assert.equal(await evaluate(`document.querySelector('${root} output').textContent.trim()`), '0');

      const next = await openFilter('next');
      await activate(next);
      await waitFor(() => evaluate(`document.querySelector('${root} output').textContent.trim() === '1'`), 'Next period receives the tap');
      assert.equal(await evaluate(`document.querySelector('${dateButton}').getAttribute('aria-expanded')`), 'false');
      console.log(`${version} verified ${coarse ? 'touch' : 'mouse'} date-range and Next divider taps at 1024px`);
    }

    for (const width of [320, 390, 1024]) {
      const mobile = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 768, mobile, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate('!!document.querySelector(".tile-event-filters .activity-picker-compact-trigger")'), 'chart and table filter groups');

      const layout = await evaluate(`(() => {
        const table = document.querySelector('.table-date-filter-control');
        const chart = document.querySelector('.tile-event-filters');
        const touches = [...chart.querySelectorAll('button')].map(button => {
          const target = button.querySelector('.mat-mdc-button-touch-target');
          return Math.max(button.getBoundingClientRect().height, target?.getBoundingClientRect().height ?? 0);
        });
        return { table: getComputedStyle(table, '::before').borderTopWidth, chart: getComputedStyle(chart, '::before').borderTopWidth,
          segmentBorders: ['borderInlineStartWidth', 'borderInlineEndWidth'].map(property => getComputedStyle(table.querySelector('.table-date-choice'), '::after')[property]),
          tableRadius: getComputedStyle(table, '::before').borderTopLeftRadius,
          chartTrigger: getComputedStyle(chart.querySelector('.chart-range-selector-button')).borderTopWidth,
          touches, width: chart.getBoundingClientRect().width, viewport: innerWidth };
      })()`);

      assert.deepEqual([layout.table, layout.chart, layout.chartTrigger], ['1px', '0px', '0px'],
        'The table keeps its outline while the tile toolbar and range trigger are borderless');
      assert.deepEqual(layout.segmentBorders, ['1px', '1px'], 'The period choice retains both segment dividers');
      assert.equal(layout.tableRadius, '8px');
      assert.ok(layout.touches.every(height => height >= (mobile ? 48 : 40)), 'Every chart filter has a full target');
      assert.ok(layout.width <= layout.viewport, 'Chart filters fit on a narrow phone');
    }
  });
}, 90_000);
