import assert from 'node:assert/strict';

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

export async function checkStarterDirectory({ send, url, awaitUi, visibleText, click, evaluate }) {
  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi(visibleText('app-connections-directory', '0 of 4 connected'), 'Starter directory');
  assert.equal(await evaluate('!!document.querySelector("app-mcp-connections, .connection-panel.mat-drawer-opened")'), false);
  await click('app-connections-directory a[aria-label="Explore Pro Garmin"]', 'review Garmin on Starter');
  await awaitUi(visibleText('.connection-panel .membership-offer', 'Keep using Starter'), 'Starter offer without checkout');
  await closePanel(awaitUi, click);
  await click('app-connections-directory a[aria-label="Manage MCP permissions"]', 'free MCP on Starter');
  await awaitUi(visibleText('app-mcp-connections', 'No MCP clients are connected'), 'Starter MCP access', 30000);
  console.log('Verified the Starter directory, provider offer and free MCP access.');
}

export async function checkDirectory({ db, uid, settings, send, url, awaitUi, visibleText, click, evaluate }) {
  const suunto = db.doc('users/' + uid + '/meta/Suunto app');

  const history = (status) => ({
    runId: 'demo-import', active: false, updatedAtMs: Date.now(),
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
  const closeTool = () => click('button[aria-label="Close tools dialog"]', 'close tool');

  const pressEscape = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
  };

  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi(visibleText(directory, '2 of 4 connected'), 'directory connection count');
  await awaitUi(visibleText(garmin, 'History requested'), 'Garmin request status');
  await awaitUi(visibleText(directory, '2 active sync paths'), 'unique active paths');
  assert.equal(await evaluate('!!document.querySelector("app-analyze-setup, .provider-selector, app-mcp-connections")'), false);
  assert.equal(await evaluate('document.querySelector(".service-data-flow mat-expansion-panel-header").getAttribute("aria-expanded")'), 'false');

  async function checkWidth(width) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width === 1440 ? 960 : 844, mobile: width < 600, deviceScaleFactor: 1 });
    await awaitUi('innerWidth === ' + width, 'viewport width');
    assert.equal(await evaluate(`[...document.querySelectorAll('app-connections-directory, app-connections-directory .row')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)`), true, 'directory fits ' + width);
    await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))');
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

    if (width === 1440) {
      await waitForPanelOpen(awaitUi);
      await awaitUi('document.activeElement?.getAttribute("aria-label") === "Back to connections"', 'management keyboard focus');
      await click(panel + ' button[aria-label="Choose dates & data for Garmin"]', 'history inside management');
      await awaitUi('!!document.activeElement?.closest("mat-dialog-container")', 'history dialog focus');
      await pressEscape();
      await awaitUi('!document.querySelector("mat-dialog-container")', 'Escape closes the history dialog');
      await awaitUi('!!document.activeElement?.closest(".connection-panel")', 'dialog returns focus to management before the second Escape');
      assert.equal(await evaluate('location.search.includes("Garmin") && !!document.querySelector(".connection-panel.mat-drawer-opened")'), true);
      await pressEscape();
      await awaitUi('!location.search && document.activeElement?.getAttribute("aria-label") === "Manage Garmin"', 'return focus to Garmin');
      await waitForPanelClose(awaitUi);
      await evaluate('window.history.forward()');
      await awaitUi('location.search.includes("Garmin") && !!document.querySelector(".connection-panel.mat-drawer-opened")', 'Forward reopens management');
      await waitForPanelOpen(awaitUi);
      await evaluate('window.history.back()');
      await waitForPanelClose(awaitUi);
    } else {
      await closePanel(awaitUi, click);
    }

    assert.equal((await send('Page.getNavigationHistory')).currentIndex, directoryIndex, 'return to the original directory entry');
  }

  // Use the demo account preference so a saved theme cannot mask the browser setting.
  await settings.update({ 'appSettings.themePreference': 'Dark', 'appSettings.theme': 'Dark' });
  await send('Page.navigate', { url: new URL('services', url).href });
  await awaitUi('document.body?.classList.contains("dark-theme")', 'saved dark theme');
  await awaitUi(visibleText(garmin, 'History requested'), 'dark directory after reload');

  await checkWidth(1440);
  await checkWidth(390);
  await click(garmin + ' .history button', 'review Garmin import');
  await awaitUi(visibleText('mat-dialog-container', 'Import history'), 'Garmin import tool');
  await closeTool();
  await awaitUi('!document.querySelector("mat-dialog-container")', 'closed import tool');
  await click(directory + ' article[aria-label="Suunto"] .paths button', 'edit incoming Garmin activities');
  await awaitUi(visibleText('mat-dialog-container', 'Send activities to Suunto'), 'source activity sync tool');
  await closeTool();
  await awaitUi('!document.querySelector("mat-dialog-container")', 'closed sync tool');
  await suunto.update({ connectionHistoryImport: history('failed') });
  await awaitUi(visibleText(directory + ' .issue', 'Finished with issues'), 'live history issue');
  await click(directory + ' .issue button', 'review failed history');
  await awaitUi(visibleText('mat-dialog-container', 'Suunto'), 'Suunto import tool');
  await closeTool();
  await suunto.update({ connectionState: 'reconnect_required' });
  await awaitUi(visibleText(directory, '1 of 4 connected'), 'reconnect removes Suunto from count');
  await awaitUi(visibleText(directory, '2 paths need a connection'), 'inactive sync paths');
  await click(directory + ' .issue a', 'review reconnect');
  await awaitUi(visibleText(panel + ' app-services-suunto', 'Reconnect'), 'existing reconnect controls');
  await closePanel(awaitUi, click);
  await click(directory + ' a[aria-label="Manage MCP permissions"]', 'manage MCP');
  await awaitUi(visibleText('app-mcp-connections', 'No MCP clients are connected'), 'free app management', 30000);
  await closePanel(awaitUi, click);
  await send('Page.navigate', {url: new URL('services?serviceName=Garmin%20API&tool=history', url).href});
  await awaitUi(visibleText('mat-dialog-container', 'History import'), 'history notification deep link');
  await awaitUi('!location.search.includes("tool=")', 'consumed history link');
  await closeTool();
  await closePanel(awaitUi, click);
  assert.equal((await db.doc('demoAuthorizations/' + uid).get()).get('completions'), 1);
  console.log('Verified the Connections directory, shortcuts, recovery, app permissions and deep links.');
}
