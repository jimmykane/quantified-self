import { expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor, withAngularBrowser } from '../../../../tools/angular-browser-test.mjs';

it('keeps owner activity-summary actions separate from the activity identity and metrics', async () => {
  await withAngularBrowser(new URL('./benchmark-analysis.browser.ts', import.meta.url), 'app-benchmark-browser', async ({ send, evaluate, url }) => {
    for (const width of [320, 390, 768, 1280]) {
      const touch = width < 1000;
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: touch });
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 1 });
      await send('Page.navigate', { url: new URL('user/synthetic-owner/event/synthetic-comparison', url).href });
      await waitFor(() => evaluate('!!document.querySelector(".event-summary-actions-primary")'), 'activity owner actions');
      await evaluate('document.fonts.ready.then(() => true)');

      const layout = await evaluate(`(() => {
        const summary = document.querySelector('app-event-summary app-summary-primary-info');
        const parts = [...summary.querySelectorAll('.activity-icon-container,.top-meta .date,.top-meta .time,.chips-row .chip,app-hero-metrics .metric-item')];
        const actions = [...summary.querySelectorAll('.event-summary-actions button')]
          .filter(button => button.getBoundingClientRect().width > 0);
        const collisions = actions.flatMap(button => parts.filter(part => {
          const a = button.getBoundingClientRect(), b = part.getBoundingClientRect();
          return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
            && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        }).map(part => ({ action: button.getAttribute('aria-label'), text: part.textContent.trim() })));
        return { collisions, count: actions.length,
          touchTargets: actions.filter(button => button.hasAttribute('mat-icon-button')).every(button => button.getBoundingClientRect().height >= 48),
          pageFits: document.documentElement.scrollWidth <= innerWidth + 1 };
      })()`);

      expect(layout.count).toBeGreaterThanOrEqual(4);
      expect(layout.collisions, `Activity summary at ${width}px`).toEqual([]);
      expect(layout.pageFits).toBe(true);

      if (touch) expect(layout.touchTargets).toBe(true);
    }
  }, { spaRoutes: true });
}, 90_000);

it('navigates and reopens both benchmark routes, then exercises every four-device analysis tab on phones', async () => {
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
              const buttons = [...this.querySelectorAll(selector)].filter(el => el.textContent?.includes(text) && !el.disabled);
              function visiblePoint(button) {
                const bounds = button.getBoundingClientRect();
                const left = Math.max(bounds.left, 0), right = Math.min(bounds.right, window.innerWidth);
                const top = Math.max(bounds.top, 0), bottom = Math.min(bounds.bottom, window.innerHeight);
                if (right <= left || bottom <= top) return null;
                const y = top + (bottom - top) / 2;
                for (const fraction of [0.5, 0.25, 0.75]) {
                  const x = left + (right - left) * fraction;
                  if (button.contains(document.elementFromPoint(x, y))) return { x, y };
                }
                return null;
              }
              const button = buttons.find(visiblePoint) ?? buttons.find(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0);
              if (!button) return null;
              if (!visiblePoint(button)) button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
              const before = button.getBoundingClientRect();
              await new Promise(resolve => requestAnimationFrame(resolve));
              const bounds = button.getBoundingClientRect();
              if (!button.isConnected || button.disabled || Math.abs(before.x - bounds.x) > 0.5 || Math.abs(before.y - bounds.y) > 0.5) return null;
              const menu = button.closest('[role="menu"]');
              if (menu?.getAnimations({ subtree: true }).some(animation => animation.pending || animation.playState === 'running')) return null;
              return visiblePoint(button);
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

    async function selectFindingFilter(label: string, option: string) {
      const trigger = '.mat-mdc-tab-body-active .filters app-compact-select button[aria-label^=' + JSON.stringify(label + ': ') + ']';
      await click('', trigger);

      const menuId = await waitFor(() => evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(trigger)});
        return button?.getAttribute('aria-expanded') === 'true' ? button.getAttribute('aria-controls') : null;
      })()`), `${label} menu opened`);

      await click(option, '[id=' + JSON.stringify(menuId) + '] [role="menuitemradio"]');
      await waitFor(() => evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(trigger)});
        return button?.getAttribute('aria-label') === ${JSON.stringify(label + ': ' + option)}
          && button.getAttribute('aria-expanded') === 'false' && !document.getElementById(${JSON.stringify(menuId)});
      })()`), `${label}: ${option} selected and menu closed`);
    }

    async function expectSettledTab(label: string) {
      await waitFor(async () => {
        const state = await evaluate(`(() => {
          const group = document.querySelector('app-benchmark-analysis mat-tab-group');
          const active = group?.querySelector('[role="tab"][aria-selected="true"]');
          return { label: active?.textContent?.trim(), moving: group?.getAnimations({ subtree: true }).some(animation => animation.pending || animation.playState === 'running') };
        })()`);

        return state.label === label && state.moving === false;
      }, `settled ${label} tab`);
    }

    async function expectSettledRecordingPair(expected?: { reference: string; test: string }) {
      return waitFor(async () => {
        const pair = await evaluate(`(() => {
          const dialog = document.querySelector('app-benchmark-selection-dialog');
          const container = dialog?.closest('.mat-mdc-dialog-container');
          if (!dialog || !container) return null;
          return {
            reference: dialog.querySelector('.role-card.reference .device-pill')?.textContent?.trim(),
            test: dialog.querySelector('.role-card.test .device-pill')?.textContent?.trim(),
            moving: container.getAnimations({ subtree: true }).some(animation => animation.pending || animation.playState === 'running'),
          };
        })()`);

        if (!pair?.reference || !pair.test || pair.moving) return null;

        if (expected && (pair.reference !== expected.reference || pair.test !== expected.test)) return null;

        return pair;
      }, expected ? 'settled swapped recording pair' : 'settled recording selector');
    }

    async function swapRecordingPair() {
      const pair = await expectSettledRecordingPair();
      await click('swap_horiz', 'app-benchmark-selection-dialog button[aria-label="Swap reference and test activities"]');
      await expectSettledRecordingPair({ reference: pair.test, test: pair.reference });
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
          const owner = badge.closest('button, a, app-page-header');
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
        const content = document.querySelector('app-benchmark-workspace .benchmark-workspace');
        return document.documentElement.scrollWidth <= window.innerWidth && (!content || content.scrollWidth <= content.clientWidth + 1);
      })()`), 'no horizontal overflow outside intended scroll containers');
      await expectBetaLabels();
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: new URL('user/synthetic-owner/event/synthetic-comparison/benchmark', url).href });
    await waitFor(() => evaluate(`document.body.innerText.includes('No saved report')`), 'direct benchmark route before a saved report');
    expect(await evaluate(`document.body.dataset.generations`)).toBe('0');
    await click('Event details', 'a');
    await waitFor(() => evaluate(`!!document.querySelector('.event-ai-analysis-desktop button')`), 'direct event-details action');
    await expectBetaLabels();
    await screenshot('01-event-details-desktop');
    await click('analytics', 'button.benchmark-btn');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-selection-dialog')`), 'benchmark selection');
    expect(await evaluate(`Array.from(document.querySelectorAll('app-benchmark-selection-dialog .activity-name'), node => node.textContent.trim())`)).toEqual(['Running', 'Device Bravo', 'Device Charlie', 'Device Delta']);
    await screenshot('02-existing-benchmark-entry');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
    await expectCompactLayout();
    await screenshot('03-selection-phone');
    await expectSettledRecordingPair();
    await click('Run Benchmark', 'app-benchmark-selection-dialog mat-dialog-actions button');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark') && !!document.querySelector('app-benchmark-workspace app-benchmark-report')`), 'saved benchmark route');
    expect(await evaluate(`document.querySelector('app-benchmark-workspace app-page-header .qs-page-header__subtitle')?.textContent?.trim() || null`)).toBeNull();
    const pairURL = await evaluate(`location.href`);
    expect(await evaluate(`({ reference: new URLSearchParams(location.search).get('reference'), test: new URLSearchParams(location.search).get('test') })`)).toEqual({ reference: 'device-1', test: 'device-2' });
    await expectCompactLayout();
    expect(await evaluate(`(() => [...document.querySelectorAll('.at-a-glance-label, .at-a-glance-value, .at-a-glance-detail')].every(el => el.scrollWidth <= el.clientWidth + 1))()`)).toBe(true);
    expect(await evaluate(`document.body.dataset.reportViews`)).toBe('1');
    await waitFor(() => evaluate(`!document.querySelector('mat-snack-bar-container')`), 'benchmark confirmation dismissed');
    await screenshot('03a-pair-report-phone');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    await screenshot('03a-pair-report-desktop');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
    await click('Choose recordings');
    await swapRecordingPair();
    await evaluate(`document.body.dataset.pausePairSave = 'true'`);
    await click('Run Benchmark', 'app-benchmark-selection-dialog mat-dialog-actions button');
    await finishStage('pair-save', 'Comparing recordings…', '03b-pair-loading-phone');
    await waitFor(() => evaluate(`new URLSearchParams(location.search).get('reference') === 'device-2' && !!document.querySelector('app-benchmark-workspace app-benchmark-report')`), 'rerun opens the reversed ordered pair');
    expect(await evaluate(`new URLSearchParams(location.search).get('test')`)).toBe('device-1');
    expect(await evaluate(`document.body.dataset.reportViews`)).toBe('2');
    await click('Device Bravo / Device Alpha', 'app-compact-select button');
    await click('Device Alpha / Device Bravo', '[role="menuitemradio"]');
    await waitFor(async () => (await evaluate(`location.href`)) === pairURL, 'selecting an existing report restores the original pair URL');
    await waitFor(() => evaluate(`document.body.dataset.reportViews === '3'`), 'one view recorded for each selected report');
    await send('Page.reload');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-workspace app-benchmark-report')`), 'saved pair after refresh');
    expect(await evaluate(`location.href`)).toBe(pairURL);
    const readsBeforeTab = await evaluate(`document.body.dataset.reportEventReads`);
    expect(await evaluate(`document.body.dataset.reportViews`)).toBe('1');
    await click('AI analysis', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark/analysis')`), 'analysis route');
    await finishStage('load', 'Loading saved analysis…', '03b-loading-phone');
    await waitFor(() => evaluate(`document.body.innerText.includes('4 recordings')`), 'AI configuration from report');
    await expectCompactLayout();
    expect(await evaluate(`document.body.dataset.reportEventReads`)).toBe(readsBeforeTab);
    expect(await evaluate(`document.body.dataset.reportViews`)).toBe('1');
    await evaluate(`history.back()`);
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark') && !!document.querySelector('app-benchmark-report')`), 'browser Back restores benchmark route');
    expect(await evaluate(`location.href`)).toBe(pairURL);
    expect(await evaluate(`document.body.dataset.reportEventReads`)).toBe(readsBeforeTab);
    expect(await evaluate(`document.body.dataset.reportViews`)).toBe('2');
    await click('Event details', 'a');
    await waitFor(() => evaluate(`location.pathname.endsWith('/event/synthetic-comparison') && !document.querySelector('app-benchmark-workspace')`), 'event details reopened');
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
    const priorGenerationCount = await evaluate('document.body.dataset.modelGenerations');
    await click('Prepare comparison evidence');
    await finishStage('free-prepare', 'Preparing comparison evidence…');
    await waitFor(() => evaluate("document.body.innerText.includes('Evidence available through MCP')"), 'saved free comparison evidence');
    expect(await evaluate('document.body.dataset.modelGenerations')).toBe(priorGenerationCount);
    await screenshot('05a-free-evidence-phone');
    await evaluate("document.body.dataset.benchmarkEvidenceSourceChanged = 'true'");
    await click('Event details', 'a');
    await waitFor(() => evaluate(`location.pathname.endsWith('/event/synthetic-comparison')`), 'return to comparison details');
    await click('AI analysis', '.event-ai-analysis-mobile button');
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate("document.body.innerText.includes('Historical evidence; refresh to compare current recordings')"), 'same-revision source change is historical');
    expect(await evaluate("document.body.innerText.includes('Evidence available through MCP')")).toBe(false);
    await click('Prepare comparison evidence');
    await finishStage('free-prepare', 'Preparing comparison evidence…');
    await waitFor(() => evaluate("document.body.innerText.includes('Evidence available through MCP')"), 'refreshed source evidence is current');
    expect(await evaluate('document.body.dataset.modelGenerations')).toBe(priorGenerationCount);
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
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary')`), 'AI analysis result');
    await expectCompactLayout();
    await screenshot('06-overview-phone');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis')?.innerText.includes('Measurements') && !!document.querySelector('app-event-card-chart-panel canvas')`), 'linked finding chart');
    expect(await evaluate(`ng.getComponent(document.querySelector('app-benchmark-analysis')).chartDomain()`)).toEqual({ start: 240, end: 300 });
    await expectCompactLayout();
    await screenshot('07-findings-phone');
    await expectSettledTab('Findings');

    for (let selection = 0; selection < 3; selection++) {
      try {
        if (selection > 0) {
          await selectFindingFilter('Metric', 'All metrics');
          await selectFindingFilter('Finding type', 'All findings');
        }

        await selectFindingFilter('Metric', 'Heart Rate');
        await waitFor(() => evaluate(`!!document.querySelector('.mat-mdc-tab-body-active .filters button[aria-label="Metric: Heart Rate"]') && !document.querySelector('[role="menuitemradio"]')`), 'metric selection applied and menu closed');
        await selectFindingFilter('Finding type', 'Agreement');
        await waitFor(() => evaluate(`!!document.querySelector('.mat-mdc-tab-body-active .filters button[aria-label="Metric: Heart Rate"]') && !!document.querySelector('.mat-mdc-tab-body-active .filters button[aria-label="Finding type: Agreement"]') && !document.querySelector('[role="menuitemradio"]')`), 'both restrictive filters applied');
      } catch (error) {
        const state = await evaluate(`({ filters: [...document.querySelectorAll('.mat-mdc-tab-body-active .filters app-compact-select button')].map(button => ({ label: button.getAttribute('aria-label'), expanded: button.getAttribute('aria-expanded') })), options: [...document.querySelectorAll('[role="menuitemradio"]')].map(button => ({ label: button.textContent.trim(), selected: button.getAttribute('aria-checked') })) })`)
          .catch(diagnosticError => ({ unavailable: String(diagnosticError) }));

        throw new Error('Finding filter state: ' + JSON.stringify(state), { cause: error });
      }
    }

    const filteredCount = await evaluate(`document.querySelectorAll('.mat-mdc-tab-body-active .library-scroll .finding-row').length`);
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
    await waitFor(() => evaluate(`document.body.dataset.copied?.includes('Measurement') || document.body.dataset.copied?.includes('Measurements')`), 'verified report copied');
    expect(await evaluate(`document.body.dataset.generations`)).toBe('1');
    await screenshot('09-report-phone');
    await click('Event details', 'a');
    await waitFor(() => evaluate(`!document.querySelector('app-benchmark-analysis') && document.querySelector('.event-ai-analysis-mobile button').textContent.includes('View AI analysis')`), 'saved action label');
    await expectCompactLayout();
    await screenshot('10-saved-phone');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate(`document.body.classList.add('dark-theme')`);
    await screenshot('10a-saved-dark-event-phone');
    await click('View AI analysis', '.event-ai-analysis-mobile button');
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary')`), 'saved analysis reopened without generation');
    expect(await evaluate(`document.body.dataset.generations`)).toBe('1');
    await expectCompactLayout();
    await screenshot('11-saved-dark-phone');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-analysis .busy-status')`), 'saved chart pending');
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
    await waitFor(() => evaluate(`document.body.dataset.analysisStage === 'generate' && document.body.innerText.includes('Generating AI analysis…')`), 'regeneration pending');
    const pendingRequestId = await evaluate(`document.body.dataset.benchmarkRequestId`);
    await click('Benchmark', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark') && !!document.querySelector('app-benchmark-report') && !document.querySelector('app-benchmark-analysis')?.getClientRects().length`), 'benchmark visible during AI generation');
    await click('AI analysis', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark/analysis') && document.body.innerText.includes('Generating AI analysis…')`), 'same generation after switching tabs');
    expect(await evaluate(`document.body.dataset.benchmarkRequestId`)).toBe(pendingRequestId);
    await finishStage('generate', 'Generating AI analysis…', undefined, 'lost-response');
    await waitFor(() => evaluate(`document.body.innerText.includes('Check analysis status') && !!document.querySelector('.inline-status')`), 'saved generation can be checked safely');
    const requestId = await evaluate(`document.body.dataset.benchmarkRequestId`);
    expect(await evaluate(`document.body.dataset.savedRequestId`)).toBe(requestId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('2');
    expect(requestId).toBe(pendingRequestId);
    await click('Benchmark', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark') && !!document.querySelector('app-benchmark-report')`), 'benchmark visible after a lost response');
    const readsBeforeBenchmarkRefresh = Number(await evaluate(`document.body.dataset.reportEventReads`));
    await click('Choose recordings');
    await swapRecordingPair();
    await evaluate(`document.body.dataset.pausePairSave = 'true'`);
    await click('Run Benchmark', 'app-benchmark-selection-dialog mat-dialog-actions button');
    await finishStage('pair-save', 'Comparing recordings…');
    await waitFor(() => evaluate(`Number(document.body.dataset.reportEventReads) > ${readsBeforeBenchmarkRefresh} && !!document.querySelector('app-benchmark-report') && !document.querySelector('.workspace-loading')`), 'benchmark refreshed while AI request is recoverable');
    await click('AI analysis', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Check analysis status')`), 'recoverable request survives tab switch');
    await click('Check analysis status');
    await finishStage('generate', 'Checking analysis status…', '12a-checking-dark-phone');
    await waitFor(() => evaluate(`document.body.dataset.generations === '3' && document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary') && !document.querySelector('.busy-status')`), 'explicit regeneration recovered');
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
    await waitFor(() => evaluate(`document.body.innerText.includes('18 Assistant credits remaining')`), 'failed generation and terminal replay used no credits');
    await screenshot('12b-terminal-receipt-phone');
    await click('Generate again');
    await finishStage('prepare', 'Preparing recordings…');
    await finishStage('generate', 'Generating AI analysis…');
    await waitFor(() => evaluate(`document.body.dataset.generations === '6' && document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary') && !document.querySelector('.busy-status')`), 'explicit fresh generation completed');
    expect(await evaluate(`document.body.dataset.benchmarkRequestId`)).not.toBe(terminalId);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('4');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.body.classList.remove('dark-theme')`);
    await expectCompactLayout();
    await screenshot('13-overview-desktop');
    await click('Findings', '[role="tab"]');
    await waitFor(() => evaluate(`!!document.querySelector('app-event-card-chart-panel canvas')`), 'desktop finding chart');
    await evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    await screenshot('13a-findings-desktop');
    await click('Metrics', '[role="tab"]');
    await expectSettledTab('Metrics');
    await click('Distance', '.mat-mdc-tab-body-active app-compact-select button');
    await click('Heart Rate', '[role="menuitemradio"]');
    await waitFor(() => evaluate(`document.body.innerText.includes('Findings for Heart Rate') && !!document.querySelector('.matrix-scroll') && !!document.querySelector('app-event-card-chart-panel canvas')`), 'selected desktop heart rate metric');
    await evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    await screenshot('13b-metrics-desktop');
    await click('Report', '[role="tab"]');
    await evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    await screenshot('13c-report-desktop');
    await click('Benchmark', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`location.pathname.endsWith('/benchmark') && !!document.querySelector('app-benchmark-report')`), 'benchmark before an external recording change');
    const beforeRevisionRefresh = Number(await evaluate(`document.body.dataset.reportEventReads`));
    await click('Choose recordings');
    await expectSettledRecordingPair();
    await evaluate(`document.body.dataset.advanceSourceRevision = 'true'`);
    await click('Run Benchmark', 'app-benchmark-selection-dialog mat-dialog-actions button');
    await waitFor(() => evaluate(`Number(document.body.dataset.reportEventReads) > ${beforeRevisionRefresh} && !!document.querySelector('app-benchmark-report') && !document.querySelector('.workspace-loading')`), 'new recording revision confirmed by benchmark refresh');
    await click('AI analysis', 'a[mat-tab-link]');
    await waitFor(() => evaluate(`document.body.innerText.includes('The recordings have changed.')`), 'retained AI result becomes historical');
    await click('Findings', '[role="tab"]');
    await expectSettledTab('Findings');
    expect(await evaluate(`!document.querySelector('app-benchmark-analysis app-event-card-chart-panel')`)).toBe(true);
    await click('Report', '[role="tab"]');
    await click('Copy report');
    expect(await evaluate(`document.body.dataset.copied.startsWith('Historical AI benchmark analysis')`)).toBe(true);
    const savedURL = await evaluate(`location.href`);
    await send('Page.reload');
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary')`), 'saved analysis after direct reload');
    expect(await evaluate(`location.href`)).toBe(savedURL);
    expect(await evaluate(`document.body.dataset.generations`)).toBe('6');
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('4');
    await click('Event details', 'a');
    await waitFor(() => evaluate(`!document.querySelector('app-benchmark-analysis') && document.querySelector('.event-ai-analysis-desktop button').textContent.includes('View AI analysis')`), 'saved desktop action');
    await expectCompactLayout();
    await screenshot('14-saved-desktop');
    await send('Page.navigate', { url: new URL('user/synthetic-owner/event/synthetic-comparison/benchmark?reference=device-1&test=device-2&missing=1', url).href });
    await waitFor(() => evaluate(`!!document.querySelector('app-benchmark-report')`), 'saved numeric report remains visible after a recording disappears');
    expect(await evaluate(`!document.querySelector('.report-actions button:first-child')?.textContent?.includes('Choose recordings')`)).toBe(true);
    await send('Page.navigate', { url: new URL('user/synthetic-owner/event/synthetic-comparison/benchmark/analysis?missing=1', url).href });
    await finishStage('load', 'Loading saved analysis…');
    await waitFor(() => evaluate(`document.body.innerText.includes('The recordings have changed.') && document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary')`), 'saved AI report remains visible when recordings changed');
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('4');
    await send('Page.navigate', { url: new URL('user/other-owner/event/synthetic-comparison/benchmark/analysis', url).href });
    await waitFor(() => evaluate(`document.body.innerText.includes('Open a comparison from your own account.')`), 'another owner cannot open AI analysis');
    expect(await evaluate(`document.body.dataset.reportEventReads ?? null`)).toBeNull();
    expect(await evaluate(`document.querySelector('app-benchmark-analysis') === null`)).toBe(true);
    await send('Page.navigate', { url: new URL('user/other-owner/event/synthetic-comparison/benchmark', url).href });
    await waitFor(() => evaluate(`document.body.innerText.includes('Open a comparison from your own account.')`), 'another owner cannot open benchmark report');
    expect(await evaluate(`document.body.dataset.reportEventReads ?? null`)).toBeNull();
    expect(await evaluate(`document.querySelector('app-benchmark-report') === null`)).toBe(true);
  }, { spaRoutes: true });
}, 120_000);


it('returns from analysis and benchmark routes to their comparison before the list, including Android Back and reload', async () => {
  await withAngularBrowser(new URL('./benchmark-analysis.browser.ts', import.meta.url), 'app-benchmark-browser', async ({ send, evaluate, url }) => {
    const eventPath = '/user/synthetic-owner/event/synthetic-comparison';
    const reportPath = eventPath + '/benchmark';
    const analysisPath = reportPath + '/analysis';
    const listPath = '/activities';

    async function expectRoute(path: string) {
      const selector = path === listPath ? 'app-benchmark-browser-list'
        : path === eventPath ? 'app-benchmark-browser-event' : 'app-benchmark-workspace';

      await waitFor(() => evaluate(`location.pathname === ${JSON.stringify(path)} && !!document.querySelector(${JSON.stringify(selector)})`), `route ${path}`);
    }

    async function waitForNewDocument(previousOrigin: number) {
      await waitFor(() => evaluate(`performance.timeOrigin !== ${previousOrigin} && document.readyState === 'complete'`), 'new document');
    }

    async function navigateFresh(path: string) {
      const previousOrigin = await evaluate('performance.timeOrigin');
      await send('Page.navigate', { url: new URL(path.slice(1), url).href });
      await waitForNewDocument(previousOrigin);
      await expectRoute(path);
    }

    async function click(selector: string) {
      const target = await waitFor(() => evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return null;
        element.scrollIntoView({ block: 'center', behavior: 'instant' });
        const bounds = element.getBoundingClientRect();
        return bounds.width && bounds.height ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } : null;
      })()`), selector);

      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...target, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...target, button: 'left', clickCount: 1 });
    }

    async function androidBack() {
      // Match the native committed Back callback: give the overlay the first opportunity to consume it.
      const unhandled = await evaluate(`window.dispatchEvent(new Event('qs-android-back', { cancelable: true }))`);

      if (!unhandled) return;

      // Cross-document Back can destroy the execution context before Chrome acknowledges history.back().
      // Every caller checks the resulting route or overlay before continuing.
      try {
        await evaluate('history.back()');
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Inspected target navigated or closed') throw error;
      }
    }

    async function loadAnalysis() {
      await waitFor(() => evaluate(`document.body.dataset.analysisStage === 'load'`), 'initial analysis load');
      await evaluate(`document.dispatchEvent(new CustomEvent('benchmark-fixture-continue', { detail: 'ok' }))`);
      await waitFor(() => evaluate(`!!document.querySelector('.analysis-controls mat-select')`), 'analysis recording selector');
    }

    async function previousRoute(expected: string) {
      const history = await send('Page.getNavigationHistory');
      expect(new URL(history.entries[history.currentIndex - 1].url).pathname).toBe(expected);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigateFresh(listPath);
    await click('#open-event');
    await expectRoute(eventPath);
    await click('.event-ai-analysis-mobile button');
    await expectRoute(analysisPath);
    await loadAnalysis();
    await previousRoute(eventPath);
    await click('.analysis-controls mat-select');
    await waitFor(() => evaluate(`!!document.querySelector('[role="listbox"]')`), 'Android recording overlay');
    await androidBack();
    await waitFor(() => evaluate(`!document.querySelector('[role="listbox"]')`), 'Android Back dismisses overlay');
    await expectRoute(analysisPath);
    await androidBack();
    await expectRoute(eventPath);
    await androidBack();
    await expectRoute(listPath);

    // A slow activated shortcut must retain its event parent even after transient activation expires.
    await evaluate(`document.body.dataset.delayReportNavigation = 'true'`);
    await click('#open-analysis');
    await expectRoute(analysisPath);
    expect(await evaluate('document.body.dataset.reportActivationStarted')).toBe('true');
    expect(await evaluate('document.body.dataset.reportActivationFinished')).toBe('false');
    await loadAnalysis();
    await previousRoute(eventPath);
    await click('a[mat-tab-link]:first-child');
    await expectRoute(reportPath);
    await androidBack();
    await expectRoute(analysisPath);
    await click('a[mat-tab-link]:first-child');
    await expectRoute(reportPath);
    await click('a[mat-tab-link]:last-child');
    await expectRoute(analysisPath);
    await click('app-page-header a[pageHeaderContext]');
    await expectRoute(eventPath);
    await androidBack();
    await expectRoute(listPath);

    // A direct link loads a fresh document. Without user activation its real referring entry must
    // remain the immediate predecessor, so Chromium's browser UI has no injected entry to skip.
    await navigateFresh(listPath);
    const referrer = await send('Page.getNavigationHistory');
    await navigateFresh(analysisPath);
    await loadAnalysis();
    expect(await evaluate('navigator.userActivation.hasBeenActive')).toBe(false);
    await previousRoute(listPath);
    const beforeReload = await send('Page.getNavigationHistory');
    expect(beforeReload.currentIndex).toBe(referrer.currentIndex + 1);
    const beforeReloadOrigin = await evaluate('performance.timeOrigin');
    await send('Page.reload');
    await waitForNewDocument(beforeReloadOrigin);
    await loadAnalysis();
    expect(await evaluate('navigator.userActivation.hasBeenActive')).toBe(false);
    await previousRoute(listPath);
    const afterReload = await send('Page.getNavigationHistory');
    expect(afterReload.currentIndex).toBe(beforeReload.currentIndex);
    await androidBack();
    await expectRoute(listPath);

    // A programmatic, unactivated shortcut also preserves the real referring entry.
    await navigateFresh(listPath);
    await waitFor(() => evaluate(`!!document.querySelector('#open-analysis')`), 'fresh comparison list');
    expect(await evaluate('navigator.userActivation.hasBeenActive')).toBe(false);
    await evaluate(`document.querySelector('#open-analysis').click()`);
    await expectRoute(analysisPath);
    await loadAnalysis();
    await previousRoute(listPath);
    await androidBack();
    await expectRoute(listPath);

    // Event details remains a direct parent action from a fresh link even after viewing both tabs.
    await navigateFresh(analysisPath);
    await loadAnalysis();
    await click('a[mat-tab-link]:first-child');
    await expectRoute(reportPath);
    await click('a[mat-tab-link]:last-child');
    await expectRoute(analysisPath);
    await click('app-page-header a[pageHeaderContext]');
    await expectRoute(eventPath);
    await androidBack();
    await expectRoute(listPath);
    expect(await evaluate('document.body.dataset.generations')).toBe('0');
  }, { spaRoutes: true });
}, 90_000);

it.each([false, true])('keeps a saved analysis historical and readable after a same-revision source replacement (bound report: %s)', async manifestBound => {
  await withAngularBrowser(new URL('./benchmark-analysis.browser.ts', import.meta.url), 'app-benchmark-browser', async ({ send, evaluate, url }) => {
    async function continueStage(stage: string) {
      await waitFor(() => evaluate(`document.body.dataset.analysisStage === ${JSON.stringify(stage)}`), stage);
      await evaluate(`document.dispatchEvent(new CustomEvent('benchmark-fixture-continue', { detail: 'ok' }))`);
    }

    async function clickText(text: string, selector: string) {
      await waitFor(() => evaluate(`(() => {
        const control = [...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent?.includes(${JSON.stringify(text)}) && !item.disabled);
        if (!control) return false;
        control.click();
        return true;
      })()`), text);
    }

    async function openTab(label: string) {
      await clickText(label, 'app-benchmark-analysis [role="tab"]');
      await waitFor(() => evaluate(`(() => {
        const group = document.querySelector('app-benchmark-analysis mat-tab-group');
        return group?.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim() === ${JSON.stringify(label)}
          && !group.getAnimations({ subtree: true }).some(animation => animation.pending || animation.playState === 'running');
      })()`), `${label} tab`);
    }

    await send('Page.navigate', { url: new URL('user/synthetic-owner/event/synthetic-comparison/benchmark/analysis', url).href });
    await continueStage('load');
    await clickText('Generate AI analysis', 'app-benchmark-analysis button');
    await continueStage('prepare');
    await continueStage('generate');
    await waitFor(() => evaluate(`document.querySelector('app-benchmark-analysis')?.innerText.includes('Summary')`), 'saved synthetic report');

    const before = await evaluate(`(() => {
      const report = JSON.parse(sessionStorage.getItem('benchmark-fixture-analysis'));
      const original = { requestId: report.requestId, revision: report.sourceRevision, findings: report.evidence.findings.length, sourceDigest: report.sourceDigest };
      if (!${manifestBound}) delete report.sourceDigest;
      sessionStorage.setItem('benchmark-fixture-analysis', JSON.stringify(report));
      sessionStorage.setItem('benchmark-fixture-source-generation', '2');
      sessionStorage.setItem('benchmark-fixture-prepared-generation', '2');
      return original;
    })()`);

    expect(before.sourceDigest).toMatch(/^[a-f0-9]{64}$/);

    if (manifestBound) {
      // The persisted source has changed, but the open workspace has its original one-shot snapshot.
      expect(await evaluate(`(() => {
        const component = ng.getComponent(document.querySelector('app-benchmark-analysis'));
        return !component.stale() && component.data().event.originalFiles[0].generation === '1' && component.result().sourceRevision === ${before.revision};
      })()`)).toBe(true);
      await openTab('Report');
      await clickText('Copy report', 'app-benchmark-analysis button');
      await waitFor(() => evaluate(`document.body.dataset.copied?.startsWith('Historical AI benchmark analysis')`), 'open report revalidated before copy');
      expect(await evaluate(`document.body.dataset.reportCopyChecks`)).toBe('1');
      expect(await evaluate(`document.body.innerText.includes('The recordings have changed.')`)).toBe(true);
      expect(await evaluate(`document.body.dataset.analysisStage ?? null`)).toBeNull();
      expect(await evaluate(`document.querySelector('app-benchmark-analysis app-event-card-chart-panel') === null`)).toBe(true);
    }

    await send('Page.reload');
    await continueStage('load');
    const warning = manifestBound ? 'The recordings have changed.' : 'The source recordings for this saved analysis cannot be verified.';
    await waitFor(() => evaluate(`document.body.innerText.includes(${JSON.stringify(warning)})`), 'historical report source status');

    const reopened = await evaluate(`(() => {
      const component = ng.getComponent(document.querySelector('app-benchmark-analysis'));
      return { requestId: component.result().requestId, reportRevision: component.result().sourceRevision,
        eventRevision: component.data().event.benchmarkSourceRevision, generation: component.data().event.originalFiles[0].generation,
        findings: component.findings().length, stale: component.stale(), evidenceStatus: component.evidenceReadiness().status, sourceDigest: component.result().sourceDigest ?? null };
    })()`);

    expect(reopened).toEqual({ requestId: before.requestId, reportRevision: before.revision, eventRevision: before.revision,
      generation: '2', findings: before.findings, stale: true, evidenceStatus: 'current', sourceDigest: manifestBound ? before.sourceDigest : null });

    await openTab('Report');
    await clickText('Copy report', 'app-benchmark-analysis button');
    expect(await evaluate(`document.body.dataset.copied.startsWith('Historical AI benchmark analysis')`)).toBe(true);

    await openTab('Findings');
    expect(await evaluate(`document.querySelectorAll('.mat-mdc-tab-body-active .library-scroll .finding-row').length`)).toBe(before.findings);
    expect(await evaluate(`document.body.innerText.includes('Inspect the measured differences and relevant coverage.')`)).toBe(true);
    expect(await evaluate(`document.body.dataset.analysisStage ?? null`)).toBeNull();
    expect(await evaluate(`document.querySelector('app-benchmark-analysis app-event-card-chart-panel') === null`)).toBe(true);
    await openTab('Metrics');
    expect(await evaluate(`document.querySelectorAll('.mat-mdc-tab-body-active .device-table tbody tr').length`)).toBe(4);
    await clickText('', '.mat-mdc-tab-body-active app-compact-select button');
    await clickText('Heart Rate', '[role="menuitemradio"]');
    await waitFor(() => evaluate(`!!document.querySelector('.mat-mdc-tab-body-active .matrix-scroll')`), 'saved difference matrix');
    expect(await evaluate(`document.body.dataset.analysisStage ?? null`)).toBeNull();
    expect(await evaluate(`document.querySelector('app-benchmark-analysis app-event-card-chart-panel') === null`)).toBe(true);
    await openTab('Report');
    expect(await evaluate(`document.body.dataset.copied.startsWith('Historical AI benchmark analysis')`)).toBe(true);
    expect(await evaluate(`document.body.dataset.modelGenerations`)).toBe('1');
  }, { spaRoutes: true });
}, 120_000);
