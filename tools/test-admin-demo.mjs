import { authorization, checkDemoGrant } from './test-demo-mcp.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDemoAccount, demoIdToken, demoProject, demoUrl } from './android/demo-fixtures.mjs';

function dispatchDemoTask(job) {
  return fetch(demoUrl('functions', '/' + demoProject + '/europe-west3/processDemoAccount'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CloudTasks-TaskName': job.run,
      'X-CloudTasks-TaskRetryCount': '0', 'X-CloudTasks-QueueName': 'processDemoAccount' },
    body: JSON.stringify({ data: job }),
  });
}

export async function rehearseAdmin(directory, browser) {
  const local = createRequire(join(directory, 'functions/index.cjs'));
  const admin = local('firebase-admin');
  const src = name => local('./lib/functions/src/' + name);
  const { marker, BUCKET, requireLocal } = src('demo/target');
  requireLocal(demoProject, 'pilot-operator');
  const app = admin.initializeApp({ projectId: demoProject, storageBucket: BUCKET });
  src('bootstrap').initializeFirebase();

  try {
    const athlete = await createDemoAccount({ pilot: true });
    const uid = athlete.userId;
    const operator = await createDemoAccount({ pilot: true });
    await admin.auth().setCustomUserClaims(operator.userId, { admin: true });

    const token = await demoIdToken(athlete);
    const endpoint = demoUrl('functions', '/' + demoProject + '/europe-west3/manageDemoAccounts');

    for (const [headers, expected] of [[{}, 401], [{ Authorization: 'Bearer ' + token }, 403]]) {
      const denied = await fetch(endpoint, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { mode: 'list' } }) });

      assert.equal(denied.status, expected);
    }

    if (browser) {
      await admin.firestore().doc('users/' + operator.userId + '/config/settings').update({ 'appSettings.themePreference': 'System' });

      if (process.env.QS_DEMO_BASELINE) await browser({ ...operator, target: uid, before: true });

      const conflict = admin.firestore().doc('users/' + uid + '/sleepSessions/occupied');
      await conflict.create({ synthetic: false });
      let task;

      const unsubscribe = marker(uid).onSnapshot(snapshot => {
        if (snapshot.get('state') !== 'queued' || task) return;
        task = dispatchDemoTask({ uid, run: snapshot.get('run') });
      });

      try {
        await browser({ ...operator, target: uid, unblock: () => conflict.delete() });
        assert.ok(task);
        assert.equal((await task).status, 204);
        const account = await admin.firestore().doc('users/' + uid).get();
        assert.equal(account.get('demoAccount.state'), 'ready');
        await checkDemoGrant(local, src, uid, account.get('demoAccount'));
        await browser({ ...athlete, managed: true });
      } finally {
        unsubscribe();
      }

      return;
    }

    const { manage, owner } = src('demo/management');
    const { manifestRef } = src('demo/ownership');
    const { processDemo } = src('demo/worker');
    const { defaultDemoConfig, demoConnectionLimit } = local('./lib/shared/admin-demo');
    const db = admin.firestore();
    const jobs = [];
    const week = 7 * 86400000;
    let now = Date.now() - week;
    const submit = request => manage(operator.userId, request, async job => { jobs.push(job); }, now);
    const config = { ...defaultDemoConfig, history: 28, profile: 'cyclist' };

    const resetConfig = { ...config, profile: 'runner', recovery: false, routes: false };

    const plan = (action, retryAction) => ({
      mode: 'preview', selection: { uid, config: action === 'reset' ? resetConfig : config, duration: 30, action, retryAction },
    });

    async function confirmAction(action, retryAction, dispatch) {
      const request = plan(action, retryAction);
      const preview = await submit(request);
      const confirm = { ...request, mode: 'confirm', token: preview.token };
      await assert.rejects(submit({ ...confirm, selection: { ...confirm.selection, duration: 14 } }));
      const result = dispatch ? await manage(operator.userId, confirm, dispatch, now) : await submit(confirm);
      await assert.rejects(submit(confirm));

      return result;
    }

    async function apply(action, retryAction) {
      await confirmAction(action, retryAction);

      if (jobs.length) {
        const job = jobs.shift();
        await Promise.all([processDemo(job), processDemo(job)]);
        await processDemo(job);
      }

      console.log('Demo operation', action, (await owner(uid).get()).get('demoAccount.state'));
    }

    await assert.rejects(submit({ ...plan('populate'), bypass: true }));
    await assert.rejects(submit({ ...plan('populate'), selection: { ...plan('populate').selection, uid: operator.userId } }));
    const other = owner(uid).collection('events').doc('other');
    await other.create({ synthetic: false });
    await assert.rejects(submit(plan('populate')), /fresh account/);
    await other.delete();
    const connections = owner(uid).collection('mcpConnections');
    const retained = connections.doc('demo-0');
    await retained.create({ status: 'revoked', revokedAtMs: now });
    await assert.rejects(submit(plan('populate')), /Existing data or connections/);
    await retained.delete();
    const preview = await submit(plan('populate'));
    now += 11 * 60000;
    await assert.rejects(submit({ ...plan('populate'), mode: 'confirm', token: preview.token }), /Preview expired/);
    const tombstone = db.doc('userDeletionTombstones/' + uid);
    await tombstone.create({ synthetic: true });
    await assert.rejects(submit(plan('populate')), /dedicated/);
    await tombstone.delete();

    // Exercise the same enqueue-error handling used by the callable and the scheduler's actual due-job scan.
    // Only the transport is injected: the recovery dispatch runs the real Frankfurt loopback task handler.
    const { dispatchDemoJob, recoverDueDemoAccounts } = src('demo/handlers');
    const initialAttempts = [];

    const confirmed = await confirmAction('populate', undefined, job => dispatchDemoJob(job, async data => {
      initialAttempts.push(data);
      throw new Error('Synthetic enqueue failure');
    }));

    assert.equal(confirmed.demo.state, 'queued');
    assert.equal(initialAttempts.length, 1);
    const originalJob = initialAttempts[0];
    const queued = await owner(uid).get();
    const queuedMarker = await marker(uid).get();
    assert.equal(queued.get('demoAccount.state'), 'queued');
    assert.equal(queuedMarker.get('state'), 'queued');
    assert.equal(queuedMarker.get('run'), originalJob.run);
    assert.equal(queued.get('demoWakeAt'), now + 300000);
    assert.equal(jobs.length, 0);

    const recovered = [];
    const recoveryTime = Date.now();
    assert.ok(queued.get('demoWakeAt') <= recoveryTime);
    await recoverDueDemoAccounts(async job => {
      recovered.push(job);
      assert.equal((await owner(uid).get()).get('demoWakeAt'), recoveryTime + 300000);
      assert.equal((await dispatchDemoTask(job)).status, 204);
    }, recoveryTime);
    assert.deepEqual(recovered, [originalJob]);
    const ready = await owner(uid).get();
    assert.equal(ready.get('demoAccount.state'), 'ready');
    assert.equal((await marker(uid).get()).get('state'), 'ready');
    assert.equal((await marker(uid).get()).get('run'), originalJob.run);
    assert.equal(ready.get('demoWakeAt'), ready.get('demoAccount.expires'));
    await recoverDueDemoAccounts(async job => { recovered.push(job); }, recoveryTime + 300000);
    assert.deepEqual(recovered, [originalJob]);
    console.log('Demo failed enqueue recovered to ready through the regional task handler without another confirmation.');

    const { requireRegularAccount } = src('shared/demo-access');
    await assert.rejects(requireRegularAccount(uid), { code: 'permission-denied' });
    await requireRegularAccount(operator.userId);

    const upload = await fetch(demoUrl('functions', '/' + demoProject + '/europe-west3/uploadActivity'), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream',
        'X-File-Extension': 'fit' }, body: Buffer.from('invalid'),
    });

    assert.equal(upload.status, 403);
    const invoke = (handler, data) => handler.run({ data, auth: { uid }, app: { appId: 'local-rehearsal' } });
    const dateKey = src('demo/generator').dateKey;

    const health = () => invoke(src('health/callable').queryHealthRange, {
      startDate: dateKey(now - week), endDate: dateKey(now - 86400000),
      providers: ['GarminAPI'], metricIds: [local('./lib/shared/health').HEALTH_METRIC_IDS.Steps], sourceRecordLimit: 10,
    });

    const planHistory = () => src('training-plans/history').getTrainingScheduleHistoryForUser(uid, {
      scope: { kind: 'plan', id: 'demo-base' }, limit: 2,
    });

    assert.equal((await health()).observations.length, 7);
    assert.equal((await planHistory()).entries.length, 2);
    const templates = src('training-plans/plan-template-callable').trainingPlanTemplates;
    await assert.rejects(invoke(templates, { action: 'save', planId: 'demo-base', revision: 8 }), /Account unavailable/);
    const library = src('training-plans/workout-library').mutateWorkoutLibraryForUser;
    await assert.rejects(library(uid, { mutationId: 'create-1', operation: {
      kind: 'create', itemId: 'template-1', title: 'Run', structure: {
        version: 1, sport: 'Running', nodes: [{ kind: 'step', id: 'step-1', purpose: 'work', ending: { kind: 'time', seconds: 1800 }, targets: [] }],
      },
    } }), /account is unavailable/);
    const current = await manifestRef(uid).get();
    // Simulate delayed delete deliveries from an earlier generation against still-present paths.

    for (const [collection, handler, key] of [
      ['events', src('events/cleanup').cleanupEventFile, 'eventId'],
      ['routes', src('routes/cleanup').cleanupRouteFiles, 'routeId'],
    ]) {
      const [data] = (await owner(uid).collection(collection).limit(1).get()).docs;
      assert.equal(data.get('syntheticDemo'), true);
      await handler.run({ data, params: { userId: uid, [key]: data.id } });
    }

    assert.equal((await marker(uid).get()).get('state'), 'ready');
    assert.equal((await submit({ mode: 'list' })).rows.length, 1);
    // A previous page's last UID may no longer be a demo. It must not restart pagination.
    assert.deepEqual(await submit({ mode: 'list', after: 'zz-removed' }), { rows: [], next: null });
    await apply('verify');
    assert.equal((await manifestRef(uid).get()).get('ledger.revision'), current.get('ledger.revision'));
    const originals = current.get('ledger.originals');
    now = Date.now();
    await apply('refresh');
    const updated = await manifestRef(uid).get();
    const appended = updated.get('ledger.originals');
    const versions = new Map(updated.get('ledger.sources').map(entry => [entry.path, entry.version]));

    for (const entry of current.get('ledger.sources')) assert.ok(entry.version.isEqual(versions.get(entry.path)));
    assert.ok(appended.length > originals.length);

    for (const original of originals) assert.ok(appended.some(file => file.path === original.path && file.generation === original.generation));
    await assert.rejects(submit(plan('refresh')), /yesterday/);
    await apply('extend');
    const revoked = await checkDemoGrant(local, src, uid, (await owner(uid).get()).get('demoAccount'));
    await apply('expire');
    await revoked();
    await apply('extend');
    await revoked();
    // Force a preflight conflict on an owned tree. An expiry during recovery must never reopen access.
    const extra = owner(uid).collection('events').doc('foreign');
    await extra.create({ synthetic: false });
    await assert.rejects(apply('reset'), /Demo sources changed/);
    assert.ok((await extra.get()).exists);
    assert.equal((await owner(uid).get()).get('demoAccount.state'), 'failed');
    assert.equal((await admin.storage().bucket().getFiles({ prefix: owner(uid).path + '/' }))[0].length, appended.length);
    await assert.rejects(submit(plan('remove')), /interrupted/);
    await apply('expire');
    await apply('extend');
    assert.equal((await owner(uid).get()).get('demoAccount.state'), 'failed');
    await extra.delete();
    await assert.rejects(submit(plan('retry')), /operation changed/);
    await assert.rejects(submit(plan('retry', 'verify')), /operation changed/);
    await apply('retry', 'reset');
    const resumed = (await owner(uid).get()).get('demoAccount');
    assert.equal(resumed.state, 'ready');
    assert.deepEqual(resumed.config, resetConfig);
    assert.equal(resumed.counts.events, 19);
    assert.equal(resumed.counts.routes, 0);
    assert.equal(resumed.counts.days, 0);
    assert.ok((await owner(uid).collection('sleepSessions').get()).empty);
    assert.ok((await owner(uid).collection('healthSourceRecords').get()).empty);
    assert.ok((await owner(uid).collection('routes').get()).empty);
    assert.notEqual((await manifestRef(uid).get()).get('ledger.revision'), current.get('ledger.revision'));
    assert.equal((await connections.get()).size, 1);
    const fill = db.batch();

    for (let i = 0; i < demoConnectionLimit - 2; i++) {
      fill.create(connections.doc('demo-' + i), { status: 'pending', pendingAuthorizationCodeHash: 'local-only' });
    }

    await fill.commit();
    await authorization(src, ['metrics:read'], 'https://partner.example/second.json').connect(uid);
    await assert.rejects(authorization(src, ['metrics:read'], 'https://partner.example/overflow.json').connect(uid),
      { code: 'access_denied' });
    const existing = authorization(src);
    const reconnected = await existing.connect(uid);
    const expired = Date.now() - 60000;
    await owner(uid).update({ 'demoAccount.expires': expired, demoWakeAt: expired });
    // The app must respect the deadline even if the scheduler has not yet changed the ready state.
    await assert.rejects(existing.authenticate(reconnected.token));
    await assert.rejects(health(), { code: 'permission-denied' });
    await assert.rejects(planHistory(), /no longer available/);
    await assert.rejects(invoke(src('health/activity-callable').queryActivityHealthRange, {}), { code: 'permission-denied' });
    await assert.rejects(invoke(src('derived-metrics/ensure-derived-metrics').ensureDerivedMetrics, {}), { code: 'permission-denied' });
    await src('demo/handlers').recoverDemoAccounts.run({});
    assert.equal((await owner(uid).get()).get('demoAccount.state'), 'expired');
    const closed = await connections.get();
    assert.equal(closed.size, demoConnectionLimit);
    assert.ok(closed.docs.every(doc => doc.get('status') === 'revoked' && !doc.get('pendingAuthorizationCodeHash')));
    await assert.rejects(existing.authenticate(reconnected.token));
    await apply('remove');
    assert.equal((await marker(uid).get()).get('state'), 'removed');
    assert.ok(!(await manifestRef(uid).get()).exists);
    assert.ok(!(await owner(uid).get()).get('demoAccount'));
    assert.equal((await admin.storage().bucket().getFiles({ prefix: owner(uid).path + '/' }))[0].length, 0);
    assert.equal((await db.collection('users').get()).size, 2);
    await requireRegularAccount(uid);

    for (const name of [...src('demo/verification').sourceCollections, 'derivedMetrics', 'trainingLoadCache']) {
      assert.deepEqual(await owner(uid).collection(name).listDocuments(), [], name);
    }

    assert.deepEqual(await owner(uid).collection('metaData').listDocuments(), []);
    assert.deepEqual(await marker(uid).collection('originals').listDocuments(), []);
    assert.ok(!(await marker(uid).collection('history').get()).empty);

    const repopulate = plan('populate');
    const reviewed = await submit(repopulate);
    const original = (await retained.get()).data();
    const blocked = /unverified MCP connections/;
    await retained.set({ status: 'active', revokedAtMs: null });
    await assert.rejects(submit({ ...repopulate, mode: 'confirm', token: reviewed.token }), blocked);

    for (const record of [
      { status: 'pending', revokedAtMs: null },
      { status: 'revoked', revokedAtMs: null },
      { ...original, pendingAuthorizationCodeHash: 'awaiting-exchange' },
    ]) {
      await retained.set(record);
      await assert.rejects(submit(repopulate), blocked);
    }

    await retained.set(original);
    const overflow = connections.doc('overflow');
    await overflow.create(original);
    await assert.rejects(submit(repopulate), blocked);
    await overflow.delete();
    await apply('populate');
    assert.equal((await owner(uid).get()).get('demoAccount.state'), 'ready');
    const preserved = await connections.get();
    assert.equal(preserved.size, demoConnectionLimit);
    assert.ok(preserved.docs.every(doc => doc.get('status') === 'revoked'));
    await assert.rejects(existing.authenticate(reconnected.token));
    await assert.rejects(existing.refresh(reconnected.token), { code: 'invalid_grant' });
    const renewed = await existing.connect(uid);
    await assert.rejects(existing.authenticate(reconnected.token));
    await existing.authenticate(renewed.token);

    for (const name of ['mail', 'trainingDeliveryQueue', 'customers', 'stripeBillingJobs', 'garminAPITokens']) {
      assert.ok((await db.collection(name).get()).empty, name);
    }
  } finally {
    await app.delete();
  }
}

export async function checkAdminPages({ send, url, awaitUi, visibleText, evaluate, click, errors, account }) {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const directory = process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY;
  const before = account.before;
  const workspace = 'app-admin-user-workspace';
  const dialog = 'app-demo-dialog';
  const demos = 'app-admin-demo-accounts';

  async function capture(name) {
    await evaluate('Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {})))');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'No page overflow');

    if (name.startsWith('after-users')) {
      const opaque = await evaluate(`Array.from(document.querySelectorAll('app-admin-user-table .mat-column-actions'))
        .map(cell => getComputedStyle(cell).backgroundColor)`);

      assert.ok(opaque.length >= 2 && opaque.every(color => color.startsWith('rgb(')), name + ' requires opaque sticky action cells, got ' + JSON.stringify(opaque));
    }

    if (!directory) return;
    await mkdir(directory, { recursive: true });
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(directory, name + '.png'), Buffer.from(screenshot.data, 'base64'));
  }

  async function viewport(width, value) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 844 : 960, mobile: width < 600, deviceScaleFactor: 1 });
  }

  async function press(label) {
    await awaitUi(`(() => {
      const button = Array.from(document.querySelectorAll('button')).find(el => el.innerText.trim().endsWith(${JSON.stringify(label)}) && el.getClientRects().length);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`, label);
  }

  try {
    await viewport(1440, 'light');
    await send('Page.navigate', { url: new URL('admin/users?tab=users', url).href });
    await awaitUi(visibleText(workspace, account.target), 'verified test owner', 40000);
    await capture(before ? 'before-users' : 'after-users');

    await viewport(390, 'dark');
    await awaitUi('document.body.classList.contains("dark-theme")', 'system dark theme');
    await capture(before ? 'before-users-mobile' : 'after-users-mobile');

    if (before) return;
    await viewport(1440, 'light');
    const started = Date.now();
    await click('button[aria-label="Mark as demo"]', 'eligible account action');
    await awaitUi(visibleText(dialog + ' mat-dialog-content', '112 days'), 'default Starter options');
    await awaitUi(visibleText(dialog + ' .notice', 'any read-only MCP permission'), 'demo permission notice');
    await capture('setup');
    await press('Preview');
    await awaitUi(visibleText(dialog + ' [role=alert]', 'fresh account'), 'nonempty owner blocked', 40000);
    await capture('blocked');
    await account.unblock();
    await press('Cancel');
    await awaitUi("!document.querySelector('app-demo-dialog')", 'closed blocked preview');
    await viewport(390, 'dark');
    await awaitUi('document.body.classList.contains("dark-theme")', 'system dark theme');
    await click('button[aria-label="Mark as demo"]', 'eligible account action on mobile');
    await awaitUi(visibleText(dialog + ' mat-dialog-content', '112 days'), 'default Starter options on mobile');
    await capture('setup-mobile');
    await press('Preview');
    await awaitUi(visibleText(dialog + ' mat-dialog-content', '76'), 'exact activity count', 40000);
    assert.ok(await evaluate(`document.querySelector('${dialog} button[mat-flat-button]').disabled`));
    await capture('preview-mobile');
    await viewport(1440, 'light');
    await capture('preview');
    await click(dialog + ' input[type="checkbox"]', 'dedicated account confirmation');
    await press('Mark as demo and populate');
    console.log('Automated operator interaction (ms)', Date.now() - started);
    await awaitUi(visibleText(demos, '76 activities'), 'provisioned account in Demo accounts', 150000);
    await capture('progress');
    await awaitUi(visibleText(demos + ' tbody', 'Ready'), 'verified status', 150000);
    await capture('demo-accounts');
    await viewport(390, 'dark');
    await evaluate("document.querySelector('app-admin-demo-accounts td.actions').scrollIntoView({block:'end'})");
    await capture('demo-accounts-mobile');
    await click(demos + ' td.actions button', 'manage demo');
    await capture('actions-mobile');
    await press('Verify data');
    await press('Preview');
    await awaitUi(visibleText(dialog + ' mat-dialog-content', '76'), 'read-only verification preview');
    await press('Cancel');
    assert.deepEqual(errors, [], 'Browser errors');
  } catch (error) {
    console.error(await evaluate('document.body.innerText.slice(-1600)'));
    throw error;
  }
}
