import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createDemoAccount, demoAddress, demoProject, fetchDemoJson } from './android/demo-fixtures.mjs';
import { assertDemoSession, webDemoEnvironment } from './test-web-e2e.mjs';

export async function enroll(admin, target, beforeApproval) {
  target.requireLocal(demoProject, 'pilot-enrollment');
  assertDemoSession(process.env, await fetchDemoJson('hub', '/emulators'));
  const account = await createDemoAccount({ pilot: true });
  const uid = account.userId;
  const user = await admin.auth().getUser(uid);
  await beforeApproval?.(uid);
  await target.marker(uid).create({ uid, purpose: 'synthetic-pilot', created: user.metadata.creationTime, state: 'eligible' });

  return account;
}

async function main() {
  const local = createRequire(new URL('../functions/package.json', import.meta.url));
  const target = local('./lib/functions/src/demo/target');
  const args = process.argv.slice(3);
  const directory = await mkdtemp(join(tmpdir(), 'qs-local-operator-'));

  try {
    const env = { ...webDemoEnvironment(process.env, directory), ...target.LOCAL_ENDPOINTS, CI: 'true' };

    if (process.argv[2] !== '--pilot' || env.FIRESTORE_EMULATOR_HOST !== demoAddress('firestore')) throw new Error('Pilot session required.');
    assertDemoSession(env, await fetchDemoJson('hub', '/emulators'));

    if (args[0] === 'enroll') {
      if (args.length !== 1) throw new Error('Enrollment only creates new throwaway identities.');
      Object.assign(process.env, env);
      const admin = local('firebase-admin');
      const app = admin.initializeApp({ projectId: demoProject, storageBucket: target.BUCKET });

      try {
        const { userId } = await enroll(admin, target);
        console.log('DEMO_UID=' + userId);
      } finally {
        await app.delete();
      }

      return;
    }

    const result = spawnSync(process.execPath, ['--require', local.resolve('./lib/functions/src/scripts/register-local-env'),
      local.resolve('./lib/functions/src/scripts/provision-demo-account'), ...args], { encoding: 'utf8', env, maxBuffer: 8 * 1024 * 1024 });

    if (result.error) throw result.error;

    if (result.status !== 0) {
      console.error(result.stderr.trim().split('\n').at(-1) || 'Demo operation stopped. Check status before resuming.');
      process.exitCode = result.status ?? 1;

      return;
    }

    // Domain writers emit diagnostic lines. Show the operator only the final structured report.
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1));

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error('Start the isolated demo session first.', error.message);
    process.exitCode = 1;
  });
}
