import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkStarterDirectory } from './test-web-connections.mjs';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { checkAnalyzeJourney, checkSyncJourney, runOnboardingJourneys } from './test-web-onboarding.mjs';
import { waitFor, withBuiltAngularApp } from './angular-browser-test.mjs';
import { buildDemoGpx, createDemoAccount, demoAddress, demoConfig, demoIdToken, demoProject,
  demoUrl, demoUserDocument, fetchDemoJson } from './android/demo-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const services = ['auth', 'firestore', 'storage', 'functions'];

const emulatorHosts = {
  FIREBASE_AUTH_EMULATOR_HOST: demoAddress('auth'),
  FIRESTORE_EMULATOR_HOST: demoAddress('firestore'),
  FIREBASE_STORAGE_EMULATOR_HOST: demoAddress('storage'),
};

const demoEndpoints = { GCLOUD_PROJECT: demoProject, ...emulatorHosts, FIREBASE_EMULATOR_HUB: demoAddress('hub') };
const activityName = 'Web E2E park run';
const tag = 'E2E smoke';

export function assertDemoSession(environment, emulators) {
  for (const [name, expected] of Object.entries(demoEndpoints)) {
    assert.equal(environment[name], expected, name + ' must match the web demo.');
  }

  for (const service of services) {
    const emulator = emulators[service];
    assert.equal(emulator?.host + ':' + emulator?.port, demoAddress(service), service + ' must use its web demo loopback address.');
  }
}

export function webDemoEnvironment(environment, directory) {
  const allowed = ['PATH', 'JAVA_HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'ComSpec',
    'FIREBASE_EMULATORS_PATH', 'CHROME_BIN', 'QS_WEB_E2E_EVIDENCE_DIRECTORY', 'QS_DEMO_BASELINE'];

  return {
    ...Object.fromEntries(allowed.filter(key => environment[key] !== undefined).map(key => [key, environment[key]])),
    // Use fresh CLI configuration and an unusable ADC path to isolate local logins as well as environment credentials.
    XDG_CONFIG_HOME: join(directory, 'config'),
    CLOUDSDK_CONFIG: join(directory, 'gcloud'),
    GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'no-credentials.json'),
    GCLOUD_PROJECT: demoProject,
    GOOGLE_CLOUD_PROJECT: demoProject,
    NG_CLI_ANALYTICS: 'false',
    NG_BUILD_MAX_WORKERS: '2',
  };
}

async function assertFreePorts() {
  for (const service of [...services, 'hub', 'logging']) {
    const address = demoAddress(service);
    const [host, port] = address.split(':');
    const server = createServer().listen(Number(port), host);

    try {
      await once(server, 'listening');
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      throw new Error('Demo ' + service + ' port ' + port + ' is occupied. Stop the other demo before running the browser test.');
    } finally {
      server.close();
    }
  }
}

async function stageFirebase(directory) {
  const source = join(directory, 'functions');
  const { engines, dependencies } = JSON.parse(await readFile(join(root, 'functions/package.json'), 'utf8'));
  await mkdir(source);

  const config = {
    ...demoConfig,
    functions: {
      source: 'functions',
      disallowLegacyRuntimeConfig: true,
      predeploy: ['node -e "process.exit(1)"'],
    },
    firestore: { rules: join(root, demoConfig.firestore.rules), indexes: join(root, demoConfig.firestore.indexes) },
    storage: { rules: join(root, demoConfig.storage.rules) },
  };

  const entrypoint = [
    'const expected = ' + JSON.stringify({ GCLOUD_PROJECT: demoProject, FUNCTIONS_EMULATOR: 'true', ...emulatorHosts }),
    'for (const [key, value] of Object.entries(expected)) {',
    '  if (process.env[key] !== value) throw new Error("Missing demo emulator environment for " + key)',
    '}',
    'require("./lib/functions/src/bootstrap").initializeFirebase()',
    'Object.assign(exports, require("./web-onboarding-stubs.cjs"))',
    ...(process.argv.includes('--admin') ? [
      'exports.processDemoAccount = require("./lib/functions/src/demo/handlers").processDemoAccount',
      'exports.manageDemoAccounts = require("./lib/functions/src/demo/handlers").manageDemoAccounts',
      'exports.listUsers = require("./lib/functions/src/admin/handlers/users.handlers").listUsers',
    ] : []),
    'exports.uploadActivity = require("./lib/functions/src/events/upload-activity").uploadActivity',
  ].join('\n');

  const manifest = {
    name: 'qs-web-demo', private: true, main: 'index.cjs', engines,
    dependencies: {
      'firebase-admin': dependencies['firebase-admin'],
      'firebase-functions': dependencies['firebase-functions'],
    },
  };

  await Promise.all([
    symlink(join(root, 'functions/node_modules'), join(source, 'node_modules'), 'dir'),
    writeFile(join(source, 'package.json'), JSON.stringify(manifest)),
    cp(join(root, 'tools/web-onboarding-stubs.cjs'), join(source, 'web-onboarding-stubs.cjs')),
    writeFile(join(source, 'index.cjs'), entrypoint),
    writeFile(join(directory, 'firebase.json'), JSON.stringify(config)),
  ]);

  return join(directory, 'firebase.json');
}

async function run(command, args, env, signal) {
  signal.throwIfAborted();
  const detached = process.platform !== 'win32';
  const child = spawn(command, args, { cwd: root, env, detached, stdio: 'inherit' });

  const stop = () => {
    if (!child.pid) return;

    try {
      if (detached) process.kill(-child.pid, signal.reason);
      else child.kill(signal.reason);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };

  signal.addEventListener('abort', stop, { once: true });

  try {
    const [code, exitSignal] = await once(child, 'close');
    signal.throwIfAborted();

    if (code !== 0) throw new Error(command + ' failed (' + (exitSignal ?? code) + ').');
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

function logTime(label, started) {
  console.log(label + ' ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
}

export function removeExpectedLoginLog(errors) {
  const expectedRejection = errors.findIndex(({ source, message }) =>
    source === 'console' && message.startsWith('FirebaseError: Firebase: Error (auth/wrong-password).'));

  if (expectedRejection !== -1) errors.splice(expectedRejection, 1);
}

async function checkActivityPagePagination({ db, uid, send, url, awaitUi }) {
  const pageSize = 50;
  const start = Date.now() - 3_600_000;
  const batch = db.batch();
  batch.set(db.doc('users/' + uid + '/config/settings'), {
    dashboardSettings: { tableSettings: { eventsPerPage: pageSize, active: 'Start Date', direction: 'desc' } },
  }, { merge: true });

  for (let index = 0; index < pageSize * 2; index++) {
    const startDate = start - index * 3_600_000;
    batch.set(db.doc('users/' + uid + '/events/pagination-' + index), {
      name: 'Pagination example ' + index, startDate, endDate: startDate + 1_800_000,
      srcFileType: 'fit', privacy: 'private', description: null, isMerge: false,
      stats: { 'Activity Types': ['Running'], Duration: 1800, Distance: 5000 },
    });
  }

  await batch.commit();

  for (const width of [1440, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile: width < 600, deviceScaleFactor: 1 });
    await send('Page.navigate', { url: new URL('activities', url).href });
    await awaitUi(`(() => {
      const input = document.querySelector('app-activities-page input[aria-label="Search activities"]');
      if (!input || input.disabled) return false;
      input.value = 'Pagination example';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`, 'filter the two full pages of example activities');
    await awaitUi(`(() => {
      const rows = document.querySelectorAll('app-activities-page tr[data-history-row]');
      const range = document.querySelector('app-activities-page .mat-mdc-paginator-range-label');
      return rows.length === ${pageSize} && rows[0].dataset.historyRow.endsWith('/pagination-0')
        && range?.textContent.trim() === '1 – ${pageSize} of ${pageSize * 2}';
    })()`, 'the first full Activities page');
    await awaitUi(`(() => {
      const next = document.querySelector('app-activities-page mat-paginator button[aria-label="Next"]');
      if (!next || next.disabled) return false;
      next.scrollIntoView({ block: 'center', behavior: 'instant' });
      next.focus({ preventScroll: true });
      const firstRow = document.querySelector('app-activities-page tr[data-history-row]');
      if (firstRow.getBoundingClientRect().bottom >= 0 || document.activeElement !== next) return false;
      next.click();
      return true;
    })()`, 'activate the focused paginator below the first page');
    await awaitUi(`(() => {
      const rows = document.querySelectorAll('app-activities-page tr[data-history-row]');
      const wrapper = document.querySelector('app-activities-page .table-wrapper');
      if (rows.length !== ${pageSize} || !rows[0].dataset.historyRow.endsWith('/pagination-${pageSize}')) return false;
      const first = rows[0].getBoundingClientRect();
      const header = document.querySelector('app-shell-header .custom-header')?.getBoundingClientRect().bottom ?? 0;
      return first.top >= Math.max(0, header) && first.bottom <= innerHeight && document.activeElement === wrapper;
    })()`, 'the visible, keyboard-focused start of the second full Activities page');
  }

  await send('Emulation.clearDeviceMetricsOverride');
}

async function checkCorosSleepSwitch({ db, uid, send, evaluate, url, awaitUi, visibleText }) {
  const now = Date.now();
  const day = 86_400_000;
  // Use a real fixed-offset geographic zone with enough elapsed local time for both nights.
  const offset = (new Date(now + 2 * 3600000).getUTCHours() < 2 ? 5.5 : 2) * 3600000;
  const timeZone = offset === 2 * 3600000 ? 'Africa/Johannesburg' : 'Asia/Kolkata';
  await send('Emulation.setTimezoneOverride', { timezoneId: timeZone });
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 900, mobile: false, deviceScaleFactor: 1 });
  const batch = db.batch();
  const start = now - 75 * 60000;

  for (let index = 0; index < 61; index++) {
    const endTimeMs = start - index * day;
    const sleepDate = new Date(endTimeMs + offset).toISOString().slice(0, 10);
    batch.set(db.doc(`users/${uid}/sleepSessions/synthetic-garmin-${sleepDate}`), {
      userID: uid, source: { provider: 'GarminAPI', providerUserId: 'demo-garmin', sourceSessionKey: sleepDate },
      sleepDate, startTimeMs: endTimeMs - 28800000, endTimeMs, durationSeconds: 28800,
      timezoneOffsetSeconds: offset / 1000, isNap: false, stages: [], stageDurationsSeconds: {},
      score: { value: 80 }, createdAtMs: endTimeMs, updatedAtMs: endTimeMs,
    });
  }

  await batch.commit();

  async function measure(label, score) {
    const before = await evaluate('performance.timeOrigin');
    const started = Date.now();

    if (await evaluate('location.pathname === "/dashboard"')) await send('Page.reload', { ignoreCache: false });
    else await send('Page.navigate', { url: new URL('dashboard', url).href });
    await awaitUi(`performance.timeOrigin !== ${before} && location.pathname === "/dashboard"`, label + ' loaded Dashboard');
    await awaitUi(visibleText('.dashboard-today-sleep-value', score), label + ' sleep summary');
    const nativeMs = Date.now() - started;
    await awaitUi(`(() => {
      const sleep = document.querySelector('.dashboard-today-sleep small');
      const readiness = document.querySelector('.dashboard-readiness-primary-value');
      return sleep?.textContent.trim() === 'Today' && /\\d+\\s*\\/100/.test(readiness?.textContent ?? '') && !document.querySelector('[aria-label="Loading readiness"]');
    })()`, label + ' complete current readiness');
    console.log(`${label}: sleep ${nativeMs} ms, readiness ${Date.now() - started} ms`);
  }

  await measure('Garmin first navigation', '80/100');
  await measure('Garmin repeat navigation', '80/100');

  const actualEnd = Math.floor((now - 35 * 60000) / 1000) * 1000;
  const nominalEnd = actualEnd + offset;
  const durationSeconds = 27000;
  const nominalStart = nominalEnd - durationSeconds * 1000;
  const wallClock = value => new Date(value).toISOString().slice(0, 19).replace('T', ' ');
  const sleepDate = new Date(nominalEnd).toISOString().slice(0, 10);
  const received = now - 5 * 60000;
  assert.ok(nominalEnd > now && actualEnd < received);
  const switched = db.batch();
  const garminDate = new Date(start + offset).toISOString().slice(0, 10);
  switched.delete(db.doc(`users/${uid}/sleepSessions/synthetic-garmin-${garminDate}`));
  switched.set(db.doc(`users/${uid}/sleepSessions/synthetic-current-coros`), {
    userID: uid, source: { provider: 'COROSAPI', providerUserId: 'demo-new-coros',
      sourceSessionKey: `${sleepDate.replaceAll('-', '')}:${wallClock(nominalStart)}:${wallClock(nominalEnd)}`, receivedAtMs: received },
    sleepDate, startTimeMs: nominalStart, endTimeMs: nominalEnd, durationSeconds,
    timezoneOffsetSeconds: null, isNap: false, stages: [], stageDurationsSeconds: { unknown: durationSeconds },
    vitals: { overnightHrvMs: 42, averageHeartRateBpm: 56 }, createdAtMs: received, updatedAtMs: received,
  });
  await switched.commit();
  await measure('COROS switch first navigation', '90/100');
  await measure('COROS switch repeat navigation', '90/100');

  if (process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY) {
    const directory = process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY;
    await mkdir(directory, { recursive: true });
    const capture = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(directory, 'coros-today-after.png'), Buffer.from(capture.data, 'base64'));
  }

  const startedHealth = Date.now();
  await send('Page.navigate', { url: new URL('health', url).href });
  await awaitUi(`(() => {
    const card = document.querySelector('section[aria-labelledby="health-priority-card-sleep"]');
    const tab = card?.querySelector('[role=tab][aria-selected="true"]');
    return tab?.innerText.includes('COROS') && card?.innerText.includes('Sleep stages were not provided');
  })()`, 'COROS current Health sleep highlight');
  console.log(`COROS switch Health navigation: ${Date.now() - startedHealth} ms`);
  await send('Emulation.clearDeviceMetricsOverride');
  await send('Emulation.setTimezoneOverride', { timezoneId: '' });
}

export async function checkPublicSessionStartup({ send, evaluate, url, awaitUi }) {
  // Delay only Firebase's persisted-session lookup, leaving the page and its assets online.
  await send('Network.enable');

  try {
    await send('Network.emulateNetworkConditionsByRule', {
      offline: false,
      matchedNetworkConditions: [{
        urlPattern: demoUrl('auth', '/identitytoolkit.googleapis.com/v1/accounts:lookup*'),
        latency: 5500,
        downloadThroughput: -1,
        uploadThroughput: -1,
      }],
    });
    await evaluate("localStorage.removeItem('qsReturningUser')");
    await send('Page.navigate', { url: new URL('tools/compare/saved', url).href });
    await awaitUi(`location.pathname === '/tools/compare/saved' && performance.now() > 3200 &&
      document.querySelector('.auth-check-panel [role=status]')?.innerText.includes('Checking account')`,
      'visible account status on a slow direct visit to saved comparisons');
    assert.equal(await evaluate(`!!document.querySelector('app-shell-header [role=status]') &&
      !document.querySelector('.guest-sign-in-panel, .signed-in-workspace, app-shell-header [aria-label="Login or Register"]') &&
      !document.querySelector('app-shell-header').innerText.includes('Login or Register')`), true, 'Neutral public shell during restoration');
    await awaitUi(`document.querySelector('.custom-header.is-authenticated') &&
      !!document.querySelector('.signed-in-workspace') && !document.querySelector('.auth-check-panel, .guest-sign-in-panel')`,
      'saved comparisons after session restoration');
  } finally {
    await send('Network.emulateNetworkConditionsByRule', { offline: false, matchedNetworkConditions: [] });
    await send('Network.disable');
  }

  await send('Page.navigate', { url: new URL('tools/compare', url).href });
  await awaitUi(`location.pathname === '/tools/compare' && document.querySelector('.custom-header.is-authenticated') &&
    !!document.querySelector('.signed-in-workspace') && !document.querySelector('.guest-sign-in-panel, app-shell-header .account-status')`,
    'signed-in Compare after a direct navigation');
}

async function runBrowser(directory, account, fixture, signal, onboarding, starterDb) {
  const origins = services.map(service => demoUrl(service, ''));
  origins.push('http://localhost:' + demoConfig.emulators.functions.port);
  const build = account?.before ? process.env.QS_DEMO_BASELINE : join(directory, 'web/browser');

  return withBuiltAngularApp(build, origins, async ({ evaluate, send, url, version, errors }) => {
    console.log('Browser ' + version);

    const awaitUi = (expression, description, timeout = 15000) =>
      waitFor(() => evaluate(expression), description, timeout, signal);

    const visibleText = (selector, value) =>
      `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some(el => el.getClientRects().length && el.innerText.includes(${JSON.stringify(value)}))`;

    const click = (selector, description) => awaitUi(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || !el.getClientRects().length) return false;
      el.click();
      return true;
    })()`, description);

    async function signIn(password) {
      await awaitUi(`(() => {
        const form = document.querySelector('form:has(input[type=password])');
        const email = form?.querySelector('input[type=email]');
        const password = form?.querySelector('input[type=password]');
        if (!email || !password) return false;
        const fields = [[email, ${JSON.stringify(account.email)}], [password, ${JSON.stringify(password)}]];
        for (const [input, value] of fields) {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return true;
      })()`, 'the demo sign-in fields');
      await click('form:has(input[type=password]) button[type=submit]', 'an enabled sign-in button');
    }

    try {
      // Exercise locale-aware HRV formatting with a deterministic browser language.
      await send('Network.setUserAgentOverride', { userAgent: await evaluate('navigator.userAgent'), acceptLanguage: 'nl-NL' });
      await send('Page.navigate', { url: new URL('login', url).href });

      if (onboarding) {
        await signIn(account.password);
        const verifyJourney = onboarding.syncWidth ? checkSyncJourney : checkAnalyzeJourney;
        await verifyJourney({ account, ...onboarding, url, click, awaitUi, visibleText, evaluate, send, signal });
        assert.deepEqual(errors, [], 'Onboarding browser errors');

        return;
      }

      if (!process.argv.includes('--pilot')) {
        await signIn('wrong-demo-password');
        await awaitUi(visibleText('[role=alert]', 'Could not sign in to the local emulator.'), 'the wrong-password message');
        removeExpectedLoginLog(errors);
      }

      await signIn(account.password);
      await awaitUi('location.pathname === "/dashboard"', 'sign-in and the Dashboard redirect');

      if (account.target) {
        const { checkAdminPages } = await import('./test-admin-demo.mjs');
        await checkAdminPages({ send, url, awaitUi, visibleText, evaluate, click, errors, account });

        return;
      }

      if (process.argv.includes('--pilot')) {
        if (account.managed) await awaitUi(visibleText('.demo-banner', 'Synthetic data'), 'the demo provenance banner');
        const { checkPilotPages } = await import('./test-demo-account.mjs');
        await checkPilotPages({ send, url, awaitUi, visibleText, evaluate, errors });

        return;
      }

      const recentStability = '7-day stability 10,0% · 6 of 7 nights';
      const historyStability = '30-day stability 10,0% · 14 of 30 nights';
      await awaitUi(visibleText('.dashboard-readiness-hrv', recentStability), 'Today HRV stability before today’s sleep sync');
      await awaitUi(visibleText('app-dashboard-health-chart', recentStability), 'the dashboard HRV tile with computed stability');
      await checkPublicSessionStartup({ send, evaluate, url, awaitUi });
      await send('Page.navigate', { url: new URL('health?metric=heart_rate_variability', url).href });
      await awaitUi(visibleText('app-health-metric-chart', historyStability), 'the desktop HRV history summary');

      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, mobile: true, deviceScaleFactor: 1 });
      await send('Page.navigate', { url: new URL('dashboard', url).href });
      await awaitUi(visibleText('.dashboard-readiness-hrv', recentStability), 'Today HRV stability on mobile');
      await send('Page.navigate', { url: new URL('health?metric=heart_rate_variability', url).href });
      await awaitUi(visibleText('app-health-metric-chart', historyStability), 'the mobile HRV history summary');
      await awaitUi(`(() => {
        const button = [...document.querySelectorAll('app-health-metric-chart button')]
          .find(item => item.innerText.trim() === 'Compare sources' && item.getClientRects().length);
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`, 'the HRV source comparison');
      await awaitUi(visibleText('app-health-metric-chart', 'Not enough nights · 2 of 30 recorded'), 'the sparse source coverage');
      await click('button[aria-label="Show older Health data"]', 'the previous HRV window');
      await awaitUi(visibleText('app-health-metric-chart', '30-day stability 0,0% · 10 of 30 nights'), 'an older HRV window with steady readings');
      await send('Emulation.clearDeviceMetricsOverride');
      await checkCorosSleepSwitch({ db: starterDb, uid: account.userId, send, evaluate, url, awaitUi, visibleText });

      await send('Page.navigate', { url: new URL('activities', url).href });
      await awaitUi(visibleText('app-activities-page', 'No activities'), 'the empty Activities list');

      const { root: document } = await send('DOM.getDocument');

      const { nodeId } = await send('DOM.querySelector', {
        nodeId: document.nodeId, selector: 'app-activities-page app-upload-activities input[type=file]',
      });

      assert.ok(nodeId, 'Activities must expose its upload file picker.');
      await send('DOM.setFileInputFiles', { nodeId, files: [fixture] });
      await awaitUi(visibleText('mat-snack-bar-container', 'Successfully uploaded'), 'the GPX upload confirmation', 35000);
      await click('button[aria-label="Refresh activities"]', 'the Activities refresh control');

      const detailPath = await awaitUi(`(() => {
        const row = Array.from(document.querySelectorAll('tr[data-history-row]'))
          .find(el => el.getClientRects().length && el.innerText.includes(${JSON.stringify(activityName)}));
        if (!row) return null;
        const path = row.dataset.historyRow;
        row.click();
        return path;
      })()`, 'the uploaded activity row');

      const pathPrefix = '/user/' + account.userId + '/event/';
      assert.ok(detailPath.startsWith(pathPrefix), 'The opened activity must belong to the demo account.');
      await awaitUi(`location.pathname === ${JSON.stringify(detailPath)}`, 'the activity detail route');
      await click('button[aria-label="Add activity tags"]', 'the activity tags editor');
      await awaitUi(`(() => {
        const input = document.querySelector('input[placeholder="Add tag"]');
        if (!input || input.disabled) return false;
        input.focus();
        return true;
      })()`, 'the tag input');
      await send('Input.insertText', { text: tag });
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await awaitUi(`(() => {
        const button = Array.from(document.querySelectorAll('mat-dialog-actions button')).find(el => el.innerText.trim() === 'Apply');
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`, 'the Apply tag action');
      const savedTag = visibleText('button[aria-label="Edit activity tags"]', tag);
      await awaitUi(savedTag, 'the saved activity tag');

      const token = await demoIdToken(account);

      const event = await fetchDemoJson('firestore', demoUserDocument(account.userId) + '/events/' + detailPath.slice(pathPrefix.length), {
        headers: { Authorization: 'Bearer ' + token },
      });

      assert.deepEqual(event.fields?.tags?.arrayValue?.values, [{ stringValue: tag }], 'The activity tag must be stored in Firestore.');

      const detailsSheet = 'app-event-details-summary-bottom-sheet';
      const description = 'Synthetic event description';

      for (const width of [1440, 390]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile: width < 600, deviceScaleFactor: 1 });
        await click('button[aria-label="Edit details"]', 'the event details editor');
        await awaitUi(`(() => {
          const sheet = document.querySelector(${JSON.stringify(detailsSheet)});
          return sheet?.querySelectorAll('mat-select').length === 2
            && sheet.querySelectorAll('textarea').length === 1
            && !sheet.innerText.includes('Private reflection')
            && sheet.innerText.includes('Feeling') && sheet.innerText.includes('RPE');
        })()`, 'the simplified event details form at ' + width + 'px');
        await awaitUi(`(() => {
          const field = document.querySelector(${JSON.stringify(detailsSheet + ' textarea')});
          if (!field || field.disabled) return false;
          field.value = ${JSON.stringify(description)};
          field.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`, 'edit the remaining event description');
        const action = width === 1440 ? 'Cancel' : 'Save changes';
        await awaitUi(`(() => {
          const button = [...document.querySelectorAll(${JSON.stringify(detailsSheet + ' button')})]
            .find(item => item.innerText.includes(${JSON.stringify(action)}));
          if (!button || button.disabled) return false;
          button.click();
          return true;
        })()`, action + ' the event details');
        await awaitUi(`!document.querySelector(${JSON.stringify(detailsSheet)})`, 'the event details sheet closes');

        const edited = await fetchDemoJson('firestore', demoUserDocument(account.userId) + '/events/' + detailPath.slice(pathPrefix.length), {
          headers: { Authorization: 'Bearer ' + token },
        });

        if (width === 1440) assert.notEqual(edited.fields?.description?.stringValue, description, 'Cancel must discard the draft.');
        else assert.equal(edited.fields?.description?.stringValue, description, 'The mobile edit must persist.');
      }

      await send('Emulation.clearDeviceMetricsOverride');

      const beforeReload = await evaluate('performance.timeOrigin');
      await send('Page.reload', { ignoreCache: true });
      await awaitUi(`performance.timeOrigin !== ${beforeReload} && (${savedTag})`, 'the saved tag after a full page reload');
      await checkStarterDirectory({ db: starterDb, uid: account.userId, send, url, awaitUi, visibleText, click, evaluate });
      await checkActivityPagePagination({ db: starterDb, uid: account.userId, send, url, awaitUi });
      assert.deepEqual(errors, [], 'Browser errors');
    } catch (error) {
      if (errors.length) console.error('Browser errors\n' + errors.map(({ source, message }) => source + ' ' + message).join('\n'));
      throw error;
    }
  }, signal);
}

async function insideEmulators(signal) {
  assertDemoSession(process.env, await fetchDemoJson('hub', '/emulators'));
  logTime('Emulator startup', Number(process.env.QS_WEB_E2E_EMULATORS_START));
  const directory = process.env.QS_WEB_E2E_DIRECTORY;

  if (process.argv.includes('--pilot')) {
    const { rehearse } = await import('./test-demo-account.mjs');

    const browser = process.argv.includes('--core') ? undefined
      : account => runBrowser(directory, account, undefined, signal);

    if (process.argv.includes('--admin')) {
      const { rehearseAdmin } = await import('./test-admin-demo.mjs');

      return rehearseAdmin(directory, browser);
    }

    return rehearse(directory, browser);
  }

  const fixture = join(directory, activityName + '.gpx');
  const account = await createDemoAccount();
  await writeFile(fixture, buildDemoGpx(), { mode: 0o600 });
  const started = Date.now();
  await runOnboardingJourneys((user, scenario) => runBrowser(directory, user, fixture, signal, scenario));
  const starterApp = initializeApp({ projectId: demoProject }, 'starter-connections-demo');

  try {
    await runBrowser(directory, account, fixture, signal, undefined, getFirestore(starterApp));
  } finally {
    await deleteApp(starterApp);
  }

  logTime('Browser journey', started);
  console.log('Verified rejected sign-in, dashboard and Health HRV stability, GPX upload, Activity Details, and tag persistence.');
}

async function main() {
  const controller = new AbortController();
  const stop = signal => controller.abort(signal);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const { signal } = controller;
  let directory;

  try {
    if (process.argv[2] === '--inside') return await insideEmulators(signal);
    await assertFreePorts();
    directory = await mkdtemp(join(tmpdir(), 'qs-web-e2e-'));
    const env = webDemoEnvironment(process.env, directory);
    const config = await stageFirebase(directory);
    const started = Date.now();
    const functionsOutput = join(directory, 'functions/lib');
    const session = process.argv.includes('--pilot') && process.argv.includes('--session');

    if (session) {
      await run('npm', ['--prefix', 'functions', 'run', 'build'], env, signal);
      await cp(join(root, 'functions/lib'), functionsOutput, { recursive: true });
    } else {
      await run(process.execPath, ['functions/node_modules/typescript/bin/tsc', '--project', 'functions/tsconfig.json',
        '--outDir', functionsOutput], env, signal);
      await cp(join(root, 'functions/templates'), join(functionsOutput, 'functions/templates'), { recursive: true });
    }

    logTime('Functions compilation', started);
    const pilot = process.argv.includes('--pilot');

    if (session) {
      return await run('npm', ['run', 'firebase', '--', 'emulators:start', '--project', demoProject,
        '--config', config, '--only', services.join(',')], env, signal);
    }

    const coreOnly = pilot && process.argv.includes('--core');

    if (!coreOnly) {
      const webStarted = Date.now();
      await run(process.execPath, ['tools/angular-build.mjs', '--configuration=web-e2e', '--output-path=' + join(directory, 'web'),
        '--progress=false', ...(pilot ? ['--define=QS_PILOT_EMULATOR=true'] : [])], env, signal);
      logTime('Angular compilation', webStarted);
    }

    await assertFreePorts();
    await run('npm', ['run', 'firebase', '--', 'emulators:exec', '--project', demoProject, '--config', config,
      '--only', services.join(','), 'node tools/test-web-e2e.mjs --inside' + (pilot ? ' --pilot' : '') + (coreOnly ? ' --core' : '') + (process.argv.includes('--admin') ? ' --admin' : '')], {
      ...env, QS_WEB_E2E_DIRECTORY: directory, QS_WEB_E2E_EMULATORS_START: String(Date.now()),
    }, signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);

    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    if (process.argv.includes('--session') && error === 'SIGINT') return;
    console.error(error instanceof Error ? error.message : 'Browser smoke stopped (' + error + ').');
    process.exitCode = 1;
  });
}
