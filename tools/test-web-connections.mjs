import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor } from './angular-browser-test.mjs';

// A scripted click can reverse the drawer before Chrome starts its opening transition.
function waitForPanelOpen(awaitUi) {
  return awaitUi('!!document.querySelector(".connection-panel.mat-drawer-opened:not(.mat-drawer-animating)")', 'fully open management panel');
}

function waitForPanelClose(awaitUi) {
  return awaitUi('!location.search && getComputedStyle(document.querySelector(".connection-panel")).visibility === "hidden"', 'closed management panel');
}

async function closePanel(awaitUi, click) {
  await waitForPanelOpen(awaitUi);
  await click('.connection-panel button[aria-label="Back to connections"]', 'return to directory');
  await waitForPanelClose(awaitUi);
}

export async function checkStarterDirectory({ db, uid, send, url, awaitUi, visibleText, click, evaluate }) {
  const calls = db.doc('demoCorosCheckCalls/' + uid);
  await db.doc('users/' + uid + '/meta/COROS API').set({
    connectionState: 'connected', connectionAccounts: [{ providerUserId: 'starter-retained-coros' }],
  });
  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi(visibleText('app-connections-directory article[aria-label="COROS"] .account', 'Status unavailable'), 'retained COROS connection on Starter');
  await awaitUi(visibleText('app-connections-directory', '0 of 5 connected'), 'Starter directory');
  await awaitUi(visibleText('app-connections-directory article[aria-label="Google Health"]', 'Manage'), 'Google Health in the web directory');
  assert.equal((await calls.get()).get('calls') ?? 0, 0, 'Starter does not verify a saved COROS connection');
  assert.equal(await evaluate('!!document.querySelector("app-mcp-connections, .connection-panel.mat-drawer-opened")'), false);
  await click('app-connections-directory a[aria-label="Explore Pro Garmin"]', 'review Garmin on Starter');
  await awaitUi(visibleText('.connection-panel .membership-offer', 'Keep using Starter'), 'Starter offer without checkout');
  await closePanel(awaitUi, click);
  await click('app-connections-directory a[aria-label="Manage MCP permissions"]', 'free MCP on Starter');
  await awaitUi(visibleText('app-mcp-connections', 'No MCP clients are connected'), 'Starter MCP access', 30000);
  assert.equal((await calls.get()).get('calls') ?? 0, 0, 'Starter MCP does not verify COROS');
  console.log('Verified the Starter directory, provider offer and free MCP access.');
}

export async function checkDirectory({ db, uid, settings, send, url, awaitUi, visibleText, click, evaluate }) {
  const suunto = db.doc('users/' + uid + '/meta/Suunto app');

  const history = (status) => ({
    runId: 'demo-import', active: false, updatedAtMs: Date.now(),
    startMs: Date.now() - 365 * 86400000, endMs: Date.now(),
    steps: [{ id: 'activities', resources: ['activities'], status }],
  });

  await suunto.set({ connectionState: 'connected', connectionAccounts: [{ providerUserId: 'demo-suunto' }],
    connectionHistoryImport: history('processed') });
  await db.doc('users/' + uid + '/meta/Garmin API').update({ connectionHistoryImport: history('requested') });
  await settings.set({ serviceSyncSettings: {
    activitySyncRoutes: { GarminAPI_to_SuuntoApp: { enabled: true } },
    routeDeliverySyncRoutes: { SuuntoApp_to_GarminAPI: { enabled: true } },
  } }, { merge: true });

  const directory = 'app-connections-directory';
  const panel = '.connection-panel';
  const garmin = directory + ' article[aria-label="Garmin"]';
  const tools = panel + ' .service-detail:not([hidden]) ';
  const title = panel + ' .management-title';
  const historyTool = tools + 'button[data-tool="history"]';

  const closeTool = async () => {
    await waitForPanelOpen(awaitUi);
    await click(panel + ' button[aria-label="Close settings"]', 'close to directory');
    await waitForPanelClose(awaitUi);
  };

  async function checkPanelPage(name) {
    await awaitUi(visibleText(title, name), name + ' title');
    await waitForPanelOpen(awaitUi);
    assert.equal(await evaluate('document.querySelectorAll(".connection-panel.mat-drawer-opened").length'), 1);
    assert.equal(await evaluate('!!document.querySelector("mat-dialog-container")'), false, name + ' stays inside settings');
    assert.equal(await evaluate('document.querySelector(".management-body").scrollWidth <= document.querySelector(".management-body").clientWidth + 1'), true, name + ' fits');
  }

  const pressEscape = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
  };

  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi(visibleText(directory, '2 of 5 connected'), 'directory connection count');
  await awaitUi(visibleText(garmin, 'History requested'), 'Garmin request status');
  await awaitUi(visibleText(garmin + ' .paths', 'Needs Course Import'), 'blocked incoming Garmin route');
  await awaitUi(visibleText(directory, '1 active sync path'), 'only the Garmin activity path is active');
  assert.equal(await evaluate('!!document.querySelector("app-analyze-setup, .provider-selector, app-mcp-connections")'), false);
  assert.equal(await evaluate('document.querySelector(".service-data-flow mat-expansion-panel-header").getAttribute("aria-expanded")'), 'false');

  async function checkWidth(width) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width === 1440 ? 960 : 844, mobile: width < 600, deviceScaleFactor: 1 });
    await awaitUi('innerWidth === ' + width, 'viewport width');
    assert.equal(await evaluate(`[...document.querySelectorAll('app-connections-directory, app-connections-directory .row')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)`), true, 'directory fits ' + width);
    await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))');
  }

  const garminMeta = db.doc('users/' + uid + '/meta/Garmin API');
  const account = { providerUserId: 'demo-provider', permissions: ['ACTIVITY_EXPORT', 'HISTORICAL_DATA_EXPORT'] };
  const withCourses = { ...account, permissions: [...account.permissions, 'COURSE_IMPORT'] };
  const withoutActivity = { ...account, permissions: ['HEALTH_EXPORT', 'HISTORICAL_DATA_EXPORT'] };
  const form = tools + 'app-history-import-form ';
  const sleepTab = form + 'nav[aria-label="History data"] button:last-child';
  const review = form + '.review-garmin-permissions';

  await checkWidth(390);

  // Opening a connection after scrolling must cover the space vacated by the hidden app header.
  const googleHealth = directory + ' article[aria-label="Google Health"]';
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 667, mobile: true, deviceScaleFactor: 1 });
  await evaluate('document.querySelector("mat-sidenav-content").scrollTop = 0');
  await awaitUi('!document.querySelector("app-shell-header.app-shell-header--hidden")', 'visible app header');
  await evaluate(`document.querySelector(${JSON.stringify(googleHealth)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await awaitUi('!!document.querySelector("app-shell-header.app-shell-header--hidden")', 'app header hidden after scrolling');
  await click(googleHealth + ' .manage', 'open Google Health after scrolling');
  await checkPanelPage('Google Health settings');
  assert.equal(await evaluate(`(() => {
    const drawer = document.querySelector('.connection-panel');
    const style = getComputedStyle(drawer);
    const visibleOffset = parseFloat(style.getPropertyValue('--qs-visible-top-offset'));
    const layoutOffset = parseFloat(style.getPropertyValue('--qs-layout-top-offset'));
    return visibleOffset < layoutOffset && Math.abs(drawer.getBoundingClientRect().top - visibleOffset) <= 1;
  })()`), true, 'connection drawer covers the hidden app header gap');
  await closePanel(awaitUi, click);
  await evaluate('document.querySelector("mat-sidenav-content").scrollTop = 0');

  const googleMeta = db.doc('users/' + uid + '/meta/Google Health API');
  await googleMeta.set({ connectionState: 'connected', connectionStateGeneration: 'demo-google',
    connectionHistoryImport: { ...history('processed'), startMs: Date.now() - 29 * 86400000 } });
  await awaitUi(visibleText(googleHealth + ' .account', 'Connected'), 'connected Google Health');

  const evidenceDirectory = process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY;

  async function captureGoogleHealth(name) {
    if (!evidenceDirectory) return;

    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    await mkdir(evidenceDirectory, { recursive: true });
    await writeFile(join(evidenceDirectory, name + '.png'), Buffer.from(screenshot.data, 'base64'));
  }

  for (const width of [390, 1440]) {
    await checkWidth(width);
    await click(googleHealth + ' .manage', 'manage connected Google Health');
    await checkPanelPage('Google Health settings');
    await awaitUi(visibleText(tools + '.management-account', 'Connected'), 'Google Health connected overview');
    assert.equal(await evaluate(`document.querySelector('.management-body').scrollTop === 0`), true, 'overview opens at the top');
    assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(tools + 'button[data-tool]')}).length`), 1, 'Google Health offers only its supported history tool');
    assert.equal(await evaluate(`!document.querySelector(${JSON.stringify(tools + 'app-history-import-form')})`), true, 'no history form in the settings overview');
    await captureGoogleHealth('google-health-overview-' + width);
    await click(historyTool, 'open Google Health history');
    await checkPanelPage('Import history');
    await awaitUi(`!!document.querySelector(${JSON.stringify(form + '.panel-import')})`, 'compact Google Health history form');
    await captureGoogleHealth('google-health-history-' + width);
    await click(panel + ' button[aria-label="Back to Google Health settings"]', 'return to Google Health overview');
    await checkPanelPage('Google Health settings');
    await click(tools + '.management-account button', 'review Google Health account');
    await checkPanelPage('Account & permissions');
    await awaitUi(visibleText(tools + 'app-services-google-health', 'Recordings stay private'), 'Google Health account privacy details');
    assert.equal(await evaluate(`!document.querySelector(${JSON.stringify(tools + 'app-history-import-form')})`), true, 'account review has no history form');
    await closeTool();
  }

  await send('Page.navigate', { url: new URL('services?setup=sync', url).href });
  await awaitUi(visibleText('app-services h1', 'Sync between services'), 'sync setup for Google Health');
  await click('.provider-selector a[aria-label="Google Health"]', 'select connected Google Health in sync setup');
  await awaitUi('new URLSearchParams(location.search).get("serviceName") === "Google Health API"', 'Google Health sync tab');
  const syncGoogle = '.service-detail:not([hidden]) app-services-google-health';
  await awaitUi(visibleText(syncGoogle + ' app-connection-history-status', 'Processed'), 'Google Health receipt in sync setup');
  await awaitUi(`!!document.querySelector(${JSON.stringify(syncGoogle + ' app-history-import-form .history-import-form')})`, 'Google Health date form in sync setup');
  assert.equal(await evaluate('!!document.querySelector(".connection-panel, .service-detail:not([hidden]) .management-tools")'), false, 'sync setup retains inline Google Health history');
  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi(visibleText(googleHealth + ' .account', 'Connected'), 'return from Google Health sync setup');
  await googleMeta.delete();
  await awaitUi(visibleText(googleHealth + ' .account', 'Not connected'), 'restore disconnected Google Health');
  await checkWidth(390);

  for (const sleep of [false, true]) {
    await garminMeta.update({ connectionAccounts: [sleep ? account : withoutActivity] });
    await click(garmin + ' .history button', 'review Garmin history permissions');
    await checkPanelPage('Import history');

    if (sleep) await click(sleepTab, 'check sleep access');

    await awaitUi(visibleText(review, 'Review Garmin permissions'), 'actionable history warning');
    const blocked = form + (sleep ? '.sleep-backfill-button' : '.panel-import-action button');
    assert.equal(await evaluate(`document.querySelector('${blocked}').disabled`), true);
    await click(review, 'review missing Garmin permissions');
    await checkPanelPage('Account & permissions');
    const details = tools + 'app-services-garmin .connection-details';
    await awaitUi(visibleText(details + ' [role="status"]', sleep ? 'Allow Health Export' : 'Allow Activity Sync'), 'specific missing grant');
    assert.equal(await evaluate(`(() => {
      const account = document.querySelector('${tools}app-services-garmin');
      const manage = account.querySelector('.connection-details button');
      const disconnect = account.querySelector('.connection-disconnect-button');
      const sync = account.querySelector('.service-sync-summary');
      const bounds = manage.getBoundingClientRect();
      return manage.innerText.includes('Manage in Garmin') && !manage.disabled
        && bounds.top >= account.closest('.management-body').getBoundingClientRect().top && bounds.bottom <= innerHeight
        && disconnect.getBoundingClientRect().top > innerHeight
        && !!(sync.compareDocumentPosition(disconnect) & Node.DOCUMENT_POSITION_FOLLOWING);
    })()`), true, 'show the fix without scrolling and keep Disconnect after automatic sync');
    await click(panel + ' button[aria-label="Back to Import history"]', 'return to blocked import');
    await checkPanelPage('Import history');
    await awaitUi(visibleText(review, 'Review Garmin permissions'), 'restored history warning');
    assert.equal(await evaluate(`!!document.querySelector('${form}.sleep-backfill-section')`), sleep, 'restore the selected history tab');
    await closeTool();
  }

  const directoryIndex = (await send('Page.getNavigationHistory')).currentIndex;

  for (const width of [1440, 820, 390, 320]) {
    await checkWidth(width);

    // Hit the logo, away from both the action label and the shortcut buttons.
    const point = await awaitUi(`(() => {
      const logo = document.querySelector('${garmin} app-service-source-icon');
      logo.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = logo.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;

      return document.elementFromPoint(x, y)?.closest('${garmin} .manage') && { x, y };
    })()`, 'clickable Garmin row at ' + width);

    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await awaitUi(visibleText(panel + ' h2', 'Garmin settings'), 'Garmin account management at ' + width);
    await awaitUi('document.querySelector(".connection-panel").getBoundingClientRect().right <= innerWidth + 1', 'panel in viewport');
    assert.equal(await evaluate('document.querySelector(".connection-panel").offsetWidth === innerWidth'), width < 600);
    assert.equal(await evaluate('document.querySelectorAll(".connection-panel app-services-garmin").length'), 1);

    await waitForPanelOpen(awaitUi);
    await awaitUi('document.activeElement?.getAttribute("aria-label") === "Back to connections"', 'management keyboard focus');
    assert.equal(await evaluate(`!!document.querySelector('.connection-panel [aria-label="Close settings"]')`), false, 'one exit from provider settings');
    await evaluate(`document.querySelector('${historyTool}').focus()`);
    await click(historyTool, 'history inside management');
    await checkPanelPage('Import history');
    await awaitUi(visibleText(tools + ' mat-select', 'years'), 'Garmin history range');
    await awaitUi('document.activeElement?.getAttribute("aria-label") === "Back to Garmin settings"', 'tool keyboard focus');
    await click(tools + ' .history-compact mat-expansion-panel-header', 'show history detail');
    await awaitUi(visibleText(tools + ' .history-explanation', 'range requested'), 'requested activity history detail');
    await click(tools + ' .history-compact mat-expansion-panel-header', 'hide history detail');
    const confirm = tools + ' .confirmation-section input';
    const submit = tools + ' .panel-import-action button';
    assert.equal(await evaluate(`document.querySelector('${submit}').disabled`), true);
    await click(confirm, 'confirm cooldown');
    await awaitUi(`!document.querySelector('${submit}').disabled`, 'confirmation enables import');
    assert.equal(await evaluate(`[...document.querySelectorAll('${tools} .history-tabs button[mat-tab-link]')].every(tab => {
      const rect = tab.getBoundingClientRect();
      const bounds = tab.closest('nav').getBoundingClientRect();

      return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    })`), true, 'both history tabs fit at ' + width);
    await click(tools + ' nav[aria-label="History data"] button:last-child', 'review sleep');
    await awaitUi(visibleText(tools + '.sleep-backfill-section', ''), 'sleep controls');
    await click(tools + ' nav[aria-label="History data"] button:first-child', 'return to activities');
    await awaitUi(`document.querySelector('${confirm}')?.checked`, 'preserved form state');

    if (width === 1440) {
      await pressEscape();
      await checkPanelPage('Garmin settings');
      await awaitUi(`document.activeElement === document.querySelector('${historyTool}')`, 'restore focus to history');
      await pressEscape();
      await awaitUi('!location.search && document.activeElement?.getAttribute("aria-label") === "Manage Garmin"', 'return focus to Garmin');
      await waitForPanelClose(awaitUi);
      await evaluate('window.history.forward()');
      await checkPanelPage('Garmin settings');
      await evaluate('window.history.forward()');
      await checkPanelPage('Import history');
      await evaluate('window.history.back()');
      await checkPanelPage('Garmin settings');
      await evaluate('window.history.back()');
      await waitForPanelClose(awaitUi);
    } else {
      await closeTool();
    }

    assert.equal((await send('Page.getNavigationHistory')).currentIndex, directoryIndex, 'return to the original directory entry');
  }

  await checkWidth(390);
  await click(garmin + ' .manage', 'manage Garmin');
  await waitForPanelOpen(awaitUi);
  await click(tools + '.management-account button', 'review account');
  await checkPanelPage('Account & permissions');
  await awaitUi(visibleText(tools + 'app-garmin-permissions', ''), 'Garmin permissions');
  await click(panel + ' button[aria-label="Back to Garmin settings"]', 'back from account');
  await checkPanelPage('Garmin settings');
  await click(tools + 'button[data-tool="uploads"]', 'review Garmin route uploads');
  await checkPanelPage('Send route files');
  await awaitUi(visibleText(tools + '.provider-tool-panel', 'Allow Course Import'), 'Garmin permissions blocker');
  await closeTool();

  await click(directory + ' article[aria-label="Suunto"] .manage', 'manage Suunto');
  await waitForPanelOpen(awaitUi);
  await click(tools + 'button[data-tool="routes"]', 'manage Suunto routes');
  await checkPanelPage('Route sync');
  await awaitUi(visibleText(tools + ' .delivery-row', 'Garmin Course Import'), 'permission-specific destination');
  await click(tools + 'button[aria-label="Review Garmin connection"]', 'review blocked destination');
  await checkPanelPage('Account & permissions');
  await awaitUi(visibleText(tools + 'app-garmin-permissions', ''), 'destination permissions');
  await awaitUi(visibleText(tools + '.connection-details [role="status"]', 'Allow Course Import'), 'destination-specific permission');
  await click(panel + ' button[aria-label="Back to Route sync"]', 'return to Suunto route delivery');
  await checkPanelPage('Route sync');
  await garminMeta.update({ connectionAccounts: [withCourses] });
  await awaitUi(visibleText(tools + ' .delivery-row', 'Automatic sending on'), 'Course Import enables the saved route');
  await awaitUi(visibleText(directory, '2 active sync paths'), 'count the route once after granting Course Import');
  const coursesOnly = { ...account, permissions: ['COURSE_IMPORT'] };
  await garminMeta.update({ connectionAccounts: [coursesOnly] });
  await awaitUi(visibleText(garmin + ' .paths', 'Needs Activity Export'), 'blocked outgoing Garmin activity');
  await awaitUi(visibleText(directory, '1 active sync path'), 'Course Import still permits route sending');
  await awaitUi(visibleText(tools + ' .delivery-row', 'Automatic sending on'), 'route stays enabled without Activity Export');
  await garminMeta.update({ connectionAccounts: [withoutActivity] });
  await awaitUi(visibleText(directory, 'Garmin needs Activity Export and Course Import'), 'both permissions revoked');
  await garminMeta.update({ connectionAccounts: [account] });
  await awaitUi(visibleText(tools + ' .delivery-row', 'Garmin Course Import'), 'route blocked after revocation');
  await awaitUi(visibleText(directory, '1 active sync path'), 'remove the blocked route from the count');
  await click(tools + 'nav[aria-label="Route sync"] button:last-child', 'switch to importing routes');
  await awaitUi(visibleText(tools + ' .tool-actions button', 'Import existing routes'), 'import routes action');
  await click(panel + ' button[aria-label="Back to Suunto settings"]', 'return to Suunto');
  await checkPanelPage('Suunto settings');

  for (const [tool, source] of [['send-activities', 'files'], ['historical-send', 'saved']]) {
    await click(tools + 'button[data-tool="' + tool + '"]', 'send ' + source);
    await awaitUi('location.pathname === "/send-activities/suunto" && location.search === "?source=' + source + '"', 'Suunto ' + source);
    await evaluate('window.history.back()');
    await checkPanelPage('Suunto settings');
  }

  await closePanel(awaitUi, click);

  for (const name of ['COROS', 'Wahoo']) {
    await click(directory + ' article[aria-label="' + name + '"] .manage', 'manage ' + name);
    await waitForPanelOpen(awaitUi);
    await click(historyTool, 'review history before connecting ' + name);
    await checkPanelPage('Import history');
    await awaitUi(visibleText(tools + ' .connection-history-actions button.qs-mat-primary', 'Connect'), 'reachable Connect ' + name);

    for (const width of [1440, 390]) {
      await checkWidth(width);
      assert.equal(await evaluate(`(() => {
        const status = document.querySelector('${tools}.service-connection-status__copy');
        const options = document.querySelector('${tools}app-connection-history-option');
        return status.getBoundingClientRect().bottom <= options.getBoundingClientRect().top;
      })()`), true, name + ' history controls appear below the account status at ' + width);
    }

    await closeTool();
  }

  const wahoo = db.doc('users/' + uid + '/meta/Wahoo API');
  const coros = db.doc('users/' + uid + '/meta/COROS API');
  const row = name => directory + ' article[aria-label="' + name + '"]';
  const accountAction = tools + '.connection-history-actions button.qs-mat-primary';

  async function checkAccountOrder(name) {
    await awaitUi(`(() => {
      const area = document.querySelector('${tools}');
      const sync = area.querySelector('.service-sync-summary');
      const disconnect = area.querySelector('.connection-disconnect-button');
      return !!sync && !!disconnect && !!disconnect.getClientRects().length
        && sync.getBoundingClientRect().bottom <= disconnect.getBoundingClientRect().top;
    })()`, name + ' Disconnect follows automatic sync');
  }

  async function checkDestination(source, destination, verb) {
    const option = tools + 'mat-button-toggle[value="' + destination.toLowerCase() + '"]';
    const action = tools + '.provider-tool-panel:not([hidden]) button[mat-stroked-button]';
    await click(row(source) + ' .manage', 'manage ' + source);
    await waitForPanelOpen(awaitUi);
    await click(tools + 'button[data-tool$="-sync"]', 'manage automatic sending');
    await checkPanelPage('Automatic sending');
    await click(option + ' button', 'select ' + destination);
    await awaitUi(visibleText(action, verb + ' ' + destination), source + ' to ' + destination);
    await click(action, 'review the destination without starting authorization');
    await checkPanelPage('Account & permissions');
    await awaitUi(visibleText(accountAction, verb), verb + ' on the destination account');
    await awaitUi(visibleText(panel + ' .management-header', 'Automatic sending'), 'return to sending');

    if (verb === 'Reconnect') {
      await checkAccountOrder(destination);
    } else {
      assert.equal(await evaluate(visibleText(tools + '.service-sync-summary', 'Enabled automatic sync')), false);
    }

    await evaluate('window.history.back()');
    await checkPanelPage('Automatic sending');
    await awaitUi(visibleText(option + '.mat-button-toggle-checked', destination), 'restored destination');
    await closeTool();
  }

  const accountState = (name, connectionState) => ({
    connectionState, providerUserId: name, connectionAccounts: [{ providerUserId: name }],
  });

  await checkDestination('Garmin', 'COROS', 'Connect');
  await checkDestination('Suunto', 'Wahoo', 'Connect');
  await coros.set(accountState('demo-coros', 'reconnect_required'));
  await wahoo.set(accountState('demo-wahoo', 'reconnect_required'));
  await awaitUi(visibleText(row('COROS'), 'Reconnect required'), 'expired COROS');
  await awaitUi(visibleText(row('Wahoo'), 'Reconnect required'), 'expired Wahoo');
  await checkDestination('Garmin', 'COROS', 'Reconnect');
  await checkDestination('Suunto', 'Wahoo', 'Reconnect');
  await click(row('COROS') + ' .manage', 'review retained COROS account');
  await awaitUi(visibleText(tools + '.connected-account-line', 'Previous account'), 'COROS is no longer active');
  await closePanel(awaitUi, click);
  const binding = db.doc('demoCorosChecks/' + uid);
  await binding.set({ stale: true });
  await wahoo.update({ connectionState: 'connected' });
  await coros.update({ connectionState: 'connected' });
  await awaitUi(visibleText(row('COROS') + ' .account', 'Status unavailable'), 'COROS stale after retry');
  await awaitUi(visibleText(directory, '3 of 5 connected'), 'exclude the unverified COROS account');

  const receipt = { ...history('failed'), canRetry: true };
  await coros.update({ connectionHistoryImport: receipt });
  await awaitUi(visibleText(directory + ' .issue', 'COROS history'), 'saved failure shortcut during verification outage');
  await click(directory + ' .issue button', 'review saved COROS import during verification outage');
  await checkPanelPage('Import history');
  await click(tools + '.history-compact mat-expansion-panel-header', 'open saved COROS receipt');
  const retryImport = tools + '.history-actions button[mat-stroked-button]';
  await awaitUi('document.querySelector("' + retryImport + '")?.disabled', 'wait to retry the stored import');
  assert.equal(await evaluate('!!document.querySelector("' + tools + 'app-history-import-form")'), false);
  assert.deepEqual((await coros.get()).get('connectionHistoryImport'), receipt);
  await click(tools + '.provider-tool-panel:not([hidden]) button[mat-button]', 'review COROS connection from stored receipt');
  await checkPanelPage('Account & permissions');
  const retryBinding = tools + '.coros-binding-check--error button';
  await awaitUi('document.querySelector("' + retryBinding + '")?.disabled === false', 'COROS verification retry available');
  await click(retryBinding, 'retry COROS verification while still unavailable');
  await awaitUi(visibleText(row('COROS') + ' .account', 'Status unavailable'), 'COROS still unavailable');
  await awaitUi(visibleText(directory + ' .issue', 'COROS history'), 'saved failure shortcut after another unavailable result');
  await click(panel + ' button[aria-label="Back to Import history"]', 'return to COROS receipt');
  await checkPanelPage('Import history');
  await awaitUi('document.querySelector("' + retryImport + '")?.disabled', 'retry remains disabled during verification outage');
  assert.equal(await evaluate('!!document.querySelector("' + tools + 'app-history-import-form")'), false);
  assert.deepEqual((await coros.get()).get('connectionHistoryImport'), receipt);
  await closeTool();

  const toSuunto = 'serviceSyncSettings.activitySyncRoutes.COROSAPI_to_SuuntoApp.enabled';
  const toWahoo = 'serviceSyncSettings.activitySyncRoutes.COROSAPI_to_WahooAPI.enabled';
  await settings.update({ [toSuunto]: true, [toWahoo]: true });
  await click(row('COROS') + ' .manage', 'manage unverified COROS');
  await waitForPanelOpen(awaitUi);
  await click(tools + 'button[data-tool="auto-sync"]', 'manage existing sends from COROS');
  await checkPanelPage('Automatic sending');
  const outgoing = tools + '.provider-tool-panel:not([hidden]) mat-slide-toggle button';

  for (const [destination, key] of [['suunto', toSuunto], ['wahoo', toWahoo]]) {
    await click(tools + 'mat-button-toggle[value="' + destination + '"] button', 'review ' + destination);
    await click(outgoing + '[aria-checked="true"]', 'disable sending to ' + destination);
    await awaitUi('!document.querySelector("' + outgoing + '")', 'cannot re-enable while COROS is unavailable');
    assert.equal((await settings.get()).get(key), false);
  }

  await closeTool();
  await click(garmin + ' .manage', 'manage Garmin while COROS is stale');
  await waitForPanelOpen(awaitUi);
  await click(tools + 'button[data-tool$="-sync"]', 'manage automatic sending');
  await checkPanelPage('Automatic sending');
  await click(tools + 'mat-button-toggle[value="coros"] button', 'select COROS');
  const activities = tools + '.provider-tool-panel:not([hidden]) app-activity-sync-route-control';
  await awaitUi(visibleText(activities, 'Review COROS connection'), 'block automatic activities until verified');
  assert.equal(await evaluate('!!document.querySelector("' + activities + ' mat-slide-toggle")'), false);
  await closeTool();

  const routes = tools + 'app-route-delivery-sync-route-control';
  await click(row('Suunto') + ' .manage', 'manage Suunto while COROS is stale');
  await waitForPanelOpen(awaitUi);
  await click(tools + 'button[data-tool="routes"]', 'manage Suunto routes');
  await checkPanelPage('Route sync');
  await awaitUi(visibleText(routes, 'Review COROS connection'), 'block sending routes until verified');
  assert.equal(await evaluate('!!document.querySelector("' + routes + ' :is(mat-slide-toggle, button[mat-flat-button])")'), false);
  await binding.set({ stale: false });
  await click(routes + ' button[mat-stroked-button]', 'review COROS verification');
  await checkPanelPage('Account & permissions');
  await click(tools + '.coros-binding-check--error button', 'retry COROS verification');
  await awaitUi(visibleText(directory, '4 of 5 connected'), 'connected recovery fixtures');
  await evaluate('window.history.back()');
  await checkPanelPage('Route sync');
  await awaitUi(visibleText(routes + ' button[mat-flat-button]', 'Send routes'), 'allow saved routes after verification');
  await closeTool();

  await click(row('COROS') + ' .history button', 'review the verified COROS import');
  await checkPanelPage('Import history');
  await click(tools + '.history-compact mat-expansion-panel-header', 'open verified COROS receipt');
  await awaitUi('document.querySelector("' + retryImport + '")?.disabled === false', 'retry enabled after verification');
  await awaitUi(visibleText(tools + 'app-history-import-form', ''), 'allow fresh imports after verification');
  await closeTool();
  await coros.update({ connectionHistoryImport: null });

  await click(garmin + ' .manage', 'manage activity export');
  await waitForPanelOpen(awaitUi);
  await click(tools + 'button[data-tool="auto-sync"]', 'manage Garmin sending');
  await checkPanelPage('Automatic sending');

  const garminSuuntoSetting = 'serviceSyncSettings.activitySyncRoutes.GarminAPI_to_SuuntoApp.enabled';
  const garminSuuntoToggle = tools + '.provider-tool-panel:not([hidden]) mat-slide-toggle button';
  await click(tools + 'mat-button-toggle[value="suunto"] button', 'review Garmin to Suunto');
  await garminMeta.update({ connectionAccounts: [withoutActivity] });
  await awaitUi(visibleText(tools + '.qs-warning-box', 'Allow Activity Export'), 'Garmin to Suunto permission guidance');
  await click(garminSuuntoToggle + '[aria-checked="true"]', 'turn off Garmin to Suunto after permission loss');
  await awaitUi('!document.querySelector("' + garminSuuntoToggle + '")', 'cannot re-enable while access is denied');
  await waitFor(async () => (await settings.get()).get(garminSuuntoSetting) === false, 'persisted Garmin to Suunto opt-out');
  await garminMeta.update({ connectionAccounts: [account] });
  await click(garminSuuntoToggle + '[aria-checked="false"]', 'turn on Garmin to Suunto after restoring access');
  await awaitUi(`!!document.querySelector(${JSON.stringify(garminSuuntoToggle + '[aria-checked="true"]')})`, 'automatic sending restored');
  await waitFor(async () => (await settings.get()).get(garminSuuntoSetting) === true, 'persisted Garmin to Suunto opt-in');

  for (const destination of ['wahoo', 'coros']) {
    await click(tools + 'mat-button-toggle[value="' + destination + '"] button', 'review Garmin to ' + destination);
    await garminMeta.update({ connectionAccounts: [withoutActivity] });
    await awaitUi(visibleText(activities, 'Allow Activity Export'), 'permission guidance for ' + destination);
    assert.equal(await evaluate('!!document.querySelector("' + activities + ' mat-slide-toggle")'), false);
    await garminMeta.update({ connectionAccounts: [account] });
    await awaitUi(visibleText(activities + ' mat-slide-toggle', 'Automatically send'), 'restored Garmin access for ' + destination);
  }

  await closeTool();
  await suunto.update({ connectionState: 'reconnect_required' });
  await awaitUi(visibleText(row('Suunto'), 'Reconnect required'), 'expired Suunto');

  for (const source of ['Garmin', 'COROS', 'Wahoo']) {
    await checkDestination(source, 'Suunto', 'Reconnect');
  }

  await suunto.update({ connectionState: 'connected' });
  await awaitUi(visibleText(directory, '4 of 5 connected'), 'restored Suunto');

  for (const name of ['Suunto', 'COROS', 'Wahoo']) {
    await click(row(name) + ' .manage', 'connected ' + name);
    await waitForPanelOpen(awaitUi);
    await click(tools + '.management-account button', 'review ' + name);
    await checkPanelPage('Account & permissions');
    await checkAccountOrder(name);

    if (name === 'Wahoo') {
      await awaitUi(visibleText(accountAction, 'Reconnect'), 'renew connected Wahoo permissions');
      await click(panel + ' button[aria-label="Back to Wahoo settings"]', 'return to Wahoo');
      await click(tools + 'button[data-tool="uploads"]', 'Wahoo route access');
      await checkPanelPage('Send route files');
      await click(tools + '.provider-tool-panel app-status-info button', 'review Wahoo route access');
      await checkPanelPage('Account & permissions');
      await awaitUi(visibleText(accountAction, 'Reconnect'), 'Wahoo route permission renewal');
      await click(panel + ' button[aria-label="Back to Send route files"]', 'restore Wahoo route upload');
      await checkPanelPage('Send route files');
    }

    await closeTool();
  }

  await awaitUi(visibleText(row('COROS') + ' .account', 'Connected'), 'COROS verified on Connections');
  const calls = db.doc('demoCorosCheckCalls/' + uid);
  const beforeMcp = (await calls.get()).get('calls');
  await send('Page.navigate', {url: new URL('services?serviceName=mcp', url).href});
  await awaitUi(visibleText('app-mcp-connections', 'No MCP clients are connected'), 'direct MCP link', 30000);
  await awaitUi(visibleText(row('COROS') + ' .account', 'Status unavailable'), 'COROS verification paused on direct MCP link');
  assert.equal((await calls.get()).get('calls'), beforeMcp, 'direct MCP does not request COROS verification');
  await closePanel(awaitUi, click);
  await awaitUi(visibleText(row('COROS') + ' .account', 'Connected'), 'verification resumes on returning to Connections');
  assert.equal((await calls.get()).get('calls'), beforeMcp + 1);

  const activityToCoros = 'serviceSyncSettings.activitySyncRoutes.GarminAPI_to_COROSAPI.enabled';
  const routeToCoros = 'serviceSyncSettings.routeDeliverySyncRoutes.SuuntoApp_to_COROSAPI.enabled';
  const savedSettings = await settings.get();
  await settings.update({
    [activityToCoros]: true, [routeToCoros]: true,
    'appSettings.themePreference': 'Dark', 'appSettings.theme': 'Dark',
  });
  // Hold verification until the browser has observed it, even when another provider is late.
  const savedWahoo = (await wahoo.get()).data();
  assert.ok(savedWahoo);
  const beforeHold = (await calls.get()).get('calls');
  await wahoo.set({ connectionState: null, connectionAccounts: [] });
  await binding.set({ stale: false, holdVerification: true });
  await checkWidth(390);
  await send('Page.reload', { ignoreCache: true });
  await awaitUi(visibleText(garmin + ' .account', 'Connected'), 'Garmin loaded during COROS verification');
  await awaitUi(visibleText(row('Suunto') + ' .account', 'Connected'), 'Suunto loaded during COROS verification');
  await awaitUi(visibleText(row('COROS') + ' .account', 'Checking'), 'saved COROS connection awaiting verification');
  await waitFor(async () => (await calls.get()).get('calls') === beforeHold + 1, 'held COROS verification started');
  await delay(6500);
  await wahoo.set(savedWahoo);
  await awaitUi(visibleText(row('Wahoo') + ' .account', 'Connected'), 'delayed Wahoo readiness during COROS verification');

  const pendingPath = source => `Array.from(document.querySelectorAll(${JSON.stringify(row(source) + ' .paths button')}))
    .some(button => button.innerText.includes('COROS') && button.innerText.includes('Checking…') && !button.querySelector('.warning'))`;

  await awaitUi(pendingPath('Garmin'), 'neutral Garmin to COROS activity path');
  await awaitUi(pendingPath('Suunto'), 'neutral Suunto to COROS route path');
  await awaitUi(visibleText('.service-data-flow', 'Checking sync connections…'), 'neutral sync summary while verification is pending');
  assert.equal(await evaluate(visibleText(directory, 'Needs connection')), false);
  await binding.update({ holdVerification: false });
  await awaitUi(visibleText(directory, '4 of 5 connected'), 'all four activity providers verified', 20000);
  assert.equal(await evaluate(pendingPath('Garmin')), false);
  assert.equal(await evaluate(pendingPath('Suunto')), false);
  assert.equal(await evaluate(visibleText(directory, 'Needs connection')), false);

  const flowHeader = '.service-data-flow mat-expansion-panel-header';
  await click(flowHeader + '[aria-expanded="false"]', 'expand verified data flow');
  const matrix = '.provider-data-flow-matrix__mobile';

  for (const [source, kind] of [['Garmin', 'activity'], ['Suunto', 'route']]) {
    const active = matrix + ' button.provider-data-flow-matrix__route--active[aria-label="Manage ' + kind + ' delivery from ' + source + ' to COROS, On"] small';
    await awaitUi(visibleText(active, 'On'), 'saved ' + kind + ' path from ' + source + ' to COROS is active');
  }

  console.log('Verified both saved Garmin and Suunto delivery paths to COROS are On after verification.');
  await click(flowHeader + '[aria-expanded="true"]', 'collapse verified data flow');
  await binding.set({ stale: false });
  await settings.update({
    [activityToCoros]: savedSettings.get(activityToCoros) ?? false,
    [routeToCoros]: savedSettings.get(routeToCoros) ?? false,
  });

  await wahoo.set({ connectionState: null, connectionAccounts: [] });
  await coros.set({ connectionState: null, connectionAccounts: [] });
  await awaitUi(visibleText(directory, '2 of 5 connected'), 'restored directory');


  // Use the demo account preference so a saved theme cannot mask the browser setting.
  await settings.update({ 'appSettings.themePreference': 'Dark', 'appSettings.theme': 'Dark' });
  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi('document.body?.classList.contains("dark-theme")', 'saved dark theme');
  await awaitUi(visibleText(garmin, 'History requested'), 'dark directory after reload');

  await checkWidth(1440);
  await checkWidth(390);
  await click(garmin + ' .history button', 'review Garmin import');
  await checkPanelPage('Import history');
  await awaitUi(visibleText('.management-header', 'Connections'), 'shortcut returns directly to directory');
  await closeTool();
  await awaitUi('!document.querySelector("mat-dialog-container")', 'closed import tool');
  await click(directory + ' article[aria-label="Suunto"] .paths button', 'edit incoming Garmin activities');
  await checkPanelPage('Automatic sending');
  await awaitUi(visibleText(tools + '.provider-tool-panel', 'Send Garmin activities to Suunto'), 'source activity sync tool');
  assert.equal(await evaluate(`(() => {
    const selector = document.querySelector('${tools}.activity-sync-destination-selector');
    return selector.getBoundingClientRect().right <= selector.parentElement.getBoundingClientRect().right;
  })()`), true, 'destination selector fits the phone panel');
  const selectedWahoo = visibleText(tools + 'app-activity-sync-route-control', 'Send Garmin activities to Wahoo');
  await click(tools + 'mat-button-toggle[value="wahoo"] button', 'switch destination from the shortcut');
  await awaitUi(selectedWahoo, 'Wahoo destination');
  await garminMeta.update({ connectionAccounts: [withCourses] });
  await awaitUi(visibleText(directory, '2 active sync paths'), 'restore route access before changing activity sync');
  const routeSetting = 'serviceSyncSettings.activitySyncRoutes.GarminAPI_to_SuuntoApp.enabled';
  await settings.update({ [routeSetting]: false });
  await awaitUi(visibleText(directory, '1 active sync path'), 'live settings update');
  assert.equal(await evaluate(selectedWahoo), true, 'refresh keeps the chosen destination');
  await settings.update({ [routeSetting]: true });
  await awaitUi(visibleText(directory, '2 active sync paths'), 'restored sync settings');
  await closeTool();
  await awaitUi('!document.querySelector("mat-dialog-container")', 'closed sync tool');
  const failed = history('failed');
  failed.steps[0].message = 'Please reconnect to restore permission.';
  await suunto.update({ connectionHistoryImport: failed });
  await awaitUi(visibleText(directory + ' .issue', 'Finished with issues'), 'live history issue');
  await click(directory + ' .issue button', 'review failed history');
  await checkPanelPage('Import history');
  await awaitUi(visibleText(tools + '.history-compact', 'Finished with issues'), 'Suunto import issue');
  await click(tools + '.history-compact mat-expansion-panel-header', 'show failed import details');
  await click(tools + '.history-actions button[mat-button]', 'review reconnect options');
  await awaitUi(visibleText(tools + '.connection-history-actions button.qs-mat-primary', 'Reconnect'), 'review without starting authorization');
  await checkPanelPage('Account & permissions');
  await awaitUi(visibleText(panel + ' .management-hint', 'Reconnect Suunto to restore access for your history import'), 'reconnect explains the failed import');
  await checkAccountOrder('Suunto');
  assert.equal(await evaluate(visibleText(tools + '.connected-account-line', 'Connected:')), false, 'no empty connection date');
  await click(panel + ' button[aria-label="Back to Import history"]', 'return to the failed import');
  await checkPanelPage('Import history');
  await closeTool();
  await suunto.update({ connectionState: 'reconnect_required' });
  await awaitUi(visibleText(directory, '1 of 5 connected'), 'reconnect removes Suunto from count');
  await awaitUi(visibleText(directory, '2 paths need a connection'), 'inactive sync paths');
  await click(directory + ' .issue button', 'review saved import during reconnect');
  await checkPanelPage('Import history');
  await awaitUi(visibleText(tools + '.history-compact', 'Finished with issues'), 'saved failure remains available');
  await click(tools + '.history-compact mat-expansion-panel-header', 'show saved failure details');
  await awaitUi(visibleText(tools + '.history-actions', 'Review reconnect options'), 'separate reconnect action');
  assert.equal(await evaluate('location.search.includes("reconnect=")'), false);
  assert.deepEqual((await suunto.get()).get('connectionHistoryImport'), failed);
  await closeTool();
  const skipped = history('skipped');
  skipped.steps[0].message = 'Authorization expired. Reconnect Suunto to import activities.';
  await suunto.update({ connectionHistoryImport: skipped });
  await click(directory + ' .issue button', 'review import skipped for authorization');
  await checkPanelPage('Import history');
  await click(tools + '.history-compact mat-expansion-panel-header', 'show skipped import details');
  await awaitUi(visibleText(tools + '.step-explanation', skipped.steps[0].message), 'retained authorization reason');
  assert.equal(await evaluate('location.search.includes("reconnect=")'), false);
  assert.deepEqual((await suunto.get()).get('connectionHistoryImport'), skipped);
  await closeTool();
  await click(directory + ' .issue a', 'review reconnect');
  await awaitUi(visibleText(panel + ' app-services-suunto', 'Reconnect'), 'existing reconnect controls');
  await closePanel(awaitUi, click);
  await click(directory + ' a[aria-label="Manage MCP permissions"]', 'manage MCP');
  await awaitUi(visibleText('app-mcp-connections', 'No MCP clients are connected'), 'free app management', 30000);
  await closePanel(awaitUi, click);
  await send('Page.navigate', {url: new URL('services?serviceName=Garmin%20API&tool=history', url).href});
  await checkPanelPage('Import history');
  await awaitUi('!location.search.includes("tool=")', 'consumed history link');
  await click(panel + ' button[aria-label="Back to Garmin settings"]', 'return from notification');
  await checkPanelPage('Garmin settings');
  await closePanel(awaitUi, click);
  await send('Page.navigate', {url: new URL('services?serviceName=Garmin%20API&reconnect=1', url).href});
  await checkPanelPage('Garmin settings');
  await awaitUi(visibleText(tools + '.connection-history-actions button.qs-mat-primary', 'Reconnect'), 'reconnect despite healthy metadata');
  await closePanel(awaitUi, click);
  await send('Page.navigate', {url: new URL('dashboard', url).href});
  await awaitUi('location.pathname === "/dashboard" && !!document.querySelector(".dashboard-readiness-hrv")', 'dashboard before notification');
  const dashboardIndex = (await send('Page.getNavigationHistory')).currentIndex;
  await send('Page.navigate', {url: new URL('services?serviceName=Suunto%20app&tool=history', url).href});
  await checkPanelPage('Import history');
  await awaitUi('!location.search.includes("tool=")', 'consumed direct import link');
  await click(tools + '.history-compact mat-expansion-panel-header', 'open saved failure from notification');
  await click(tools + '.history-actions button[mat-button]', 'review reconnect from direct import link');
  await checkPanelPage('Account & permissions');
  await closeTool();
  assert.equal((await send('Page.getNavigationHistory')).currentIndex, dashboardIndex + 1, 'close unwinds the review entry');
  await evaluate('window.history.back()');
  await awaitUi('location.pathname === "/dashboard"', 'Back reaches the page before the direct link');
  await evaluate('window.history.forward()');
  await waitForPanelClose(awaitUi);
  assert.equal(await evaluate('location.pathname'), '/services', 'Forward reaches the closed Connections page');
  assert.equal((await db.doc('demoAuthorizations/' + uid).get()).get('completions'), 1);
  console.log('Verified the Connections directory, single-panel tools, keyboard and browser navigation, shortcuts, recovery, app permissions and deep links.');
}
