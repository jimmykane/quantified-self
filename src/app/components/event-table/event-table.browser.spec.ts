import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

it('keeps expanded activity totals within the viewport and scrolls the page independently of the activity columns', async () => {
  await withAngularBrowser(new URL('./event-table.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    const capture = async (name: string) => {
      const directory = process.env.QS_ACTIVITY_TOTALS_EVIDENCE_DIR;

      if (!directory) return;
      const screenshot = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, `${name}.png`), Buffer.from(screenshot.data, 'base64'));
    };

    const swipe = async (x: number, y: number, endX: number, endY: number) => {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });

      for (let step = 1; step <= 8; step++) {
        await send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: x + (endX - x) * step / 8, y: y + (endY - y) * step / 8 }],
        });
      }

      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    const waitForScrollIdle = async () => {
      await waitFor(() => evaluate(`new Promise(resolve => {
        const wrapper = document.querySelector('.table-wrapper');
        const offsets = () => [document.scrollingElement.scrollTop, wrapper.scrollTop, wrapper.scrollLeft];
        let previous = offsets();
        let remainingFrames = 16;
        let stableFrames = 0;
        const measure = () => {
          const current = offsets();
          stableFrames = current.every((value, index) => value === previous[index]) ? stableFrames + 1 : 0;
          previous = current;
          if (stableFrames >= 6) resolve(true);
          else if (--remainingFrames === 0) resolve(false);
          else requestAnimationFrame(measure);
        };
        requestAnimationFrame(measure);
      })`), 'page and table scroll momentum to finish');
    };

    for (const [width, dark] of [[320, false], [390, true], [1280, false], [1280, true]] as const) {
      const mobile = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 });

      for (const mode of ['page', 'dashboard']) {
        await send('Page.navigate', { url: `${url}?layout=${mode}&long=1` });
        await waitFor(() => evaluate('document.querySelectorAll(".activity-row").length === 36 && !!document.querySelector(".activity-totals")'), '36 activity rows and totals');
        await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);

        const collapsed = await evaluate(`(() => {
          const wrapper = document.querySelector('.table-wrapper');
          wrapper.scrollIntoView({block:'start', behavior:'instant'});
          const panel = document.querySelector('.activity-totals');
          const button = panel.querySelector('button');
          const content = button.querySelector('.activity-total-toggle-content');
          const icons = Array.from(content.querySelectorAll('mat-icon'));
          const rect = element => element.getBoundingClientRect();
          return {
            count: panel.querySelector('.activity-total-count').textContent.trim(),
            metrics: Array.from(panel.querySelectorAll('.activity-total-overall dt'), el => el.textContent.trim()),
            outside: !wrapper.contains(panel), collapsed: button.getAttribute('aria-expanded'),
            contentWidth: rect(content).width, buttonWidth: rect(button).width,
            buttonHeight: rect(button).height, iconAlignment: Math.abs(rect(icons[0]).top - rect(icons[1]).top),
            edgeAlignment: Math.max(Math.abs(rect(panel).left - rect(wrapper).left), Math.abs(rect(panel).right - rect(wrapper).right)),
            surface: getComputedStyle(panel).backgroundColor, panelRadius: getComputedStyle(panel).borderRadius,
            buttonRadius: getComputedStyle(button).borderRadius,
            dividerColor: getComputedStyle(panel).borderTopColor,
            rowDividerColor: getComputedStyle(wrapper.querySelector('td[mat-cell]')).borderBottomColor,
            tableOverflow: wrapper.scrollWidth > wrapper.clientWidth,
            tableScrollTop: wrapper.scrollTop, pageScrollTop: document.scrollingElement.scrollTop,
            top: rect(wrapper).top, bottom: Math.min(rect(wrapper).bottom, innerHeight),
          };
        })()`);

        assert.equal(collapsed.count, 'All sports · 36 activities');
        assert.deepEqual(collapsed.metrics, ['Time', 'Distance', 'Ascent']);
        assert.ok(collapsed.outside && collapsed.collapsed === 'false');
        assert.ok(collapsed.buttonHeight >= 48 && collapsed.buttonWidth - collapsed.contentWidth <= 32 && collapsed.iconAlignment <= 1,
          `Full-width aligned disclosure at ${width}px: ${JSON.stringify(collapsed)}`);
        assert.ok(collapsed.edgeAlignment <= 1, `Totals spans the activity table at ${width}px`);
        assert.equal(collapsed.surface, 'rgba(0, 0, 0, 0)');
        assert.equal(collapsed.panelRadius, '0px');
        assert.equal(collapsed.buttonRadius, '0px');
        assert.equal(collapsed.dividerColor, collapsed.rowDividerColor);

        if (mobile) {
          assert.ok(collapsed.tableOverflow, 'Wide activity columns remain available');
          const startY = Math.min(collapsed.bottom - 20, 650);
          const endY = Math.max(collapsed.top + 60, startY - 240);
          await swipe(width - 40, startY - 30, 65, startY - 30);
          await waitFor(() => evaluate('document.querySelector(".table-wrapper").scrollLeft > 0'), 'horizontal touch scrolling over activity rows');
          await waitForScrollIdle();
          await swipe(Math.round(width * 0.6), startY, Math.round(width * 0.6), endY);
          const scroller = mode === 'page' ? 'document.scrollingElement' : 'document.querySelector(".table-wrapper")';
          const start = mode === 'page' ? collapsed.pageScrollTop : collapsed.tableScrollTop;
          await waitFor(() => evaluate(`${scroller}.scrollTop > ${start}`), `${mode} vertical touch scrolling over activity rows`);
          await waitForScrollIdle();

          if (mode === 'page') assert.equal(await evaluate('document.querySelector(".table-wrapper").scrollTop'), 0);
        }

        if (width === 390 && process.env.QS_ACTIVITY_TOTALS_EVIDENCE_DIR) {
          const previousLeft = await evaluate('document.querySelector(".table-wrapper").scrollLeft');
          await evaluate('document.querySelector(".table-wrapper").scrollLeft=0; window.scrollTo(0,document.documentElement.scrollHeight); true');
          await capture(`${mode}-collapsed`);
          await evaluate(`document.querySelector('.table-wrapper').scrollLeft=${previousLeft}; true`);
        }

        await evaluate(`document.querySelector('.activity-total-toggle').scrollIntoView({block:'center', behavior:'instant'}); true`);
        await waitForScrollIdle();

        const button = await waitFor(() => evaluate(`(() => {
          const toggle = document.querySelector('.activity-total-toggle');
          const rect = toggle.getBoundingClientRect();
          const point = {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
          return toggle.contains(document.elementFromPoint(point.x, point.y)) ? point : false;
        })()`), `totals hit target in ${mode} at ${width}px`);

        if (mobile) {
          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [button] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button, button: 'left', clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button, button: 'left', clickCount: 1 });
        }

        await waitFor(() => evaluate('document.querySelector(".activity-total-toggle").getAttribute("aria-expanded") === "true"'), `totals expanded in ${mode} at ${width}px`);
        await evaluate(`document.querySelector('.activity-totals').scrollIntoView({block:'start', behavior:'instant'}); window.scrollBy(0,-100); true`);
        await waitForScrollIdle();

        const expanded = await evaluate(`(() => {
          const panel = document.querySelector('.activity-totals');
          const wrapper = document.querySelector('.table-wrapper');
          const details = panel.querySelector('.activity-total-details');
          const readings = Array.from(panel.querySelectorAll('.activity-total-metric dd'));
          const rect = panel.getBoundingClientRect();
          const columns = Array.from(panel.querySelectorAll('.activity-total-column-headings > span'), heading => heading.getBoundingClientRect());
          const metricsAlign = [...panel.querySelectorAll('dl.activity-total-metrics')].every(grid =>
            [...grid.children].every((cell, index) => {
              const bounds = cell.getBoundingClientRect();
              return Math.abs(bounds.left - columns[index].left) <= 1 && Math.abs(bounds.right - columns[index].right) <= 1
                && getComputedStyle(cell).textAlign === 'end';
            }));
          return {
            sportCount: details.querySelectorAll('.activity-total-sport').length,
            readingCount: readings.length,
            metricsAlign,
            sportFont: getComputedStyle(details.querySelector('.activity-total-name')).fontFamily,
            activityFont: getComputedStyle(wrapper.querySelector('.activity-type-text')).fontFamily,
            sportDividerColor: getComputedStyle(details.querySelector('.activity-total-sport')).borderTopColor,
            rowEdgesAlign: [...details.querySelectorAll('.activity-total-sport')].every(row => {
              const bounds = row.getBoundingClientRect();
              return Math.abs(bounds.left - rect.left) <= 1 && Math.abs(bounds.right - rect.right) <= 1;
            }),
            fits: document.documentElement.scrollWidth <= innerWidth + 1 && rect.left >= 0 && rect.right <= innerWidth + 1
              && readings.every(element => element.scrollWidth <= element.clientWidth + 1),
            panelScroll: panel.scrollHeight - panel.clientHeight,
            detailsScroll: details.scrollHeight - details.clientHeight,
            pageScrollTop: document.scrollingElement.scrollTop, tableScrollTop: wrapper.scrollTop,
            tableScrollLeft: wrapper.scrollLeft,
          };
        })()`);

        assert.equal(expanded.sportCount, 10);
        assert.ok(expanded.readingCount >= 33 && expanded.fits && expanded.panelScroll <= 1 && expanded.detailsScroll <= 1,
          `All readings fit without a nested totals scroll region at ${width}px: ${JSON.stringify(expanded)}`);
        assert.ok(expanded.metricsAlign && expanded.rowEdgesAlign, `Totals and sport readings share the same column and row edges at ${width}px`);
        assert.equal(expanded.sportFont, expanded.activityFont);
        assert.equal(expanded.sportDividerColor, collapsed.rowDividerColor);

        if (mobile) {
          await swipe(Math.round(width / 2), 730, Math.round(width / 2), 430);
          await waitFor(() => evaluate(`document.scrollingElement.scrollTop > ${expanded.pageScrollTop}`), 'page touch scrolling over the expanded sport totals');
          await waitForScrollIdle();
          assert.equal(await evaluate('document.querySelector(".table-wrapper").scrollTop'), expanded.tableScrollTop);
          assert.equal(await evaluate('document.querySelector(".table-wrapper").scrollLeft'), expanded.tableScrollLeft);
          await evaluate('window.scrollTo(0,document.documentElement.scrollHeight); true');

          const final = await evaluate(`(() => {
            const last = document.querySelector('.activity-total-sport:last-child').getBoundingClientRect();
            const paginator = document.querySelector('mat-paginator').getBoundingClientRect();
            return {lastVisible:last.bottom > 0 && last.bottom <= innerHeight+1, paginatorVisible:paginator.bottom <= innerHeight+1};
          })()`);

          assert.ok(final.lastVisible && final.paginatorVisible, 'The last sport and paginator remain reachable');
        }

        if (width === 390 && process.env.QS_ACTIVITY_TOTALS_EVIDENCE_DIR) {
          await evaluate(`document.querySelector('.table-wrapper').scrollLeft=0;
            document.querySelector('.activity-totals').scrollIntoView({block:'start'}); window.scrollBy(0,-130); true`);
          await capture(`${mode}-expanded`);
        }

        console.log(`${version} verified ${mode} totals and scroll ownership at ${width}px (${dark ? 'dark' : 'light'})`);
      }
    }
  });
}, 180_000);
