import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../../tools/angular-browser-test.mjs';

it('aligns Calendar navigation, day metrics and the Training preview at phone and desktop widths', async () => {
  await withAngularBrowser(new URL('./calendar-day-alignment.browser.ts', import.meta.url), 'app-calendar-day-alignment-browser',
    async ({ send, evaluate, url }) => {
      const open = async (path: string, width: number, dark: boolean, ready: string, stableGutter = false) => {
        const mobile = width < 500;
        await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile, deviceScaleFactor: 1 });
        await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 });
        await send('Page.navigate', { url: new URL(path, url).href });
        await waitFor(() => evaluate(ready), `${path} at ${width}px`);

        if (stableGutter) {
          // Compare the health grids at the same available width even when only the
          // ready document is tall enough to need a classic desktop scrollbar.
          await evaluate(`(() => {
            const style = document.createElement('style');
            style.textContent = 'html { overflow-y: scroll; scrollbar-gutter: stable; } html::-webkit-scrollbar { width: 15px; }';
            document.head.append(style);
            return true;
          })()`);
        }

        await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      };

      const capture = async (name: string) => {
        const evidence = process.env.QS_CALENDAR_EVIDENCE_DIR;

        if (!evidence) return;

        const screenshot = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(evidence, `${name}.png`), Buffer.from(screenshot.data, 'base64'));
      };

      for (const width of [360, 320, 390, 1280]) {
        const states = [];

        for (const saving of [false, true]) {
          const query = new URLSearchParams();

          if (saving) query.set('saving', '1');

          if (width === 1280) query.set('drag', '1');
          await open(`/calendar-tile-save?${query}`, width, width < 500,
            `!!document.querySelector('.tile-actions-trigger') && !!document.querySelector('.activity-calendar-view-controls app-training-goals-button button')`);

          const layout = await evaluate(`(() => {
            const rect = selector => {
              const {x, y, width, height} = document.querySelector(selector).getBoundingClientRect();
              return {x, y, width, height};
            };
            const group = rect('.activity-calendar-view-controls mat-button-toggle-group');
            const menu = rect('.tile-actions-trigger');
            const actions = rect('.activity-calendar-view-actions');
            const drag = document.querySelector('.drag-handle-indicator') ? rect('.drag-handle-indicator') : null;
            const centerY = box => box.y + box.height / 2;
            const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
            return {
              positions: {group, actions, menu, drag, navigation: rect('.activity-calendar-tile-navigation')},
              groupMenuOffset: Math.abs(centerY(group) - centerY(menu)),
              actionsSameRow: Math.abs(centerY(group) - centerY(actions)) <= 2,
              overlaps: overlaps(group, menu) || overlaps(actions, menu) || overlaps(group, actions)
                || (drag !== null && (overlaps(group, drag) || overlaps(actions, drag))),
              spinners: document.querySelectorAll('app-tile-chart mat-spinner').length,
              disabled: [...document.querySelectorAll('mat-button-toggle button, .tile-actions-trigger')].every(button => button.disabled),
              busy: document.querySelector('.activity-calendar-view-controls mat-button-toggle-group').getAttribute('aria-busy'),
              fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
            };
          })()`);

          states.push(layout);
          console.log(`Calendar view at ${width}px (${saving ? 'saving' : 'ready'}):`, JSON.stringify(layout));

          if (width === 360 || width === 390) await capture(`tile-save-${width}-${saving ? 'pending' : 'ready'}`);
        }

        const [ready, pending] = states;
        assert.deepEqual(pending.positions, ready.positions, `Stable Calendar toolbar while saving at ${width}px`);
        assert.equal(ready.spinners, 0);
        assert.equal(pending.spinners, 1, 'One preference-save indicator');
        assert.equal(pending.busy, 'true');
        assert.ok(!ready.disabled && pending.disabled, 'View and competing tile actions are locked only while saving');
        assert.ok(states.every(state => state.groupMenuOffset <= 2 && !state.overlaps && state.fits), `Aligned toolbar without overlap at ${width}px`);

        if (width >= 360) assert.ok(states.every(state => state.actionsSameRow), `One toolbar row at ${width}px`);
      }

      for (const [width, dark] of [[320, false], [390, true], [1280, false], [1280, true]] as const) {
        const mobile = width < 500;
        await open('/calendar/day/2026-12-28', width, dark, `!!document.querySelector('.training-impact--summary .training-impact-metrics')
          && !!document.querySelector('.calendar-day-context-health-heading')`);

        const layout = await evaluate(`(() => {
          const element = selector => document.querySelector(selector);
          const rect = selector => element(selector).getBoundingClientRect();
          const nav = rect('.calendar-period-navigation');
          const title = rect('.calendar-period-navigation h1');
          const goal = rect('app-training-goals-day button');
          const impact = [...document.querySelectorAll('.training-impact--summary .training-impact-metrics > div')].map(e => e.getBoundingClientRect());
          const recovery = [...document.querySelectorAll('.calendar-day-context-metrics > div')].map(e => e.getBoundingClientRect());
          const goalsAction = rect('.calendar-day-toolbar app-training-goals-button');
          const notesAction = rect('.calendar-day-toolbar app-timeline-notes-workspace');
          return {
            titleOffset: Math.abs((title.left + title.right - nav.left - nav.right) / 2),
            titleFits: element('.calendar-period-navigation h1').scrollWidth <= title.width + 1,
            itemInsets: [
              rect('app-training-goals-day button mat-icon').left,
              rect('.training-impact--summary h3').left,
              impact[0].left,
              rect('.calendar-day-context-health-heading h3').left,
              recovery[0].left
            ].map(left => Math.abs(left - nav.left)),
            columnAlignment: recovery.every((cell, index) => Math.abs(cell.left - impact[index].left) <= 1),
            dayFrame: getComputedStyle(element('.calendar-selected-day')).outlineWidth,
            dayFrameStyle: getComputedStyle(element('.calendar-selected-day')).outlineStyle,
            impactColumns: getComputedStyle(element('.training-impact--summary .training-impact-metrics')).gridTemplateColumns.split(' ').length,
            goalGap: goal.top - rect('.calendar-period-summary').bottom,
            goalTarget: goal.height >= 48,
            actionGap: notesAction.left - goalsAction.right,
            fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
          };
        })()`);

        assert.ok(layout.titleOffset <= 1 && layout.titleFits, `Centered, readable day title at ${width}px: ${JSON.stringify(layout)}`);
        assert.ok(layout.itemInsets.every(inset => inset <= 1), `Shared section and action gutters at ${width}px: ${JSON.stringify(layout)}`);
        assert.equal(layout.columnAlignment, true, 'Training and recovery use the same column boundaries');
        assert.deepEqual([layout.dayFrame, layout.dayFrameStyle], ['1px', 'solid'], 'Day context has its shared perimeter');
        assert.equal(layout.impactColumns, mobile ? 2 : 4);
        assert.ok(layout.goalGap >= 0 && layout.goalGap <= 16, 'No redundant gap between totals and day actions');
        assert.ok(layout.goalTarget && layout.actionGap >= 0 && layout.actionGap <= 8 && layout.fits, `Actions remain aligned and usable: ${JSON.stringify(layout)}`);
        console.log(`Calendar day at ${width}px (${dark ? 'dark' : 'light'}):`, JSON.stringify(layout));

        await capture(`day-${width}-${dark ? 'dark' : 'light'}`);
      }

      for (const width of [320, 390, 1280]) {
        for (const view of ['month', 'week', '30d', 'year', 'tile-month', 'tile-30d']) {
          const tile = view.startsWith('tile-');
          const path = tile ? `/calendar-${view}` : `/calendar?view=${view}&date=2026-12-28`;
          const selector = tile ? '.activity-calendar-tile-navigation' : '.calendar-period-navigation';
          const titleSelector = tile ? `${selector} > span` : `${selector} h2`;
          await open(path, width, width === 390, `!!document.querySelector('${titleSelector}')`);

          const navigation = await evaluate(`(() => {
            const nav = document.querySelector('${selector}');
            const title = document.querySelector('${titleSelector}');
            const today = document.querySelector('button[aria-label="Go to today"]');
            const n = nav.getBoundingClientRect(), t = title.getBoundingClientRect(), a = today.getBoundingClientRect();
            return {
              offset: Math.abs((n.left + n.right - t.left - t.right) / 2),
              readable: title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 1,
              todayOutside: !nav.contains(today),
              todayCount: document.querySelectorAll('button[aria-label="Go to today"]').length,
              touchTarget: Math.min(a.width, a.height) >= ${width < 500 ? 48 : 40},
              fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
            };
          })()`);

          assert.ok(navigation.offset <= 1 && navigation.readable && navigation.todayOutside && navigation.todayCount === 1
            && navigation.touchTarget && navigation.fits, `${view} at ${width}px: ${JSON.stringify(navigation)}`);
          console.log(`Calendar ${view} at ${width}px:`, JSON.stringify(navigation));

          if (width === 390 && ['month', 'tile-month'].includes(view)) await capture(`${view}-${width}`);
        }
      }

      for (const width of [390, 600, 1280]) {
        await open('/calendar/day/2026-12-28', width, width === 390, `!!document.querySelector('.calendar-day-context-health--full .calendar-day-context-metrics')`, true);

        const ready = await evaluate(`(() => {
          const grid = document.querySelector('.calendar-day-context-health--full .calendar-day-context-metrics');
          return { columns: getComputedStyle(grid).gridTemplateColumns, count: grid.children.length, viewport: document.documentElement.clientWidth };
        })()`);

        await open('/calendar/day/2026-12-28?holdHealth=1', width, width === 390, `!!document.querySelector('.calendar-day-context-loading-metrics')`, true);

        const pending = await evaluate(`(() => {
          const grid = document.querySelector('.calendar-day-context-loading-metrics');
          return { columns: getComputedStyle(grid).gridTemplateColumns, count: grid.children.length, viewport: document.documentElement.clientWidth };
        })()`);

        assert.deepEqual(pending, ready, `Loading and ready health grids match at ${width}px`);
        console.log(`Calendar day loading at ${width}px:`, JSON.stringify(pending));

        if (width === 600) await capture('loading-600');
      }

      for (const [width, limit] of [[320, 1024], [390, 1024], [1280, 600], [1280, 1024]] as const) {
        await open('/training-preview', width, width < 500, `!!document.querySelector('.training-metric-grid--preview-load')`);
        await evaluate(`document.querySelector('app-training-snapshot-preview').style.maxWidth = '${limit}px'; true`);
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

        const preview = await evaluate(`(() => {
          const labels = selector => [...document.querySelectorAll(selector)].slice(0, 4).map(el => el.getBoundingClientRect().left);
          const columns = selector => getComputedStyle(document.querySelector(selector)).gridTemplateColumns.split(' ').length;
          const summary = labels('.training-summary-grid--preview .training-metric-label');
          const load = labels('.training-metric-grid--preview-load dt');
          const context = labels('.training-metric-grid--preview-context dt');
          const contextColumns = columns('.training-metric-grid--preview-context');
          return {
            summaryColumns: columns('.training-summary-grid--preview'),
            loadColumns: columns('.training-metric-grid--preview-load'),
            aligned: summary.every((left, index) => Math.abs(left - load[index]) <= 1),
            contextAligned: context.every((left, index) => Math.abs(left - load[contextColumns === 1 ? 0 : index]) <= 1),
            fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
          };
        })()`);

        assert.ok(preview.summaryColumns === preview.loadColumns && preview.aligned && preview.contextAligned && preview.fits,
          `Training preview at ${width}px, ${limit}px container: ${JSON.stringify(preview)}`);
        console.log(`Training preview at ${width}px, ${limit}px container:`, JSON.stringify(preview));

        if (width === 390 || (width === 1280 && limit === 600)) await capture(`training-${width}-${limit}`);
      }
    }, { spaRoutes: true });
}, 180_000);
