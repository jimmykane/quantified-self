import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runDeploy, verifyEntrypoints } from './entrypoint-receipt.mjs';

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'qs-check-test-'));
  const root = join(parent, 'repo');
  const original = { ...process.env };
  process.env.TMPDIR = parent;
  delete process.env.CI;
  t.after(() => {
    for (const key of ['CI', 'TMPDIR', 'FUNCTIONS_EMULATOR']) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }

    rmSync(parent, { recursive: true, force: true });
  });

  function change(file) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), file.endsWith('.json') ? '{}' : 'changed');
  }

  for (const file of ['firebase.json', '.firebase-tools-version', 'tools/firebase-cli.mjs', 'tools/functions-predeploy.mjs',
    'tools/entrypoint-receipt.mjs', 'package.json', 'package-lock.json', 'shared/config.ts', 'node_modules/common/index.js',
    'functions/package.json', 'functions/package-lock.json', 'functions/tsconfig.json', 'functions/src/index.ts',
    'functions/templates/test.html', 'functions/lib/index.js', 'functions/node_modules/test/index.js']) {
    change(file);
  }

  let checks = 0;

  function deploy({ dry = false, project = 'demo-test', only = 'functions:one', during, success = true } = {}) {
    const args = ['deploy', '--only', only, '--project', project];

    if (dry) args.push('--dry-run');

    return runDeploy(args, env => {
      verifyEntrypoints(root, env, () => {
        checks++;
        during?.();
      });

      return success;
    });
  }

  return { deploy, root, checks: () => checks, receipts: join(parent, `qs-entrypoints-${process.getuid()}`) };
}

test('a successful dry run covers exactly one identical live invocation', async t => {
  const { deploy, checks } = fixture(t);
  await deploy({ dry: true });
  await deploy();
  assert.equal(checks(), 1);
  await deploy();
  assert.equal(checks(), 2);
});

test('a later failed dry run prevents reuse even when an older run succeeds in the meantime', async t => {
  const { deploy, checks } = fixture(t);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const older = deploy({ dry: true, success: first.promise });
  const newer = deploy({ dry: true, success: second.promise });
  first.resolve(true);
  await older;
  second.resolve(false);
  await newer;
  await deploy();
  assert.equal(checks(), 3);
});

test('a late success cannot republish a result after the newer result has been consumed', async t => {
  const { deploy, checks } = fixture(t);
  const first = Promise.withResolvers();
  const older = deploy({ dry: true, success: first.promise });
  await deploy({ dry: true });
  await deploy();
  assert.equal(checks(), 2);
  first.resolve(true);
  await older;
  await deploy();
  assert.equal(checks(), 3);
});

test('failed validations, failed dry runs and changed inputs during checks cannot publish success', async t => {
  const { deploy, root, checks } = fixture(t);
  await assert.rejects(deploy({ dry: true, during: () => { throw new Error('probe failed'); } }), /probe failed/);
  await deploy();
  await deploy({ dry: true, success: false });
  await deploy();
  await deploy({ dry: true, during: () => writeFileSync(join(root, 'functions/lib/index.js'), 'drift') });
  await deploy();
  assert.equal(checks(), 6);
});

test('project, targets, environment and CI all prevent unsafe reuse', async t => {
  const { deploy, checks } = fixture(t);
  await deploy({ dry: true });
  await deploy({ project: 'demo-other' });
  await deploy({ only: 'functions' });
  process.env.FUNCTIONS_EMULATOR = 'true';
  await deploy();
  await deploy({ dry: true });
  process.env.CI = 'true';
  await deploy();
  assert.equal(checks(), 6);
});

test('source, generated files, dependencies and configuration invalidate a successful dry run', async t => {
  const { deploy, checks, root } = fixture(t);

  for (const file of ['functions/lib/index.js', 'shared/config.ts', 'functions/src/index.ts', 'functions/templates/test.html',
    'node_modules/common/index.js', 'functions/node_modules/test/index.js', 'firebase.json', 'functions/package-lock.json']) {
    const previous = checks();
    await deploy({ dry: true });
    writeFileSync(join(root, file), 'mutated');
    await deploy();
    assert.equal(checks(), previous + 2, file);
  }
});

test('expired or corrupt results cause fresh validation and propagate its failures', async t => {
  const { deploy, checks, receipts } = fixture(t);
  await deploy({ dry: true });
  utimesSync(join(receipts, readdirSync(receipts).find(name => name.endsWith('.ready'))), 0, 0);
  await deploy();
  await deploy({ dry: true });
  writeFileSync(join(receipts, readdirSync(receipts).find(name => name.endsWith('.ready'))), 'bad');
  await assert.rejects(deploy({ during: () => { throw new Error('bad target'); } }), /bad target/);
  assert.equal(checks(), 4);
});

test('the pinned launcher reuses only the entrypoint hook and keeps the remaining hooks active', t => {
  const { root } = fixture(t);
  const original = new URL('../', import.meta.url);

  for (const file of ['firebase.json', '.firebase-tools-version', 'tools/firebase-cli.mjs', 'tools/functions-predeploy.mjs',
    'tools/entrypoint-receipt.mjs']) copyFileSync(new URL(file, original), join(root, file));

  const scripts = join(root, 'functions/lib/functions/src/scripts');
  mkdirSync(scripts, { recursive: true });

  for (const name of ['check-deployment-files', 'check-entrypoint-loading', 'check-secret-bindings']) {
    writeFileSync(join(scripts, name + '.js'), `console.log('${name}');`);
  }

  // This executable can only replay the local Firebase hooks against the fixture.
  writeFileSync(join(root, 'firebase'), `#!${process.execPath}
    const fs = require('node:fs');
    if (process.argv[2] === '--version') console.log(fs.readFileSync('.firebase-tools-version', 'utf8').trim());
    else for (const step of require('./firebase.json').functions.predeploy) {
      require('node:child_process').execSync(step, { stdio: 'inherit' });
    }
  `, { mode: 0o755 });
  writeFileSync(join(root, 'npm'), '#!/bin/sh\necho building\n', { mode: 0o755 });

  const invoke = extra => {
    const result = spawnSync(process.execPath, ['tools/firebase-cli.mjs', 'deploy', '--only', 'functions:one',
      '--project', 'demo-local', ...extra], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, RESOURCE_DIR: join(root, 'functions') },
    });

    assert.equal(result.status, 0, result.stderr);

    return result.stdout.trim().split('\n');
  };

  const full = ['building', 'check-deployment-files', 'check-entrypoint-loading', 'check-secret-bindings'];
  assert.deepEqual(invoke(['--dry-run']), full);
  const reused = invoke([]);
  assert.match(reused[2], /Reusing/);
  assert.deepEqual(reused.filter((_, index) => index !== 2), [full[0], full[1], full[3]]);
  assert.deepEqual(invoke([]), full);
});
