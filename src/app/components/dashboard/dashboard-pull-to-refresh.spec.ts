import { describe, expect, it, vi } from 'vitest';
import { bindDashboardPullToRefresh } from './dashboard-pull-to-refresh';

function setup() {
  const scroller = document.createElement('div');
  const dashboard = scroller.appendChild(document.createElement('section'));
  const content = dashboard.appendChild(document.createElement('p'));
  const nested = dashboard.appendChild(document.createElement('div'));
  nested.style.overflowX = 'auto';
  const chart = dashboard.appendChild(document.createElement('canvas'));
  const button = dashboard.appendChild(document.createElement('button'));
  let enabled = true;
  const refresh = vi.fn();
  const unbind = bindDashboardPullToRefresh(scroller, dashboard, () => enabled, refresh);

  function touch(type: string, x: number, y: number, target: Element = content, count = 1) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const point = { identifier: 1, clientX: x, clientY: y };
    Object.defineProperties(event, {
      touches: { value: type === 'touchend' ? [] : Array(count).fill(point) },
      changedTouches: { value: [point] },
    });
    target.dispatchEvent(event);

    return event;
  }

  function pull(target: Element = content) {
    touch('touchstart', 10, 10, target);
    const move = touch('touchmove', 10, 95, target);
    touch('touchend', 10, 95, target);

    return move;
  }

  return { scroller, nested, chart, button, touch, pull, refresh, unbind, disable: () => { enabled = false; } };
}

describe('Dashboard pull to refresh', () => {
  it('claims a downward pull at the top and refreshes once on release', () => {
    const { touch, refresh } = setup();
    touch('touchstart', 10, 10);
    expect(touch('touchmove', 12, 100).defaultPrevented).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
    touch('touchend', 12, 100);
    touch('touchend', 12, 100);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(['short', 'horizontal', 'upward', 'multitouch', 'retreat', 'cancel', 'noncancelable'])(
    'does not refresh after a %s gesture', kind => {
      const { touch, refresh, scroller } = setup();
      touch('touchstart', 10, 10);

      if (kind === 'horizontal') expect(touch('touchmove', 90, 15).defaultPrevented).toBe(false);

      if (kind === 'upward') expect(touch('touchmove', 10, 0).defaultPrevented).toBe(false);

      if (kind === 'multitouch') touch('touchstart', 10, 30, undefined, 2);

      if (kind === 'cancel') touch('touchcancel', 10, 80);

      if (kind === 'noncancelable') scroller.dispatchEvent(new Event('touchmove'));
      touch('touchmove', 10, kind === 'short' ? 45 : 105);

      if (kind === 'retreat') touch('touchmove', 10, 30);
      touch('touchend', 10, kind === 'short' ? 45 : kind === 'retreat' ? 30 : 105);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it('does not claim touches from a nested scroller, chart, control, or outside the Dashboard', () => {
    const { scroller, nested, chart, button, pull, refresh } = setup();

    for (const target of [nested, chart, button, scroller]) expect(pull(target).defaultPrevented).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not start mid-scroll or commit after an overlay opens or the route tears down', () => {
    const { scroller, touch, pull, refresh, unbind, disable } = setup();
    scroller.scrollTop = 10;
    expect(pull().defaultPrevented).toBe(false);
    scroller.scrollTop = 0;
    touch('touchstart', 10, 10);
    touch('touchmove', 10, 100);
    disable();
    touch('touchend', 10, 100);
    unbind();
    expect(pull().defaultPrevented).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});
