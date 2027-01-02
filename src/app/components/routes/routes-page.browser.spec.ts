import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('scrolls saved route rows with the page and keeps wide columns keyboard accessible', async () => {
  await withAngularBrowser(new URL('./routes-page.browser.ts', import.meta.url), 'app-routes-page-browser-fixture', async ({ send, evaluate, url, version }) => {
    for (const [width, dark] of [[320, false], [390, true], [1280, false]] as const) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile: width < 500, deviceScaleFactor: 1 });
      await send('Page.navigate', { url: url + '?retry' });
      await waitFor(() => evaluate('!!document.querySelector("app-detail-load-status button")'), 'offline retry');
      assert.equal(await evaluate('!!document.querySelector(".empty-routes")'), false);
      await evaluate('document.querySelector("app-detail-load-status button").click()');
      await waitFor(() => evaluate('document.querySelectorAll(".route-table-row").length === 25'), '25 saved route rows');
      await evaluate(`document.body.classList.toggle('dark-theme', ${dark}); document.fonts.ready.then(() => true)`);
      await send('Emulation.setTouchEmulationEnabled', { enabled: width < 500, maxTouchPoints: 1 });

      assert.ok(await evaluate(`(() => {
        const actions = document.querySelector('.routes-header-actions');
        const button = actions.querySelector('button');
        return button.offsetHeight > 0 && parseFloat(getComputedStyle(actions).minBlockSize) >= button.offsetHeight;
      })()`), 'the upload slot reserves the button height before the upload allowance resolves');

      const allRoutes = () => evaluate(`!!document.querySelector('.routes-map-stage--all') &&
        !document.querySelector('.route-preview-button[aria-pressed="true"]')`);

      const mapToggle = "document.querySelector('.routes-map-panel app-page-header button')";

      const pressToggle = async (code: 'Enter' | 'Space') => {
        await evaluate(`${mapToggle}.focus(); true`);
        const key = code === 'Enter' ? { key: 'Enter', windowsVirtualKeyCode: 13 } : { key: ' ', windowsVirtualKeyCode: 32 };
        const text = code === 'Enter' ? '\r' : ' ';
        await send('Input.dispatchKeyEvent', { type: 'keyDown', code, ...key, text, unmodifiedText: text });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', code, ...key });
      };

      assert.ok(await evaluate(`document.querySelector('.routes-map-panel h3').textContent.includes('Synthetic route 25')
        && document.querySelector('.route-preview-button').getAttribute('aria-pressed') === 'true'
        && !document.querySelector('.route-table-row input:checked')`), 'the first preview opens independently of bulk selection');
      assert.ok(await evaluate(`document.querySelector('.routes-summary app-page-header input[type="search"]')
        && !!document.querySelector('.routes-summary .qs-page-header__title-row app-upload-routes')`),
        'search and upload share the saved routes header');

      await waitFor(() => evaluate('!!document.querySelector(".routes-map-stage--status button")'), 'offline map retry');
      await pressToggle('Enter');
      await waitFor(allRoutes, 'the full map is still available');
      assert.ok(await evaluate(`document.activeElement === ${mapToggle}`), 'map toggle keeps focus after Enter');
      assert.equal(await evaluate("document.querySelector('.routes-map-panel .section-note').textContent.trim()"), '24 of 25 routes with previews');
      assert.ok(await evaluate("document.querySelector('.routes-map-stage').offsetHeight < 130"));
      await evaluate("window.firstRetry = document.querySelector('.routes-map-stage button'); window.firstRetry.click(); true");
      await waitFor(() => evaluate("!window.firstRetry.isConnected && !!document.querySelector('.routes-map-stage button')"), 'a fresh map tried to load');

      if (width < 500) {
        const compact = await evaluate(`(() => {
          const shell = document.querySelector('.route-table-shell');
          const row = shell.querySelector('.route-table-row');
          const summary = row.querySelector('.route-compact-details');
          const actions = row.querySelector('.route-actions-cell button').getBoundingClientRect();
          return shell.scrollWidth <= shell.clientWidth + 1 && summary.offsetHeight > 0
            && summary.textContent.includes('Running') && summary.textContent.includes('120') && summary.textContent.includes('10.00')
            && actions.right <= shell.getBoundingClientRect().right + 1 && actions.width >= 40;
        })()`);

        assert.ok(compact, 'Distance, ascent, activity and menu fit in the mobile list');
        const headersFit = await evaluate("Array.from(document.querySelectorAll('.route-table th')).every(cell => cell.scrollWidth <= cell.clientWidth + 1)");
        assert.ok(headersFit, 'Mobile column headers fit');
        await evaluate("document.querySelector('.route-layout-toggle').click(); true");
        await waitFor(() => evaluate("!document.querySelector('.route-table--compact')"), 'full columns available on phones');
      }

      await pressToggle('Space');
      await waitFor(() => evaluate(`document.querySelector('.route-preview-button').getAttribute('aria-pressed') === 'true'`), 'first route preview');
      assert.ok(await evaluate(`document.activeElement === ${mapToggle}`), 'map toggle keeps focus after Space');
      await evaluate(`${mapToggle}.click()`);
      await waitFor(allRoutes, 'return to the full map');
      await evaluate(`document.querySelector('.route-table-shell').scrollIntoView({ block: 'start' })`);
      await evaluate(`document.querySelectorAll('.route-preview-button')[1].click()`);
      await waitFor(() => evaluate(`document.activeElement?.id === 'route-preview' &&
        document.querySelector('.routes-map-stage').getBoundingClientRect().top >= -1 &&
        document.querySelector('.routes-map-stage').getBoundingClientRect().bottom <= innerHeight + 1`), 'focused map after thumbnail activation');
      await waitFor(() => evaluate(`document.querySelectorAll('.route-preview-button')[1].getAttribute('aria-pressed') === 'true'`), 'thumbnail preview');
      assert.equal(await evaluate(`document.querySelectorAll('.route-table-row input:checked').length`), 0);
      assert.ok(await evaluate(`document.querySelector('.routes-map-panel h3').textContent.includes('Synthetic route 24')`));

      const layout = await evaluate(`(() => {
        const panel = document.querySelector('.routes-map-panel');
        const mapHeader = panel.querySelector('app-page-header');
        const section = getComputedStyle(panel);
        const workspace = panel.closest('.qs-workspace-page');
        const accent = getComputedStyle(mapHeader, '::after');
        const shell = document.querySelector('.route-table-shell');
        shell.scrollIntoView({ block: 'start' });
        const rect = shell.getBoundingClientRect();
        const row = shell.querySelector('.route-table-row');
        const cell = getComputedStyle(row.querySelector('td'));
        const header = shell.querySelector('.mat-mdc-header-row');
        const swatch = document.createElement('span');
        swatch.hidden = true;
        swatch.style.backgroundColor = 'var(--mat-sys-surface-bright)';
        shell.append(swatch);
        const shadedHeader = getComputedStyle(header).backgroundColor === getComputedStyle(swatch).backgroundColor;
        swatch.remove();
        return {
          canvas: getComputedStyle(workspace).backgroundColor,
          surface: section.backgroundColor,
          summarySurface: getComputedStyle(workspace.querySelector('.routes-summary')).backgroundColor,
          sectionFrame: section.borderTopWidth,
          sectionEdge: section.borderTopColor,
          namedSection: panel.getAttribute('aria-labelledby') === mapHeader.querySelector('h2').id,
          accentVisible: accent.content !== 'none' && accent.display !== 'none' && parseFloat(accent.height) > 0,
          accentPointerEvents: accent.pointerEvents,
          height: shell.clientHeight, contentHeight: shell.scrollHeight,
          width: shell.clientWidth, contentWidth: shell.scrollWidth,
          pageWidth: document.documentElement.scrollWidth,
          pageTop: document.scrollingElement.scrollTop,
          frame: getComputedStyle(shell).borderTopWidth,
          divider: cell.borderBottomWidth,
          headerHeight: shell.querySelector('th').getBoundingClientRect().height,
          shadedHeader,
          font: getComputedStyle(header.querySelector('th')).fontFamily,
          rowHeight: row.getBoundingClientRect().height,
          previewTapHeight: row.querySelector('.route-preview-button').getBoundingClientRect().height,
          thumbnailHeight: row.querySelector('.route-preview-thumbnail').getBoundingClientRect().height,
          hasThumbnail: !!row.querySelector('.route-preview-thumbnail-line'),
          x: rect.left + 140, y: rect.top + 180,
        };
      })()`);

      assert.notEqual(layout.surface, layout.canvas, 'The map stands out from the page background');
      assert.equal(layout.surface, layout.summarySurface, 'The map and summary share a surface');
      assert.equal(layout.sectionFrame, '1px');
      assert.notEqual(layout.sectionEdge, 'rgba(0, 0, 0, 0)', 'The section frame has a visible edge');
      assert.ok(layout.namedSection && layout.accentVisible, 'The map has a labelled heading and a visible section accent');
      assert.equal(layout.accentPointerEvents, 'none', 'The accent cannot intercept map or header actions');
      assert.ok(layout.height >= layout.contentHeight - 1, 'All rows are in the page flow');
      assert.ok(layout.contentWidth > layout.width, 'Horizontal column overflow is available');
      assert.ok(layout.pageWidth <= width + 1, 'The viewport does not overflow horizontally');
      assert.equal(layout.frame, '1px', 'The workspace table retains its shared perimeter');
      assert.equal(layout.divider, '1px', 'Row dividers remain visible');
      assert.equal(layout.headerHeight, width < 960 ? 41 : 40, 'The compact header matches Activities');
      assert.ok(layout.shadedHeader && layout.font.includes('Barlow Condensed'), 'Routes share the Activities header surface and typography');

      if (width < 500) {
        assert.equal(layout.previewTapHeight, 48, 'Full touch target around the compact thumbnail');
        assert.equal(layout.rowHeight, layout.previewTapHeight + 1, 'Only the divider sits outside the touch target');
      } else {
        assert.ok(layout.rowHeight <= 44, `Compact desktop rows: ${layout.rowHeight}`);
      }

      assert.equal(layout.thumbnailHeight, width < 960 ? 44 : 36);
      assert.ok(layout.hasThumbnail, 'Real route previews remain within the compact rows');

      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: layout.x, y: layout.y, deltaX: 0, deltaY: 400 });
      await waitFor(() => evaluate(`document.scrollingElement.scrollTop > ${layout.pageTop}`), 'vertical page movement over route rows');
      assert.equal(await evaluate('document.querySelector(".route-table-shell").scrollTop'), 0);

      if (width < 500) {
        const pageTop = await evaluate('document.scrollingElement.scrollTop');

        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: layout.x, y: 650 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: layout.x, y: 420 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await waitFor(() => evaluate(`document.scrollingElement.scrollTop > ${pageTop}`), 'vertical touch scrolling over route rows');
      }

      await evaluate('document.querySelector(".route-table-shell").focus(); true');
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
      await waitFor(() => evaluate('document.querySelector(".route-table-shell").scrollLeft > 0'), 'horizontal keyboard scrolling');
      await evaluate(`(() => {
        const input = document.querySelector('input[type="search"]');
        input.value = 'no-matching-saved-route';
        input.dispatchEvent(new Event('input'));
        return true;
      })()`);
      await waitFor(() => evaluate('!!document.querySelector(".empty-routes") && !document.querySelector(".routes-map-panel")'), 'filtered empty state');
      await evaluate(`document.querySelector('[aria-label="Clear route filter"]').click(); true`);
      await waitFor(() => evaluate('!!document.querySelector(".routes-map-panel h2") && document.querySelectorAll(".route-table-row").length === 25'), 'restored map section and table');
      console.log(`${version} verified page-owned route scrolling at ${width}px`);
    }

    await send('Page.navigate', { url: url + '?styleFailure' });
    await waitFor(() => evaluate('!!document.querySelector(".routes-map-stage--status button")'), 'Retry after the initial style request fails');
    await evaluate('document.querySelector(".routes-map-stage--status button").click()');
    await waitFor(() => evaluate(`!!document.querySelector('.route-preview-map[data-attempt="2"][data-ready="true"]')`),
      'Retry creates a fresh map and renders route lines on its local style');
    assert.ok(await evaluate(`(() => {
      const map = document.querySelector('.route-preview-map');
      return getComputedStyle(map.querySelector('canvas')).maskImage.includes('linear-gradient')
        && getComputedStyle(map).maskImage === 'none'
        && getComputedStyle(map.querySelector('.mapboxgl-ctrl-bottom-left')).maskImage === 'none';
    })()`), 'only the rendered map fades, leaving controls and attribution visible');
    assert.equal(await evaluate('document.querySelectorAll(".route-table-row").length'), 25);
  }, { softwareWebGL: true });
}, 90_000);
