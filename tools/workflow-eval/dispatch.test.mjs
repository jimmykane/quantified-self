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

test('execution dispatch fails validation before the runner or artifact jobs can start', () => {
  const { validate, evaluate } = workflow.jobs;
  const script = validate.steps[0].run;

  const env = { GITHUB_REF: 'refs/heads/main', ENABLED: 'true', BASELINE: 'a'.repeat(40), CANDIDATE: 'b'.repeat(40),
    MODE: 'compare', MAX_SESSIONS: '10', RESUME_RUN: '', BASELINE_RUN: '' };

  const denied = spawnSync('/bin/bash', ['-c', script], { env: { ...env, SUITE: 'execution' }, encoding: 'utf8' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /Live execution evaluation is disabled/);
  assert.equal(spawnSync('/bin/bash', ['-c', script], { env: { ...env, SUITE: 'decision' } }).status, 0);
  assert.equal(workflow.on.workflow_dispatch.inputs.suite.default, 'decision');
  assert.equal(evaluate.needs, 'validate');
  assert.equal(evaluate.if, "inputs.suite == 'decision' && needs.validate.result == 'success'");
});

test('execution CLI rejects both modes before engine loading or creating output', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'qs-denied-execution-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const out = join(directory, 'report');
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));

  for (const [mode, flags] of [['compare', ['--candidate', 'HEAD']], ['hillclimb', ['--optimizer-model', 'fake']]]) {
    const result = spawnSync(process.execPath, [cli, mode, '--live', '--suite', 'execution', '--engine', directory,
      '--base', 'HEAD', '--client', 'codex', '--model', 'codex=fake', '--out', out, ...flags], { encoding: 'utf8' });

    assert.equal(result.status, 2);
    assert.match(result.stderr, /Live execution evaluation is disabled/);
    assert.equal(existsSync(out), false);
  }

  let engineReads = 0;
  await assert.rejects(runEvaluation({ suite: 'execution', out: directory, cases: [] }, { readEngine: () => { engineReads++; } }),
    /Live execution evaluation is disabled/);
  assert.equal(engineReads, 0);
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
  assert.match(run, /--resume/);
  assert.match(run, /--baseline-report/);
  assert.match(run, /--client codex.*--client claude.*--client antigravity/);
  assert.doesNotMatch(run, /\$\{\{\s*inputs\./);
  const upload = steps.find(step => step.uses === 'actions/upload-artifact@v4');
  assert.match(upload.if, /always\(\)/);
  assert.match(upload.with.path, /checkpoint\.json/);
  assert.match(upload.with.path, /candidate\.patch/);
});
