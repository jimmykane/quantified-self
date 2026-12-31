import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

const root = 'app-workspace-consistency-browser';

it('keeps map shortcuts, recorded readings, sheet titles and recovery actions usable across themes and viewports', async () => {
  await withAngularBrowser(new URL('./workspace-consistency.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [840, false], [1280, true]] as const) {
      const touch = width === 320;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile: touch, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });
      await send('Page.navigate', { url: `${url}?view=${width}` });
      await waitFor(() => evaluate(`location.search === '?view=${width}' && document.readyState === 'complete' && document.querySelectorAll('${root} app-health-source-observation-table mat-expansion-panel-header').length === 2`), 'fresh workspace fixture');
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.querySelectorAll('app-health-source-observation-table mat-expansion-panel-header').forEach(header => header.click()); document.fonts.ready.then(() => true)`);
      await waitFor(() => evaluate(`document.querySelectorAll('${root} app-health-source-observation-table tbody tr').length === 4`), 'recorded readings');
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

      const layout = await evaluate(`(() => {
        const sheet = document.querySelector('.bottom-sheet-title h2');
        const selected = document.querySelector('app-event-search .table-date-filter-button');
        const target = selected.querySelector('.mat-mdc-button-touch-target');
        const surface = document.createElement('span');
        surface.style.backgroundColor = 'var(--mat-sys-surface)';
        document.body.append(surface);
        const luminance = color => {
          const channels = color.match(/[\\d.]+/g).slice(0, 3).map(Number).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
          return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
        };
        const foreground = luminance(getComputedStyle(selected).color);
        const background = luminance(getComputedStyle(surface).backgroundColor);
        surface.remove();
        const captions = [...document.querySelectorAll('app-health-source-observation-table caption')];
        const readingCells = [...document.querySelectorAll('app-health-source-observation-table table td:nth-child(4)')];
        const header = document.querySelector('app-connections-directory h1');
        return {
          viewport: innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          clippedSheetTitle: sheet.scrollWidth > sheet.clientWidth + 1,
          minShortcutHeight: Math.max(selected.getBoundingClientRect().height, target?.getBoundingClientRect().height ?? 0),
          selectedLabel: selected.textContent.trim(),
          selectedContrast: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
          readingAlignment: readingCells.map(cell => getComputedStyle(cell).textAlign),
          captionsFit: captions.every(caption => caption.getBoundingClientRect().width <= caption.closest('.health-source-table-scroll').clientWidth + 1),
          headerFits: header.scrollWidth <= header.clientWidth + 1,
          sheetCloseHeight: document.querySelector('.bottom-sheet-actions button').getBoundingClientRect().height,
          jumpReadingAlignment: getComputedStyle(document.querySelector('app-event-card-jumps td.mat-column-Jump-Distance')).textAlign,
          jumpHeaderInset: (() => {
            const header = document.querySelector('app-event-card-jumps th.mat-column-Jump-Distance');
            const icon = header.querySelector('app-data-type-icon');
            const cell = document.querySelector('app-event-card-jumps td.mat-column-Jump-Distance');
            const range = document.createRange();
            range.selectNodeContents(cell);
            return icon.getBoundingClientRect().right - range.getBoundingClientRect().right;
          })(),
          diveReadingInset: (() => {
            const cell = document.querySelector('app-event-dive-gas-tanks mat-cell.mat-column-startPressure');
            const range = document.createRange();
            range.selectNodeContents(cell);
            return cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight) - range.getBoundingClientRect().right;
          })(),
        };
      })()`);

      assert.ok(layout.pageWidth <= layout.viewport + 1, `Workspace fits ${width}px`);
      assert.equal(layout.clippedSheetTitle, false, `Full sheet title remains readable at ${width}px`);
      assert.ok(layout.minShortcutHeight >= (touch ? 48 : 40) - 1, `Date shortcuts remain tappable at ${width}px`);
      assert.ok(layout.selectedContrast >= 4.5, 'The selected date shortcut has readable contrast');
      assert.ok(layout.selectedLabel.includes('30 days'), 'The current date range is displayed');
      assert.deepEqual(layout.readingAlignment, ['end', 'end', 'end', 'end']);
      assert.equal(layout.captionsFit, true, 'Table captions wrap within their own scroll viewport');
      assert.equal(layout.headerFits, true, 'Connection title fits beside the status count');
      assert.equal(layout.jumpReadingAlignment, 'end', 'Jump readings are end-aligned');
      assert.ok(Math.abs(layout.jumpHeaderInset) <= 2, 'The sortable jump metric header aligns with the reading');
      assert.ok(Math.abs(layout.diveReadingInset) <= 2, 'Dive pressure readings are end-aligned');

      if (touch) {
        assert.ok(layout.sheetCloseHeight >= 47, 'Sheet close action has a full touch target');

        const tap = async (selector: string, text?: string) => {
          const point = await waitFor(() => evaluate(`(async () => {
            const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(candidate => !${JSON.stringify(text ?? '')} || candidate.textContent.includes(${JSON.stringify(text ?? '')}));
            if (!element) return false;
            element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            await new Promise(resolve => requestAnimationFrame(resolve));
            const rect = element.getBoundingClientRect();
            const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
            return element.contains(document.elementFromPoint(x, y)) ? { x, y } : false;
          })()`), `touch target ${selector}`);

          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };

        await tap('app-event-search .table-date-filter-button');
        await waitFor(() => evaluate(`!!document.querySelector('.table-date-menu-item[aria-checked="true"]')`), 'date presets open');
        await waitFor(() => evaluate(`document.querySelector('.mat-mdc-menu-panel')?.getAnimations({ subtree: true }).every(animation => animation.playState !== 'running')`), 'date menu animation settled');
        assert.ok(await evaluate(`document.querySelector('.table-date-menu-item[aria-checked="true"]').textContent.includes('30 days')`));
        assert.equal(await evaluate(`document.querySelectorAll('.table-date-menu-item').length`), 10, 'All legacy date choices remain available');
        await tap('.table-date-menu-item', '7 days');
        await waitFor(() => evaluate(`document.querySelector('#search-count').textContent.trim() === '1'`), 'date selection still applies');
        await tap('.bottom-sheet-actions button');
        await waitFor(() => evaluate(`document.querySelector('#close-count').textContent.trim() === '1'`), 'sheet action still works');
        await tap('#open-dialog');
        await waitFor(() => evaluate(`!!document.querySelector('mat-dialog-container mat-dialog-actions button')`), 'confirmation dialog opened');
        await waitFor(() => evaluate(`getComputedStyle(document.querySelector('mat-dialog-container .mat-mdc-dialog-surface')).opacity === '1'`), 'dialog surface settled');
        assert.equal(await evaluate(`(() => {
          const pane = document.querySelector('mat-dialog-container').getBoundingClientRect();
          return [...document.querySelectorAll('mat-dialog-actions button')].every(button => {
            const rect = button.getBoundingClientRect();
            return rect.left >= pane.left && rect.right <= pane.right + 1 && rect.bottom <= pane.bottom + 1;
          });
        })()`), true, 'Dialog actions fit at 320px');
        await tap('mat-dialog-actions button');
        await waitFor(() => evaluate(`document.querySelector('#dialog-result').textContent.trim() === 'false'`), 'Cancel remains reachable');
        await waitFor(() => evaluate('!document.querySelector("mat-dialog-container")'), 'dialog closed');
        await tap('app-deferred-load-error button');
        await waitFor(() => evaluate(`document.querySelector('app-deferred-load-error button').getAttribute('aria-busy') === 'true'`), 'explicit recovery remains available');
      }

      console.log(`${version} verified shared workspace presentation at ${width}px`);
    }
  });
}, 120_000);
