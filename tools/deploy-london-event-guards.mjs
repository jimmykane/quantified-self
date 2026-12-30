import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = 'quantified-self-io';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = resolve(root, 'functions');
const invocationMarker = 'QS_LONDON_EVENT_GUARDS_DEPLOY';

const targets = {
  cleanupUserAccounts: {
    platform: 'gcfv1', eventType: 'providers/firebase.auth/eventTypes/user.delete', memory: 1024, timeout: 540,
  },
  cleanupRouteFiles: {
    platform: 'gcfv2', eventType: 'google.cloud.firestore.document.v1.deleted',
    document: 'users/{userId}/routes/{routeId}', memory: 1024, timeout: 540, concurrency: 5, maxInstances: 10,
  },
  fanOutSuuntoHealthWebhookIngress: {
    platform: 'gcfv2', eventType: 'google.cloud.firestore.document.v1.created',
    document: 'suuntoHealthWebhookIngress/{ingressID}', memory: 512, timeout: 120, concurrency: 1, maxInstances: 50,
  },
};

async function verifyManifest(resourceDirectory) {
  assert.equal(process.env[invocationMarker], '1', 'Use the scoped London event guard deployment command.');
  assert.equal(process.env.GCLOUD_PROJECT, project, 'Incorrect project for the London event guard deployment.');
  assert.equal(resolve(resourceDirectory), source);
  delete process.env.FUNCTION_TARGET;
  delete process.env.FUNCTIONS_MANIFEST_OUTPUT_PATH;
  process.env.FUNCTIONS_CONTROL_API = 'true';
  process.env.FIREBASE_CONFIG ||= JSON.stringify({ projectId: project });

  const require = createRequire(resolve(source, 'package.json'));
  const { loadStack } = require(resolve(source, 'node_modules/firebase-functions/lib/runtime/loader.js'));
  const { endpoints } = await loadStack(source);

  for (const [name, expected] of Object.entries(targets)) {
    const endpoint = endpoints[name];
    assert.ok(endpoint, `${name} is missing from Firebase discovery.`);
    assert.deepEqual(endpoint.region, ['europe-west2'], `${name} must deploy exclusively to London.`);
    assert.equal(endpoint.entryPoint, name);
    assert.equal(endpoint.platform, expected.platform);
    assert.equal(endpoint.eventTrigger?.eventType, expected.eventType);
    assert.equal(endpoint.eventTrigger.retry, true);
    assert.equal(endpoint.availableMemoryMb, expected.memory);
    assert.equal(endpoint.timeoutSeconds, expected.timeout);

    if (expected.document) {
      assert.equal(endpoint.eventTrigger.eventFilterPathPatterns?.document, expected.document);
      assert.equal(endpoint.concurrency, expected.concurrency);
      assert.equal(endpoint.maxInstances, expected.maxInstances);
    }
  }

  console.log('Verified the compiled London manifest for all three event safeguards.');
}

const args = process.argv.slice(2);

if (args.length === 2 && args[0] === '--verify-manifest') {
  await verifyManifest(args[1]);
} else if (args.length === 1 && (args[0] === '--dry-run' || args[0] === '--deploy')) {
  const names = Object.keys(targets).map(name => `functions:${name}`).join(',');

  const deploy = ['run', 'firebase', '--', '--interactive', 'deploy', '--only', names, '--project', project,
    '--config', 'firebase.london-event-guards.json'];

  if (args[0] === '--dry-run') deploy.push('--dry-run');

  const result = spawnSync('npm', deploy, {
    cwd: root,
    env: { ...process.env, [invocationMarker]: '1' },
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else {
  throw new Error('Usage: node tools/deploy-london-event-guards.mjs --dry-run|--deploy');
}
