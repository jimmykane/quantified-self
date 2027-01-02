import assert from 'node:assert/strict';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('shows exact weekly workload totals when hovering the chart without changing the selected week', async () => {
  await withAngularBrowser(new URL('./plan-catalog.browser.ts', import.meta.url), 'app-plan-catalog-browser', async ({ send, evaluate, url }) => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, mobile: false, deviceScaleFactor: 1 });
    await send('Page.navigate', { url });
    await waitFor(() => evaluate('!!document.querySelector(".workload canvas")'), 'weekly workload chart');

    const data = await evaluate(`(() => {
      const chart = document.querySelector('.workload');
      chart.scrollIntoView({ block: 'center', behavior: 'instant' });
      const bounds = chart.getBoundingClientRect();
      const totals = Array.from(document.querySelectorAll('[aria-label="Weekly training time totals"] li'), item => item.textContent.trim());
      return { x: bounds.left + 44 + (bounds.width - 56) * 1.5 / totals.length, y: bounds.top + 55,
        barY: bounds.bottom - 34,
        week: document.querySelector('app-compact-select button[aria-label^="Week:"]').getAttribute('aria-label'),
        total: totals[1].replace('Week 2: ', '') };
    })()`);

    assert.equal(data.week, 'Week: Week 1');
    assert.ok(data.total);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.choice[aria-pressed="true"]')).outlineWidth`), '1px');

    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: data.x, y: data.y });
    await waitFor(() => evaluate(`Array.from(document.querySelectorAll('.workload div')).some(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && getComputedStyle(element).opacity !== '0'
        && element.textContent.includes('Week 2') && element.textContent.includes(${JSON.stringify(data.total)});
    })`), 'exact weekly workload tooltip including the original duration text');
    assert.equal(await evaluate(`document.querySelector('app-compact-select button[aria-label^="Week:"]').getAttribute('aria-label')`), data.week);

    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: data.x, y: data.barY, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: data.x, y: data.barY, button: 'left', clickCount: 1 });
    await waitFor(() => evaluate(`document.querySelector('app-compact-select button[aria-label="Week: Week 2"]') !== null`), 'chart bar selects the second week');
    assert.equal(await evaluate(`document.querySelector('.weekly-total').textContent.trim()`), data.total);

    // The full list used to paint over the plan at tablet widths without widening the page.
    for (const width of [1280, 960, 834, 768, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, mobile: width < 600, deviceScaleFactor: 1 });

      const layout = await evaluate(`(() => {
        const plan = document.querySelector('.layout article').getBoundingClientRect();
        const choice = document.querySelector('.choice[aria-pressed="true"]').getBoundingClientRect();
        const picker = document.querySelector('.mobile-choice button').getBoundingClientRect();
        const totals = document.querySelector('[aria-label="Weekly training time totals"]');
        return {
          pickers: [choice, picker].filter(rect => rect.width > 0).length,
          separate: choice.width ? choice.right <= plan.left : picker.bottom <= plan.top,
          fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          totals: totals.offsetHeight,
          week: document.querySelector('app-compact-select button[aria-label^="Week:"]').getAttribute('aria-label'),
        };
      })()`);

      assert.equal(layout.pickers, 1, `One visible plan picker at ${width}px`);
      assert.ok(layout.separate && layout.fits, `Plan picker leaves the plan unobstructed at ${width}px`);
      assert.equal(layout.totals, 1, 'Accessible weekly totals stay outside the visual layout');
      assert.equal(layout.week, 'Week: Week 2');
      await waitFor(() => evaluate(`(() => {
        const chart = document.querySelector('.workload');
        return Math.abs(chart.clientWidth - chart.querySelector('canvas').offsetWidth) <= 1;
      })()`), `Chart fits its new width at ${width}px`);
    }

    const readable = await evaluate(`(() => {
      document.documentElement.style.fontSize = '21px';
      const group = document.querySelector('mat-button-toggle-group');
      const labels = [...group.querySelectorAll('button')];
      return labels.length === 2 && labels.every(label => label.scrollWidth <= label.clientWidth + 1)
        && group.scrollWidth <= group.clientWidth + 1;
    })()`);

    assert.ok(readable, 'Both collection choices fit at 320px with large text');
  });
}, 90_000);
