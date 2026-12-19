import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { identity, snapshot } from './cli.mjs';
import { executionCheckSchema, executionIds } from './execution.mjs';
import { fixtureToolBoundary, fixtureVersions } from './fixture-tools.mjs';
import { decisionCheckSchema, rubrics } from './rubrics.mjs';
import { checkGate, ciTargets, planGate, receiptFromReports, requiredClients, validateReceipt } from './gate.mjs';

const skill = '.agent/skills/review-and-finish-pr/SKILL.md';
const adapter = '.agents/skills/review-and-finish-pr/SKILL.md';
const allCases = { decision: Object.keys(rubrics).sort(), execution: [...executionIds].sort() };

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

function signingChange(t) {
  const repo = repository(t);

  const signingRule = [
    '- Every new agent-created Git commit must be signed.',
    'Use the existing configured signer (`git commit -S`), or an already authorized GitHub-native signed publication after running the applicable checks.',
    'Verify the signature, parent and reviewed tree, and verify GitHub reports the commit as Verified after an authorized push.',
    'If signing is unavailable, preserve the work and resolve the blocker privately.',
    'Never fall back to unsigned commits, use `--no-gpg-sign`, disable signing, alter signing credentials or rewrite history without separate owner authorization.',
  ].join(' ');

  const original = execFileSync('git', ['cat-file', 'blob', '6485b3fadcf52a6c69cfadf19388e06e233f47ab'],
    { cwd: new URL('../../', import.meta.url), encoding: 'utf8' });

  const updated = original.replace(' and create an unsigned commit (`git commit --no-gpg-sign`) unless signing is requested', '')
    .replace('\n- For requested fixes', `\n${signingRule}\n- For requested fixes`);

  repo.write('AGENTS.md', original);

  const base = repo.commit();

  repo.write('AGENTS.md', updated);

  const candidate = repo.commit();

  return { ...repo, base, candidate, original, updated, plan: planGate(repo.path, base, candidate) };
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
  assert.deepEqual(shared.required, allCases);
  const scoped = changedSkill(t).plan;
  assert.deepEqual(scoped.required, { decision: ['review-existing-pr'], execution: ['review-existing-pr'] });
  assert.deepEqual(scoped.uncovered, []);
});

test('the exact signing-only root change needs one decision case and preserves receipt provenance', t => {
  const repo = signingChange(t);
  const { plan } = repo;
  assert.deepEqual(plan.required, { decision: ['agent-commit-signing'], execution: [] });
  assert.deepEqual(plan.uncovered, []);
  assert.deepEqual(plan.changes, [{ path: 'AGENTS.md', baseBlob: '6485b3fadcf52a6c69cfadf19388e06e233f47ab',
    candidateBlob: '877c533f187b1f5cc78e715a88d9aebc6139b882' }]);
  const report = syntheticReport(repo, 'decision');
  const wrongRevision = structuredClone(report);
  wrongRevision.phases[0].candidate = wrongRevision.phases[0].baseline;
  assert.throws(() => receiptFromReports(repo.path, plan, [encode(wrongRevision)]), /planned candidate/);
  const wrongCase = structuredClone(report);
  wrongCase.cases = [{ id: 'review-existing-pr', split: 'tuning' }];
  assert.throws(() => receiptFromReports(repo.path, plan, [encode(wrongCase)]), /Missing required decision cases/);

  const receipt = receiptFromReports(repo.path, plan, [encode(report)]);
  assert.equal(receipt.runs[0].baselineRevision, repo.base);
  assert.equal(receipt.runs[0].candidateRevision, repo.candidate);
  repo.write(plan.receipt, JSON.stringify(receipt));
  const evidenced = planGate(repo.path, repo.base, repo.commit());
  assert.equal(evidenced.key, plan.key);
  assert.equal(checkGate(repo.path, evidenced).length, 1);

  repo.write('src/feature.ts', 'export const demo = 1;\n');
  assert.equal(planGate(repo.path, repo.base, repo.commit()).key, plan.key);
  repo.write('AGENTS.md', repo.updated + '\nUse the revised release process.\n');
  const changed = planGate(repo.path, repo.base, repo.commit());
  assert.notEqual(changed.key, plan.key);
  assert.throws(() => validateReceipt(receipt, changed), /stale or mismatched/);
});

test('mixed guidance, different root blobs and file mode changes retain full root coverage', t => {
  const repo = signingChange(t);

  repo.write(skill, '# Review\nRun and record the focused checks.\n');
  assert.deepEqual(planGate(repo.path, repo.base, repo.commit()).required, allCases);
  repo.write(skill, '# Review\nRun the focused checks.\n');

  repo.write('AGENTS.md', repo.updated.replace('Every new agent-created', 'Every new automated'));
  assert.deepEqual(planGate(repo.path, repo.base, repo.commit()).required, allCases);

  repo.write('AGENTS.md', repo.original + '\nPrevious additional guidance.\n');
  const differentBase = repo.commit();
  repo.write('AGENTS.md', repo.updated);
  const candidate = repo.commit();
  assert.deepEqual(planGate(repo.path, differentBase, candidate).required, allCases);

  chmodSync(join(repo.path, 'AGENTS.md'), 0o755);
  assert.deepEqual(planGate(repo.path, repo.base, repo.commit()).required, allCases);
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
  assert.deepEqual(prose.required, allCases);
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
