import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

const root = 'app-event-table-browser-fixture';

interface CellReading {
  text: string;
  right: number;
  contentEdge: number;
  iconRight: number | null;
  textLeft: number;
}

it('aligns numeric activity readings, keeps exclusion icons visible, and suppresses imported placeholder names', async () => {
  await withAngularBrowser(new URL('./event-table.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const width of [1280, 390]) {
      await send('Emulation.setDeviceMetricsOverride', {
        width, height: 844, mobile: width < 500, deviceScaleFactor: 1,
      });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate(`document.querySelectorAll('${root} td.mat-column-Distance .data-cell').length === 2`), 'two activity rows');
      await evaluate('document.fonts.ready.then(() => true)');

      const activityNames = await evaluate(`(() => [...document.querySelectorAll('${root} td .activity-custom-name')].map(name => name.textContent.trim()))()`);
      assert.deepEqual(activityNames, ['Afternoon ride'], `Only the custom name is displayed at ${width}px`);
      assert.equal(await evaluate(`document.querySelectorAll('${root} td .activity-type-text').length`), 2);
      assert.ok(!await evaluate(`document.querySelector('${root} table').textContent.includes('New Event')`));

      const columns: { distances: CellReading[]; ascents: CellReading[]; headerEdges: number[] } = await evaluate(`(() => {
        function measure(cell) {
          const container = cell.querySelector('.data-cell');
          const text = [...container.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
          const range = document.createRange();
          range.selectNodeContents(text);
          const box = range.getBoundingClientRect();
          const icon = container.querySelector('.excluded-icon');
          const outer = cell.getBoundingClientRect();
          return {
            text: text.textContent.trim(),
            right: box.right,
            textLeft: box.left,
            contentEdge: outer.right - parseFloat(getComputedStyle(cell).paddingRight),
            iconRight: icon ? icon.getBoundingClientRect().right : null,
          };
        }
        const headerEdges = ['Distance', 'Ascent'].map(column => {
          const label = document.querySelector('${root} th.mat-column-' + column + ' .event-table-column-heading > span');
          const range = document.createRange();
          range.selectNodeContents(label);
          return range.getBoundingClientRect().right;
        });
        return {
          distances: [...document.querySelectorAll('${root} td.mat-column-Distance')].map(measure),
          ascents: [...document.querySelectorAll('${root} td.mat-column-Ascent')].map(measure),
          headerEdges,
        };
      })()`);

      assert.notEqual(columns.distances[0].text, columns.distances[1].text);

      for (const [index, readings] of [columns.distances, columns.ascents].entries()) {
        for (const reading of readings) {
          assert.ok(Math.abs(reading.right - reading.contentEdge) <= 1, `Reading ${reading.text} aligns with the cell end at ${width}px`);
          assert.ok(Math.abs(reading.right - columns.headerEdges[index]) <= 1, `Reading ${reading.text} aligns with the column header at ${width}px`);
        }
      }

      // The selected ascent exclusion still has its tooltip icon, beside the value.
      const excluded = columns.ascents.find(reading => reading.iconRight !== null);
      assert.ok(excluded && excluded.iconRight !== null);
      assert.ok(excluded.iconRight <= excluded.textLeft);
      assert.ok(columns.ascents.some(reading => reading.iconRight === null));
      console.log(`${version} verified numeric activity cell alignment at ${width}px`);

      const layouts = [];

      for (const mode of ['page', 'dashboard']) {
        await send('Page.navigate', { url: `${url}?layout=${mode}` });
        await waitFor(() => evaluate('document.querySelectorAll(".activity-row").length === 2'), 'editable activity rows');
        await evaluate(`document.body.classList.toggle('dark-theme', ${width < 500}); document.fonts.ready.then(() => true)`);

        const layout = await evaluate(`(() => {
          const wrapper = document.querySelector('.table-wrapper');
          const header = wrapper.querySelector('.event-table-header');
          const row = wrapper.querySelector('.activity-row');
          const swatch = document.createElement('span');
          swatch.hidden = true;
          swatch.style.backgroundColor = 'var(--mat-sys-surface-bright)';
          wrapper.append(swatch);
          const shadedHeader = getComputedStyle(header).backgroundColor === getComputedStyle(swatch).backgroundColor;
          swatch.remove();
          const rect = element => element.getBoundingClientRect();
          return {
            shadedHeader, headerHeight: rect(header).height, rowHeight: rect(row).height,
            font: getComputedStyle(header.querySelector('th')).fontFamily,
            checkboxWidth: rect(row.querySelector('.mat-column-Checkbox')).width,
            dateWidth: rect(row.querySelector('.mat-column-Start-Date')).width,
            tagHeight: rect(row.querySelector('.event-tags-cell-button')).height,
            bounded: getComputedStyle(wrapper).maxHeight !== 'none',
          };
        })()`);

        assert.ok(layout.shadedHeader && layout.font.includes('Barlow Condensed'), `${mode} uses the shared header style at ${width}px`);
        assert.equal(layout.bounded, mode === 'dashboard', `${mode} retains its vertical scroll owner`);
        layouts.push(layout);
      }

      const [page, dashboard] = layouts;
      assert.equal(page.headerHeight, dashboard.headerHeight);
      assert.equal(page.rowHeight, dashboard.rowHeight);
      assert.equal(page.checkboxWidth, dashboard.checkboxWidth);
      assert.equal(page.dateWidth, dashboard.dateWidth);
      assert.equal(page.tagHeight, dashboard.tagHeight);
    }
  });
}, 90_000);
