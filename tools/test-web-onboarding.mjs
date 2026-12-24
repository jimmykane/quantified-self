import { checkDirectory } from './test-web-connections.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { waitFor } from './angular-browser-test.mjs';
import { buildDemoGpx, demoAddress, demoIdToken, demoProject, fetchDemoJson } from './android/demo-fixtures.mjs';

// Fixed synthetic IDs exercise opposite sides of the production assignment without a test override.
export async function runOnboardingJourneys(runBrowser) {
  assert.equal(process.env.GCLOUD_PROJECT, demoProject);
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, demoAddress('auth'));
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, demoAddress('firestore'));
  const app = initializeApp({ projectId: demoProject }, 'analyze-demo');
  const db = getFirestore(app);
  const auth = getAuth(app);

  try {
    const batch = db.batch();
    batch.set(db.doc('configuration/stripeBilling'), { requestsEnabled: true });
    batch.set(db.doc('configuration/billingTrials'), { revision: 1, proTrialDays: null, basicTrialDays: null });
    batch.set(db.doc('products/pro'), { active: true, name: 'Pro', metadata: { firebaseRole: 'pro' } });

    for (const [id, trialDays, cadence] of [['price_Month', 7, { interval: 'month', unit_amount: 299 }],
      ['price_Year', 14, { recurring: { interval: 'year' }, unit_amount: 2999 }]]) {
      batch.set(db.doc('products/pro/prices/' + id), { active: true, type: 'recurring', currency: 'eur', metadata: { trial_days: String(trialDays) }, ...cadence });
      batch.set(db.doc('stripeBillingPrices/' + id), { product: 'pro', active: true, mode: 'subscription', trialDays });
    }

    await batch.commit();

    for (const [userId, syncWidth] of [['demo-onboarding-1', null], ['demo-onboarding-3', null], ['demo-sync-1440', 1440], ['demo-sync-390', 390]]) {
      const account = { userId, email: userId + '@example.test', password: 'Local-' + randomUUID() };
      await auth.createUser({ uid: userId, email: account.email, password: account.password, emailVerified: true });
      await db.doc('users/' + userId).set({ displayName: 'Demo Athlete', email: account.email, onboardingCompleted: false });
      // A missing marker identifies a legacy account and would never exercise the invitation.
      await db.doc('users/' + userId + '/config/settings').set({ appSettings: { unitSetupCompleted: false } });
      await runBrowser(account, { auth, db, providerFirst: userId === 'demo-onboarding-1', syncWidth });
    }
  } finally {
    await deleteApp(app);
  }
}

export async function checkSyncJourney({ account, auth, db, syncWidth, url, click, awaitUi, visibleText, evaluate, send, signal }) {
  const uid = account.userId;
  await useViewport(send, awaitUi, syncWidth);
  await click('mat-radio-button[value=sync] input', 'Sync between services');
  await awaitUi(visibleText('app-sync-compatibility', 'Garmin Connect cannot receive completed activities'), 'compatibility before checkout');
  await click('.onboarding-actions button.qs-mat-primary', 'Continue to account policies');
  await awaitUi(`(() => {
    const required = [...document.querySelectorAll('.onboarding-form input[type=checkbox][required]')];
    if (!required.length) return false;
    for (const box of required) if (!box.checked) box.click();
    return true;
  })()`, 'required policies for sync');
  await click('.onboarding-form button[type=submit]', 'save sync onboarding policies');
  await awaitUi('location.pathname === "/subscriptions" && location.search.includes("setup=sync")', 'contextual Pro offer');
  await awaitUi(visibleText('app-sync-compatibility', 'Garmin Connect cannot receive completed activities'), 'compatibility before payment');
  await awaitUi(visibleText('.trial-offer-copy', '7-day free trial'), 'live monthly trial terms');
  await click('button.subscribe-btn[aria-label$="Choose Monthly"]', 'choose monthly Pro');
  const pending = db.collection('customers/' + uid + '/checkout_sessions');

  const session = await waitFor(async () => (await pending.get()).docs.find(item => !item.get('url')),
    'accepted sync checkout request', 30000, signal);

  const data = session.data();
  assert.equal(data.price, 'price_Month');
  assert.equal(data.trial_period_days, 7);
  assert.equal(data.success_url, new URL('payment/success?setup=sync', url).href);
  assert.equal(data.cancel_url, new URL('subscriptions?setup=sync', url).href);
  await auth.setCustomUserClaims(uid, { stripeRole: 'pro' });
  await session.ref.update({ url: data.success_url, status: 'ready' });
  await awaitUi(visibleText('#membership-status-title', 'Welcome to Pro'), 'confirmed membership');
  await click('app-payment-success mat-card-actions button.qs-mat-primary', 'continue to sync Connections');
  await awaitUi(visibleText('app-services h1', 'Sync between services'), 'sync context after checkout');
  await awaitUi(visibleText('.service-data-flow__empty', 'Connect your source and destination'), 'first transfer connection guidance');
  assert.equal(await evaluate('!!document.querySelector(".first-transfer")'), false);
  // Substitute the two provider connection results in the local demo. The full Analyze
  // journeys independently exercise provider authorization, decline and reconnect.
  await db.doc('users/' + uid + '/meta/Garmin API').set({ connectionState: 'connected', connectionAccounts: [
    { providerUserId: 'demo-garmin', permissions: ['ACTIVITY_EXPORT', 'HISTORICAL_DATA_EXPORT'] },
  ] });
  await db.doc('users/' + uid + '/meta/Suunto app').set({ connectionState: 'connected', connectionAccounts: [{ providerUserId: 'demo-suunto' }] });
  await awaitUi(visibleText('.first-transfer-actions a', 'Garmin'), 'first transfer button after both connections');
  await click('.first-transfer-actions a', 'first saved transfer');
  await awaitUi('location.pathname === "/send-activities/suunto" && new URLSearchParams(location.search).get("from") === "Garmin API"', 'selected saved transfer path');
  await awaitUi(visibleText('.saved-selection mat-select', 'Garmin API'), 'preview source');
  assert.equal(await evaluate('!!document.querySelector(".batch-actions")'), false, 'no batch created on navigation');
  await captureEvidence(send, evaluate, '.saved-selection', 'first-transfer-preview-' + syncWidth);
  await click('mat-button-toggle[value="files"] button', 'switch to Local files');
  await awaitUi('new URLSearchParams(location.search).get("source") === "files" && !new URLSearchParams(location.search).has("from") && !!document.querySelector(".dropzone")', 'leave the prefilled route');
  await click('mat-button-toggle[value="saved"] button', 'return to Saved activities');
  await awaitUi('new URLSearchParams(location.search).get("source") === "saved" && !new URLSearchParams(location.search).has("from") && document.querySelector(".saved-selection mat-select")?.textContent.trim() === ""', 'generic preview includes all sources');
  assert.equal(await evaluate('!!document.querySelector(".batch-actions")'), false, 'switching sources never creates a batch');
  await captureEvidence(send, evaluate, '.saved-selection', 'first-transfer-generic-' + syncWidth);
  await checkExpiredSend({ db, uid, send, url, awaitUi, visibleText, evaluate, width: syncWidth });
  console.log('Verified Sync onboarding, generic source reset and expired-send recovery at ' + syncWidth + 'px.');
}

async function checkExpiredSend({ db, uid, send, url, awaitUi, visibleText, evaluate, width }) {
  const id = 'demo-expired-send';
  const ref = db.doc('users/' + uid + '/activitySends/' + id);
  const now = Date.now();
  const batch = db.batch();
  batch.set(ref, { id, provider: 'suunto', source: 'saved', state: 'complete', revision: 1,
    accountLabel: 'Demo Suunto account', createdAt: now - 8 * 86400000, updatedAt: now,
    reviewed: true, total: 51, finished: 51, expiresAt: now - 1000 });

  for (let index = 1; index <= 51; index++) {
    const rowId = String(index).padStart(3, '0');
    const failed = index === 51;
    batch.set(ref.collection('rows').doc(rowId), { id: rowId, name: 'Demo recording ' + rowId + '.fit', sport: 'Running',
      startDate: now - 9 * 86400000, size: 1024, warnings: [], status: failed ? 'needs_action' : 'delivered',
      recovery: failed ? 'retry_send' : 'none', message: failed ? 'Processing failed' : 'Delivered', attempts: 1 });
  }

  await batch.commit();
  await send('Page.navigate', { url: new URL('send-activities/suunto?source=saved&batch=' + id, url).href });
  const banner = '.send-review > p[role="status"]';
  const precaution = 'Check the destination before starting a new send with an eligible original or fresh FIT export.';
  await awaitUi('document.querySelectorAll(".send-row").length === 50', 'expired send first results page');
  await awaitUi(visibleText(banner, precaution), 'destination check before loading more rows');
  await captureEvidence(send, evaluate, banner, 'expired-recovery-' + width);
  await awaitUi(`(() => {
    const more = [...document.querySelectorAll('.send-review button')].find(button => button.textContent.trim() === 'Show more activities');
    if (!more || more.disabled) return false;
    more.click(); return true;
  })()`, 'load later failed activity');
  await awaitUi('document.querySelectorAll(".send-row").length === 51', 'expired send second results page');
  await awaitUi(visibleText(banner, precaution), 'destination check remains after pagination');
  assert.equal(await evaluate('!!document.querySelector("button[aria-label^=\\"Retry sending\\"]")'), false, 'expired send cannot retry');
}

async function uploadRecording(account, name, start) {
  const credential = await demoIdToken(account);

  const result = await fetchDemoJson('functions', '/' + demoProject + '/europe-west2/uploadActivity', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + credential, 'Content-Type': 'application/octet-stream',
      'X-File-Extension': 'gpx', 'X-Original-Filename': name + '.gpx',
    },
    body: buildDemoGpx(start),
  });

  assert.ok(result.eventId);

  return '/user/' + account.userId + '/event/' + result.eventId;
}

async function useViewport(send, awaitUi, width) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 844 : 960, mobile: width < 600, deviceScaleFactor: 1 });
  await awaitUi('innerWidth === ' + width, 'viewport width ' + width);
}

async function captureEvidence(send, evaluate, selector, name) {
  const directory = process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY;

  if (!directory) return;
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))))');
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, name + '.png'), Buffer.from(screenshot.data, 'base64'));
}

async function checkSyncSetup({ db, uid, send, url, awaitUi, visibleText, click, evaluate }) {
  await send('Page.navigate', { url: new URL('services?setup=sync', url).href });
  await awaitUi(visibleText('app-services h1', 'Sync between services'), 'Sync setup title');
  await awaitUi('document.querySelector(".service-data-flow mat-expansion-panel-header")?.getAttribute("aria-expanded") === "true"', 'expanded Sync setup');
  await click('.provider-selector a[href*="Suunto"]', 'Suunto setup tab');
  await awaitUi('location.search.includes("setup=sync") && location.search.includes("Suunto")', 'preserved sync context');
  assert.equal(await evaluate('!!document.querySelector("app-connections-directory, .connection-panel, app-analyze-setup")'), false);
  assert.equal(await evaluate('document.querySelector(".provider-selector a[href*=Suunto]")?.getAttribute("aria-selected")'), 'true');
  await click('.service-detail:not([hidden]) button[aria-label="Choose dates & data for Suunto"]', 'sync setup history');
  await awaitUi(visibleText('mat-dialog-container', 'Import history'), 'existing sync setup dialog');
  assert.equal(await evaluate('!!document.querySelector(".connection-panel")'), false);
  await click('button[aria-label="Close tools dialog"]', 'close sync setup history');
  await awaitUi('!document.querySelector("mat-dialog-container")', 'back to sync setup');
  await db.doc('users/' + uid + '/meta/Suunto app').set({
    connectionState: 'connected', connectionAccounts: [{ providerUserId: 'demo-suunto' }],
  });

  for (const width of [1440, 390]) {
    await useViewport(send, awaitUi, width);
    await send('Page.navigate', { url: new URL('services?setup=sync', url).href });
    await awaitUi(visibleText('.first-transfer-actions a', 'Garmin'), 'connected first transfer path');
    assert.equal(await evaluate('document.querySelectorAll(".first-transfer-actions a").length'), 1);
    assert.equal(await evaluate('document.querySelector(".first-transfer").scrollWidth <= document.querySelector(".first-transfer").clientWidth + 1'), true);
    await captureEvidence(send, evaluate, '.first-transfer', 'first-transfer-' + width);
    await click('.first-transfer-actions a', 'open the first saved transfer');
    await awaitUi('location.pathname === "/send-activities/suunto" && new URLSearchParams(location.search).get("from") === "Garmin API"', 'selected destination and source');
    await awaitUi(visibleText('.saved-selection mat-select', 'Garmin API'), 'prefilled Garmin source');
    await awaitUi(visibleText('.saved-selection', 'Start with one recent day.'), 'small first-transfer preview guidance');
    assert.equal(await evaluate('!!document.querySelector("button[aria-label^=\\"Retry sending\\"]")'), false);
  }
}

export async function checkAnalyzeJourney({ account, auth, db, providerFirst, url, click, awaitUi, visibleText, evaluate, send, signal }) {
  const uid = account.userId;
  const name = providerFirst ? 'Garmin' : 'Suunto';
  const service = providerFirst ? 'Garmin API' : 'Suunto app';
  const progress = db.doc('users/' + uid + '/config/analyzeSetup');
  const provider = 'app-analyze-setup button[aria-label="Choose ' + name + '"]';
  const trial = 'app-analyze-setup button.qs-mat-primary';
  const connect = 'app-services-' + name.toLowerCase() + ' button.qs-mat-primary';
  const width = providerFirst ? 1440 : 390;
  await useViewport(send, awaitUi, width);
  // Every full-page return loses the navigation hint. Firebase Auth remains signed in.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'sessionStorage.removeItem("qs.analyze-setup.v1")',
  });

  const preferences = 'app-preferences-setup [aria-label="Preferences setup"]';
  const preferenceCount = 'document.querySelectorAll(' + JSON.stringify(preferences) + ').length';

  async function expectNoPreferences(step) {
    assert.equal(await evaluate('!!document.querySelector("app-connections-directory, .connection-panel, .provider-selector")'), false,
      name + ' showed regular connection controls during ' + step);
    assert.equal(await evaluate(preferenceCount), 0,
      name + ' showed Dashboard preferences during ' + step);
  }

  async function visitOwnerDashboard() {
    await send('Page.navigate', { url: new URL('dashboard', url).href });
    await awaitUi(visibleText(preferences, 'Review preferences'), 'unfinished preferences on the owner Dashboard');
    assert.equal(await evaluate(preferenceCount), 1, 'Expected one Dashboard preferences invitation');
  }

  async function resumeOnDashboard(action) {
    await visitOwnerDashboard();
    await awaitUi(visibleText('.dashboard-no-activity .resume-setup', action), 'dashboard recovery: ' + action, 30000);
    await click('.resume-setup', 'resume ' + action);
  }

  await click('mat-radio-button[value=sync] input', 'Sync between services');
  await awaitUi(visibleText('app-sync-compatibility', 'Garmin Connect cannot receive completed activities'), 'completed activity restriction before checkout');
  await click('app-sync-compatibility button[aria-controls="sync-compatibility-details"]', 'expand compatibility');
  await click('app-sync-compatibility button[aria-label^="From:"]', 'choose Suunto as recording source');
  await awaitUi(`(() => {
    const option = [...document.querySelectorAll('button[role="menuitemradio"]')].find(button => button.innerText.trim() === 'Suunto');
    if (!option || !option.getClientRects().length) return false;
    option.click(); return true;
  })()`, 'Suunto source');
  await awaitUi(visibleText('app-sync-compatibility', 'Completed activities: Unsupported.'), 'Suunto to Garmin completed activities blocked');
  await awaitUi(visibleText('app-sync-compatibility', 'Course Import permission'), 'Garmin route exception');
  await awaitUi('!document.querySelector(".cdk-overlay-pane .mat-mdc-menu-panel")', 'compatibility menu closed');
  assert.equal(await evaluate('document.querySelector("app-onboarding .field-guide").scrollWidth <= document.querySelector("app-onboarding .field-guide").clientWidth + 1'), true);
  await captureEvidence(send, evaluate, 'app-sync-compatibility', 'onboarding-compatibility-' + width);
  await click('mat-radio-button[value=analyze] input', 'Analyze my training');
  await click('.onboarding-actions button.qs-mat-primary', 'Continue');
  await awaitUi(`(() => {
    const required = [...document.querySelectorAll('.onboarding-form input[type=checkbox][required]')];
    if (!required.length) return false;
    for (const box of required) if (!box.checked) box.click();
    return true;
  })()`, 'the required policies');
  await click('.onboarding-form button[type=submit]', 'Save policies');
  await awaitUi('location.pathname === "/subscriptions" && document.querySelector("app-analyze-setup") !== null', 'guided setup');
  await expectNoPreferences('initial setup');
  const profile = await db.doc('users/' + uid).get();
  assert.equal(profile.get('onboardingCompleted'), true);
  const legal = await db.doc('users/' + uid + '/legal/agreements').get();
  assert.equal(legal.get('acceptedTos'), true);
  assert.notEqual(legal.get('acceptedTrackingPolicy'), true);

  if (providerFirst) {
    await awaitUi(visibleText('app-analyze-setup p', 'after 7 days free'), 'monthly offer before choosing a service');
    await awaitUi(visibleText('app-analyze-setup p', 'after 14 days free'), 'annual offer before choosing a service');
    await expectNoPreferences('service selection');
    await click(provider, 'Garmin before checkout');
  } else {
    await awaitUi('!document.querySelector("app-analyze-setup .choices")', 'no provider step before checkout');
  }

  await waitFor(async () => {
    const saved = await progress.get();

    return saved.get('stage') === 'offer' && (!providerFirst || saved.get('provider') === service);
  }, 'persisted Analyze offer', 15000, signal);
  await click('app-analyze-setup footer > button', 'doing this later');
  await awaitUi(visibleText('.dashboard-no-activity .resume-setup', 'Review plans'), 'deferred setup reminder');
  await resumeOnDashboard('Review plans');
  await awaitUi(visibleText('#setup-title', providerFirst ? name : 'Bring in your workouts'), 'restoring the correct offer');

  async function checkout(cancel) {
    const days = providerFirst ? 14 : 7;
    await awaitUi('document.querySelectorAll("app-analyze-setup mat-radio-button").length === 2', 'both billing periods');

    if (cancel) await click('app-analyze-setup mat-radio-button:last-child input', 'annual plan');

    if (providerFirst) {
      await awaitUi('document.querySelector("app-analyze-setup mat-radio-button:last-child input")?.checked',
        'annual plan remaining selected across cancellation');
    }

    await awaitUi(visibleText(trial, 'Start ' + days + '-day free trial'), 'live trial terms');
    await expectNoPreferences('plan selection');
    await click(trial, 'trial checkout');
    const pending = db.collection('customers/' + uid + '/checkout_sessions');

    const session = await waitFor(async () => (await pending.get()).docs.find(item => !item.get('url')),
      'a checkout request accepted by Firestore Rules', 30000, signal);

    const data = session.data();
    const saved = await progress.get();
    assert.equal(saved.get('stage'), 'checkout');
    assert.equal(saved.get('priceId'), data.price);
    assert.equal(saved.get('provider'), providerFirst ? service : null);
    assert.equal(data.price, providerFirst ? 'price_Year' : 'price_Month');
    assert.equal(data.trial_period_days, days);
    assert.equal(data.trial_policy_revision, 1);
    assert.equal(data.success_url, new URL('payment/success?setup=analyze', url).href);
    assert.equal(data.cancel_url, new URL('subscriptions?setup=analyze', url).href);
    // Stand in for the external checkout response only. Let the app handle the actual redirect and claim refresh.

    if (!cancel) await auth.setCustomUserClaims(uid, { stripeRole: 'pro' });
    await session.ref.update({ url: cancel ? data.cancel_url : data.success_url, status: 'ready' });
  }

  if (providerFirst) {
    await checkout(true);
    await awaitUi(visibleText('app-analyze-setup', 'Checkout closed'), 'the checkout cancellation');
    await awaitUi(visibleText('#setup-title', 'Garmin'), 'remembered provider');
  }

  await checkout(false);
  await awaitUi('location.pathname === "/services" && document.querySelector("app-analyze-setup") !== null',
    'automatic return to Connections', 35000);

  if (!providerFirst) {
    await awaitUi(visibleText('#setup-title', 'Where are your workouts?'), 'service picker after checkout');
    await expectNoPreferences('service selection');
    await click(provider, 'Suunto after checkout');
  }

  await awaitUi(visibleText('app-connection-history-option', '1 year'), 'one year of history');
  await expectNoPreferences('provider connection after checkout');
  await waitFor(async () => (await progress.get()).get('provider') === service, 'saved service', 15000, signal);
  const history = 'app-connection-history-option input[type=checkbox]';
  await click(history, 'opting out of past workouts');
  await waitFor(async () => (await progress.get()).get('history') === false, 'saved history opt-out', 15000, signal);
  await resumeOnDashboard('Connect ' + name);
  await awaitUi(`document.querySelector('${history}')?.checked === false`, 'preserved history opt-out');
  await click(history, 'opting back into past workouts');
  await awaitUi(visibleText('app-connection-history-option', '1 year'), 'recovered history choice');
  await expectNoPreferences('resuming connection from the Dashboard');
  await click(connect, name + ' connection');
  const authorization = db.doc('demoAuthorizations/' + uid);

  // The callable can cold-start before the browser ever leaves Connections.
  await waitFor(async () => (await authorization.get()).get('declined') === providerFirst,
    'the first ' + name + ' authorization response', 35000, signal);

  if (providerFirst) {
    await awaitUi(visibleText('mat-snack-bar-container', 'Access was declined'), 'provider denial');
    await expectNoPreferences('provider denial');
    await click(connect, 'retrying after denial');
  }

  const accountMeta = db.doc('users/' + uid + '/meta/' + service);

  if (providerFirst) {
    const accountProjection = { providerUserId: 'demo-provider', permissions: ['HEALTH_EXPORT'] };
    await awaitUi(visibleText('app-first-workout', 'hasn’t reported'), 'unreported Garmin permissions', 30000);
    await accountMeta.update({ connectionAccounts: [accountProjection] });
    await awaitUi(visibleText('app-first-workout', 'allow Activity Sync'), 'missing activity access');
    await awaitUi(visibleText('app-first-workout button', 'Manage in Garmin'), 'permission management');
    assert.equal(await evaluate(visibleText('app-first-workout', 'Waiting for your first activity')), false);
    await accountMeta.update({ connectionState: 'reconnect_required' });
    await awaitUi(visibleText(connect, 'Reconnect'), 'guided reconnect action');
    assert.equal(await evaluate('!!document.querySelector("app-first-workout")'), false);
    await accountMeta.update({
      connectionState: 'connected',
      connectionAccounts: [{ ...accountProjection, permissions: ['ACTIVITY_EXPORT', 'HISTORICAL_DATA_EXPORT'] }],
    });
  }

  await awaitUi(visibleText('app-first-workout', 'Waiting for your first activity'), 'waiting for a recording', 30000);
  assert.equal((await authorization.get()).get('declined'), false);
  assert.equal((await accountMeta.get()).get('connectionState'), 'connected');
  await awaitUi('location.search.includes("setup=analyze") && !/[?&](code|state|error|connect)=/.test(location.search)', 'clean return URL');
  await waitFor(async () => (await progress.get()).get('stage') === 'connections', 'saved clean return', 15000, signal);
  await expectNoPreferences('provider return');
  await resumeOnDashboard('View progress');
  await awaitUi(visibleText('app-first-workout', 'Waiting for your first activity'), 'waiting after cold start');
  assert.equal((await authorization.get()).get('completions'), 1);
  await expectNoPreferences('waiting for the first workout');
  await click('app-first-workout button[aria-expanded]', 'sample workout');
  await awaitUi(visibleText('app-first-workout h2', 'Sample workout'), 'clearly labelled sample');
  const now = Date.now();
  const newest = await uploadRecording(account, 'Latest run', now - 3600000);
  const rows = 'app-first-workout app-calendar-activity-row a';
  await awaitUi(visibleText(rows, 'Latest run'), 'live replacement by the uploaded GPX', 30000);
  await awaitUi('!document.querySelector("app-first-workout app-public-feature-preview")', 'sample removal');
  const older = await uploadRecording(account, 'Earlier run', now - 86400000);
  const paths = JSON.stringify([newest, older]);
  const inOrder = `JSON.stringify([...document.querySelectorAll(${JSON.stringify(rows)})].map(a => a.pathname)) === ${JSON.stringify(paths)}`;
  await awaitUi(inOrder, 'recordings in workout order after a late import');
  await awaitUi(visibleText('app-first-workout a[href*="focus=readiness"]', 'Training & recovery'), 'recurring analysis after the first real activity');
  assert.equal(await evaluate('document.querySelector("app-first-workout").scrollWidth <= document.querySelector("app-first-workout").clientWidth + 1'), true);
  await captureEvidence(send, evaluate, 'app-first-workout', 'first-workout-' + width);
  const beforeReload = await evaluate('performance.timeOrigin');
  await send('Page.reload', { ignoreCache: true });
  await awaitUi(`performance.timeOrigin !== ${beforeReload} && (${inOrder})`, 'guided setup restored after a reload');
  await expectNoPreferences('workouts after reload');
  await click(rows, 'the most recent recording');
  await awaitUi('location.pathname === ' + JSON.stringify(newest), 'owner activity details');
  await awaitUi(visibleText('button[aria-label="Add activity tags"]', ''), 'loaded activity controls');
  await expectNoPreferences('activity details');

  await visitOwnerDashboard();
  const dismiss = providerFirst ? '.preferences-actions button:last-child' : '.preferences-dismiss';
  await click(preferences + ' ' + dismiss, providerFirst ? 'Keep defaults' : 'Dismiss preferences');
  const settings = db.doc('users/' + uid + '/config/settings');
  await waitFor(async () => (await settings.get()).get('appSettings.unitSetupCompleted') === true,
    'saved preference completion', 15000, signal);
  await awaitUi(preferenceCount + ' === 0', 'preferences removed after dismissal');

  if (providerFirst) {
    await checkSyncSetup({ db, uid, send, url, awaitUi, visibleText, click, evaluate });
    await checkDirectory({ db, uid, settings, send, url, awaitUi, visibleText, click, evaluate });
  }

  console.log('Verified Analyze ' + (providerFirst ? 'provider first' : 'plan first') + ' through opening the newest GPX.');
}
