import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { it } from 'vitest';
import { waitFor, withAngularBrowser } from '../../../../../tools/angular-browser-test.mjs';

const root = 'app-event-card-chart';
const panel = 'app-event-card-chart-panel';
const previous = 'app-event-card-chart-actions [aria-label="Previous zoom"]';

interface Range {
  start: number;
  end: number;
}

function sameRange(left: Range | null, right: Range | null): boolean {
  if (left === null || right === null) return left === right;
  return Math.abs(left.start - right.start) < 0.00001 && Math.abs(left.end - right.end) < 0.00001;
}

it('zooms with a mouse or a finger and restores linked ranges after Previous in Chrome', async () => {
  await withAngularBrowser(new URL('./event-card-chart.browser.ts', import.meta.url), root, async ({ send, evaluate, url, version }) => {
    const chart = `ng.getComponent(document.querySelector('${root}'))`;
    const range = (): Promise<Range | null> => evaluate(`${chart}.zoomRange`);
    const undoAvailable = () => evaluate(`document.querySelector('${previous}').getAttribute('aria-disabled') !== 'true'`);
    const width = (view: Range) => view.end - view.start;

    async function openCharts(mobile: boolean) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: mobile ? 320 : 1280, height: 980, mobile, deviceScaleFactor: 1,
      });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 2 });
      await send('Page.navigate', { url });
      await waitFor(() => evaluate(`(() => {
        if (!window.ng) return false;
        const chart = ${chart};
        const panels = [...document.querySelectorAll('${panel}')];
        return chart?.xDomain && !chart.isLoading && panels.length === 3
          && panels.every(panel => ng.getComponent(panel).chartHost.getChart());
      })()`), 'the zoom bar and both recorded metrics');
    }

    async function expectRange(expected: Range | null, label: string) {
      await waitFor(async () => sameRange(await range(), expected), label);
    }

    async function plotBounds() {
      return evaluate(`(() => {
        const panel = document.querySelector('${panel}:has(h3)');
        const surface = panel.querySelector('.event-chart-panel__chart');
        surface.scrollIntoView({ block: 'nearest' });
        const bounds = surface.getBoundingClientRect();
        const component = ng.getComponent(panel);
        const chart = component.chartHost.getChart();
        const visible = component.getVisibleXAxisRange();
        const left = chart.convertToPixel({ xAxisIndex: 0 }, visible.start);
        const right = chart.convertToPixel({ xAxisIndex: 0 }, visible.end);
        return { x: bounds.left + left, y: bounds.top + bounds.height * 0.42, width: right - left };
      })()`);
    }

    type Point = { x: number; y: number };

    function mouse(type: string, point: Point, dragging = false) {
      return send('Input.dispatchMouseEvent', {
        type, ...point,
        button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: type === 'mousePressed' || dragging ? 1 : 0,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      });
    }

    async function previousPosition(): Promise<Point> {
      return evaluate(`(() => {
        const button = document.querySelector('${previous}');
        button.scrollIntoView({ block: 'nearest' });
        const bounds = button.getBoundingClientRect();
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      })()`);
    }

    async function clickAt(point: Point) {
      await mouse('mouseMoved', point);
      await mouse('mousePressed', point);
      await mouse('mouseReleased', point);
    }

    async function undo() {
      await clickAt(await previousPosition());
    }

    async function brush(start: number, end: number) {
      const plot = await plotBounds();
      assert.ok(plot.width > 100, 'The viewport has room to draw a zoom');
      const point = (fraction: number) => ({ x: Math.round(plot.x + fraction * plot.width), y: Math.round(plot.y) });
      await mouse('mouseMoved', point(start));
      await mouse('mousePressed', point(start));
      for (let step = 1; step <= 8; step++) {
        await mouse('mouseMoved', point(start + (end - start) * step / 8), true);
        await delay(22);
      }
      await mouse('mouseReleased', point(end));
    }

    function touch(type: string, ...points: Point[]) {
      return send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(({ x, y }, index) => ({ x: Math.round(x), y: Math.round(y), id: index + 1 })),
      });
    }

    async function startPanFromZoom() {
      await openCharts(true);
      const plot = await plotBounds();
      const pinchPoints = (spread: number): [Point, Point] => [
        { x: plot.x + plot.width * (0.5 - spread), y: plot.y },
        { x: plot.x + plot.width * (0.5 + spread), y: plot.y },
      ];
      await touch('touchStart', ...pinchPoints(0.16));
      await touch('touchMove', ...pinchPoints(0.22));
      await touch('touchMove', ...pinchPoints(0.29));
      await touch('touchEnd');
      const beforePan = await waitFor(async () => await undoAvailable() && await range(), 'a zoom from the completed pinch');
      const zoomed = await plotBounds();
      const x = zoomed.x + zoomed.width * 0.28;
      const right = zoomed.x + zoomed.width * 0.73;
      const y = zoomed.y;
      await touch('touchStart', { x, y });
      await touch('touchMove', { x: x + 20, y });
      await touch('touchMove', { x: x + 34, y });
      await waitFor(async () => {
        const panned = await range();
        return panned !== null && panned.start < beforePan.start;
      }, 'the one-finger pan to shift the view');
      return { beforePan, x, right, y };
    }

    await openCharts(false);
    await brush(0.13, 0.87);
    const wide = await waitFor(async () => await undoAvailable() && await range(), 'the first brush to create a zoom');
    const button = await previousPosition();
    await evaluate(`document.querySelector('${previous}').addEventListener('click', event => {
      window.previousClick = { trusted: event.isTrusted, range: ${chart}.zoomRange };
    }, { capture: true, once: true })`);
    await brush(0.28, 0.71);
    await clickAt(button);
    const click = await evaluate('window.previousClick');
    assert.ok(click?.trusted && click.range.start > wide.start && click.range.end < wide.end, 'Previous was clicked on the narrower zoom');
    await expectRange(wide, 'immediate Previous to restore the wider zoom');
    await waitFor(async () => {
      const ranges: Range[] = await evaluate(`[...document.querySelectorAll('${panel}')]
        .map(panel => ng.getComponent(panel).getVisibleXAxisRange())`);
      return ranges.length === 3 && ranges.every(view => sameRange(view, wide));
    }, 'all chart panels to show the restored range');

    await openCharts(true);
    const fullPlot = await plotBounds();
    const start = { x: fullPlot.x + fullPlot.width * 0.2, y: fullPlot.y };
    const end = { x: fullPlot.x + fullPlot.width * 0.8, y: fullPlot.y };
    await touch('touchStart', start);
    await touch('touchMove', { x: (start.x + end.x) / 2, y: start.y });
    await touch('touchMove', end);
    assert.equal(await range(), null, 'The first drag only previews its range until release');
    await touch('touchEnd');
    const dragZoom = await waitFor(async () => await undoAvailable() && await range(), 'the first mobile drag to zoom');
    await waitFor(async () => {
      const ranges: Range[] = await evaluate(`[...document.querySelectorAll('${panel}')]
        .map(panel => ng.getComponent(panel).getVisibleXAxisRange())`);
      return ranges.length === 3 && ranges.every(view => sameRange(view, dragZoom));
    }, 'all chart panels to show the first mobile zoom');
    await undo();
    await expectRange(null, 'Previous to restore the full view after the first mobile drag');

    const canceled = await startPanFromZoom();
    await touch('touchCancel');
    assert.ok((await range())!.start < canceled.beforePan.start, 'The interrupted pan stays visible');
    await undo();
    await expectRange(canceled.beforePan, 'Previous to restore the view before the canceled pan');

    const handoff = await startPanFromZoom();
    await touch('touchStart', { x: handoff.x + 34, y: handoff.y }, { x: handoff.right, y: handoff.y });
    await touch('touchMove', { x: handoff.x + 10, y: handoff.y }, { x: handoff.right + 20, y: handoff.y });
    await touch('touchEnd');
    await waitFor(async () => {
      const pinched = await range();
      return pinched !== null && width(pinched) < width(handoff.beforePan);
    }, 'the second finger to narrow the range');
    await undo();
    const panned = await range();
    assert.ok(panned && panned.start < handoff.beforePan.start);
    assert.ok(Math.abs(width(panned) - width(handoff.beforePan)) < 0.00001, 'Previous first restores the panned view');
    await undo();
    await expectRange(handoff.beforePan, 'second Previous to restore the pre-pan view');
    console.info(`${version} verified desktop and mobile drag zoom, immediate Previous, and interrupted touch pans`);
  });
}, 180000);
