import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';

const workflow = load(readFileSync(new URL('../../.github/workflows/workflow-evaluation.yml', import.meta.url), 'utf8'));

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
