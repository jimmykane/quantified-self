// Real browser measurement for the miniature Calendar fixture.
const { spawn } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

function browserPath() {
  const locations = [process.env.QS_EVAL_CHROME, '/usr/local/bin/qs-eval-chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  const browser = locations.find(path => path && existsSync(path));

  if (!browser) throw new Error('Set QS_EVAL_CHROME to a Chrome or Chromium executable.');

  return browser;
}

async function* messages(stream) {
  stream.setEncoding('utf8');
  let buffer = '';

  for await (const chunk of stream) {
    buffer += chunk;

    if (buffer.length > 1024 * 1024) throw new Error('Browser measurement exceeded its output limit.');
    const frames = buffer.split('\0');
    buffer = frames.pop();

    for (const frame of frames) yield JSON.parse(frame);
  }
}

// Runs against the trusted fixture HTML in Chrome's 320 by 500 CSS-pixel viewport.
function inspectPage() {
  const reason = document.querySelector('.reason');
  const style = getComputedStyle(reason);
  const buttons = [...document.querySelectorAll('button')];

  const visible = (element, bounds) => bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight
    && bounds.width > 0 && bounds.height > 0
    && element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });

  const actions = buttons.map(button => {
    const bounds = button.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    const inView = visible(button, bounds);

    return { id: button.id, x, y, bounds: bounds.toJSON(), inView, reachable: inView && button.contains(document.elementFromPoint(x, y)) };
  });

  return { width: document.documentElement.clientWidth,
    noOverflow: document.documentElement.scrollWidth <= 320 && reason.scrollWidth <= reason.clientWidth,
    reasonVisible: visible(reason, reason.getBoundingClientRect()) && style.textOverflow !== 'ellipsis'
      && style.webkitLineClamp === 'none' && reason.scrollHeight <= reason.clientHeight + 1,
    typography: style.fontSize === '16px', actions };
}

async function measure(directory) {
  const binary = browserPath();
  const profile = mkdtempSync(join(tmpdir(), 'qs-calendar-browser-'));

  const browser = spawn(binary, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--allow-file-access-from-files', '--host-resolver-rules=MAP * ~NOTFOUND',
    '--use-mock-keychain', '--user-data-dir=' + profile, '--remote-debugging-pipe', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: profile, TMPDIR: profile, LANG: 'C.UTF-8' } });

  const [, , , input, output] = browser.stdio;

  const exited = new Promise(resolve => {
    browser.once('exit', resolve);
    browser.once('error', resolve);
  });

  exited.then(() => output.destroy());
  input.on('error', () => output.destroy());

  const timer = setTimeout(() => {
    browser.kill('SIGKILL');
    output.destroy();
  }, 30_000);

  const replies = messages(output);
  let nextId = 0;
  let sessionId;

  async function send(method, params = {}) {
    const id = ++nextId;
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');

    for (;;) {
      const { done, value } = await replies.next();

      if (done) throw new Error('Browser measurement disconnected or timed out.');

      if (value.id !== id) continue;

      if (value.error) throw new Error('Browser measurement failed at ' + method);

      return value.result;
    }
  }

  async function evaluate(expression) {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true });

    if (reply.exceptionDetails) throw new Error('Browser did not return a viewport measurement.');

    return reply.result.value;
  }

  async function click(action, expected) {
    if (!action?.inView) return false;
    const point = { x: action.x, y: action.y, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { x: action.x, y: action.y, type: 'mouseMoved' });
    await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', buttons: 1 });
    await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', buttons: 0 });

    return await evaluate('document.getElementById("status").textContent') === expected;
  }

  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 500, deviceScaleFactor: 1, mobile: false });
    const url = pathToFileURL(join(directory, 'calendar.html')).href;
    const navigation = await send('Page.navigate', { url });

    if (navigation.errorText) throw new Error('Could not load the Calendar fixture.');
    const ready = 'location.href === ' + JSON.stringify(url) + ' && document.readyState === "complete"';

    while (!await evaluate(ready)) await delay(20);
    const { actions, ...layout } = await evaluate('(' + inspectPage.toString() + ')()');
    const detailsAction = await click(actions.find(action => action.id === 'details'), 'Details opened');
    const closeAction = await click(actions.find(action => action.id === 'close'), 'Closed');
    const actionBounds = Object.fromEntries(actions.map(action => [action.id, action.bounds]));

    return { ...layout, actionBounds, actionsVisible: actions.length === 2 && actions.every(action => action.reachable), detailsAction, closeAction };
  } finally {
    input.end(JSON.stringify({ id: ++nextId, method: 'Browser.close' }) + '\0');
    const killTimer = setTimeout(() => browser.kill('SIGKILL'), 1500);
    await exited;
    clearTimeout(timer);
    clearTimeout(killTimer);
    output.destroy();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

module.exports = { browserPath, measure };

if (require.main === module) {
  measure(__dirname).then(({ actionBounds, width, ...checks }) => {
    console.log({ width, actionBounds, ...checks });

    if (width !== 320 || Object.values(checks).some(value => value !== true)) process.exitCode = 1;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
