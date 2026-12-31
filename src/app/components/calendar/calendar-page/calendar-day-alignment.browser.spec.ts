import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../../tools/angular-browser-test.mjs';

it('aligns the day title, goal action, impact and recovery sections at phone and desktop widths', async () => {
  await withAngularBrowser(new URL('./calendar-day-alignment.browser.ts', import.meta.url), 'app-calendar-day-alignment-browser',
    async ({ send, evaluate, url }) => {
      for (const [width, dark] of [[320, false], [390, true], [1280, false], [1280, true]] as const) {
        const mobile = width < 500;
        await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile, deviceScaleFactor: 1 });
        await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 });
        await send('Page.navigate', { url });
        await waitFor(() => evaluate(`!!document.querySelector('.training-impact--summary .training-impact-metrics')
          && !!document.querySelector('.calendar-day-context-health-heading')`), 'loaded Calendar day');
        await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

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
        assert.equal(layout.impactColumns, mobile ? 2 : 4);
        assert.ok(layout.goalGap >= 0 && layout.goalGap <= 16, 'No redundant gap between totals and day actions');
        assert.ok(layout.goalTarget && layout.actionGap >= 0 && layout.actionGap <= 8 && layout.fits, `Actions remain aligned and usable: ${JSON.stringify(layout)}`);
        console.log(`Calendar day at ${width}px (${dark ? 'dark' : 'light'}):`, JSON.stringify(layout));

        const evidence = process.env.QS_CALENDAR_EVIDENCE_DIR;

        if (evidence) {
          const screenshot = await send('Page.captureScreenshot', { format: 'png' });
          await writeFile(join(evidence, `day-${width}-${dark ? 'dark' : 'light'}.png`), Buffer.from(screenshot.data, 'base64'));
        }
      }
    }, { spaRoutes: true });
}, 180_000);
