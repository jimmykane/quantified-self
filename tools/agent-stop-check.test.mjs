import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('client configs register one shared session and Stop dispatcher', () => {
  const codex = JSON.parse(readFileSync(join(root, '.codex/hooks.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(codex, claude);
  assert.deepEqual(Object.keys(codex.hooks), ['SessionStart', 'Stop']);

  for (const event of ['SessionStart', 'Stop']) {
    const [handler] = codex.hooks[event][0].hooks;
    assert.match(handler.command, /tools\/agent-stop-hook\.mjs/);
    assert.equal(handler.type, 'command');
    assert.ok(!handler.async);
  }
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
  assert.deepEqual(selected('functions/src/mcp/server.ts'), ['npm run lint:anti-slop', 'npm run hooks:mcp:pre-push']);
  const fullFunctions = selected('functions/package-lock.json', 'functions/src/mcp/server.ts');
  assert.ok(fullFunctions.includes('npm --prefix functions run mcp:contract:check'));
  assert.ok(fullFunctions.includes('npm --prefix functions test --'));
  assert.ok(!fullFunctions.includes('npm run hooks:mcp:pre-push'));
  assert.deepEqual(selected('firestore.rules', 'src/storage.rules.spec.ts'), ['npm run test:rules', 'npm run lint:anti-slop']);
});

test('tool changes use their own test and shared source changes check both runtimes', () => {
  assert.deepEqual(selected('tools/agent-stop-check.mjs'), ['npm run lint:anti-slop', 'node --test tools/agent-stop-check.test.mjs']);
  assert.deepEqual(selected('tools/agent-stop-hook.mjs'), ['npm run lint:anti-slop', 'node --test tools/agent-stop-check.test.mjs']);
  const shared = selected('shared/example.ts');
  assert.ok(shared.includes('node node_modules/vitest/vitest.mjs related --run shared/example.ts'));
  assert.ok(shared.includes('node functions/node_modules/vitest/vitest.mjs related --run --config functions/vitest.config.ts ../shared/example.ts'));
});

function createFixture(t) {
  const repository = mkdtempSync(join(tmpdir(), 'qs-stop-fixture-'));
  t.after(() => rmSync(repository, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', env: {
    ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  } }).trim();

  git('init', '-q', '-b', 'fixture');
  mkdirSync(join(repository, 'tools'));

  for (const filename of ['agent-stop-check.mjs', 'agent-stop-hook.mjs', 'functions-emulator-suites.mjs']) {
    cpSync(join(root, 'tools', filename), join(repository, 'tools', filename));
  }

  writeFileSync(join(repository, '.gitignore'), 'tmp/\n');
  const testFile = join(repository, 'tools', 'agent-stop-check.test.mjs');
  writeFileSync(testFile, `import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
assert.ok(process.env.FIXTURE_PASS);
if (existsSync('.claude/settings.json')) JSON.parse(readFileSync('.claude/settings.json', 'utf8'));
if (process.env.FIXTURE_MUTATE) writeFileSync('.claude/settings.json', JSON.stringify({ changed: true }));
`);
  git('add', '.');
  const baseline = git('commit-tree', git('write-tree'), '-m', 'fixture base');
  git('update-ref', 'HEAD', baseline);
  git('update-ref', 'refs/remotes/origin/develop', baseline);

  mkdirSync(join(repository, 'tmp'));

  return { repository, git, baseline };
}

function fixtureHook(repository) {
  const fixtureEnv = { ...process.env, TMPDIR: join(repository, 'tmp'), TEMP: join(repository, 'tmp') };
  delete fixtureEnv.NODE_TEST_CONTEXT;

  return (active = false, pass = false, mutate = false) => spawnSync(process.execPath, ['tools/agent-stop-check.mjs'], {
    cwd: repository, encoding: 'utf8', input: JSON.stringify({ session_id: 'fixture', stop_hook_active: active }),
    env: { ...fixtureEnv, FIXTURE_PASS: pass ? 'yes' : '', FIXTURE_MUTATE: mutate ? 'yes' : '' },
  });
}

test('Stop blocks on failure, retries, caches success, and sees committed edits', t => {
  const { repository, git, baseline } = createFixture(t);
  const hook = fixtureHook(repository);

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
  const lastAttempt = hook(true);
  assert.equal(lastAttempt.status, 2);
  assert.match(lastAttempt.stderr, /last correction attempt/);
  const capped = hook(true);
  assert.equal(capped.status, 0);
  const cappedOutput = JSON.parse(capped.stdout);
  assert.equal(cappedOutput.continue, false);
  assert.match(cappedOutput.stopReason, /still failing/);
  assert.equal(cappedOutput.systemMessage, cappedOutput.stopReason);

  const fixed = hook(false, true);
  assert.equal(fixed.status, 0);
  assert.match(JSON.parse(fixed.stdout).systemMessage, /verification passed/);
  assert.equal(hook().stdout.trim(), '{}');
  writeFileSync(config, '{"hooks":{}}');
  assert.equal(hook().status, 2);

  const changedDuring = hook(true, true, true);
  assert.equal(changedDuring.status, 2);
  assert.match(changedDuring.stderr, /checked inputs changed during verification/);
  assert.equal(hook(true, true).status, 0);

  const stateDirectory = join(repository, 'tmp', 'agent-stop-check');
  const [state] = readdirSync(stateDirectory);
  writeFileSync(join(stateDirectory, state), '{broken');
  assert.equal(hook(false, true).status, 0);

  rmSync(stateDirectory, { recursive: true });
  writeFileSync(stateDirectory, 'blocked cache directory');
  const noCache = hook(false, true);
  assert.equal(noCache.status, 0);
  assert.match(JSON.parse(noCache.stdout).systemMessage, /cache unavailable/);
  assert.equal(hook().status, 2);
  assert.match(JSON.parse(hook(true).stdout).stopReason, /retry state became unavailable/);
  rmSync(stateDirectory);

  git('add', '.claude/settings.json');
  const commit = git('commit-tree', git('write-tree'), '-p', baseline, '-m', 'fixture changes');
  git('update-ref', 'HEAD', commit);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(hook().status, 2);
});

test('Stop rejects staged content that differs from a restored working copy', t => {
  const { repository, git, baseline } = createFixture(t);
  const hook = fixtureHook(repository);
  const config = '.claude/settings.json';
  mkdirSync(join(repository, '.claude'));
  writeFileSync(join(repository, config), '{}');
  git('add', '--', config);
  assert.match(JSON.parse(hook(false, true).stdout).systemMessage, /verification passed/);

  writeFileSync(join(repository, config), 'invalid JSON');
  git('add', '--', config);
  writeFileSync(join(repository, config), '{}');
  const divergent = hook(false, true);
  assert.equal(divergent.status, 2, JSON.stringify(divergent));
  assert.equal(divergent.stdout, '');
  assert.match(divergent.stderr, /staged.*working tree/i);
  assert.match(divergent.stderr, /\.claude\/settings\.json/);

  git('add', '--', config);
  assert.match(JSON.parse(hook(true, true).stdout).systemMessage, /verification passed/);
  assert.equal(hook().stdout.trim(), '{}');

  const commit = git('commit-tree', git('write-tree'), '-p', baseline, '-m', 'fixture settings');
  git('update-ref', 'HEAD', commit);
  git('rm', '--cached', '--', config);
  const restoredDeletion = hook(false, true);
  assert.equal(restoredDeletion.status, 2, JSON.stringify(restoredDeletion));
  assert.match(restoredDeletion.stderr, /staged.*working tree/i);
});

test('a single-branch clone needs origin/develop before spending correction attempts', t => {
  const { repository, git, baseline } = createFixture(t);
  git('update-ref', 'refs/heads/develop', baseline);
  const clone = join(repository, 'tmp', 'single-branch');
  git('clone', '--quiet', '--single-branch', '--branch', 'fixture', repository, clone);
  const gitInClone = (...args) => execFileSync('git', args, { cwd: clone, encoding: 'utf8' }).trim();
  assert.equal(gitInClone('status', '--porcelain'), '');
  assert.equal(gitInClone('branch', '--remotes'), 'origin/fixture');

  mkdirSync(join(clone, 'tmp'));
  const hook = fixtureHook(clone);
  const setup = hook();
  assert.equal(setup.status, 0, JSON.stringify(setup));
  const blocked = JSON.parse(setup.stdout);
  assert.equal(blocked.continue, false);
  assert.match(blocked.stopReason, /git fetch origin develop:refs\/remotes\/origin\/develop/);
  assert.equal(hook(true).stdout, setup.stdout);
  assert.deepEqual(readdirSync(join(clone, 'tmp')), []);

  mkdirSync(join(clone, '.claude'));
  writeFileSync(join(clone, '.claude/settings.json'), '{}');
  assert.equal(hook(true, true).stdout, setup.stdout);
  assert.deepEqual(readdirSync(join(clone, 'tmp')), []);

  gitInClone('fetch', '--quiet', 'origin', 'develop:refs/remotes/origin/develop');
  const failure = hook(true);
  assert.equal(failure.status, 2, JSON.stringify(failure));
  assert.match(failure.stderr, /Attempt 1\/3/);
  assert.match(JSON.parse(hook(true, true).stdout).systemMessage, /verification passed/);
});

function fixtureDispatcher(repository) {
  const fixtureEnv = { ...process.env, TMPDIR: join(repository, 'tmp'), TEMP: join(repository, 'tmp') };
  delete fixtureEnv.NODE_TEST_CONTEXT;

  const invoke = (args, input, pass = false, script = 'tools/agent-stop-hook.mjs') => spawnSync(process.execPath, [script, ...args], {
    cwd: repository, encoding: 'utf8', input: JSON.stringify(input),
    env: { ...fixtureEnv, FIXTURE_PASS: pass ? 'yes' : '' },
  });

  return {
    start: (sessionId = 'owned-session', source = 'startup') => invoke([], {
      hook_event_name: 'SessionStart', session_id: sessionId, cwd: repository, source,
    }),
    stop: (sessionId = 'owned-session', pass = false) => invoke([], {
      hook_event_name: 'Stop', session_id: sessionId, cwd: repository, stop_hook_active: false,
    }, pass),
    bind: (target, sessionId = 'owned-session') => invoke(['--bind-worktree', target, '--session-id', sessionId], {}),
    legacyStop: (sessionId = 'owned-session', pass = false) => invoke([], {
      hook_event_name: 'Stop', session_id: sessionId, cwd: repository, stop_hook_active: false,
    }, pass, 'tools/agent-stop-check.mjs'),
  };
}

test('the registered checkout is verified and a parallel branch switch produces one ownership diagnostic', t => {
  const { repository, git } = createFixture(t);
  const dispatcher = fixtureDispatcher(repository);
  const initialized = dispatcher.start();
  assert.equal(initialized.status, 0, JSON.stringify(initialized));
  assert.match(JSON.parse(initialized.stdout).hookSpecificOutput.additionalContext, /refs\/heads\/fixture/);

  mkdirSync(join(repository, '.claude'));
  writeFileSync(join(repository, '.claude/settings.json'), '{}');
  const verified = dispatcher.stop('owned-session', true);
  assert.equal(verified.status, 0, JSON.stringify(verified));
  assert.match(JSON.parse(verified.stdout).systemMessage, /verification passed/);

  git('switch', '-c', 'parallel-task');
  writeFileSync(join(repository, '.claude/settings.json'), 'invalid unrelated JSON');
  const mismatch = dispatcher.stop();
  assert.equal(mismatch.status, 0, JSON.stringify(mismatch));
  assert.equal(mismatch.stderr, '');
  const response = JSON.parse(mismatch.stdout);
  assert.equal(response.continue, false);
  assert.match(response.stopReason, /registered checkout changed from refs\/heads\/fixture/);
  assert.match(response.stopReason, /refs\/heads\/parallel-task/);
  assert.match(response.stopReason, /No checks ran/);
});

test('an explicitly registered linked worktree is checked instead of another session’s checkout', t => {
  const { repository, git } = createFixture(t);
  const dispatcher = fixtureDispatcher(repository);
  assert.equal(dispatcher.start().status, 0);

  const owned = join(repository, 'tmp', 'owned-worktree');
  git('worktree', 'add', '--quiet', '-b', 'owned-task', owned);
  assert.equal(dispatcher.bind(owned).status, 0);

  git('switch', '-c', 'parallel-task');
  mkdirSync(join(repository, '.claude'));
  writeFileSync(join(repository, '.claude/settings.json'), 'unrelated invalid JSON');
  mkdirSync(join(owned, '.claude'));
  writeFileSync(join(owned, '.claude/settings.json'), '{}');

  const resumed = dispatcher.start('owned-session', 'resume');
  assert.match(JSON.parse(resumed.stdout).hookSpecificOutput.additionalContext, /refs\/heads\/owned-task/);
  const verified = dispatcher.stop('owned-session', true);
  assert.equal(verified.status, 0, JSON.stringify(verified));
  assert.match(JSON.parse(verified.stdout).systemMessage, /verification passed/);
  assert.equal(readFileSync(join(repository, '.claude/settings.json'), 'utf8'), 'unrelated invalid JSON');

  writeFileSync(join(owned, '.claude/settings.json'), '{"hooks":{}}');
  const legacy = dispatcher.legacyStop('owned-session', true);
  assert.equal(legacy.status, 0, JSON.stringify(legacy));
  assert.match(JSON.parse(legacy.stdout).systemMessage, /verification passed/);

  assert.equal(dispatcher.start('parallel-session').status, 0);
  const other = dispatcher.stop('parallel-session', true);
  assert.equal(other.status, 2);
  assert.match(other.stderr, /Full output:/);

  writeFileSync(join(owned, '.claude/settings.json'), 'broken owned JSON');
  const failed = dispatcher.stop('owned-session', true);
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /Full output:/);
  assert.equal(readFileSync(join(repository, '.claude/settings.json'), 'utf8'), 'unrelated invalid JSON');
});

test('missing bindings and different repositories cannot select a verification checkout', t => {
  const { repository } = createFixture(t);
  const other = createFixture(t).repository;
  const dispatcher = fixtureDispatcher(repository);
  const absent = dispatcher.stop();
  assert.equal(JSON.parse(absent.stdout).continue, false);
  assert.match(JSON.parse(absent.stdout).stopReason, /No worktree has been registered/);
  assert.deepEqual(JSON.parse(dispatcher.legacyStop().stdout), JSON.parse(absent.stdout));

  assert.equal(dispatcher.start().status, 0);
  const rejected = dispatcher.bind(other);
  assert.equal(rejected.status, 2);
  assert.match(rejected.stderr, /different repository/);
  assert.equal(dispatcher.stop().stdout.trim(), '{}');
});


test('a detached task can commit forward, but changing to unrelated detached history blocks verification', t => {
  const { repository, git, baseline } = createFixture(t);
  git('checkout', '--detach', baseline);
  const dispatcher = fixtureDispatcher(repository);
  assert.equal(dispatcher.start().status, 0);

  mkdirSync(join(repository, '.claude'));
  writeFileSync(join(repository, '.claude/settings.json'), '{}');
  git('add', '.claude/settings.json');
  const advanced = git('commit-tree', git('write-tree'), '-p', baseline, '-m', 'detached fixture changes');
  git('update-ref', 'HEAD', advanced);
  assert.match(JSON.parse(dispatcher.stop('owned-session', true).stdout).systemMessage, /verification passed/);

  const unrelated = git('commit-tree', git('write-tree'), '-m', 'unrelated detached history');
  git('checkout', '--detach', unrelated);
  const mismatch = JSON.parse(dispatcher.stop().stdout);
  assert.equal(mismatch.continue, false);
  assert.match(mismatch.stopReason, /registered checkout changed/);
});
