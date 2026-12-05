import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { waitFor, withChrome } from '../chrome.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const fixture = relative(root, fileURLToPath(new URL('.', import.meta.url)));
const chartPanel = 'app-event-card-chart-panel';
const zoomBar = `${chartPanel}.event-chart-shell__zoom-bar`;
const metricPanel = `${chartPanel}:has(h3)`;
const previous = 'app-event-card-chart-actions [aria-label="Previous zoom"]';
const reset = 'app-event-card-chart-actions [aria-label="Reset zoom or selection"]';
const fullscreen = '.event-chart-panel--fullscreen';
const panelHeight = 900;

function equivalent(left, right) {
  if (left == null || right == null) return left === right;
  return Math.abs(left.start - right.start) < 0.00001 && Math.abs(left.end - right.end) < 0.00001;
}

async function verifyChartZoom({ send, evaluate, url, version, errors }) {
  const range = () => evaluate('window.zoomPilot.chart.zoomRange');
  const hasPrevious = (selector = previous) => evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    return !!button && button.getAttribute('aria-disabled') !== 'true' && !button.disabled;
  })()`);

  function expectRange(expected, description) {
    return waitFor(async () => equivalent(await range(), expected), description);
  }

  function mouse(type, { x, y }, dragging = false) {
    return send('Input.dispatchMouseEvent', {
      type, x, y,
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mousePressed' || dragging ? 1 : 0,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  }

  async function buttonCenter(selector) {
    return evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button) throw new Error('Missing button ' + ${JSON.stringify(selector)});
      button.scrollIntoView({ block: 'nearest' });
      const rect = button.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
  }

  async function clickAt(point) {
    await mouse('mouseMoved', point);
    await mouse('mousePressed', point);
    await mouse('mouseReleased', point);
  }

  async function click(selector) {
    await clickAt(await buttonCenter(selector));
  }

  function chartsReady() {
    return waitFor(() => evaluate(`(() => {
      const chart = window.zoomPilot?.chart;
      const panels = [...document.querySelectorAll(${JSON.stringify(chartPanel)})];
      return !!chart?.xDomain && !chart.isLoading && panels.length === 3
        && panels.every(panel => ng.getComponent(panel).chartHost.getChart());
    })()`), 'the overview and both metric charts');
  }

  async function openFixture(width, height, mobile, dark = false) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 2 });
    await send('Page.navigate', { url });
    await chartsReady();
    if (dark) await click('#switch-theme');
    await delay(180);
  }

  async function chartBounds(selector = metricPanel) {
    return evaluate(`(() => {
      const panel = document.querySelector(${JSON.stringify(selector)});
      const surface = panel.querySelector('.event-chart-panel__chart');
      surface.scrollIntoView({ block: 'nearest' });
      const bounds = surface.getBoundingClientRect();
      const component = ng.getComponent(panel);
      const chart = component.chartHost.getChart();
      const visible = component.getVisibleXAxisRange();
      const first = chart.convertToPixel({ xAxisIndex: 0 }, visible.start);
      const last = chart.convertToPixel({ xAxisIndex: 0 }, visible.end);
      return {
        left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height,
        plotLeft: bounds.left + first, plotWidth: last - first,
      };
    })()`);
  }

  async function mouseDrag(from, to, { pause = false, settle = true } = {}) {
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from);
    for (let step = 1; step <= 8; step++) {
      await mouse('mouseMoved', { x: from.x + (to.x - from.x) * step / 8, y: from.y }, true);
      await delay(pause && step === 4 ? 170 : 22);
    }
    await mouse('mouseReleased', to);
    if (settle) await delay(175);
  }

  async function brush(start, end, options) {
    const panel = await chartBounds();
    assert.ok(panel.plotWidth > 100, 'The plotted area has room for a brush gesture');
    const y = Math.round(panel.top + panel.height * 0.45);
    await mouseDrag(
      { x: Math.round(panel.plotLeft + panel.plotWidth * start), y },
      { x: Math.round(panel.plotLeft + panel.plotWidth * end), y },
      options,
    );
  }

  async function expectLinkedRange(expected, selector = chartPanel) {
    await waitFor(async () => {
      const { domain, ranges } = await evaluate(`({
        domain: window.zoomPilot.chart.xDomain,
        ranges: [...document.querySelectorAll(${JSON.stringify(selector)})].map(panel => ng.getComponent(panel).getVisibleXAxisRange()),
      })`);
      return ranges.length > 0 && ranges.every(view => equivalent(view, expected ?? domain));
    }, 'matching visible ranges across the linked charts');
  }

  function touch(type, ...touchPoints) {
    return send('Input.dispatchTouchEvent', {
      type,
      touchPoints: touchPoints.map(({ x, y }, index) => ({ x: Math.round(x), y: Math.round(y), id: index + 1 })),
    });
  }

  async function pinch(factor) {
    const panel = await chartBounds();
    const x = panel.plotLeft + panel.plotWidth / 2;
    const y = panel.top + panel.height * 0.4;
    const half = panel.plotWidth / 6;
    await touch('touchStart', { x: x - half, y }, { x: x + half, y });
    for (let step = 1; step <= 6; step++) {
      const spread = half * (1 + (factor - 1) * step / 6);
      await touch('touchMove', { x: x - spread, y }, { x: x + spread, y });
      await delay(step === 3 ? 150 : 28);
    }
    await touch('touchEnd');
    await delay(220);
  }

  async function touchDrag(x, y, endX) {
    await touch('touchStart', { x, y });
    for (let step = 1; step <= 7; step++) {
      await touch('touchMove', { x: x + (endX - x) * step / 7, y });
      await delay(step === 4 ? 150 : 28);
    }
    await touch('touchEnd');
    await delay(215);
  }

  async function expectPhoneToolbarFits() {
    const { viewport, scroll, buttons } = await evaluate(`(() => {
      const actions = document.querySelector('app-event-card-chart-actions');
      const buttons = [...actions.querySelectorAll(':scope > section button')].map(button => button.getBoundingClientRect().toJSON());
      return { viewport: innerWidth, scroll: document.documentElement.scrollWidth, buttons };
    })()`);
    assert.equal(viewport, 320);
    assert.equal(scroll, 320);
    assert.ok(buttons.length > 0 && buttons.every(button => button.left >= 0 && button.right <= viewport && button.width >= 24));
    assert.ok(buttons.every((button, index) => buttons.slice(index + 1).every(other =>
      button.right <= other.left || other.right <= button.left || button.bottom <= other.top || other.bottom <= button.top)));
  }

  async function desktopChecks() {
    await openFixture(1280, 980, false);
    assert.equal(await hasPrevious(), false);
    const initialFeedback = await evaluate('window.zoomPilot.selectionCount()');
    await click(previous);
    assert.equal(await range(), null, 'Disabled Previous leaves the full range alone');
    assert.equal(await evaluate('window.zoomPilot.selectionCount()'), initialFeedback);

    await brush(0.13, 0.87);
    const wide = await range();
    assert.ok(wide && wide.end - wide.start > 2000, 'First desktop brush creates a wide zoom');
    await expectLinkedRange(wide);
    assert.ok(await hasPrevious());

    const previousPosition = await buttonCenter(previous);
    await evaluate(`document.querySelector(${JSON.stringify(previous)}).addEventListener('click', event => {
      window.previousClick = { trusted: event.isTrusted, range: window.zoomPilot.chart.zoomRange };
    }, { capture: true, once: true })`);
    await brush(0.28, 0.71, { settle: false });
    await clickAt(previousPosition);
    const immediateClick = await evaluate('window.previousClick');
    assert.ok(immediateClick?.trusted, 'The quick Previous click came from browser pointer input');
    assert.ok(immediateClick.range?.start > wide.start && immediateClick.range.end < wide.end);
    await expectRange(wide, 'immediate Previous to restore the wider range');
    assert.ok(await hasPrevious(), 'The wider range has its own Previous step');
    await expectLinkedRange(wide);
    console.log('PASS  Immediate Previous after the second desktop brush');

    await brush(0.28, 0.71);
    const narrow = await range();
    assert.ok(narrow?.start > wide.start && narrow.end < wide.end);
    await expectLinkedRange(narrow);
    await click(`${metricPanel} [aria-label="Open panel fullscreen"]`);
    await waitFor(() => evaluate('!!document.fullscreenElement'), 'native fullscreen');
    const fullscreenPrevious = `${fullscreen} [aria-label="Previous zoom"]`;
    assert.ok(await hasPrevious(fullscreenPrevious));
    await click(fullscreenPrevious);
    await expectRange(wide, 'Previous in fullscreen to restore the wider range');
    await expectLinkedRange(wide, `${chartPanel}:has(${fullscreen})`);
    await click(`${fullscreen} [aria-label="Exit fullscreen"]`);
    await waitFor(() => evaluate('!document.fullscreenElement'), 'fullscreen exit');
    await expectLinkedRange(wide);

    await evaluate(`document.querySelector(${JSON.stringify(previous)}).focus()`);
    const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...space, text: ' ', unmodifiedText: ' ' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
    await expectRange(null, 'keyboard Previous to restore the full range');
    await expectLinkedRange(null);
    assert.equal(await hasPrevious(), false);
    assert.ok(await evaluate(`document.activeElement === document.querySelector(${JSON.stringify(previous)})`));
    console.log('PASS  Linked desktop charts, native fullscreen, keyboard Previous, empty history and retained focus');

    const slider = await chartBounds(zoomBar);
    const y = Math.round(slider.top + 22);
    await mouseDrag({ x: Math.round(slider.left + 16), y }, { x: Math.round(slider.left + slider.width / 4), y }, { pause: true });
    const sliderRange = await range();
    assert.ok(sliderRange?.start > 400 && await hasPrevious(), 'The desktop slider updates the shared range');
    await expectLinkedRange(sliderRange);
    await click(previous);
    await expectRange(null, 'one Previous step for a paused desktop slider drag');
    assert.equal(await hasPrevious(), false);

    await brush(0.2, 0.8);
    await click(reset);
    await expectRange(null, 'Reset to restore the full range');
    assert.equal(await hasPrevious(), false);

    await brush(0.2, 0.8);
    assert.ok(await hasPrevious());
    await click('#switch-event');
    await chartsReady();
    await expectRange(null, 'an activity change to clear the range');
    assert.equal(await hasPrevious(), false);

    await delay(240);
    await brush(0.2, 0.8);
    assert.ok(await hasPrevious());
    await click('button[aria-label="Chart options"]');
    await delay(220);
    await click('[aria-label="X axis: Duration"]');
    await waitFor(() => evaluate(`[...document.querySelectorAll('button[role=menuitemradio]')].some(button => button.textContent.includes('Distance'))`), 'the Distance axis option');
    await evaluate(`[...document.querySelectorAll('button[role=menuitemradio]')].find(button => button.textContent.includes('Distance')).id = 'fixture-distance'`);
    await delay(240);
    await click('#fixture-distance');
    await waitFor(() => evaluate('window.zoomPilot.chart.renderedXAxisType === "Distance"'), 'the Distance axis');
    await expectRange(null, 'an axis change to clear the range');
    assert.equal(await hasPrevious(), false);
    console.log('PASS  Desktop slider, full reset, and activity and axis changes');
  }

  async function phoneChecks() {
    for (const dark of [false, true]) {
      await openFixture(320, panelHeight, true, dark);
      await expectPhoneToolbarFits();
      assert.equal(await hasPrevious(), false);
      await pinch(1.7);
      const first = await range();
      assert.ok(first && await hasPrevious(), 'The first phone pinch adds a history step');
      await pinch(1.55);
      const second = await range();
      assert.ok(second?.start > first.start && second.end < first.end);
      await expectPhoneToolbarFits();
      await click(previous);
      await expectRange(first, 'phone Previous to restore the first pinch');
      await click(previous);
      await expectRange(null, 'second phone Previous to restore the full range');
      assert.equal(await hasPrevious(), false);
      await pinch(1.75);
      await click(reset);
      await expectRange(null, 'phone Reset to restore the full range');
      assert.equal(await hasPrevious(), false);
      console.log(`PASS  Phone pinch history, reset, and toolbar layout at 320 px (${dark ? 'dark' : 'light'})`);
    }

    const slider = await chartBounds(zoomBar);
    await touchDrag(slider.left + 16, slider.top + 21, slider.left + slider.width * 0.32);
    assert.ok((await range())?.start > 350 && await hasPrevious(), 'The phone slider updates the shared range');
    await click(previous);
    await expectRange(null, 'one Previous step for a phone slider drag');
    assert.equal(await hasPrevious(), false);

    await pinch(1.7);
    const beforePan = await range();
    const plot = await chartBounds();
    const x = plot.plotLeft + plot.plotWidth * 0.45;
    await touchDrag(x, plot.top + plot.height * 0.42, x + 35);
    assert.ok((await range())?.start < beforePan.start);
    await click(previous);
    await expectRange(beforePan, 'one Previous step for a phone pan');
    await click(previous);
    await expectRange(null, 'one preceding pinch step after undoing the pan');
    assert.equal(await hasPrevious(), false);
    console.log('PASS  Phone slider and pan history');
  }

  async function interruptedPanChecks() {
    await openFixture(320, panelHeight, true);
    await pinch(1.7);
    const beforeCancel = await range();
    const plot = await chartBounds();
    const x = plot.plotLeft + plot.plotWidth * 0.45;
    const y = plot.top + plot.height * 0.42;
    await touch('touchStart', { x, y });
    await touch('touchMove', { x: x + 18, y });
    await touch('touchMove', { x: x + 35, y });
    await waitFor(async () => (await range())?.start < beforeCancel.start, 'an active pan to shift the view');
    await touch('touchCancel');
    assert.ok((await range())?.start < beforeCancel.start, 'The canceled pan stays visible');
    await click(previous);
    await expectRange(beforeCancel, 'Previous to restore the view before the canceled pan');
    await click(previous);
    await expectRange(null, 'the pinch before the canceled pan');
    assert.equal(await hasPrevious(), false);
    console.log('PASS  Phone pan interrupted by touchcancel');

    await openFixture(320, panelHeight, true);
    await pinch(1.7);
    const beforeHandoff = await range();
    const metric = await chartBounds();
    const left = metric.plotLeft + metric.plotWidth * 0.28;
    const right = metric.plotLeft + metric.plotWidth * 0.73;
    const row = metric.top + metric.height * 0.42;
    await touch('touchStart', { x: left, y: row });
    await touch('touchMove', { x: left + 20, y: row });
    await touch('touchMove', { x: left + 34, y: row });
    await waitFor(async () => (await range())?.start < beforeHandoff.start, 'a one-finger pan before adding a second finger');
    await touch('touchStart', { x: left + 34, y: row }, { x: right, y: row });
    await touch('touchMove', { x: left + 10, y: row }, { x: right + 20, y: row });
    await touch('touchEnd');
    await waitFor(async () => {
      const current = await range();
      return current && current.end - current.start < beforeHandoff.end - beforeHandoff.start;
    }, 'the second finger to narrow the range');
    await click(previous);
    const panned = await range();
    assert.ok(panned?.start < beforeHandoff.start, 'Previous first restores the panned view');
    assert.ok(Math.abs((panned.end - panned.start) - (beforeHandoff.end - beforeHandoff.start)) < 0.00001);
    await click(previous);
    await expectRange(beforeHandoff, 'second Previous to restore the pre-pan view');
    await click(previous);
    await expectRange(null, 'third Previous to restore the full range');
    assert.equal(await hasPrevious(), false);
    console.log('PASS  Phone pan interrupted when a second finger starts a pinch');
  }

  console.log(`Activity chart browser checks on ${version}`);
  await desktopChecks();
  await phoneChecks();
  await interruptedPanChecks();
  assert.deepEqual(errors, [], 'Browser console and runtime errors');
}

const work = await mkdtemp(join(tmpdir(), 'qs-chart-zoom-'));
const build = join(work, 'site');
try {
  execFileSync(process.execPath, [
    join(root, 'node_modules/@angular/cli/bin/ng.js'),
    'build',
    '--browser', join(fixture, 'main.ts'),
    '--index', join(fixture, 'index.html'),
    '--ts-config', join(fixture, 'tsconfig.json'),
    '--output-path', build,
    '--source-map=false',
  ], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NG_CLI_ANALYTICS: 'false' },
  });

  await withChrome(join(build, 'browser'), join(work, 'profile'), async page => {
    try {
      await verifyChartZoom(page);
    } catch (error) {
      try {
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(work, 'failure.png'), Buffer.from(data, 'base64'));
      } catch {
        // Chrome may have already closed. Keep the original assertion or browser error.
      }
      if (page.errors.length) console.error(page.errors.join('\n'));
      throw error;
    }
  });
  await rm(work, { recursive: true, force: true });
} catch (error) {
  console.error(`Browser check artifacts retained at ${work}`);
  throw error;
}
