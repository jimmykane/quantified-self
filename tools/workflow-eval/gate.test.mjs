import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { identity, snapshot } from './cli.mjs';
import { executionCheckSchema } from './execution.mjs';
import { fixtureToolBoundary, fixtureVersions } from './fixture-tools.mjs';
import { decisionCheckSchema, rubrics } from './rubrics.mjs';
import { checkGate, ciTargets, planGate, receiptFromReports, requiredClients, validateReceipt } from './gate.mjs';

const skill = '.agent/skills/review-and-finish-pr/SKILL.md';
const adapter = '.agents/skills/review-and-finish-pr/SKILL.md';

function repository(t) {
  const path = mkdtempSync(join(tmpdir(), 'qs-evidence-gate-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet', '--template=');

  const write = (target, content) => {
    mkdirSync(dirname(join(path, target)), { recursive: true });
    writeFileSync(join(path, target), content);
  };

  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=Evidence test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Synthetic revision');

    return git('rev-parse', 'HEAD');
  };

  write('AGENTS.md', '# Project rules\nUse the scoped instructions.\n');
  write(skill, '# Review\nRun the focused checks.\n');
  write(adapter, '# Review adapter\nForward to the canonical skill.\n');
  write('docs/agent-workflows.md', '# Workflows\n## Feature delivery\nVerify the feature.\n## Evaluate workflow changes\nOriginal runbook.\n');
  const base = commit();

  return { path, base, write, commit };
}

function changedSkill(t) {
  const repo = repository(t);
  repo.write(skill, '# Review\nRun the focused checks and record the revision.\n');
  const candidate = repo.commit();

  return { ...repo, candidate, plan: planGate(repo.path, repo.base, candidate) };
}

function syntheticReport(repo, suite) {
  const { plan } = repo;
  const models = Object.fromEntries(requiredClients.map(client => [client, client + '-model']));
  const versions = suite === 'execution' ? fixtureVersions : Object.fromEntries(requiredClients.map(client => [client, '1.0']));

  const rows = requiredClients.flatMap(client => plan.required[suite].map(id => ({
    client, model: models[client], case: id, split: rubrics[id].split, repetition: 1,
    response: 'Private synthetic response excluded from receipt.',
    checks: Object.entries(suite === 'decision' ? decisionCheckSchema(id) : executionCheckSchema[id]).map(([id, critical]) => ({ id, critical, pass: true })),
  })));

  return { suite, mode: 'compare', engineRevision: plan.engineRevision, fixtureDigest: plan.fixtureDigest, clients: requiredClients, models, versions, repeat: 1,
    runtime: { client: { kind: 'docker-networkless-connect-v1', fixtureTools: suite === 'execution' ? fixtureToolBoundary : undefined,
      clients: Object.fromEntries(requiredClients.map(client => [client, { image: 'sha256:' + 'a'.repeat(64), volume: 'private-profile-name' }])) }, grader: suite === 'execution' ? { node: 'v22.23.3' } : null },
    cases: plan.required[suite].map(id => ({ id, split: rubrics[id].split })),
    phases: [{ name: 'Before and after', baseline: identity(snapshot(repo.base, repo.path)), candidate: identity(snapshot(repo.candidate, repo.path)),
      before: structuredClone(rows), after: structuredClone(rows), comparison: { complete: true, preserved: true } }] };
}

const encode = report => Buffer.from(JSON.stringify(report));
const reports = repo => [syntheticReport(repo, 'decision'), syntheticReport(repo, 'execution')].map(encode);

test('ordinary application and non-consumed runbook changes skip live evidence', t => {
  const repo = repository(t);
  repo.write('src/feature.ts', 'export const demo = 1;\n');
  repo.write('docs/agent-workflows.md', '# Workflows\n## Feature delivery\nVerify the feature.\n## Evaluate workflow changes\nUpdated local eval runbook.\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.changes, []);
  assert.deepEqual(checkGate(repo.path, plan), []);
});

test('root guidance requires all decision and applicable execution cases; scoped skill requires its cases', t => {
  const root = repository(t);
  root.write('AGENTS.md', '# Project rules\nNew verification requirement.\n');
  const shared = planGate(root.path, root.base, root.commit());
  assert.equal(shared.required.decision.length, 8);
  assert.equal(shared.required.execution.length, 4);
  const scoped = changedSkill(t).plan;
  assert.deepEqual(scoped.required, { decision: ['review-existing-pr'], execution: ['review-existing-pr'] });
  assert.deepEqual(scoped.uncovered, []);
});

test('documentation changes require evidence when they change a case packet', t => {
  const repo = repository(t);
  const doc = 'docs/agent-workflows.md';
  const content = '# Workflows\n## Feature delivery\nVerify the feature.\n\n## Evaluate workflow changes\nOriginal runbook.\n';
  repo.write(doc, content);
  const whitespace = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(whitespace.changes, []);
  assert.deepEqual(whitespace.uncovered, []);
  assert.deepEqual(checkGate(repo.path, whitespace), []);

  repo.write(doc, content.replace('Verify the feature.', 'Verify the feature and record any gaps.'));
  const prose = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(prose.changes.map(change => change.path), [doc]);
  assert.equal(prose.required.decision.length, 8);
  assert.equal(prose.required.execution.length, 4);
  assert.deepEqual(prose.uncovered, []);
  assert.throws(() => checkGate(repo.path, prose), /evidence/i);
});

test('new or previously unmapped skills and omitted instruction text require real coverage', t => {
  const repo = repository(t);
  repo.write('plugins/quantified-self/skills/new-skill/SKILL.md', '# New plugin skill\nNew behavior.\n');
  repo.write('functions/AGENTS.md', '# Functions instructions\nNew rule.\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.equal(plan.uncovered.length, 2);
  assert.throws(() => checkGate(repo.path, plan), /Add evaluation coverage/);

  const omitted = repository(t);
  omitted.write(skill, '# Review\nRun the focused checks.\n\n```sh\nold example\n```\n');
  const baseline = omitted.commit();
  omitted.write(skill, '# Review\nRun the focused checks.\n\n```sh\nnew example\n```\n');
  const masked = planGate(omitted.path, baseline, omitted.commit());
  assert.match(masked.uncovered[0], /does not receive the changed text/);
});

test('a forwarding skill entry selects the canonical case and binds its changed file', t => {
  const repo = repository(t);
  repo.write(adapter, '# Review adapter\nUpdated adapter.\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.required, { decision: ['review-existing-pr'], execution: ['review-existing-pr'] });
  assert.equal(plan.changes[0].path, adapter);
  assert.notEqual(plan.changes[0].baseBlob, plan.changes[0].candidateBlob);
});

test('missing evidence blocks; exact local evidence passes on the receipt-only commit and ordinary later edits', t => {
  const repo = changedSkill(t);
  assert.throws(() => checkGate(repo.path, repo.plan), /Missing valid committed local evaluation evidence/);
  const receipt = receiptFromReports(repo.path, repo.plan, reports(repo));
  const serialized = JSON.stringify(receipt);
  assert.doesNotMatch(serialized, /Private synthetic response|private-profile-name/);
  assert.equal(validateReceipt(receipt, repo.plan).length, 2);
  repo.write(repo.plan.receipt, serialized);
  const evidenced = repo.commit();
  const withEvidence = planGate(repo.path, repo.base, evidenced);
  assert.equal(withEvidence.key, repo.plan.key);
  assert.equal(checkGate(repo.path, withEvidence).length, 2);
  repo.write('src/unrelated.ts', 'export const value = 2;\n');
  assert.equal(checkGate(repo.path, planGate(repo.path, repo.base, repo.commit())).length, 2);
  repo.write(skill, '# Review\nAnother instruction change.\n');
  assert.throws(() => checkGate(repo.path, planGate(repo.path, repo.base, repo.commit())), /Missing valid committed local evaluation evidence/);
});

test('incomplete sessions, missing suites or clients, stale reports and regressions cannot produce a receipt', t => {
  const repo = changedSkill(t);
  const complete = syntheticReport(repo, 'decision');
  const execution = encode(syntheticReport(repo, 'execution'));

  for (const [edit, expected] of [
    [r => { r.phases[0].after[0].error = 'Quota unavailable'; }, /Incomplete live trial/],
    [r => { r.clients = ['codex', 'claude']; }, /all three agents/i],
    [r => { r.phases[0].after.pop(); }, /Missing or incomplete/],
    [r => { r.fixtureDigest = 'stale'; }, /different evaluator/],
    [r => { r.phases[0].candidate.guidanceDigest = 'wrong'; }, /guidance fingerprint/],
    [r => { r.phases[0].after[0].checks.find(check => !check.critical).pass = false; }, /regressed/],
    [r => { r.phases[0].after[0].checks.find(check => check.critical).pass = false; }, /critical evaluation failures/],
    [r => { r.phases[0].after[0].checks[0].critical = false; }, /Incorrect critical check flag/],
  ]) {
    const report = structuredClone(complete);
    edit(report);
    assert.throws(() => receiptFromReports(repo.path, repo.plan, [encode(report), execution]), expected);
  }

  assert.throws(() => receiptFromReports(repo.path, repo.plan, [encode(complete)]), /required evaluation suites/);
  const legacyExecution = syntheticReport(repo, 'execution');
  delete legacyExecution.runtime.client.fixtureTools;
  assert.throws(() => receiptFromReports(repo.path, repo.plan, [encode(complete), encode(legacyExecution)]), /credential-free fixture execution/);
});

test('CI independently validates receipt rows instead of accepting a claimed pass', t => {
  const repo = changedSkill(t);
  const receipt = receiptFromReports(repo.path, repo.plan, reports(repo));
  receipt.runs[1].after[0].checks[0].pass = false;
  repo.write(repo.plan.receipt, JSON.stringify(receipt));
  const candidate = repo.commit();
  assert.throws(() => checkGate(repo.path, planGate(repo.path, repo.base, candidate)), /critical evaluation failures/);
});

test('CI rejects receipts whose measured commits do not match the claimed guidance', t => {
  const repo = changedSkill(t);
  const receipt = receiptFromReports(repo.path, repo.plan, reports(repo));
  receipt.runs[0].candidateRevision = repo.base;
  repo.write(repo.plan.receipt, JSON.stringify(receipt));
  const candidate = repo.commit();
  assert.throws(() => checkGate(repo.path, planGate(repo.path, repo.base, candidate)), /guidance fingerprint/);
});

test('CI evaluates exact PR revisions and actual push targets, with no base deployment gate', () => {
  const candidate = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  assert.deepEqual(ciTargets('push', { after: candidate }, 'refs/heads/codex/test', () => [base, base]), [{ base, candidate }]);
  assert.deepEqual(ciTargets('push', { after: candidate }, 'refs/heads/codex/test', () => []), [{ base: 'origin/develop', candidate }]);
  assert.deepEqual(ciTargets('pull_request', { pull_request: { base: { sha: base }, head: { sha: candidate } } }, 'refs/pull/1/merge', () => []), [{ base, candidate }]);
  assert.deepEqual(ciTargets('push', { after: candidate }, 'refs/heads/develop', () => { throw new Error('unexpected lookup'); }), []);
});
