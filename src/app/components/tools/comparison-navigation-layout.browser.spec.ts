import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('keeps the comparison tab strip and loaded workspace stable while switching sections', async () => {
  const root = 'app-comparison-navigation-layout-browser';
  await withAngularBrowser(new URL('./comparison-navigation-layout.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, true], [360, true], [1280, false]] as const) {
      const touch = width < 500;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 804, mobile: touch, deviceScaleFactor: 1 });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });
      await send('Page.navigate', { url: `${url}?width=${width}` });
      await waitFor(() => evaluate('!!document.querySelector(".device-colors-button") && !!document.querySelector(".comparison-table-row")'), 'first saved comparisons loaded');
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      await waitFor(() => evaluate(`document.querySelector('[mat-tab-nav-bar]').getAnimations({ subtree: true }).every(animation => animation.playState !== 'running')`), 'tab theme settles');

      assert.equal(await evaluate(`(() => {
        const nav = document.querySelector('[mat-tab-nav-bar]');
        const bounds = nav.getBoundingClientRect();
        const colors = document.querySelector('.device-colors-button').getBoundingClientRect();
        if (colors.left < bounds.right || Math.abs(colors.y + colors.height / 2 - bounds.y - bounds.height / 2) > 1) return false;

        return [...nav.querySelectorAll('a')].every(link => {
          const rect = link.getBoundingClientRect();
          const label = link.querySelector('.mdc-tab__text-label');
          const singleLine = label.clientHeight <= parseFloat(getComputedStyle(label).lineHeight) + 1;
          return singleLine && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 && label.scrollWidth <= label.clientWidth + 1 && rect.height >= 47;
        });
      })()`), true, 'The tabs and Device colors share one row without overlap or paging');

      await evaluate(`(() => {
        const title = document.querySelector('.upload-title-input');
        title.value = 'Draft comparison';
        title.dispatchEvent(new Event('input', { bubbles: true }));
        const filter = document.querySelector('.comparison-table-controls input[type=search]');
        filter.value = 'Synthetic';
        filter.dispatchEvent(new Event('input', { bubbles: true }));
        window.comparisonBaseline = {
          nav: document.querySelector('[mat-tab-nav-bar]'),
          upload: document.querySelector('.upload-panel'),
          saved: document.querySelector('.saved-panel'),
          table: document.querySelector('.comparison-table'),
        };
        return true;
      })()`);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

      const activate = async (path: string) => {
        const point = await waitFor(() => evaluate(`(() => {
          const element = document.querySelector('nav a[href="' + ${JSON.stringify(path)} + '"]');
          const rect = element.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          return element.contains(document.elementFromPoint(x, y)) ? { x, y } : false;
        })()`), `visible hit target for ${path}`);

        if (touch) {
          await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
        }
      };

      await evaluate(`(() => {
        window.comparisonFrames = [];
        window.sampleComparisonFrames = true;
        function sample() {
          const nav = document.querySelector('[mat-tab-nav-bar]');
          const rect = nav?.getBoundingClientRect();
          comparisonFrames.push({ x: rect?.x, y: rect?.y, width: rect?.width, sameNav: nav === comparisonBaseline.nav,
            deviceColors: !!document.querySelector('.device-colors-button') });
          if (sampleComparisonFrames) requestAnimationFrame(sample);
        }
        sample(); return true;
      })()`);

      const assertSection = async (saved: boolean) => {
        const path = saved ? '/tools/compare/saved' : '/tools/compare';
        await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(path)} && document.querySelector('nav a[href="' + ${JSON.stringify(path)} + '"]')?.getAttribute('aria-selected') === 'true'`), 'selected comparison route');

        assert.equal(await evaluate('!!document.querySelector("app-public-footer")'), false,
          'Signed-in comparisons end at the workspace, without a public footer');

        const state = await evaluate(`(() => {
          const panel = document.querySelector('.comparison-panel');
          return { firstPanel: panel.firstElementChild.className, uploadVisible: document.querySelector('.upload-panel').getBoundingClientRect().height > 0, sameUpload: document.querySelector('.upload-panel') === comparisonBaseline.upload,
            sameSaved: document.querySelector('.saved-panel') === comparisonBaseline.saved, sameTable: document.querySelector('.comparison-table') === comparisonBaseline.table,
            title: document.querySelector('.upload-title-input').value, filter: document.querySelector('.comparison-table-controls input[type=search]').value,
            requestCount: Number(document.querySelector('output').textContent.trim()) };
        })()`);

        assert.ok(state.firstPanel.includes(saved ? 'saved-panel' : 'upload-panel'), 'The chosen section appears first in DOM order');
        assert.equal(state.uploadVisible, !saved, 'Upload controls are visible on the new comparison route only');
        assert.ok(state.sameUpload && state.sameSaved && state.sameTable, `Both panels and the table remain mounted at ${width}px`);
        assert.equal(state.title, 'Draft comparison');
        assert.equal(state.filter, 'Synthetic');
        assert.equal(state.requestCount, 1, 'No additional saved-comparison read on section changes');
      };

      await activate('/tools/compare/saved');
      await assertSection(true);
      await activate('/tools/compare');
      await assertSection(false);
      await evaluate('history.back(); true');
      await assertSection(true);
      await evaluate('history.forward(); true');
      await assertSection(false);
      await evaluate(`new Promise(resolve => {
        let remainingFrames = 45;
        function settle() {
          if (--remainingFrames === 0) { sampleComparisonFrames = false; resolve(true); }
          else requestAnimationFrame(settle);
        }
        requestAnimationFrame(settle);
      })`);

      const frames = await evaluate('window.comparisonFrames');
      assert.ok(frames.every(frame => frame.sameNav && frame.deviceColors && Number.isFinite(frame.y)), 'The tab strip and header action never disappear or remount');

      for (const key of ['x', 'y', 'width'] as const) {
        const readings = frames.map(frame => frame[key]);
        assert.ok(Math.max(...readings) - Math.min(...readings) <= 1, `Tab strip ${key} stays fixed at ${width}px`);
      }

      await activate('/tools/compare/saved');
      await assertSection(true);

      const layout = await evaluate(`(() => {
        const shell = document.querySelector('.comparison-table-shell');
        shell.scrollIntoView({ block: 'start' });
        const rect = shell.getBoundingClientRect();
        const row = shell.querySelector('.comparison-table-row');
        const cell = getComputedStyle(row.querySelector('td'));
        const header = shell.querySelector('.mat-mdc-header-row');
        const swatch = document.createElement('span');
        swatch.hidden = true;
        swatch.style.backgroundColor = 'var(--mat-sys-surface-bright)';
        shell.append(swatch);
        const shadedHeader = getComputedStyle(header).backgroundColor === getComputedStyle(swatch).backgroundColor;
        swatch.remove();
        const tagged = [...shell.querySelectorAll('.tags-summary-button')].find(button => button.getAttribute('aria-label').includes('Firmware'));
        const compactTags = tagged.querySelector('.comparison-tags-mobile-summary');
        const pills = tagged.querySelector('.tag-pill-list');
        return {
          height: shell.clientHeight, contentHeight: shell.scrollHeight,
          width: shell.clientWidth, contentWidth: shell.scrollWidth,
          pageWidth: document.documentElement.scrollWidth,
          pageTop: document.scrollingElement.scrollTop,
          frame: getComputedStyle(shell).borderTopWidth,
          paginatorFrame: getComputedStyle(document.querySelector('mat-paginator')).borderLeftWidth,
          paginatorTop: getComputedStyle(document.querySelector('mat-paginator')).borderTopWidth,
          divider: cell.borderBottomWidth,
          headerHeight: shell.querySelector('th').getBoundingClientRect().height,
          shadedHeader,
          font: getComputedStyle(header.querySelector('th')).fontFamily,
          rowHeight: row.getBoundingClientRect().height,
          tagCount: compactTags.querySelector('span').textContent.trim(),
          mobileTagsVisible: compactTags.getBoundingClientRect().width > 0,
          tagPillsVisible: pills.getBoundingClientRect().width > 0,
          tagButtonHeight: tagged.getBoundingClientRect().height,
          tagNames: tagged.getAttribute('aria-label'),
          x: rect.left + 100, y: rect.top + 180,
          exploreLink: !!document.querySelector('.explore-qs-link'),
        };
      })()`);

      assert.equal(layout.exploreLink, false, 'The explore link is removed');
      assert.ok(layout.height >= layout.contentHeight - 1, 'All rows are in the page flow');
      assert.ok(layout.contentWidth > layout.width, 'Horizontal column overflow is available');
      assert.equal(layout.frame, '1px', 'The workspace table retains its shared perimeter');
      assert.equal(layout.paginatorFrame, '1px', 'The paginator continues the table perimeter');
      assert.equal(layout.paginatorTop, '0px', 'The paginator and table share one divider');
      assert.equal(layout.divider, '1px', 'Row dividers remain visible');
      assert.equal(layout.headerHeight, touch ? 41 : 40, 'The compact header matches Activities');
      assert.ok(layout.shadedHeader && layout.font.includes('Barlow Condensed'), 'Comparisons share the Activities header surface and typography');
      assert.ok(layout.rowHeight <= 68 && layout.rowHeight >= 48, `Compact rows with two device summaries at ${width}px: ${layout.rowHeight}`);
      assert.equal(layout.tagCount, '2');
      assert.equal(layout.mobileTagsVisible, touch, 'Phone tags use the compact icon and count');
      assert.equal(layout.tagPillsVisible, !touch, 'Desktop tags retain the label previews');
      assert.ok(layout.tagNames.includes('Firmware') && layout.tagNames.includes('Outdoor'));

      if (touch) assert.ok(layout.tagButtonHeight >= 44, 'The compact tag button retains its touch target');
      assert.ok(layout.pageWidth <= width + 1, 'The viewport does not overflow horizontally');

      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: layout.x, y: layout.y, deltaX: 0, deltaY: 400 });
      await waitFor(() => evaluate(`document.scrollingElement.scrollTop > ${layout.pageTop}`), 'vertical page movement over comparison rows');
      assert.equal(await evaluate('document.querySelector(".comparison-table-shell").scrollTop'), 0);

      if (touch) {
        const pageTop = await evaluate('document.scrollingElement.scrollTop');

        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: layout.x, y: 650 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: layout.x, y: 420 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitFor(() => evaluate(`document.scrollingElement.scrollTop > ${pageTop}`), 'vertical touch scrolling over comparison rows');
      }

      await evaluate('document.querySelector(".comparison-table-shell").focus(); true');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await waitFor(() => evaluate('document.querySelector(".comparison-table-shell").scrollLeft > 0'), 'horizontal keyboard scrolling');

      console.log(`${version} verified stable comparison tabs and retained workspace at ${width}px (${frames.length} rendered frames)`);
    }

    await send('Page.navigate', { url: `${url}?guest` });
    await waitFor(() => evaluate('!!document.querySelector(".guest-sign-in-panel")'), 'guest comparison page');
    assert.ok(await evaluate('document.querySelector("app-public-footer").offsetHeight > 0'),
      'Guests keep the public site footer');
  });
}, 120_000);
