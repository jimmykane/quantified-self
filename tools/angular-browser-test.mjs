import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const LOOPBACK = '127.0.0.1';
const CHROME_STARTUP_TIMEOUT_MS = 30_000;
const CHROME_STDERR_TAIL_LENGTH = 4096;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export async function waitFor(check, description, timeout = 10000, signal) {
  const deadline = Date.now() + timeout;
  let cause;

  while (Date.now() < deadline) {
    try {
      const result = await check();

      if (result) return result;
    } catch (error) {
      cause = error;
    }

    await delay(50, undefined, { signal });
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

export function serveBrowserBuild(directory, { appOrigins, spaRoutes = false } = {}) {
  const policy = appOrigins
    ? "default-src 'self'; connect-src 'self' " + appOrigins.join(' ')
      + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;"
      + " worker-src 'self' blob:; base-uri 'self'; form-action 'self'"
    : "connect-src 'self'";

  return createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, `http://${LOOPBACK}`).pathname);
      const file = resolve(directory, pathname === '/' ? 'index.html' : `.${pathname}`);
      const name = relative(directory, file);

      if (!name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)) {
        response.writeHead(404).end();

        return;
      }

      let document = file;
      let content;

      try {
        content = await readFile(file);
      } catch (error) {
        if ((!appOrigins && !spaRoutes) || error.code !== 'ENOENT' || extname(pathname) || !request.headers.accept?.includes('text/html')) throw error;
        // A browser navigation can address an Angular route instead of a static file.
        document = join(directory, 'index.html');
        content = await readFile(document);
      }

      response.writeHead(200, {
        'Content-Type': CONTENT_TYPES[extname(document)] ?? 'application/octet-stream',
        'Content-Security-Policy': policy,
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
      errors.push({ source: 'exception', message: params.exceptionDetails.exception?.description ?? params.exceptionDetails.text });
    }

    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      errors.push({ source: 'console', message: params.args.map(value => value.value ?? value.description).join(' ') });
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

async function waitForChromeExit(stopped, timeout) {
  let timer;

  try {
    return await Promise.race([
      stopped.then(() => true, () => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function cleanupChrome({ browser, stopped, page, server, profile }, {
  shutdownTimeout = 3000,
  remove = rm,
} = {}) {
  try {
    if (browser && stopped) {
      // Browser.close can disconnect DevTools before its response arrives.
      if (page) void page.send('Browser.close').catch(() => {});
      let exited = page && await waitForChromeExit(stopped, shutdownTimeout);

      for (const signal of ['SIGTERM', 'SIGKILL']) {
        if (exited) break;
        browser.kill(signal);
        exited = await waitForChromeExit(stopped, shutdownTimeout);
      }

      if (!exited) throw new Error('Chrome did not exit; its temporary profile was retained');
    }
  } finally {
    page?.close();
    server.close();
    server.closeAllConnections();
  }

  // Chrome's helper processes can finish writing after the main process exits.
  // Retry transient ENOTEMPTY/EBUSY errors, but still fail on exhausted retries.
  await remove(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export async function waitForChromePort(browser, stopped, profile) {
  const startup = new AbortController();
  let stderr = '';

  function collectStderr(chunk) {
    stderr = (stderr + chunk).slice(-CHROME_STDERR_TAIL_LENGTH);
  }

  browser.stderr.setEncoding('utf8');
  browser.stderr.on('data', collectStderr);

  try {
    return await Promise.race([
      waitFor(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0],
        'Chrome startup', CHROME_STARTUP_TIMEOUT_MS, startup.signal),
      stopped.then(([code, signal]) => { throw new Error(`Chrome exited during startup (${signal ?? code})`); }),
    ]);
  } catch (error) {
    const diagnostic = stderr.trim();

    if (!diagnostic) throw error;
    throw new Error(`${error.message}\nChrome stderr (tail):\n${diagnostic}`, { cause: error });
  } finally {
    startup.abort();
    browser.stderr.removeListener('data', collectStderr);
    browser.stderr.resume();
  }
}

export function chromeLaunchArguments(profile, { softwareWebGL = false, desktopPointer = false } = {}) {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    // Headless Linux can report no pointer. Blink uses 2 for hover and 4 for a fine pointer.
    ...(desktopPointer ? ['--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'] : []),
    ...(softwareWebGL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
    'about:blank',
  ];
}

async function withChrome(executable, directory, profile, verify, { appOrigins, signal, spaRoutes, softwareWebGL, desktopPointer } = {}) {
  const server = serveBrowserBuild(directory, { appOrigins, spaRoutes });
  let browser;
  let page;
  let stopped;

  const interrupt = () => {
    page?.close();
    browser?.kill('SIGTERM');
  };

  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', interrupt, { once: true });
    server.listen(0, LOOPBACK);
    await once(server, 'listening');
    signal?.throwIfAborted();
    const host = appOrigins ? 'localhost' : LOOPBACK;
    const url = `http://${host}:${server.address().port}/`;

    browser = spawn(executable, chromeLaunchArguments(profile, { softwareWebGL, desktopPointer }), { stdio: ['ignore', 'ignore', 'pipe'] });
    stopped = once(browser, 'exit').catch(error => { throw new Error('Could not launch Chrome', { cause: error }); });

    const port = await waitForChromePort(browser, stopped, profile);
    const devtools = `http://${LOOPBACK}:${port}/json`;

    const loadDevTools = async path => {
      const response = await fetch(`${devtools}/${path}`, { signal: AbortSignal.timeout(3000) });

      return response.json();
    };

    const target = await waitFor(async () => (await loadDevTools('list')).find(tab => tab.type === 'page'), 'a Chrome page');
    page = await connectToPage(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    const version = (await loadDevTools('version')).Browser;
    await verify({ ...page, url, version });
  } finally {
    signal?.removeEventListener('abort', interrupt);
    await cleanupChrome({ browser, stopped, page, server, profile });
  }
}

export async function withBuiltAngularApp(directory, appOrigins, verify, signal) {
  const executable = await findChrome();
  const profile = await mkdtemp(join(tmpdir(), 'qs-browser-profile-'));
  await withChrome(executable, directory, profile, verify, { appOrigins, signal });
}

export async function withAngularBrowser(entry, selector, verify, { spaRoutes = false, softwareWebGL = false, desktopPointer = false } = {}) {
  const executable = await findChrome();
  // Angular resolves the entry, index and tsconfig from its workspace.
  await mkdir(join(root, 'tmp'), { recursive: true });
  const work = await mkdtemp(join(root, 'tmp/angular-browser-'));
  const index = join(work, 'index.html');
  const tsconfig = join(work, 'tsconfig.json');
  const build = join(work, 'site');

  try {
    await Promise.all([
      writeFile(index, `<!doctype html><html lang="en"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1"><base href="/">
        <title>Angular browser test</title></head>
        <body class="app-hydrated"><main class="qs-workspace-page"><${selector}></${selector}></main></body></html>`),
      writeFile(tsconfig, JSON.stringify({
        extends: join(root, 'src/tsconfig.app.json'),
        files: [fileURLToPath(entry)],
      })),
    ]);

    await runFile(process.execPath, [
      join(root, 'node_modules/@angular/cli/bin/ng.js'),
      'build', '--browser', relative(root, fileURLToPath(entry)), '--index', relative(root, index),
      '--ts-config', relative(root, tsconfig), '--output-path', relative(root, build),
      '--source-map=false', '--progress=false',
    ], {
      cwd: root,
      timeout: 90000,
      env: { ...process.env, NG_CLI_ANALYTICS: 'false', NG_BUILD_MAX_WORKERS: '2' },
    }).catch(error => {
      throw new Error(error.stderr || error.stdout || error.message, { cause: error });
    });

    const profile = await mkdtemp(join(tmpdir(), 'qs-browser-profile-'));
    await withChrome(executable, join(build, 'browser'), profile, async page => {
      await verify(page);

      if (page.errors.length) throw new Error(page.errors.map(error => error.message).join('\n'));
    }, { spaRoutes, softwareWebGL, desktopPointer });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
