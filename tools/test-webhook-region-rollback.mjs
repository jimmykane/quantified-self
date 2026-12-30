import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = fileURLToPath(import.meta.url);
const project = 'demo-webhook-rollback';
const frankfurt = 'europe-west3';
const london = 'europe-west2';
const receiver = 'insertCOROSAPIWorkoutDataToQueue';
const permanent = 'http://127.0.0.1:15700/coros/workouts';
const { hosting } = JSON.parse(readFileSync(join(root, 'firebase.webhooks.json'), 'utf8'));
const route = hosting.rewrites.find(rewrite => rewrite.function.functionId === receiver);

assert.equal(route.function.region, frankfurt);

const dependencies = join(root, 'functions/node_modules');
const compiled = join(root, 'functions/lib');
const requireFunctions = createRequire(join(root, 'functions/package.json'));
const phases = ['retired', 'ready', 'switched'];

const expected = [
  { id: '10001', region: frankfurt },
  { id: '10002', region: london },
  { id: '10003', region: frankfurt },
  { id: '10004', region: london },
];

function direct(region) {
  return `http://127.0.0.1:15701/${project}/${region}/${receiver}`;
}

async function verifyPhase(phase) {
  assert.ok(phases.includes(phase));
  assert.equal(process.env.GCLOUD_PROJECT, project);
  assert.equal(process.env.FIREBASE_EMULATOR_HUB, '127.0.0.1:15702');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:15704');
  assert.equal(process.env.CLOUD_TASKS_EMULATOR_HOST, '127.0.0.1:15705');
  const { initializeApp, deleteApp } = requireFunctions('firebase-admin/app');
  const { getFirestore } = requireFunctions('firebase-admin/firestore');
  const { ServiceNames } = requireFunctions('@sports-alliance/sports-lib');
  const app = initializeApp({ projectId: project });
  const db = getFirestore(app);
  const uid = 'rollback-demo-owner';
  const openId = 'rollback-demo-provider';
  const queue = db.collection('COROSAPIWorkoutQueue');
  const receipts = db.collection('rollbackTaskReceipts');

  async function checkAdmission({ id, region }) {
    const result = await queue.where('workoutID', '==', id).get();
    assert.equal(result.size, 1, `workout ${id} must have one durable queue item`);
    const item = result.docs[0];
    assert.equal(item.get('firebaseUserID'), uid);
    assert.ok(item.get('dispatchedToCloudTask'), `workout ${id} must have a dispatch marker`);
    const deadline = Date.now() + 15_000;

    while (Date.now() < deadline) {
      const receipt = await receipts.doc(item.id).get();

      if (receipt.exists) {
        assert.equal(receipt.get('region'), region);
        assert.equal(receipt.get('queueItemId'), item.id);

        return;
      }

      await delay(200);
    }

    assert.fail(`workout ${id} has no task receipt in ${region}`);
  }

  async function admit(url, item) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Client: 'demo-client', Secret: 'demo-secret' },
      body: JSON.stringify({ sportDataList: [{ openId, labelId: item.id, mode: 9, subMode: 0 }] }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: 'ok', result: '0000' });
    await checkAdmission(item);
  }

  try {
    if (phase === 'retired') {
      await db.doc(`users/${uid}`).set({});
      await db.doc(`COROSAPIAccessTokens/${uid}/tokens/fixture`).set({ openId, serviceName: ServiceNames.COROSAPI });
      assert.equal((await fetch(direct(london))).status, 404);
      await admit(permanent, expected[0]);
    } else if (phase === 'ready') {
      await checkAdmission(expected[0]);
      await admit(direct(london), expected[1]);
      await admit(permanent, expected[2]);
    } else {
      for (const item of expected.slice(0, 3)) await checkAdmission(item);
      await admit(permanent, expected[3]);
      assert.equal((await queue.get()).size, expected.length);
      assert.equal((await receipts.get()).size, expected.length);
    }

    console.log(`Rollback rehearsal ${phase}: durable queue admission and regional task receipt verified.`);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}

function makeRegionalFixture(directory, region) {
  const source = join(directory, region);
  mkdirSync(source);
  symlinkSync(dependencies, join(source, 'node_modules'), 'dir');
  cpSync(compiled, join(source, 'lib'), { recursive: true });
  // Recreate the captured London region from an isolated copy of the compiled receiver.
  const manifest = join(source, 'lib/shared/functions-manifest.js');
  const code = readFileSync(manifest, 'utf8');
  const declaration = `exports.FUNCTIONS_REGION = '${frankfurt}';`;
  assert.ok(code.includes(declaration));
  writeFileSync(manifest, code.replace(declaration, `exports.FUNCTIONS_REGION = '${region}';`));
  const { version: functionsVersion } = JSON.parse(readFileSync(join(dependencies, 'firebase-functions/package.json'), 'utf8'));
  const { version: adminVersion } = JSON.parse(readFileSync(join(dependencies, 'firebase-admin/package.json'), 'utf8'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    name: `rollback-${region}`, private: true, engines: { node: '22' }, main: 'index.cjs',
    dependencies: { 'firebase-functions': functionsVersion, 'firebase-admin': adminVersion },
  }));
  writeFileSync(join(source, '.secret.local'), 'COROSAPI_CLIENT_ID=demo-client\nCOROSAPI_CLIENT_SECRET=demo-secret\n');
  // The actual COROS handler writes the actual queue document and enqueues the task.
  // A local receipt-only worker proves dispatch to the correct regional queue without downloading workouts.
  writeFileSync(join(source, 'index.cjs'), `
const admin = require('firebase-admin');
const { initializeFirebase } = require('./lib/functions/src/bootstrap.js');
initializeFirebase();
exports.${receiver} = require('./lib/functions/src/coros/queue.js').${receiver};
const { onTaskDispatched } = require('firebase-functions/v2/tasks');
exports.processWorkoutTask = onTaskDispatched({ region: '${region}' }, async ({data}) => {
  await admin.firestore().collection('rollbackTaskReceipts').doc(data.queueItemId).set({ region: '${region}', queueItemId: data.queueItemId });
});
`);
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });

  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed`);
}

function runRehearsal() {
  const directory = mkdtempSync(join(tmpdir(), 'qs-webhook-rollback-'));

  try {
    const allowed = ['PATH', 'JAVA_HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'ComSpec', 'FIREBASE_EMULATORS_PATH'];

    const env = {
      ...Object.fromEntries(allowed.values().filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]).toArray()),
      XDG_CONFIG_HOME: join(directory, 'config'), CLOUDSDK_CONFIG: join(directory, 'gcloud'),
      GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'no-credentials.json'),
      GCLOUD_PROJECT: project, GOOGLE_CLOUD_PROJECT: project,
    };

    run('npm', ['--prefix', 'functions', 'run', 'build'], env);
    makeRegionalFixture(directory, frankfurt);
    makeRegionalFixture(directory, london);
    cpSync(join(root, hosting.public), join(directory, 'webhooks'), { recursive: true });
    writeFileSync(join(directory, 'firestore.rules'), 'rules_version = "2"; service cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if false; } } }');
    const configPath = join(directory, 'firebase.json');
    let previousState;

    for (const phase of phases) {
      const regions = phase === 'retired' ? [frankfurt] : [frankfurt, london];
      const destination = phase === 'switched' ? london : frankfurt;
      const { target, ...hostingConfig } = hosting;
      assert.equal(target, 'webhooks');
      writeFileSync(configPath, JSON.stringify({
        hosting: { ...hostingConfig, site: project, public: 'webhooks', rewrites: [{ ...route, function: { ...route.function, region: destination } }] },
        functions: regions.map(region => ({ source: region, codebase: region })),
        firestore: { rules: 'firestore.rules' },
        emulators: {
          hosting: { host: '127.0.0.1', port: 15700 }, functions: { host: '127.0.0.1', port: 15701 },
          hub: { host: '127.0.0.1', port: 15702 }, logging: { host: '127.0.0.1', port: 15703 },
          firestore: { host: '127.0.0.1', port: 15704 }, tasks: { host: '127.0.0.1', port: 15705 },
          ui: { enabled: false },
        },
      }));
      const state = join(directory, `state-${phase}`);

      const args = ['run', 'firebase', '--', 'emulators:exec', '--project', project,
        '--config', configPath, '--only', 'hosting,functions,firestore,tasks', '--non-interactive',
        `--export-on-exit=${state}`];

      if (previousState) args.push(`--import=${previousState}`);
      const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
      args.push([process.execPath, script, '--verify', phase].map(quote).join(' '));
      run('npm', args, env);
      previousState = state;
    }

    console.log('Verified partial-retirement rollback with four durable admissions and regional task receipts.');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--verify') {
  await verifyPhase(process.argv[3]);
} else {
  assert.equal(process.argv.length, 2);
  runRehearsal();
}
