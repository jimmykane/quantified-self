import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

const root = 'app-detail-layout-browser-fixture';

interface LayoutReadings {
  viewportWidth: number;
  pageWidth: number;
  clipped: string[];
  statusIconBottom: number;
  statusIconTop: number;
  statusMessageTop: number;
  statusMessageBottom: number;
  readinessHeight: number;
  readinessLineHeight: number;
  healthColumns: number;
  retry: { x: number; y: number };
}

it('keeps detail values, status messages and Health source context visible at narrow widths', async () => {
  await withAngularBrowser(new URL('./detail-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const width of [320, 840, 1280]) {
      await send('Emulation.setDeviceMetricsOverride', {
        width, height: 900, mobile: width < 500, deviceScaleFactor: 1,
      });
      await send('Emulation.setTouchEmulationEnabled', { enabled: width < 500, maxTouchPoints: 1 });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate(`document.querySelectorAll('${root} .stat-item').length === 8 && document.querySelectorAll('${root} .health-priority-card').length === 3`), 'statistics and health highlights');
      await evaluate('document.fonts.ready.then(() => true)');

      const layout: LayoutReadings = await evaluate(`(() => {
        const elements = [...document.querySelectorAll('${root} .stat-label, ${root} .stat-value-cell, ${root} .stat-value-grid, ${root} .health-priority-value small')];
        const clipped = elements.filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent.trim());
        const icon = document.querySelector('${root} .detail-load-panel > mat-icon').getBoundingClientRect();
        const message = document.querySelector('${root} .detail-load-panel p').getBoundingClientRect();
        const retry = document.querySelector('${root} .detail-load-panel button').getBoundingClientRect();
        const readiness = [...document.querySelectorAll('${root} .training-summary-card')].find(card => card.querySelector('.training-metric-label').textContent.trim() === 'Readiness').querySelector('.training-summary-value-row strong');
        return {
          viewportWidth: innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          clipped,
          statusIconBottom: icon.bottom,
          statusIconTop: icon.top,
          statusMessageTop: message.top,
          statusMessageBottom: message.bottom,
          readinessHeight: readiness.getBoundingClientRect().height,
          readinessLineHeight: parseFloat(getComputedStyle(readiness).lineHeight),
          healthColumns: getComputedStyle(document.querySelector('${root} .health-priority-grid')).gridTemplateColumns.split(' ').length,
          retry: { x: retry.x + retry.width / 2, y: retry.y + retry.height / 2 },
        };
      })()`);

      assert.ok(layout.pageWidth <= layout.viewportWidth + 1, `Page fits ${width}px`);
      assert.deepEqual(layout.clipped, [], `Metric readings and source context are readable at ${width}px`);
      assert.ok(layout.statusIconBottom > layout.statusMessageTop && layout.statusIconTop < layout.statusMessageBottom, 'Error icon shares the message row');
      assert.ok(layout.readinessHeight <= layout.readinessLineHeight + 1, 'Readiness value fits on one line');
      assert.equal(layout.healthColumns, width === 320 ? 1 : width === 840 ? 2 : 3);

      if (width === 320) {
        const intact = await evaluate(`(() => {
          document.documentElement.style.fontSize = '21px';
          const values = [...document.querySelectorAll('.stat-value-cell')];
          const fits = values.every(cell => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getClientRects().length === 1 && cell.scrollWidth <= cell.clientWidth + 1;
          });
          document.documentElement.style.removeProperty('font-size');
          return values.length > 0 && fits;
        })()`);

        assert.ok(intact, 'larger type keeps composite numbers on one line without overlap');
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [layout.retry] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitFor(() => evaluate(`document.querySelector('${root} output').textContent.trim() === '1'`), 'Retry remains accessible at 320px');
      }

      console.log(`${version} verified detail and Health layout at ${width}px`);
    }
  });
}, 90_000);
