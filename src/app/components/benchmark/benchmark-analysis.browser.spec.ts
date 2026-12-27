import { expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('opens the four-device analysis through the benchmark flow and navigates to measured evidence', async () => {
  await withAngularBrowser(new URL('./benchmark-analysis.browser.ts', import.meta.url), 'app-benchmark-browser', async ({ send, evaluate, url }) => {
    async function click(text: string, selector = 'button') {
      const target = await waitFor(async () => {
        const document = await send('Runtime.evaluate', { expression: 'document' });
        const objectId = document.result.objectId;

        if (!objectId) return null;

        try {
          const response = await send('Runtime.callFunctionOn', {
            objectId, arguments: [{ value: text }, { value: selector }], returnByValue: true,
            functionDeclaration: `function(text, selector) {
              const button = [...this.querySelectorAll(selector)].find(el => el.textContent?.includes(text) && !el.disabled && el.getBoundingClientRect().width > 0);
              if (!button) return null;
              button.scrollIntoView({ block: 'center' });
              const bounds = button.getBoundingClientRect();
              return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
            }`,
          });

          return response.result.value;
        } finally {
          await send('Runtime.releaseObject', { objectId }).catch(() => undefined);
        }
      }, `control ${text}`);

      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...target, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...target, button: 'left', clickCount: 1 });
    }

    async function screenshot(name: string) {
      await delay(500); // Capture the settled Material tab layout.
      const directory = process.env.QS_BENCHMARK_EVIDENCE_DIRECTORY;

      if (!directory) return;
      const image = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, name + '.png'), Buffer.from(image.data, 'base64'));
    }

    async function expectBetaLabel() {
      expect(await evaluate(`(() => {
        const badge = document.querySelector('.benchmark-beta-label');
        const owner = badge?.closest('button, h2');
        if (!badge || !owner) return false;
        const bounds = badge.getBoundingClientRect();
        const ownerBounds = owner.getBoundingClientRect();
        return badge.textContent.trim() === 'Beta' && bounds.width > 0 && bounds.height > 0
          && bounds.left >= ownerBounds.left && bounds.right <= ownerBounds.right
          && bounds.top >= ownerBounds.top && bounds.bottom <= ownerBounds.bottom
          && bounds.left >= 0 && bounds.right <= window.innerWidth;
      })()`)).toBe(true);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await click('Open benchmark');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-selection-dialog')`), 'benchmark selection');
    await expectBetaLabel();
    await screenshot('01-existing-benchmark-entry');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => evaluate(`document.documentElement.scrollWidth <= 320`), 'mobile benchmark selection width');
    await expectBetaLabel();
    await screenshot('07-beta-entry-mobile');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await click('AI analysis');
    await waitFor(() => evaluate(`document.body.innerText.includes('4 recordings')`), 'four selected devices');
    await expectBetaLabel();
    await click('Generate AI analysis');
    await waitFor(() => evaluate(`document.body.innerText.includes('Overall interpretation')`), 'AI analysis result');
    await screenshot('02-overview');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Measured evidence') && !!document.querySelector('app-event-card-chart-panel canvas')`), 'linked finding chart');
    expect(await evaluate(`ng.getComponent(document.querySelector('app-benchmark-analysis-dialog')).chartDomain()`)).toEqual({ start: 240, end: 300 });
    await screenshot('03-findings');
    await click('Metrics', '[role="tab"]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Findings for')`), 'per-metric analysis');
    await screenshot('04-metrics');
    await click('Report', '[role="tab"]');
    await click('Copy report');
    expect(await evaluate(`document.body.dataset.copied.includes('Measurement') || document.body.dataset.copied.includes('Measurements')`)).toBe(true);
    expect(await evaluate(`document.body.dataset.generations`)).toBe('1');
    await screenshot('05-report');
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => evaluate(`document.documentElement.scrollWidth <= 360`), 'mobile width');
    await expectBetaLabel();
    await screenshot('06-mobile');
    await click('Overview', '[role="tab"]');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
    await waitFor(() => evaluate(`document.documentElement.scrollWidth <= 320`), 'compact mobile width');
    await expectBetaLabel();
    await evaluate(`document.body.classList.add('dark-theme')`);
    await screenshot('08-beta-mobile-dark');
    await expectBetaLabel();
  });
}, 120_000);
