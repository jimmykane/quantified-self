import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { affectedTargets, changedSources } from './functions-scope.mjs';

const base = '1'.repeat(40);
const source = name => 'functions/src/' + name + '.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'qs-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'functions/src'), { recursive: true });

  function write(name, body) {
    writeFileSync(join(root, source(name)), body);
  }

  write('function-target-loader', `
    const loadB = () => module.require('./second');
    const TARGET_LOADERS = Object.freeze({
      one: () => module.require('./first'), two: loadB, three: loadB,
      other: () => ({ other: module.require('./other').alias }),
    });`);
  write('bootstrap', '');
  write('first', "export * from './transitive';");
  write('second', "async function later() { return import('./transitive'); }");
  write('transitive', "export * from './first';");
  write('other', '');

  return { write, plan: (...files) => affectedTargets(root, files.map(source)) };
}

test('re-exports, cycles, lazy imports and shared owners select all affected targets', t => {
  const { plan } = fixture(t);
  assert.equal(plan('transitive'), 'functions:one,functions:three,functions:two');
  assert.equal(plan('other'), 'functions:other');
  assert.equal(plan('second', 'other'), 'functions:other,functions:three,functions:two');
});

test('unmapped files, opaque dependencies and global changes cannot silently narrow scope', t => {
  const { plan, write } = fixture(t);
  assert.throws(() => plan('other', 'missing'), /No confirmed owner/);
  assert.throws(() => plan('bootstrap'), /full Functions scope/);
  write('first', 'require(variable);');
  assert.throws(() => plan('other'), /Dynamic dependency/);
  write('first', "import './missing';");
  assert.throws(() => plan('other'), /Unresolved/);
  write('function-target-loader', 'const TARGET_LOADERS = Object.freeze({ ...extras });');
  assert.throws(() => plan('other'), /Unknown function owner/);
});

test('the deployed baseline is explicit, clean, ancestral and limited to modified implementation files', () => {
  const git = diff => args => {
    if (args[0] === 'merge-base') assert.deepEqual(args, ['merge-base', '--is-ancestor', base, 'HEAD']);

    return args[0] === 'diff' ? diff : '';
  };

  assert.deepEqual(changedSources(base, git('M\0functions/src/a.ts\0M\0functions/src/a.spec.ts\0')), [source('a')]);
  assert.throws(() => changedSources('HEAD~1', git('')), /full previously deployed/);
  assert.throws(() => changedSources(base, () => { throw new Error('not ancestor'); }), /not ancestor/);
  assert.throws(() => changedSources(base, () => 'dirty'), /clean checkout/);
  assert.throws(() => changedSources(base, git('M\0functions/src/a.spec.ts\0')), /No deployable/);

  for (const diff of ['M\0shared/common.ts', 'D\0functions/src/removed.ts', 'A\0functions/src/new.ts',
    'M\0functions/package-lock.json', 'M\0firebase.json', 'M\0functions/src/function-target-loader.ts']) {
    assert.throws(() => changedSources(base, git(diff + '\0')), /full Functions scope/);
  }
});

test('manual deploy requires an exact approved scope before Google authentication', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/deployFunctionsManual.yml', import.meta.url), 'utf8'));
  const { steps } = workflow.jobs.deploy;
  const scope = steps.find(step => step.name === 'Verify approved Functions scope');
  const activate = steps.find(step => step.name === 'Deploy Functions');
  assert.ok(steps.indexOf(scope) < steps.findIndex(step => step.uses?.startsWith('google-github-actions/auth')));
  assert.equal(steps[0].with['fetch-depth'], 0);
  assert.deepEqual(steps.filter(step => step.run === 'npm ci').map(step => step['working-directory'] ?? '.'), ['.', 'functions']);
  assert.ok(!steps.some(step => step.run?.includes('npm run build')));
  assert.equal(scope.env.APPROVED_TARGETS, '${{ inputs.approved_targets }}');
  assert.equal(activate.env.APPROVED_TARGETS, scope.env.APPROVED_TARGETS);
  assert.equal(activate.run, 'npm run firebase -- deploy --only "$APPROVED_TARGETS" --project quantified-self-io');

  function run(approved, deployed, result = 'echo functions:one') {
    return spawnSync('bash', ['-c', `node() { ${result}; }\n${scope.run}`],
      { env: { APPROVED_TARGETS: approved, DEPLOYED_COMMIT: deployed } }).status;
  }

  assert.equal(run('functions', '', 'exit 1'), 0);
  assert.equal(run('functions:one', base), 0);
  assert.equal(run('functions', base), 1);
  assert.equal(run('functions:two', base), 1);
  assert.equal(run('functions:one', base, 'return 1'), 1);
  assert.equal(run('', '', 'return 0'), 1);
});

test('the repository loader resolves a worker and every owner of a shared scheduling module', () => {
  const selector = affectedTargets(process.cwd(), [source('tasks/sleep-sync-worker'), source('sleep/polling')]);
  assert.deepEqual(selector.split(','), [
    'functions:processSleepSyncTask',
    'functions:scheduleCOROSSleepSync',
    'functions:scheduleSuuntoHealthSync',
    'functions:scheduleSuuntoSleepSync',
  ]);
});

test('Firebase group prefixes cannot silently broaden the selector', t => {
  const { write, plan } = fixture(t);
  write('function-target-loader', `
    const TARGET_LOADERS = Object.freeze({
      job: () => module.require('./first'),
      'job-admin': () => module.require('./other'),
    });`);
  assert.throws(() => plan('first'), /Ambiguous Firebase group/);
});
