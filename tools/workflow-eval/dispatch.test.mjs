import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { load } from 'js-yaml';
import { runEvaluation } from './cli.mjs';

const workflow = load(readFileSync(new URL('../../.github/workflows/workflow-evaluation.yml', import.meta.url), 'utf8'));

test('both suites require a configured isolated runtime before the runner starts', () => {
  const { validate, evaluate } = workflow.jobs;
  const script = validate.steps[0].run;

  const env = { GITHUB_REF: 'refs/heads/main', ENABLED: 'true', BASELINE: 'a'.repeat(40), CANDIDATE: 'b'.repeat(40),
    MODE: 'compare', MAX_SESSIONS: '10', RESUME_RUN: '', BASELINE_RUN: '' };

  const denied = spawnSync('/bin/bash', ['-c', script], { env: { ...env, SUITE: 'execution', RUNTIME_CONFIG: '' }, encoding: 'utf8' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /WORKFLOW_EVAL_RUNTIME_CONFIG/);

  for (const suite of ['decision', 'execution']) {
    assert.equal(spawnSync('/bin/bash', ['-c', script], { env: { ...env, SUITE: suite, RUNTIME_CONFIG: '/runner/eval.json' } }).status, 0);
  }

  assert.equal(workflow.on.workflow_dispatch.inputs.suite.default, 'decision');
  assert.match(workflow.on.workflow_dispatch.inputs.suite.description, /fixture tool isolation/);
  assert.equal(evaluate.needs, 'validate');
});

test('real CLI rejects both suites without an isolated runtime before creating output', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'qs-denied-execution-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const out = join(directory, 'report');
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));

  for (const suite of ['decision', 'execution']) {
    for (const [mode, flags] of [['compare', ['--candidate', 'HEAD']], ['hillclimb', ['--optimizer-model', 'fake']]]) {
      const result = spawnSync(process.execPath, [cli, mode, '--live', '--suite', suite, '--engine', directory,
        '--base', 'HEAD', '--client', 'codex', '--model', 'codex=fake', '--out', out, ...flags], { encoding: 'utf8' });

      assert.equal(result.status, 2);
      assert.match(result.stderr, /requires --runtime-config/);
      assert.equal(existsSync(out), false);
    }
  }

  await assert.rejects(runEvaluation({ suite: 'execution', out: directory, cases: [] }), /requires --runtime-config/);
  assert.equal(existsSync(join(directory, '.lock')), false);
});

test('live evaluations are manual, budgeted, serialized and isolated from deployment workflows', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read', actions: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.ok(workflow.jobs.validate.steps[0].run.includes('refs/heads/main'));
  assert.match(workflow.jobs.validate.steps[0].run, /WORKFLOW_EVAL_RUNNER_ENABLED/);
  assert.deepEqual(workflow.jobs.evaluate['runs-on'], ['self-hosted', 'linux', 'workflow-eval']);
  assert.equal(workflow.jobs.evaluate.environment.deployment, false);
  assert.equal(workflow.jobs.evaluate.steps[0].with['persist-credentials'], false);
});

test('workflow restores only trusted evaluation artifacts and uploads resumable data on failure', () => {
  const steps = workflow.jobs.evaluate.steps;
  assert.match(steps.find(step => step.name === 'Verify artifact source').run, /Workflow evaluation\/main\/workflow_dispatch/);
  const restore = steps.find(step => step.name === 'Restore checkpoint only').run;
  assert.match(restore, /resume\/checkpoint\.json/);
  assert.doesNotMatch(restore, /candidate\.patch/);
  const run = steps.find(step => step.name === 'Run bounded synthetic workflow evaluation').run;
  assert.match(run, /--max-calls/);
  assert.match(run, /--runtime-config/);
  assert.match(run, /--resume/);
  assert.match(run, /--baseline-report/);
  assert.match(run, /--client codex.*--client claude.*--client antigravity/);
  assert.doesNotMatch(run, /\$\{\{\s*inputs\./);
  const upload = steps.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.match(upload.if, /always\(\)/);
  assert.match(upload.with.path, /checkpoint\.json/);
  assert.match(upload.with.path, /candidate\.patch/);
});


test('container boundary regression is a credential-free hosted PR check', () => {
  const boundary = load(readFileSync(new URL('../../.github/workflows/workflow-evaluation-boundary.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(boundary.on).sort(), ['pull_request', 'push']);
  assert.deepEqual(boundary.on.push.branches, ['main', 'develop']);
  assert.deepEqual(boundary.permissions, { contents: 'read' });
  const job = boundary.jobs.boundary;
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job.steps[0].with['persist-credentials'], false);
  assert.equal(job.steps.at(-1).env.QS_EVAL_DOCKER_TESTS, '1');
});
