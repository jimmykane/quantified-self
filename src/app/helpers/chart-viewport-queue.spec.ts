import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartViewportQueue, chartViewportObserverOptions, shouldPreloadChartInBackground } from './chart-viewport-queue';

describe('chart viewport queue', () => {
  let callback: IntersectionObserverCallback;
  let frames: FrameRequestCallback[];
  let observer: { observe: ReturnType<typeof vi.fn>; unobserve: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    frames = [];
    observer = { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };

    const createObserver = vi.fn(function (handler: IntersectionObserverCallback) {
      callback = handler;

      return observer;
    });

    Object.assign(createObserver.prototype, observer);
    vi.stubGlobal('IntersectionObserver', createObserver);
    vi.stubGlobal('requestAnimationFrame', vi.fn(handler => { frames.push(handler);

      return frames.length; }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });
  const elements: HTMLElement[] = [];

  function attachedChart(): HTMLElement {
    const element = document.createElement('div');
    document.body.append(element); elements.push(element);

    return element;
  }

  afterEach(() => { vi.unstubAllGlobals(); elements.splice(0).forEach(element => element.remove()); });
  const entry = (target: HTMLElement, isIntersecting = true) => ({ target, isIntersecting } as IntersectionObserverEntry);
  const notify = (...entries: IntersectionObserverEntry[]) => callback(entries, observer as unknown as IntersectionObserver);

  it('waits for nearby plots, then starts only one per frame using one observer', async () => {
    const queue = new ChartViewportQueue();
    const firstElement = attachedChart();
    const secondElement = attachedChart();
    const first = queue.wait(firstElement); const second = queue.wait(secondElement);
    const firstReady = vi.fn(); const secondReady = vi.fn();
    void first.ready.then(firstReady); void second.ready.then(secondReady);
    expect(IntersectionObserver).toHaveBeenCalledTimes(1);
    expect(IntersectionObserver).toHaveBeenCalledWith(expect.any(Function), { root: null, rootMargin: '600px 0px' });
    expect(frames).toHaveLength(0);
    notify(entry(firstElement), entry(secondElement));
    frames.shift()!(0);
    await expect(first.ready).resolves.toBe(true);
    expect(secondReady).not.toHaveBeenCalled();
    frames.shift()!(16);
    await expect(second.ready).resolves.toBe(true);
    expect(firstReady).toHaveBeenCalledOnce();
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it('does not initialize charts scrolled past before their frame runs', async () => {
    const queue = new ChartViewportQueue();
    const element = attachedChart();
    const wait = queue.wait(element); const ready = vi.fn(); void wait.ready.then(ready);
    notify(entry(element)); notify(entry(element, false));
    frames.shift()!(0); await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    notify(entry(element)); frames.shift()!(16);
    await expect(wait.ready).resolves.toBe(true);
  });

  it('cancels destroyed charts and cleans up the final observer and frame', async () => {
    const queue = new ChartViewportQueue();
    const element = attachedChart();
    const wait = queue.wait(element);
    notify(entry(element)); wait.cancel(); wait.cancel();
    await expect(wait.ready).resolves.toBe(false);
    expect(observer.unobserve).toHaveBeenCalledExactlyOnceWith(element);
    expect(observer.disconnect).toHaveBeenCalledOnce();
    expect(cancelAnimationFrame).toHaveBeenCalledOnce();
    frames.shift()!(0);
    expect(frames).toHaveLength(0);
  });

  it('renders normally when viewport observation is unavailable or fails', async () => {
    const queue = new ChartViewportQueue();
    vi.stubGlobal('IntersectionObserver', undefined);
    await expect(queue.wait(attachedChart()).ready).resolves.toBe(true);
    const createObserver = vi.fn(function () { throw new Error('unsupported'); });
    Object.assign(createObserver.prototype, observer);
    vi.stubGlobal('IntersectionObserver', createObserver);
    await expect(queue.wait(attachedChart()).ready).resolves.toBe(true);
    expect(createObserver).toHaveBeenCalledOnce();
  });

  it('renders without constructing an incomplete observer', async () => {
    const createObserver = vi.fn(function () { return {}; });
    vi.stubGlobal('IntersectionObserver', createObserver);
    await expect(new ChartViewportQueue().wait(attachedChart()).ready).resolves.toBe(true);
    expect(createObserver).not.toHaveBeenCalled();
  });

  it.each(['missing', 'throwing'])('settles observe-failure fallback even with %s cleanup methods', async cleanup => {
    observer.observe.mockImplementation(() => { throw new Error('observe failed'); });

    if (cleanup === 'missing') {
      Object.defineProperties(observer, { unobserve: { value: undefined }, disconnect: { value: undefined } });
    } else {
      observer.unobserve.mockImplementation(() => { throw new Error('unobserve failed'); });
      observer.disconnect.mockImplementation(() => { throw new Error('disconnect failed'); });
    }

    const queue = new ChartViewportQueue();
    const first = queue.wait(attachedChart());
    await expect(first.ready).resolves.toBe(true);
    expect(() => first.cancel()).not.toThrow();
    await expect(queue.wait(attachedChart()).ready).resolves.toBe(true);
    expect(IntersectionObserver).toHaveBeenCalledTimes(2);
  });

  it('settles cancellation and removes the observer even when both cleanup methods throw', async () => {
    observer.unobserve.mockImplementation(() => { throw new Error('unobserve failed'); });
    observer.disconnect.mockImplementation(() => { throw new Error('disconnect failed'); });
    const queue = new ChartViewportQueue();
    const wait = queue.wait(attachedChart());
    expect(() => wait.cancel()).not.toThrow();
    await expect(wait.ready).resolves.toBe(false);
    expect(observer.disconnect).toHaveBeenCalledOnce();
    const retry = queue.wait(attachedChart());
    expect(IntersectionObserver).toHaveBeenCalledTimes(2);
    retry.cancel();
    await expect(retry.ready).resolves.toBe(false);
  });

  it('spreads rendering across frames after a shared cold library load completes', async () => {
    const queue = new ChartViewportQueue();
    let loaded: () => void;
    const loading = new Promise<void>(resolve => { loaded = resolve; });
    const prepare = vi.fn(() => loading);
    const firstElement = attachedChart();
    const secondElement = attachedChart();
    const first = queue.wait(firstElement, prepare); const second = queue.wait(secondElement, prepare);
    const secondReady = vi.fn(); void second.ready.then(secondReady);
    expect(prepare).not.toHaveBeenCalled();
    notify(entry(firstElement), entry(secondElement));
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    expect(frames).toHaveLength(0);
    loaded!();
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    frames.shift()!(0);
    await expect(first.ready).resolves.toBe(true);
    expect(secondReady).not.toHaveBeenCalled();
    frames.shift()!(16);
    await expect(second.ready).resolves.toBe(true);
  });

  it('warms dashboard charts without waiting for a viewport intersection', async () => {
    const queue = new ChartViewportQueue();
    const dashboard = document.createElement('section');
    dashboard.dataset['chartPreload'] = 'background';
    const element = document.createElement('div');
    dashboard.append(element); document.body.append(dashboard);
    const prepare = vi.fn(() => Promise.resolve());

    const wait = queue.wait(element, prepare);

    expect(shouldPreloadChartInBackground(element)).toBe(true);
    expect(IntersectionObserver).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    frames.shift()!(0);
    await expect(wait.ready).resolves.toBe(true);
    dashboard.remove();
  });


  it('recognizes background scope when a detached chart is attached during the same render', async () => {
    const queue = new ChartViewportQueue();
    const element = document.createElement('div');
    const dashboard = attachedChart();
    dashboard.dataset['chartPreload'] = 'background';
    const wait = queue.wait(element);
    dashboard.append(element);
    await Promise.resolve();
    expect(IntersectionObserver).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    await expect(wait.ready).resolves.toBe(true);
    expect(frames).toHaveLength(0);
  });

  it('does not observe or prepare a detached chart cancelled before attachment', async () => {
    const queue = new ChartViewportQueue();
    const prepare = vi.fn(() => Promise.resolve());
    const wait = queue.wait(document.createElement('div'), prepare);
    wait.cancel();
    await expect(wait.ready).resolves.toBe(false);
    expect(IntersectionObserver).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  it('keeps a chart deferred if it leaves the preload area while the library loads', async () => {
    const queue = new ChartViewportQueue();
    let loaded: () => void;
    const prepare = vi.fn(() => new Promise<void>(resolve => { loaded = resolve; }));
    const element = attachedChart();
    const wait = queue.wait(element, prepare);
    notify(entry(element));
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    notify(entry(element, false)); loaded!();
    // Drain the preparation promise before re-entering the viewport.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(frames).toHaveLength(0);
    notify(entry(element));
    expect(prepare).toHaveBeenCalledOnce();
    frames.shift()!(0);
    await expect(wait.ready).resolves.toBe(true);
  });

  it.each(['resolve', 'reject'])('ignores a library load that later %ss after cancellation', async outcome => {
    const queue = new ChartViewportQueue();
    let resolveLoad: () => void; let rejectLoad: (error: Error) => void;
    const loading = new Promise<void>((resolve, reject) => { resolveLoad = resolve; rejectLoad = reject; });
    const prepare = vi.fn(() => loading);
    const element = attachedChart();
    const wait = queue.wait(element, prepare);
    notify(entry(element));
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    wait.cancel();

    if (outcome === 'resolve') resolveLoad!(); else rejectLoad!(new Error('offline'));
    await expect(wait.ready).resolves.toBe(false);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(frames).toHaveLength(0);
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it('cleans up a failed preparation and allows a fresh attempt', async () => {
    const queue = new ChartViewportQueue();
    const element = attachedChart();
    const wait = queue.wait(element, () => Promise.reject(new Error('offline')));
    const failure = expect(wait.ready).rejects.toThrow('offline');
    notify(entry(element)); await failure;
    expect(observer.disconnect).toHaveBeenCalledOnce();
    const retry = queue.wait(element, () => Promise.resolve());
    notify(entry(element));
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    frames.shift()!(0);
    await expect(retry.ready).resolves.toBe(true);
  });

  it('uses the nearest scrolling container so the preload margin works inside the app shell and sheets', () => {
    const queue = new ChartViewportQueue();
    const shell = document.createElement('div'); shell.style.overflowY = 'auto';
    Object.defineProperties(shell, { clientHeight: { value: 800 }, scrollHeight: { value: 2400 } });
    const clippedTile = document.createElement('div'); clippedTile.style.overflowY = 'hidden';
    const chart = document.createElement('div'); shell.append(clippedTile); clippedTile.append(chart);
    document.body.append(shell);
    const wait = queue.wait(chart);
    expect(chartViewportObserverOptions(chart)).toEqual({ root: shell, rootMargin: '600px 0px' });
    expect(IntersectionObserver).toHaveBeenCalledWith(expect.any(Function), { root: shell, rootMargin: '600px 0px' });
    wait.cancel(); shell.remove();
  });

  it('skips non-scrolling tab bodies and horizontal chart wrappers', () => {
    const queue = new ChartViewportQueue();
    const shell = document.createElement('div'); shell.style.overflowY = 'auto';
    Object.defineProperties(shell, { clientHeight: { value: 800 }, scrollHeight: { value: 2400 } });
    const tabBody = document.createElement('div'); tabBody.style.overflowY = 'auto';
    Object.defineProperties(tabBody, { clientHeight: { value: 400 }, scrollHeight: { value: 400 } });
    const horizontalWrapper = document.createElement('div'); horizontalWrapper.style.overflow = 'auto';
    Object.defineProperties(horizontalWrapper, {
      clientHeight: { value: 300 }, scrollHeight: { value: 300 },
      clientWidth: { value: 400 }, scrollWidth: { value: 1200 },
    });
    const chart = document.createElement('div');
    shell.append(tabBody); tabBody.append(horizontalWrapper); horizontalWrapper.append(chart);
    document.body.append(shell);
    const wait = queue.wait(chart);
    expect(IntersectionObserver).toHaveBeenCalledWith(expect.any(Function), { root: shell, rootMargin: '600px 0px' });
    wait.cancel(); shell.remove();
  });
});
