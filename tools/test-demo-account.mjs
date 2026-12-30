import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { testPartner } from './test-demo-mcp.mjs';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { enroll } from './demo-account.mjs';
import { demoIdToken, demoProject, demoUrl, demoUserDocument } from './android/demo-fixtures.mjs';

export async function rehearse(directory, browser) {
  const local = createRequire(join(directory, 'functions/index.cjs'));
  const admin = local('firebase-admin');
  const src = name => local('./lib/functions/src/' + name);
  const { parseCommand, marker, BUCKET, requireLocal } = src('demo/target');
  requireLocal(demoProject, 'pilot-rehearsal');
  const app = admin.initializeApp({ projectId: demoProject, storageBucket: BUCKET });
  src('bootstrap').initializeFirebase();
  const db = admin.firestore();

  try {
    const { execute } = src('demo/provisioning');

    async function provision() {
      const account = await enroll(admin, src('demo/target'), async userId => {
        await assert.rejects(execute(parseCommand(['--project', demoProject, '--uid', userId])), /dedicated/);
      });

      const uid = account.userId;
      const run = (args, observe) => execute(parseCommand([...args, '--project', demoProject, '--uid', uid]), observe);
      const ref = marker(uid);
      const plan = await run([]);
      assert.equal((await ref.get()).get('state'), 'eligible');
      const entry = join(directory, 'functions/lib/functions/src/scripts/provision-demo-account.js');
      const preview = await promisify(execFile)(process.execPath, [entry, '--project', demoProject, '--uid', uid]);
      assert.deepEqual(JSON.parse(preview.stdout.trim().split('\n').at(-1)), plan);
      const apply = ['apply', '--confirm-uid', uid, '--plan-digest', plan.run];
      const resume = ['resume', '--confirm-uid', uid, '--run', plan.run];
      await assert.rejects(run(['apply', '--confirm-uid', uid, '--plan-digest', '0'.repeat(64)]), /confirm/);
      const started = Date.now();
      await assert.rejects(run(apply, async stage => {
        if (stage !== 'retained') return;
        await assert.rejects(run(resume), /active/);
        throw new Error('test interruption');
      }), /test interruption/);
      assert.equal((await run(['status'])).state, 'failed');
      await assert.rejects(run(resume, async stage => {
        if (stage === 'sources') throw new Error('test after sources');
      }), /test after sources/);
      const ready = await run(resume);
      assert.equal(ready.state, 'ready');
      console.log('Pilot provision including recovery (ms)', Date.now() - started, JSON.stringify(ready));
      const before = (await ref.get()).updateTime;
      const rerun = Date.now();
      assert.deepEqual(await run(apply), ready);
      assert.deepEqual(await run(['verify']), ready);
      assert.ok(before.isEqual((await ref.get()).updateTime));
      console.log('Pilot read-only repeat and verification (ms)', Date.now() - rerun);

      return { account, ready, run };
    }

    const a = await provision();
    const b = await provision();
    assert.notEqual(a.ready.run, b.ready.run);
    assert.equal((await db.collection('users').get()).size, 2);
    await assertIsolation(db, a.account, b.account);

    try {
      await browser?.(a.account);
    } finally {
      await testPartner({ local, src, db, a, b });
    }

    await marker(b.account.userId).update({ 'options.expires': Date.now() - 1 });
    await assert.rejects(b.run(['verify']), /No current evaluation/);
    await db.doc('userDeletionTombstones/' + b.account.userId).create({ createdAt: new Date() });
    await assert.rejects(b.run(['status']), /deletion in progress/);
    const used = await enroll(admin, src('demo/target'));
    await db.doc('users/' + used.userId + '/events/unrelated').create({ name: 'Unrelated' });
    await assert.rejects(execute(parseCommand(['--project', demoProject, '--uid', used.userId])), /Existing account data/);
    console.log('Verified expiry, active deletion fence and rejection of an occupied owner.');
  } catch (error) {
    console.error(error);
    throw error;
  } finally {
    await app.delete();
  }
}

async function assertIsolation(db, first, second) {
  const uid = first.userId;
  const event = (await db.collection('users/' + uid + '/events').limit(1).get()).docs[0];
  const file = encodeURIComponent(event.get('originalFiles')[0].path);
  const a = await demoIdToken(first);
  const b = await demoIdToken(second);

  async function check(service, path, token, status, method = 'GET') {
    const response = await fetch(demoUrl(service, path), { method, redirect: 'error',
      headers: { Authorization: (service === 'storage' ? 'Firebase ' : 'Bearer ') + token },
      body: method === 'PATCH' ? JSON.stringify({ fields: {} }) : undefined });

    assert.equal(response.status, status, service + ' ' + method);
    await response.body?.cancel();
  }

  const owner = demoUserDocument(uid);
  await check('firestore', owner + '/demoProvisioning/current', a, 403);
  await check('firestore', owner + '/demoProvisioning/current', a, 403, 'PATCH');

  for (const [token, expected] of [[a, 200], [b, 403]]) {
    await check('firestore', owner + '/events/' + event.id, token, expected);
    await check('storage', '/v0/b/' + demoProject + '.appspot.com/o/' + file + '?alt=media', token, expected);
  }

  assert.deepEqual((await db.listCollections()).map(c => c.id).sort(), ['trainingDeliveryQueue', 'users']);

  // The schedule transaction requests reconciliation. It never authorizes a send.
  const queue = await db.collection('trainingDeliveryQueue').get();

  assert.deepEqual(queue.docs.map(d => d.get('uid')).sort(), [first.userId, second.userId].sort());

  for (const job of queue.docs) {
    assert.equal(job.get('kind'), 'reconcile');
    assert.equal(job.get('generation'), 1);
  }

  for (const account of [first, second]) {
    const paths = (await db.doc('users/' + account.userId).listCollections()).map(c => c.id);

    for (const name of ['sleepSyncState', 'healthSyncState', 'mcpConnections', 'assistantUsage', 'trainingDeliveryLedger', 'trainingDeliverySettings']) {
      assert.ok(!paths.includes(name));
    }
  }

  console.log('Verified private client access, server-only journal, one reconciliation per owner and no provider send, billing or mail records.');
}

export async function checkPilotPages({ send, url, awaitUi, visibleText, evaluate, errors }) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, mobile: false, deviceScaleFactor: 1 });
  const directory = process.env.QS_WEB_E2E_EVIDENCE_DIRECTORY;

  async function check(page, selector, text) {
    if (page !== 'dashboard') await send('Page.navigate', { url: new URL(page, url).href });

    try {
      await awaitUi(visibleText(selector, text), page + ' with pilot data');

      if (page === 'training') {
        await awaitUi('document.body.innerText.match(/\\b[1-9]\\d* workouts\\b/) !== null', 'non-empty Training summary');
      }
    } catch (error) {
      console.error(page, await evaluate('document.body.innerText.slice(0, 900)'));
      throw error;
    }

    if (directory) {
      await mkdir(directory, { recursive: true });
      const capture = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(directory, 'pilot-' + page.split('?')[0] + '.png'), Buffer.from(capture.data, 'base64'));
    }
  }

  await check('dashboard', 'app-dashboard-health-chart', 'of 7 nights');
  await check('health?metric=heart_rate_variability', 'app-health-metric-chart', 'of 30 nights');
  await check('activities', 'tr[data-history-row]', 'Demo ');
  await check('training', 'body', 'Form');
  assert.deepEqual(errors, [], 'Pilot browser errors');
  await check('routes', 'body', 'Demo park loop');
  // The web-e2e build intentionally supplies an empty Mapbox token. Check only route data and the known offline fallback.

  for (const error of errors) {
    assert.equal(error.source, 'console');
    assert.ok(error.message.startsWith('[RoutePreviewMapComponent] Failed to initialize Mapbox map. Error: An API access token is required to use Mapbox GL.'), error.message);
  }

  if (errors.length) console.log('Route preview tiles unavailable in the credential-free build.');
  console.log('Verified populated Dashboard, Health, Activities, Routes and Training in the browser.');
}
