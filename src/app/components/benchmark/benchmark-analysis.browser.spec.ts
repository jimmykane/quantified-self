import { expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('opens and revisits a four-device analysis from event details and navigates through every phone-width tab', async () => {
  await withAngularBrowser(new URL('./benchmark-analysis.browser.ts', import.meta.url), 'app-benchmark-browser', async ({ send, evaluate, url }) => {
    async function click(text: string, selector = 'button') {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });

      const target = await waitFor(async () => {
        const document = await send('Runtime.evaluate', { expression: 'document' });
        const objectId = document.result.objectId;

        if (!objectId) return null;

        try {
          const response = await send('Runtime.callFunctionOn', {
            objectId, arguments: [{ value: text }, { value: selector }], returnByValue: true, awaitPromise: true,
            functionDeclaration: `async function(text, selector) {
              const button = [...this.querySelectorAll(selector)].find(el => el.textContent?.includes(text) && !el.disabled && el.getBoundingClientRect().width > 0);
              if (!button) return null;
              button.scrollIntoView({ block: 'center', behavior: 'instant' });
              const before = button.getBoundingClientRect();
              await new Promise(resolve => requestAnimationFrame(resolve));
              const bounds = button.getBoundingClientRect();
              if (!button.isConnected || Math.abs(before.x - bounds.x) > 0.5 || Math.abs(before.y - bounds.y) > 0.5) return null;
              const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
              return button.contains(this.elementFromPoint(x, y)) ? { x, y } : null;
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

    async function expectSettledTab(label: string) {
      await waitFor(async () => {
        const state = await evaluate(`(() => {
          const group = document.querySelector('app-benchmark-analysis-dialog mat-tab-group');
          const active = group?.querySelector('[role="tab"][aria-selected="true"]');
          return { label: active?.textContent?.trim(), moving: group?.getAnimations({ subtree: true }).some(animation => animation.pending || animation.playState === 'running') };
        })()`);

        return state.label === label && state.moving === false;
      }, `settled ${label} tab`);
    }

    async function screenshot(name: string) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
      await delay(500); // Capture the settled Material tab layout.
      const directory = process.env.QS_BENCHMARK_EVIDENCE_DIRECTORY;

      if (!directory) return;
      const image = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, name + '.png'), Buffer.from(image.data, 'base64'));
    }

    async function finishStage(stage: string, message: string, evidence?: string, outcome: 'ok' | 'error' | 'lost-response' | 'terminal' = 'ok') {
      await waitFor(async () => {
        const state = await evaluate(`({ text: document.querySelector('.busy-status')?.textContent?.trim(), stage: document.body.dataset.analysisStage })`);

        return state.text === message && state.stage === stage;
      }, message);
      await expectCompactLayout();

      if (evidence) await screenshot(evidence);
      const document = await send('Runtime.evaluate', { expression: 'document' });
      const objectId = document.result.objectId;

      if (!objectId) throw new Error('Browser document is unavailable.');

      try {
        await send('Runtime.callFunctionOn', {
          objectId, arguments: [{ value: outcome }],
          functionDeclaration: `function(outcome) { this.dispatchEvent(new CustomEvent('benchmark-fixture-continue', { detail: outcome })); }`,
        });
      } finally {
        await send('Runtime.releaseObject', { objectId }).catch(() => undefined);
      }
    }

    async function expectBetaLabels() {
      await waitFor(() => evaluate(`(() => {
        const badges = [...document.querySelectorAll('.benchmark-beta-label')].filter(badge => badge.getBoundingClientRect().width > 0);
        return badges.length > 0 && badges.every(badge => {
          const owner = badge.closest('button, h2');
          const bounds = badge.getBoundingClientRect();
          const ownerBounds = owner.getBoundingClientRect();
          return badge.textContent.trim() === 'Beta' && bounds.height > 0
            && bounds.left >= ownerBounds.left && bounds.right <= ownerBounds.right
            && bounds.top >= ownerBounds.top && bounds.bottom <= ownerBounds.bottom
            && bounds.left >= 0 && bounds.right <= window.innerWidth;
        });
      })()`), 'visible Beta labels fit their controls');
    }

    async function expectCompactLayout() {
      await waitFor(() => evaluate(`(() => {
        const dialog = document.querySelector('app-benchmark-analysis-dialog .analysis-content');
        return document.documentElement.scrollWidth <= window.innerWidth && (!dialog || dialog.scrollWidth <= dialog.clientWidth + 1);
      })()`), 'no horizontal overflow outside intended scroll containers');
      await expectBetaLabels();
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await waitFor(() => evaluate(`!!document.querySelector('.event-ai-analysis-desktop button')`), 'direct event-details action');
    await expectBetaLabels();
    await screenshot('01-event-details-desktop');
    await click('analytics', 'button.benchmark-btn');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-selection-dialog')`), 'benchmark selection');
    await screenshot('02-existing-benchmark-entry');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
    await expectCompactLayout();
    await screenshot('03-selection-phone');
    await click('Run Benchmark');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-bottom-sheet button[aria-label="AI analysis (Beta)"]')`), 'saved benchmark shortcut');
    await screenshot('03a-pair-report-phone');
    await click('auto_awesome', 'app-benchmark-bottom-sheet button[aria-label="AI analysis (Beta)"]');
    await finishStage('load', 'Loading saved analysis…', '03b-loading-phone');
    await waitFor(() => evaluate(`document.body.innerText.includes('4 recordings')`), 'AI configuration from report');
    await expectCompactLayout();
    await click('close', 'button[aria-label="Close AI benchmark analysis"]');
    await waitFor(() => evaluate(`!document.querySelector('app-benchmark-analysis-dialog')`), 'closed analysis');
    await expectCompactLayout();
    await waitFor(() => evaluate(`!document.querySelector('mat-snack-bar-container')`), 'benchmark confirmation dismissed');
    await screenshot('04-event-details-phone');
    await click('AI analysis', '.event-ai-analysis-mobile button');
    await finishStage('load', 'Loading saved analysis…', undefined, 'error');
    await waitFor(() => evaluate(`document.body.innerText.includes('Analysis unavailable')`), 'saved analysis load error');
    await screenshot('04a-load-error-phone');
    await click('Retry', 'app-detail-load-status button');
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate(`document.body.innerText.includes('4 recordings')`), 'four default recordings');
    await expectCompactLayout();
    await screenshot('05-configuration-phone');
    await click('', '.analysis-controls mat-select');
    await click('Device Delta', 'mat-option');
    await waitFor(() => evaluate(`document.body.innerText.includes('3 recordings')`), 'phone recording deselection');
    await click('Device Delta', 'mat-option');
    await waitFor(() => evaluate(`document.body.innerText.includes('4 recordings')`), 'phone recording reselection');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor(() => evaluate(`!document.querySelector('mat-option')`), 'recording selector closed');
    await click('Generate AI analysis');
    await finishStage('prepare', 'Preparing recordings…', '05a-preparing-phone', 'error');
    await waitFor(() => evaluate(`document.body.innerText.includes('Temporary comparison failure.')`), 'preparation error');
    await screenshot('05b-preparation-error-phone');
    await click('Generate again');
    await finishStage('prepare', 'Preparing recordings…');
    await finishStage('generate', 'Generating AI analysis…', '05c-generating-phone');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis-dialog')?.innerText.includes('Summary')`), 'AI analysis result');
    await expectCompactLayout();
    await screenshot('06-overview-phone');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis-dialog')?.innerText.includes('Measurements') && !!document.querySelector('app-event-card-chart-panel canvas')`), 'linked finding chart');
    expect(await evaluate(`ng.getComponent(document.querySelector('app-benchmark-analysis-dialog')).chartDomain()`)).toEqual({ start: 240, end: 300 });
    await expectCompactLayout();
    await screenshot('07-findings-phone');
    await click('All metrics', 'app-compact-select button');
    await click('Heart Rate', '[role="menuitemradio"]');
    await click('All findings', 'app-compact-select button');
    await click('Agreement', '[role="menuitemradio"]');
    await waitFor(() => evaluate(`document.querySelector('.filters').textContent.includes('Heart Rate') && document.querySelector('.filters').textContent.includes('Agreement')`), 'both restrictive filters applied');
    const filteredCount = await evaluate(`document.querySelectorAll('.library-scroll .finding-row').length`);
    await expectSettledTab('Findings');
    await click('Overview', '[role="tab"]');
    await expectSettledTab('Overview');
    const advertisedCount = await waitFor(() => evaluate(`Number(document.querySelector('.mat-mdc-tab-body-active button.all-findings')?.textContent?.match(/\\d+/)?.[0]) || null`), 'all findings count');
    expect(filteredCount).toBeLessThan(advertisedCount);
    await click('View all', '.mat-mdc-tab-body-active button.all-findings');
    await expectSettledTab('Findings');
    expect(await evaluate(`document.querySelectorAll('.mat-mdc-tab-body-active .library-scroll .finding-row').length`)).toBe(advertisedCount);
    expect(await evaluate(`document.querySelector('.mat-mdc-tab-body-active .filters').textContent.includes('All metrics') && document.querySelector('.mat-mdc-tab-body-active .filters').textContent.includes('All findings')`)).toBe(true);
    await evaluate(`document.querySelector('app-event-card-chart-panel').scrollIntoView({ block: 'center' })`);
    await expectCompactLayout();
    expect(await evaluate(`(() => { const bounds = document.querySelector('app-event-card-chart-panel canvas').getBoundingClientRect(); return bounds.left >= 0 && bounds.right <= window.innerWidth; })()`)).toBe(true);
    await screenshot('07a-chart-phone');
    await click('', '.related-grid button');
    await waitFor(() => evaluate(`!!document.querySelector('app-event-card-chart-panel canvas')`), 'related evidence chart');
    await click('Metrics', '[role="tab"]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Findings for')`), 'per-metric analysis');
    await expectCompactLayout();
    expect(await evaluate(`(() => { const matrix = document.querySelector('.matrix-scroll'); return !!matrix && matrix.scrollWidth > matrix.clientWidth; })()`)).toBe(true);
    await screenshot('08-metrics-phone');
    await evaluate(`(() => { const matrix = document.querySelector('.matrix-scroll'); matrix.scrollIntoView({ block: 'center' }); matrix.scrollLeft = matrix.scrollWidth; })()`);
    expect(await evaluate(`document.querySelector('.matrix-scroll').scrollLeft > 0`)).toBe(true);
    await screenshot('08a-matrix-phone');
    await click('Report', '[role="tab"]');
    await expectCompactLayout();
    await click('Copy report');
    expect(await evaluate(`document.body.dataset.copied.includes('Measurement') || document.body.dataset.copied.includes('Measurements')`)).toBe(true);
    expect(await evaluate(`document.body.dataset.generations`)).toBe('1');
    await screenshot('09-report-phone');
    await click('close', 'button[aria-label="Close AI benchmark analysis"]');
    await waitFor(() => evaluate(`!document.querySelector('app-benchmark-analysis-dialog') && document.querySelector('.event-ai-analysis-mobile button').textContent.includes('View AI analysis')`), 'saved action label');
    await expectCompactLayout();
    await screenshot('10-saved-phone');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate(`document.body.classList.add('dark-theme')`);
    await screenshot('10a-saved-dark-event-phone');
    await click('View AI analysis', '.event-ai-analysis-mobile button');
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis-dialog')?.innerText.includes('Summary')`), 'saved analysis reopened without generation');
    expect(await evaluate(`document.body.dataset.generations`)).toBe('1');
    await expectCompactLayout();
    await screenshot('11-saved-dark-phone');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-analysis-dialog .busy-status')`), 'saved chart pending');
    await delay(350); // Allow the selected tab to finish its Material transition.
    await evaluate(`document.querySelector('.busy-status').scrollIntoView({ block: 'center' })`);
    expect(await evaluate(`(() => { const status = document.querySelector('.busy-status'); const bounds = status.getBoundingClientRect(); return status.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)); })()`)).toBe(true);
    await finishStage('chart', 'Loading comparison chart…', '11a-chart-loading-dark-phone', 'error');
    await waitFor(() => evaluate(`document.body.innerText.includes('Chart unavailable')`), 'recording load failed');
    await click('Retry', 'app-detail-load-status button');
    await finishStage('chart', 'Loading comparison chart…');
    await waitFor(() => evaluate(`!!document.querySelector('app-event-card-chart-panel canvas')`), 'chart retry successful');
    await click('Overview', '[role="tab"]');
    await click('Analysis settings');
    await waitFor(() => evaluate(`document.body.innerText.includes('Regenerate')`), 'regenerate action');
    await expectCompactLayout();
    await screenshot('12-regenerate-dark-phone');
    await click('Regenerate');
    await finishStage('prepare', 'Preparing recordings…');
    await finishStage('generate', 'Generating AI analysis…', undefined, 'lost-response');
    await waitFor(() => evaluate(`document.body.innerText.includes('Check analysis status') && !!document.querySelector('.inline-status')`), 'saved generation can be checked safely');
    const requestId = await evaluate(`document.body.dataset.benchmarkRequestId`);
    expect(await evaluate(`document.body.dataset.savedRequestId`)).toBe(requestId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('2');
    await click('Check analysis status');
    await finishStage('generate', 'Checking analysis status…', '12a-checking-dark-phone');
    await waitFor(() => evaluate(`document.body.dataset.generations === '3' && document.querySelector('app-benchmark-analysis-dialog')?.innerText.includes('Summary') && !document.querySelector('.busy-status')`), 'explicit regeneration recovered');
    expect(await evaluate(`document.body.dataset.benchmarkRequestId`)).toBe(requestId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('2');
    await click('Analysis settings');
    await waitFor(() => evaluate(`document.body.innerText.includes('18 Assistant credits remaining')`), 'saved replay did not use another credit');
    await click('Regenerate');
    await finishStage('prepare', 'Preparing recordings…');
    await finishStage('generate', 'Generating AI analysis…', undefined, 'terminal');
    await waitFor(() => evaluate(`document.body.innerText.includes('Check analysis status')`), 'terminal model failure can be checked');
    const terminalId = await evaluate(`document.body.dataset.benchmarkRequestId`);
    await click('Check analysis status');
    await finishStage('generate', 'Checking analysis status…');
    await waitFor(() => evaluate(`document.body.innerText.includes('The previous analysis could not be recovered.') && document.body.innerText.includes('Generate again · 1 credit') && !document.body.innerText.includes('Check analysis status')`), 'terminal receipt offers a fresh generation');
    expect(await evaluate(`document.body.dataset.benchmarkRequestId`)).toBe(terminalId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('3');
    await waitFor(() => evaluate(`document.body.innerText.includes('17 Assistant credits remaining')`), 'terminal replay did not debit another credit');
    await screenshot('12b-terminal-receipt-phone');
    await click('Generate again');
    await finishStage('prepare', 'Preparing recordings…');
    await finishStage('generate', 'Generating AI analysis…');
    await waitFor(() => evaluate(`document.body.dataset.generations === '6' && document.querySelector('app-benchmark-analysis-dialog')?.innerText.includes('Summary') && !document.querySelector('.busy-status')`), 'explicit fresh generation completed');
    expect(await evaluate(`document.body.dataset.benchmarkRequestId`)).not.toBe(terminalId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('4');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.body.classList.remove('dark-theme')`);
    await expectCompactLayout();
    await screenshot('13-overview-desktop');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`!!document.querySelector('app-event-card-chart-panel canvas')`), 'desktop finding chart');
    await screenshot('13a-findings-desktop');
    await click('Metrics', '[role="tab"]');
    await click('Distance', 'app-compact-select button');
    await click('Heart Rate', '[role="menuitemradio"]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Findings for Heart Rate') && !!document.querySelector('.matrix-scroll') && !!document.querySelector('app-event-card-chart-panel canvas')`), 'selected desktop heart rate metric');
    await screenshot('13b-metrics-desktop');
    await click('Report', '[role="tab"]');
    await screenshot('13c-report-desktop');
    await click('close', 'button[aria-label="Close AI benchmark analysis"]');
    await waitFor(() => evaluate(`!document.querySelector('app-benchmark-analysis-dialog') && document.querySelector('.event-ai-analysis-desktop button').textContent.includes('View AI analysis')`), 'saved desktop action');
    await expectCompactLayout();
    await screenshot('14-saved-desktop');
  });
}, 120_000);
