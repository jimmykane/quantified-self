import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = fileURLToPath(import.meta.url);
const demoProject = 'demo-webhook-hosting';
const origin = 'http://127.0.0.1:15600';
const { hosting } = JSON.parse(readFileSync(join(root, 'firebase.webhooks.json'), 'utf8'));
const routes = hosting.rewrites;
const demoGarminCredential = 'a'.repeat(64);

const garminFunctions = new Set([
  'insertGarminAPIActivityFileToQueue',
  'receiveGarminAPIHealthData',
  'deauthorizeGarminAPIUsers',
  'receiveGarminAPIUserPermissions',
]);

async function verifyForwarding() {
  assert.equal(process.env.GCLOUD_PROJECT, demoProject);
  assert.equal(process.env.FIREBASE_EMULATOR_HUB, '127.0.0.1:15602');
  const body = '{ "fixture": "raw bytes", "value": 123 }\n';

  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Basic c3ludGhldGljOmZpeHR1cmU=',
    Client: 'demo-client',
    Secret: 'demo-secret',
    'X-HMAC-SHA256-Signature': 'demo-signature',
    'GOOGLE-HEALTH-API-SIGNATURE': 'demo-google-signature',
  };

  for (const { source, function: { functionId } } of routes) {
    const path = garminFunctions.has(functionId) ? `/${functionId}/${demoGarminCredential}/API` : source;
    const response = await fetch(`${origin}${path}?marker=demo`, { method: 'POST', headers, body, redirect: 'manual' });
    assert.equal(response.status, 202, functionId);
    assert.equal(response.headers.get('cache-control'), 'no-store', functionId);
    assert.deepEqual(await response.json(), {
      functionId,
      method: 'POST',
      marker: 'demo',
      body: Buffer.from(body).toString('base64'),
      authorization: headers.Authorization,
      client: headers.Client,
      secret: headers.Secret,
      signature: headers['X-HMAC-SHA256-Signature'],
      googleHealthSignature: headers['GOOGLE-HEALTH-API-SIGNATURE'],
    }, functionId);

    if (garminFunctions.has(functionId)) {
      const wrongCredentialPath = `/${functionId}/${'b'.repeat(64)}/API`;
      const rejected = await fetch(`${origin}${wrongCredentialPath}`, { method: 'POST', headers, body, redirect: 'manual' });
      assert.equal(rejected.status, 403, functionId);
      assert.equal(await rejected.text(), 'Forbidden');
    }
  }

  const coros = await fetch(`${origin}/coros/workouts?marker=health`, { redirect: 'manual' });
  assert.equal(coros.status, 202);
  assert.equal((await coros.json()).method, 'GET');

  for (const status of [401, 503]) {
    const response = await fetch(`${origin}/coros/workouts?marker=demo&status=${status}`, {
      method: 'POST', headers, body, redirect: 'manual',
    });

    assert.equal(response.status, status);
    assert.equal((await response.json()).functionId, 'insertCOROSAPIWorkoutDataToQueue');
  }

  for (const path of ['/', '/mcp', '/google-health/activities', '/garmin/activities', ...[...garminFunctions].map(name => `/${name}`)]) {
    const response = await fetch(`${origin}${path}`, { redirect: 'manual' });
    assert.equal(response.status, 404, path);
  }

  console.log(`Verified ${routes.length} rewrites, real Garmin callback authentication, raw request bytes, headers, query parameters, GET/POST responses and 404s through demo Hosting.`);
}

function runDemo() {
  const directory = mkdtempSync(join(tmpdir(), 'qs-webhook-hosting-'));

  try {
    const fixtureFunctions = join(directory, 'functions');
    mkdirSync(fixtureFunctions);
    cpSync(join(root, hosting.public), join(directory, 'webhooks'), { recursive: true });
    const { target, ...config } = hosting;
    assert.equal(target, 'webhooks');
    writeFileSync(join(directory, 'firebase.json'), JSON.stringify({
      hosting: { ...config, site: demoProject, public: 'webhooks' },
      functions: { source: 'functions' },
      emulators: {
        hosting: { host: '127.0.0.1', port: 15600 },
        functions: { host: '127.0.0.1', port: 15601 },
        hub: { host: '127.0.0.1', port: 15602 },
        logging: { host: '127.0.0.1', port: 15603 },
        ui: { enabled: false },
      },
    }));
    const dependencies = join(root, 'functions/node_modules');
    symlinkSync(dependencies, join(fixtureFunctions, 'node_modules'), 'dir');
    const { version: functionsVersion } = JSON.parse(readFileSync(join(dependencies, 'firebase-functions/package.json'), 'utf8'));
    const { version: adminVersion } = JSON.parse(readFileSync(join(dependencies, 'firebase-admin/package.json'), 'utf8'));
    writeFileSync(join(fixtureFunctions, 'package.json'), JSON.stringify({
      name: demoProject, private: true, engines: { node: '22' }, main: 'index.cjs',
      dependencies: { 'firebase-functions': functionsVersion, 'firebase-admin': adminVersion },
    }));
    // These functions use the real Garmin guard and echo only synthetic values after it accepts the request.
    // They never access provider APIs or application data.
    writeFileSync(join(fixtureFunctions, 'index.cjs'), `
const functions = require('firebase-functions/v1');
process.env.GARMINAPI_WEBHOOK_SECRET = ${JSON.stringify(demoGarminCredential)};
const { authenticateGarminWebhook } = require(${JSON.stringify(join(root, 'functions/lib/functions/src/garmin/webhook-auth.js'))});
const garminFunctions = new Set(${JSON.stringify([...garminFunctions])});
for (const { function: { functionId, region } } of ${JSON.stringify(routes)}) {
  exports[functionId] = functions.region(region).https.onRequest((req, res) => {
    if (garminFunctions.has(functionId) && !authenticateGarminWebhook(req, res, functionId)) return;
    const status = ['401', '503'].includes(req.query.status) ? Number(req.query.status) : 202;
    res.status(status).json({ functionId, method: req.method, marker: req.query.marker,
      body: req.rawBody?.toString('base64'), authorization: req.get('Authorization'),
      client: req.get('Client'), secret: req.get('Secret'), signature: req.get('X-HMAC-SHA256-Signature'),
      googleHealthSignature: req.get('GOOGLE-HEALTH-API-SIGNATURE') });
  });
}
`);
    const allowed = ['PATH', 'JAVA_HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'ComSpec', 'FIREBASE_EMULATORS_PATH'];

    const env = {
      ...Object.fromEntries(allowed.values().filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]).toArray()),
      XDG_CONFIG_HOME: join(directory, 'config'),
      CLOUDSDK_CONFIG: join(directory, 'gcloud'),
      GOOGLE_APPLICATION_CREDENTIALS: join(directory, 'no-credentials.json'),
      GCLOUD_PROJECT: demoProject,
      GOOGLE_CLOUD_PROJECT: demoProject,
    };

    const build = spawnSync('npm', ['--prefix', 'functions', 'run', 'build'], { cwd: root, env, stdio: 'inherit' });

    if (build.error) throw build.error;

    if (build.status !== 0) {
      process.exitCode = build.status ?? 1;

      return;
    }

    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

    const result = spawnSync('npm', ['run', 'firebase', '--', 'emulators:exec', '--project', demoProject,
      '--config', join(directory, 'firebase.json'), '--only', 'hosting,functions', '--non-interactive',
      `${quote(process.execPath)} ${quote(script)} --verify`], { cwd: root, env, stdio: 'inherit' });

    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--verify') {
  await verifyForwarding();
} else {
  assert.equal(process.argv.length, 2);
  runDemo();
}
