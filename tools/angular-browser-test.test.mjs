import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { chromeLaunchArguments, cleanupChrome, serveBrowserBuild, waitForChromePort } from './angular-browser-test.mjs';

test('uses a disposable profile and mock credential storage for headless Chrome', () => {
  const profile = '/synthetic-chrome-profile';
  const argumentsForChrome = chromeLaunchArguments(profile);
  assert.ok(argumentsForChrome.includes('--headless=new'));
  assert.ok(argumentsForChrome.includes(`--user-data-dir=${profile}`));
  assert.ok(argumentsForChrome.includes('--password-store=basic'));
  assert.ok(argumentsForChrome.includes('--use-mock-keychain'));
});

test('emulates a desktop pointer only for browser fixtures that request one', () => {
  const profile = '/synthetic-chrome-profile';
  const defaultArguments = chromeLaunchArguments(profile);
  const desktopArguments = chromeLaunchArguments(profile, { desktopPointer: true });

  assert.ok(!defaultArguments.some(argument => argument.startsWith('--blink-settings=')));
  assert.ok(desktopArguments.includes('--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'));
});

test('enables software WebGL only for browser fixtures that request it', () => {
  const profile = '/synthetic-chrome-profile';
  const defaultArguments = chromeLaunchArguments(profile);
  const webglArguments = chromeLaunchArguments(profile, { softwareWebGL: true });
  assert.ok(!defaultArguments.includes('--enable-unsafe-swiftshader'));
  assert.ok(webglArguments.includes('--use-angle=swiftshader'));
  assert.ok(webglArguments.includes('--enable-unsafe-swiftshader'));
  assert.ok(!webglArguments.includes('--no-sandbox'));
});

test('serves direct Angular navigations with loopback connections while missing assets stay missing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'qs-browser-routing-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<title>Demo app</title>');
  const server = serveBrowserBuild(directory, { appOrigins: ['http://127.0.0.1:19099'] });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const navigation = { headers: { Accept: 'text/html' } };
  const route = await fetch(origin + '/user/demo/event/run', navigation);
  assert.equal(route.status, 200);
  assert.match(route.headers.get('content-type'), /^text\/html/);
  assert.match(route.headers.get('content-security-policy'), /connect-src 'self' http:\/\/127\.0\.0\.1:19099;/);
  assert.equal(await route.text(), '<title>Demo app</title>');
  assert.equal((await fetch(origin + '/missing.js', navigation)).status, 404);
  assert.equal((await fetch(origin + '/user/demo/event/run')).status, 404);
});

test('serves opted-in fixture routes without permitting additional connection origins', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'qs-browser-routing-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<title>Fixture</title>');
  const server = serveBrowserBuild(directory, { spaRoutes: true });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const navigation = { headers: { Accept: 'text/html' } };
  const route = await fetch(origin + '/user/demo/event/run/benchmark/analysis', navigation);
  assert.equal(route.status, 200);
  assert.equal(route.headers.get('content-security-policy'), "connect-src 'self'");
  assert.equal(await route.text(), '<title>Fixture</title>');
  assert.equal((await fetch(origin + '/missing.js', navigation)).status, 404);
  assert.equal((await fetch(origin + '/user/demo/event/run/benchmark')).status, 404);
});

test('reads the published DevTools port and stops collecting startup diagnostics once ready', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'qs-browser-startup-test-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const stderr = new PassThrough();
  t.after(() => stderr.destroy());
  await writeFile(join(profile, 'DevToolsActivePort'), '39281\n/devtools/browser/synthetic\n');

  assert.equal(await waitForChromePort({ stderr }, new Promise(() => {}), profile), '39281');
  assert.equal(stderr.listenerCount('data'), 0);
  assert.equal(stderr.readableFlowing, true);
});

test('reports the process signal and a bounded tail of Chrome stderr on startup failure', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'qs-browser-startup-test-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const stderr = new PassThrough();
  t.after(() => stderr.destroy());
  const browser = { stderr };
  const { promise: stopped, resolve: stop } = Promise.withResolvers();
  const port = waitForChromePort(browser, stopped, profile);
  stderr.write('older startup output\n' + '.'.repeat(5000));
  stderr.write('\nlatest Chrome launch diagnostic\n');
  stop([null, 'SIGTERM']);

  await assert.rejects(port, error => {
    assert.match(error.message, /^Chrome exited during startup \(SIGTERM\)/);
    assert.match(error.message, /Chrome stderr \(tail\):/);
    assert.match(error.message, /latest Chrome launch diagnostic$/);
    assert.doesNotMatch(error.message, /older startup output/);
    assert.ok(error.message.split('Chrome stderr (tail):\n')[1].length <= 4096);

    return true;
  });
});

function chromeFixture() {
  const events = [];
  let exit;
  const stopped = new Promise(resolve => { exit = () => { events.push('exit'); resolve(); }; });
  const browser = { kill: signal => { events.push(signal); exit(); } };

  const page = {
    send: async method => { events.push(method); exit(); },
    close: () => events.push('page closed'),
  };

  const server = {
    close: () => events.push('server closed'),
    closeAllConnections: () => events.push('connections closed'),
  };

  const remove = async (profile, options) => {
    events.push('profile removed');
    assert.equal(profile, '/synthetic-chrome-profile');
    // Node's recursive rm retries ENOTEMPTY/EBUSY only with maxRetries enabled.
    assert.equal(options.recursive, true);
    assert.equal(options.force, true);
    assert.ok(options.maxRetries > 0 && options.maxRetries <= 5);
    assert.ok(options.retryDelay > 0 && options.retryDelay <= 100);
  };

  return { browser, page, server, stopped, profile: '/synthetic-chrome-profile',
    exit, events, options: { shutdownTimeout: 5, remove } };
}

test('gracefully closes Chrome before removing its profile with bounded filesystem retries', async () => {
  const fixture = chromeFixture();
  await cleanupChrome(fixture, fixture.options);
  assert.deepEqual(fixture.events, ['Browser.close', 'exit', 'page closed',
    'server closed', 'connections closed', 'profile removed']);
});

test('waits for process exit even when DevTools disconnects before acknowledging Browser.close', async () => {
  const fixture = chromeFixture();
  fixture.page.send = async () => { throw new Error('Chrome DevTools disconnected'); };

  const cleanup = cleanupChrome(fixture, { ...fixture.options, shutdownTimeout: 1000 });
  await Promise.resolve();
  assert.deepEqual(fixture.events, []);
  fixture.exit();
  await cleanup;
  assert.deepEqual(fixture.events, ['exit', 'page closed', 'server closed', 'connections closed', 'profile removed']);
});

test('terminates Chrome when graceful shutdown does not exit', async () => {
  const fixture = chromeFixture();
  fixture.page.send = async method => { fixture.events.push(method); };

  await cleanupChrome(fixture, fixture.options);
  assert.deepEqual(fixture.events, ['Browser.close', 'SIGTERM', 'exit', 'page closed',
    'server closed', 'connections closed', 'profile removed']);
});

test('escalates to SIGKILL when Chrome ignores SIGTERM, including failures before DevTools connects', async () => {
  const fixture = chromeFixture();
  fixture.page = undefined;
  fixture.browser.kill = signal => {
    fixture.events.push(signal);

    if (signal === 'SIGKILL') fixture.exit();
  };

  await cleanupChrome(fixture, fixture.options);
  assert.deepEqual(fixture.events, ['SIGTERM', 'SIGKILL', 'exit',
    'server closed', 'connections closed', 'profile removed']);
});

test('cleans up after Chrome fails to spawn without leaving an unhandled exit rejection', async () => {
  const fixture = chromeFixture();
  fixture.page = undefined;
  fixture.stopped = Promise.reject(new Error('Could not launch Chrome'));
  fixture.browser.kill = signal => { fixture.events.push(signal);

    return false; };

  await cleanupChrome(fixture, fixture.options);
  assert.deepEqual(fixture.events, ['SIGTERM', 'server closed', 'connections closed', 'profile removed']);
});

test('fails and retains the profile if Chrome never exits, while releasing the page and server', async () => {
  const fixture = chromeFixture();
  fixture.page.send = async () => {};

  fixture.browser.kill = signal => { fixture.events.push(signal); };

  await assert.rejects(cleanupChrome(fixture, fixture.options), /Chrome did not exit/);
  assert.deepEqual(fixture.events, ['SIGTERM', 'SIGKILL', 'page closed', 'server closed', 'connections closed']);
});

test('does not swallow permanent or exhausted profile cleanup errors', async () => {
  for (const code of ['ENOTEMPTY', 'EACCES']) {
    const fixture = chromeFixture();
    const failure = Object.assign(new Error('Could not remove profile'), { code });
    await assert.rejects(cleanupChrome(fixture, {
      ...fixture.options, remove: async () => { throw failure; },
    }), error => error === failure);
    assert.ok(fixture.events.includes('connections closed'));
  }
});

test('removes only the disposable profile with the real filesystem, including browser launch failures', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'qs-browser-cleanup-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const profile = join(directory, 'profile');
  const unrelated = join(directory, 'unrelated');
  await mkdir(join(profile, 'Default'), { recursive: true });
  await writeFile(join(profile, 'Default', 'Preferences'), '{}');
  await writeFile(unrelated, 'keep');
  const fixture = chromeFixture();
  await cleanupChrome({ ...fixture, browser: undefined, stopped: undefined, page: undefined, profile });
  await assert.rejects(readFile(join(profile, 'Default', 'Preferences')), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  assert.deepEqual(fixture.events, ['server closed', 'connections closed']);
});

test('browser harness regression coverage is part of the CI workflow checks', async () => {
  const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(scripts['test:workflows'], /\btools\/angular-browser-test\.test\.mjs\b/);
});
