import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const LOOPBACK = '127.0.0.1';
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export async function waitFor(check, description, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let cause;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      cause = error;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`, { cause });
}

async function findChrome() {
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const candidates = process.env.CHROME_BIN
    ? [process.env.CHROME_BIN]
    : [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).flatMap(dir => names.map(name => join(dir, name))),
      ];

  for (const candidate of candidates) {
    const executable = resolve(candidate);
    try {
      await access(executable, constants.X_OK);
      return executable;
    } catch (error) {
      if (process.env.CHROME_BIN) {
        throw new Error(`CHROME_BIN is not executable: ${executable}`, { cause: error });
      }
    }
  }
  throw new Error('Chrome or Chromium is required. Set CHROME_BIN to the browser executable.');
}

function serveBrowserBuild(directory) {
  return createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, `http://${LOOPBACK}`).pathname);
      const file = resolve(directory, pathname === '/' ? 'index.html' : `.${pathname}`);
      const name = relative(directory, file);
      if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
        response.writeHead(404).end();
        return;
      }

      const content = await readFile(file);
      response.writeHead(200, {
        'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': "connect-src 'self'",
      }).end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
}

async function connectToPage(debuggerUrl) {
  const socket = new WebSocket(debuggerUrl);
  const pending = new Map();
  const errors = [];
  let sequence = 0;

  socket.addEventListener('message', ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (pending.has(id)) {
      const { resolve: receive, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(error.message));
      else receive(result);
    }
    if (method === 'Runtime.exceptionThrown') {
      errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      errors.push(params.args.map(value => value.value ?? value.description).join(' '));
    }
  });

  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('Chrome DevTools disconnected'));
    pending.clear();
  });

  try {
    await new Promise((connected, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome DevTools did not connect')), 5000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        connected();
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Could not connect to Chrome DevTools'));
      }, { once: true });
    });
  } catch (error) {
    socket.close();
    throw error;
  }

  async function send(method, params = {}) {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.get(id)?.reject(new Error(`Chrome DevTools timed out: ${method}`));
    }, 10000);
    try {
      return await new Promise((receive, reject) => {
        pending.set(id, { resolve: receive, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }

  return { send, evaluate, errors, close: () => socket.close() };
}

export async function withChrome(directory, profile, verify) {
  const executable = await findChrome();
  const server = serveBrowserBuild(directory);
  let browser;
  let page;
  let stopped;
  try {
    server.listen(0, LOOPBACK);
    await once(server, 'listening');
    const url = `http://${LOOPBACK}:${server.address().port}/`;

    browser = spawn(executable, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--disable-background-networking',
      '--no-first-run',
      '--no-default-browser-check',
      '--enable-features=AutomaticFullscreenContentSetting',
      'about:blank',
    ], { stdio: 'ignore' });
    stopped = once(browser, 'exit').catch(error => { throw new Error('Could not launch Chrome', { cause: error }); });

    const startup = Promise.race([
      waitFor(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 'Chrome startup'),
      stopped.then(([code]) => { throw new Error(`Chrome exited during startup (${code})`); }),
    ]);
    const port = await startup;
    const devtools = `http://${LOOPBACK}:${port}/json`;
    const loadDevTools = async path => {
      const response = await fetch(`${devtools}/${path}`, { signal: AbortSignal.timeout(3000) });
      return response.json();
    };
    const target = await waitFor(async () => (await loadDevTools('list')).find(tab => tab.type === 'page'), 'a Chrome page');
    page = await connectToPage(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Page.bringToFront');
    await page.send('Browser.setPermission', {
      permission: { name: 'fullscreen', allowWithoutGesture: true },
      setting: 'granted',
      origin: url,
    });
    const version = (await loadDevTools('version')).Browser;
    await verify({ ...page, url, version });
  } finally {
    page?.close();
    browser?.kill();
    if (stopped) await Promise.race([stopped.catch(() => {}), delay(3000)]);
    server.close();
    server.closeAllConnections();
    await rm(profile, { recursive: true, force: true });
  }
}
