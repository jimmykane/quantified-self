import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { load } from 'js-yaml';
import { summary } from './summary.mjs';
import { engineRevision, runEvaluation } from './cli.mjs';

const workflow = load(readFileSync(new URL('../../.github/workflows/workflow-evaluation.yml', import.meta.url), 'utf8'));

test('the PR plan check uses the verified evaluator release and only reads the event', () => {
  const plan = load(readFileSync(new URL('../../.github/workflows/pr-plan.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(plan.on), ['pull_request']);
  assert.deepEqual(plan.on.pull_request.types, ['opened', 'edited', 'reopened', 'synchronize', 'labeled', 'unlabeled', 'ready_for_review']);
  assert.deepEqual(plan.permissions, {});
  assert.deepEqual(plan.jobs.plan.steps, [{ uses: 'jimmykane/engineering-workflows/scripts/check-pr-plan@' + engineRevision }]);
  assert.match(workflow.jobs.evaluate.steps.find(step => step.name?.startsWith('Prepare the offline grader')).run, /--branch v0\.8\.3 /);
  const template = readFileSync(new URL('../../.github/pull_request_template.md', import.meta.url), 'utf8');
  assert.match(template, /## Implementation plan[\s\S]*### Approach[\s\S]*### Acceptance checks[\s\S]*### Deviations/);
});

test('only an owner-initiated manual run can request the protected, two-session comparison', () => {
  const entry = load(readFileSync(new URL('../../.github/workflows/model-evaluation.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(entry.on), ['workflow_dispatch']);
  assert.equal(entry.jobs.agents.uses, './.github/workflows/workflow-evaluation.yml');
  assert.equal(entry.jobs.agents.if, "inputs.suite == 'agents-decision' || inputs.suite == 'agents-execution'");
  assert.deepEqual(entry.jobs.agents.secrets, { WORKFLOW_EVAL_CODEX_API_KEY: '${{ secrets.WORKFLOW_EVAL_CODEX_API_KEY }}' });
  assert.deepEqual(workflow.on.workflow_call.secrets, { WORKFLOW_EVAL_CODEX_API_KEY: { required: true } });
  assert.deepEqual(Object.keys(workflow.on), ['workflow_call']);
  assert.deepEqual(workflow.permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.deepEqual(entry.jobs.agents.permissions, workflow.permissions);
  assert.equal(entry.jobs.agents.with.pr_number, '${{ inputs.pr_number }}');
  assert.equal(workflow.env.PR_NUMBER, '${{ inputs.pr_number }}');

  for (const name of ['pr_number', 'baseline_sha', 'candidate_sha']) {
    assert.equal(entry.on.workflow_dispatch.inputs[name].required, false);
    assert.equal(workflow.on.workflow_call.inputs[name].type, 'string');
  }

  assert.equal(entry.concurrency['cancel-in-progress'], false);
  const job = workflow.jobs.evaluate;
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.deepEqual(job.environment, { name: 'workflow-evaluation', deployment: false });
  assert.match(job.if, /github.event_name == 'workflow_dispatch'.*github.run_attempt == 1/);
  assert.match(job.if, /github.actor == github.repository_owner && github.triggering_actor == github.repository_owner/);
  assert.equal(job.needs, 'plan');
  const plan = workflow.jobs.plan;
  assert.equal(plan.environment, undefined);
  assert.doesNotMatch(JSON.stringify(plan), /secrets\.|WORKFLOW_EVAL_CODEX_API_KEY/);
  assert.equal(plan.if, job.if);
  assert.match(job.if, /github.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(JSON.stringify(workflow), /WORKFLOW_EVAL_TRUSTED_SHA|pull_request_target/);

  for (const phase of [plan, job]) {
    const checkouts = phase.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkouts.length, 1);
    assert.deepEqual(checkouts[0].with, { ref: '${{ github.sha }}', 'fetch-depth': 0, 'persist-credentials': false });
  }

  assert.equal(plan.steps.at(-1).run, 'node tools/workflow-eval/revisions.mjs plan');
  assert.equal(plan.outputs.revisions, '${{ steps.plan.outputs.revisions }}');
  const verify = job.steps.find(step => step.id === 'verified');
  assert.equal(verify.env.APPROVED_PLAN, '${{ needs.plan.outputs.revisions }}');
  assert.equal(verify.run, 'node tools/workflow-eval/revisions.mjs verify');
  const secrets = job.steps.filter(step => JSON.stringify(step).includes('secrets.'));
  assert.equal(secrets.length, 1);
  assert.ok(job.steps.indexOf(verify) < job.steps.indexOf(secrets[0]));
  assert.deepEqual(secrets[0].env, { OPENAI_API_KEY: '${{ secrets.WORKFLOW_EVAL_CODEX_API_KEY }}',
    BASELINE: '${{ steps.verified.outputs.baseline }}', CANDIDATE: '${{ steps.verified.outputs.candidate }}' });
  assert.doesNotMatch(secrets[0].run, /docker|volume|codex exec|--runtime-config/);
  assert.equal(job.steps.filter(step => step.uses?.includes('artifact')).length, 0);
  const run = job.steps.find(step => step.name?.startsWith('Compare one case')).run;
  assert.match(run, /--client agents-api --model agents-api=gpt-6.2-sol/);
  assert.match(run, /--max-calls 2 /);
  assert.match(run, /--case "\$CASE_ID"/);
  assert.doesNotMatch(run, /--repeat|--resume|--client (claude|antigravity)|hillclimb|\$\{\{/);
  assert.equal(job.steps.at(-1).if, "always() && env.EVAL_ROOT != ''");

  for (const step of job.steps.filter(step => step.run)) {
    assert.equal(spawnSync('bash', ['-n', '-c', step.run]).status, 0, step.name);
  }
});

test('public summary reports checks and token counts while omitting model text and provider errors', () => {
  const before = { case: 'review-existing-pr', checks: [{ critical: true, pass: false }], answer: 'private raw model output',
    tokens: { input: 200, cached: 40, output: 13 } };

  const result = summary({ phases: [{ baseline: { revision: 'a'.repeat(40) }, candidate: { revision: 'b'.repeat(40) },
    before: [before], after: [{ case: before.case, error: 'private diagnostic' }] }] });

  assert.match(result, /0\/1 \| 1 \| 200 \| 40 \| 13/);
  assert.match(result, /incomplete/);
  assert.doesNotMatch(result, /private/);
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
