const REFRESH_DISTANCE = 72;

const EXCLUDED_TARGETS = [
  'button', 'a', 'input', 'textarea', 'select', 'label', 'canvas', 'svg', '[contenteditable]',
  '[role="button"]', '[role="slider"]', '[cdkDragHandle]', '[data-dashboard-no-pull]',
  'app-tile-chart', 'app-tile-map', 'app-activity-calendar-tile',
].join(',');

function allowsPull(scroller: HTMLElement, dashboard: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !dashboard.contains(target)) return false;

  for (let element: Element | null = target; element && element !== scroller; element = element.parentElement) {
    if (element.matches(EXCLUDED_TARGETS)) return false;
    const { overflowX, overflowY } = getComputedStyle(element);

    if (/^(auto|scroll)$/.test(overflowX) || /^(auto|scroll)$/.test(overflowY)) return false;
  }

  return true;
}

export function bindDashboardPullToRefresh(
  scroller: HTMLElement, dashboard: HTMLElement, enabled: () => boolean, refresh: () => void,
): () => void {
  let start: Touch | null = null;
  let claimed = false;
  const reset = () => { start = null; claimed = false; };
  const available = () => scroller.scrollTop <= 0 && enabled();
  const downwards = (touch: Touch, origin: Touch) => touch.clientY - origin.clientY > Math.abs(touch.clientX - origin.clientX);

  const onStart = (event: TouchEvent) => {
    reset();

    if (event.touches.length === 1 && available() && allowsPull(scroller, dashboard, event.target)) {
      start = event.touches[0];
    }
  };

  const onMove = (event: TouchEvent) => {
    if (!start) return;
    const touch = event.touches?.[0];

    if (!event.cancelable || event.defaultPrevented || !available() || event.touches?.length !== 1
      || touch?.identifier !== start.identifier || !downwards(touch, start)) {
      reset();

      return;
    }

    // Cancel only a qualifying downward move, before browser scroll takes over.
    event.preventDefault();
    claimed = true;
  };

  const onEnd = (event: TouchEvent) => {
    const touch = event.changedTouches[0];

    const accepted = claimed && start && event.touches.length === 0 && touch?.identifier === start.identifier
      && available() && downwards(touch, start) && touch.clientY - start.clientY >= REFRESH_DISTANCE;

    reset();

    if (accepted) refresh();
  };

  scroller.addEventListener('touchstart', onStart, { passive: true });
  scroller.addEventListener('touchmove', onMove, { passive: false });
  scroller.addEventListener('touchend', onEnd, { passive: true });
  scroller.addEventListener('touchcancel', reset, { passive: true });

  return () => {
    reset();
    scroller.removeEventListener('touchstart', onStart);
    scroller.removeEventListener('touchmove', onMove);
    scroller.removeEventListener('touchend', onEnd);
    scroller.removeEventListener('touchcancel', reset);
  };
}