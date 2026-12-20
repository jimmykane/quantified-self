import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { selectChecks } from './agent-stop-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

const files = [
  'src/app/example/example.component.spec.ts', 'src/app/example/other.spec.ts', 'src/app/unrelated.spec.ts',
  'src/firestore.rules.spec.ts', 'functions/src/garmin/worker.spec.ts', 'functions/src/mcp/server.spec.ts',
  'functions/src/web-push/delivery.emulator.spec.ts', 'functions/src/stripe/billing/billing.emulator.spec.ts',
  'tools/agent-stop-check.test.mjs', 'tools/other.test.mjs',
];

function selected(...changed) {
  return selectChecks(changed, files).map(check => check.join(' '));
}

test('client configs run one shared synchronous Stop command', () => {
  const codex = JSON.parse(readFileSync(join(root, '.codex/hooks.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(codex, claude);
  assert.deepEqual(Object.keys(codex.hooks), ['Stop']);
  const [handler] = codex.hooks.Stop[0].hooks;
  assert.match(handler.command, /tools\/agent-stop-check\.mjs/);
  assert.equal(handler.type, 'command');
  assert.ok(!handler.async);
});

test('clean and unmapped changes do not run unrelated suites', () => {
  assert.deepEqual(selected(), []);
  assert.deepEqual(selected('src/assets/logo.svg'), []);
  assert.deepEqual(selected('docs/ci-testing.md'), ['npm run test:agent-docs']);
  assert.deepEqual(selected('.claude/settings.json', '.codex/hooks.json'), ['node --test tools/agent-stop-check.test.mjs']);
});

test('frontend templates and code choose their sibling spec, then nearby specs', () => {
  assert.deepEqual(selected('src/app/example/example.component.html'), [
    'node node_modules/typescript/bin/tsc --noEmit -p src/tsconfig.app.json',
    'node node_modules/vitest/vitest.mjs run src/app/example/example.component.spec.ts',
  ]);
  assert.deepEqual(selected('src/app/example/helper.ts'), [
    'npm run lint:anti-slop', 'node node_modules/typescript/bin/tsc --noEmit -p src/tsconfig.app.json',
    'node node_modules/vitest/vitest.mjs run src/app/example/example.component.spec.ts src/app/example/other.spec.ts',
  ]);
  assert.ok(selected('src/app/example/other.spec.ts').includes('npm run test:frontend-policy'));
});

test('Functions and emulator suites remain isolated, and multiple groups are preserved', () => {
  assert.deepEqual(selected('functions/src/garmin/worker.ts'), [
    'npm run lint:anti-slop', 'node functions/node_modules/typescript/bin/tsc --noEmit -p functions/tsconfig.json',
    'npm --prefix functions test -- src/garmin/worker.spec.ts',
  ]);
  assert.deepEqual(selected('functions/src/web-push/delivery.emulator.spec.ts', 'functions/src/stripe/billing/billing.emulator.spec.ts'), [
    'npm run lint:anti-slop', 'npm run test:emulator-coverage', 'npm run test:functions-emulators -- delivery',
    'npm run test:functions-emulators -- lifecycle',
  ]);
  assert.ok(selected('functions/src/mcp/server.ts').includes('npm run hooks:mcp:pre-push'));
  assert.deepEqual(selected('firestore.rules', 'src/storage.rules.spec.ts'), ['npm run test:rules', 'npm run lint:anti-slop']);
});

test('tool changes use their own test and shared source changes check both runtimes', () => {
  assert.deepEqual(selected('tools/agent-stop-check.mjs'), ['npm run lint:anti-slop', 'node --test tools/agent-stop-check.test.mjs']);
  const shared = selected('shared/example.ts');
  assert.ok(shared.includes('node node_modules/vitest/vitest.mjs related --run shared/example.ts'));
  assert.ok(shared.includes('node functions/node_modules/vitest/vitest.mjs related --run --config functions/vitest.config.ts ../shared/example.ts'));
});

test('Stop blocks on failure, retries, caches success, and sees committed edits', t => {
  const repository = mkdtempSync(join(tmpdir(), 'qs-stop-fixture-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env: {
    ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  } }).trim();

  git('init', '-q', '-b', 'fixture');
  mkdirSync(join(repository, 'tools'));

  for (const filename of ['agent-stop-check.mjs', 'functions-emulator-suites.mjs']) {
    cpSync(join(root, 'tools', filename), join(repository, 'tools', filename));
  }

  writeFileSync(join(repository, '.gitignore'), 'tmp/\n');
  const testFile = join(repository, 'tools', 'agent-stop-check.test.mjs');
  writeFileSync(testFile, 'import assert from "node:assert/strict"; assert.ok(process.env.FIXTURE_PASS);\n');
  git('add', '.');
  const baseline = git('commit-tree', git('write-tree'), '-m', 'fixture base');
  git('update-ref', 'HEAD', baseline);
  git('update-ref', 'refs/remotes/origin/develop', baseline);

  mkdirSync(join(repository, 'tmp'));
  const fixtureEnv = { ...process.env, TMPDIR: join(repository, 'tmp'), TEMP: join(repository, 'tmp') };
  delete fixtureEnv.NODE_TEST_CONTEXT;

  const hook = (active = false, pass = false) => spawnSync(process.execPath, ['tools/agent-stop-check.mjs'], {
    cwd: repository, encoding: 'utf8', input: JSON.stringify({ session_id: 'fixture', stop_hook_active: active }),
    env: { ...fixtureEnv, FIXTURE_PASS: pass ? 'yes' : '' },
  });

  assert.equal(hook().stdout.trim(), '{}');
  mkdirSync(join(repository, '.claude'));
  const config = join(repository, '.claude/settings.json');
  writeFileSync(config, '{}');
  const failed = hook();
  assert.equal(failed.status, 2, JSON.stringify(failed));
  assert.match(failed.stderr, /Attempt 1\/3/);
  assert.match(failed.stderr, /agent-stop-check\.test\.mjs/);
  assert.match(failed.stderr, /Full output: .*failure\.log/);
  assert.equal(hook(true).status, 2);
  assert.equal(hook(true).status, 2);
  const capped = hook(true);
  assert.equal(capped.status, 0);
  assert.match(JSON.parse(capped.stdout).systemMessage, /still failing/);

  const fixed = hook(false, true);
  assert.equal(fixed.status, 0);
  assert.match(JSON.parse(fixed.stdout).systemMessage, /verification passed/);
  assert.equal(hook().stdout.trim(), '{}');
  writeFileSync(config, '{"hooks":{}}');
  assert.equal(hook().status, 2);

  git('add', '.claude/settings.json');
  const commit = git('commit-tree', git('write-tree'), '-p', baseline, '-m', 'fixture changes');
  git('update-ref', 'HEAD', commit);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(hook().status, 2);
});
