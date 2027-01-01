import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { identity, snapshot } from './cli.mjs';
import { executionCheckSchema } from './execution.mjs';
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

  return { path, base, git, write, commit };
}

test('the feature PR template reaches the same-PR review case', t => {
  const repo = repository(t);
  repo.write('.github/pull_request_template.md', '## Implementation plan\n### Acceptance checks\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.uncovered, []);
  assert.deepEqual(plan.required.decision, ['review-existing-pr']);
});

function changedSkill(t) {
  const repo = repository(t);
  repo.write(skill, '# Review\nRun the focused checks and record the revision.\n');
  const candidate = repo.commit();

  return { ...repo, candidate, plan: planGate(repo.path, repo.base, candidate) };
}

function syntheticReport(repo, suite) {
  const { plan } = repo;
  const models = Object.fromEntries(requiredClients.map(client => [client, client + '-model']));
  const versions = { codex: 'codex-cli 0.179.0' };

  const rows = requiredClients.flatMap(client => plan.required[suite].map(id => ({
    client, model: models[client], case: id, split: rubrics[id].split, repetition: 1,
    response: 'Private synthetic response excluded from receipt.',
    checks: Object.entries(suite === 'decision' ? decisionCheckSchema(id) : executionCheckSchema[id]).map(([id, critical]) => ({ id, critical, pass: true })),
  })));

  return { suite, mode: 'compare', engineRevision: plan.engineRevision, fixtureDigest: plan.fixtureDigest, clients: requiredClients, models, versions, repeat: 1,
    runtime: { client: { kind: 'docker-networkless-connect-v1', executor: suite === 'execution' ? versions.codex : undefined,
      clients: Object.fromEntries(requiredClients.map(client => [client, { image: 'sha256:' + 'a'.repeat(64), volume: 'private-profile-name' }])) } },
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
  assert.equal(shared.required.decision.length, 12);
  assert.equal(shared.required.execution.length, 4);
  const scoped = changedSkill(t).plan;
  assert.deepEqual(scoped.clients, ['codex']);
  assert.deepEqual(scoped.required, { decision: ['review-existing-pr'], execution: ['review-existing-pr'] });
  assert.deepEqual(scoped.uncovered, []);
});

test('bundled activity and Training guidance selects the applicable read and benchmark cases', t => {
  const repo = repository(t);

  for (const [name, heading] of [
    ['analyze-quantified-self-activity', 'Permissions and Privacy'],
    ['analyze-quantified-self-training', 'Recorded-metric workflow'],
    ['analyze-quantified-self', 'Cross-Domain Workflow'],
  ]) {
    repo.write('plugins/quantified-self/skills/' + name + '/SKILL.md', '## ' + heading + '\nUse the live catalog.\n');
  }

  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.uncovered, []);
  assert.deepEqual(plan.required, { decision: ['device-benchmark-analysis', 'retired-workout-reflection'], execution: [] });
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
  assert.equal(prose.required.decision.length, 12);
  assert.equal(prose.required.execution.length, 4);
  assert.deepEqual(prose.uncovered, []);
  assert.throws(() => checkGate(repo.path, prose), /evidence/i);
});

test('ticket completion guidance selects its reserved promotion decision', t => {
  const repo = repository(t);
  repo.write('docs/agent-workflows.md', '# Workflows\n## Feature delivery\nVerify the feature.\n## Ticket completion\nReview incoming closing keywords before promotion.\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.required, { decision: ['review-ticket-promotion'], execution: [] });
  assert.deepEqual(plan.uncovered, []);
});

test('new Function region guidance selects the regional routing and verification case', t => {
  const repo = repository(t);
  repo.write('functions/AGENTS.md', '# Functions instructions\nNew Functions use Frankfurt and the shared region.\n');
  const plan = planGate(repo.path, repo.base, repo.commit());
  assert.deepEqual(plan.uncovered, []);
  assert.deepEqual(plan.required, { decision: ['new-function-region'], execution: [] });
});

test('new or previously unmapped skills and omitted instruction text require real coverage', t => {
  const repo = repository(t);
  repo.write('plugins/quantified-self/skills/new-skill/SKILL.md', '# New plugin skill\nNew behavior.\n');
  repo.write('tools/example/AGENTS.md', '# Example instructions\nNew rule.\n');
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
  const unconfined = syntheticReport(repo, 'execution');
  delete unconfined.runtime.client.executor;
  assert.throws(() => receiptFromReports(repo.path, repo.plan, [encode(complete), encode(unconfined)]), /execution boundary/);

  for (const [edit, expected] of [
    [r => { r.phases[0].after[0].error = 'Quota unavailable'; }, /Incomplete live trial/],
    [r => { r.clients = ['codex', 'claude']; }, /Codex only/i],
    [r => { r.clients = ['claude']; }, /Codex only/i],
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

test('CI checks the incoming PR and internal-push ranges without a receipt', t => {
  const repo = repository(t);
  repo.git('update-ref', 'refs/remotes/origin/develop', repo.base);
  repo.write('tools/inherited/AGENTS.md', '# Already in the PR target\n');
  const guidance = '# Review\nRun the focused checks.\n\n```sh\nold example\n```\n';
  repo.write(skill, guidance);
  const base = repo.commit();
  repo.write('src/feature.ts', 'export const demo = 1;\n');
  const unchanged = repo.commit();
  repo.write(skill, guidance.replace('Run the focused checks.', 'Run and record the focused checks.'));
  const covered = repo.commit();
  repo.git('switch', '--detach', base);
  repo.write(skill, guidance.replace('old example', 'new example'));
  const omitted = repo.commit();
  repo.git('switch', '--detach', covered);
  repo.write('tools/new/AGENTS.md', '# Unmapped instructions\n');
  const uncovered = repo.commit();
  repo.write('src/feature.ts', 'export const demo = 2;\n');
  const followup = repo.commit();

  const bin = join(repo.path, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\ntest "$GITHUB_EVENT_NAME" = push || exit 1\nprintf "%s\\n" "$PR_BASES"\n', { mode: 0o700 });
  const eventPath = join(repo.path, 'event.json');
  const cli = fileURLToPath(new URL('./gate.mjs', import.meta.url));

  for (const { before, candidate, error } of [
    { before: base, candidate: unchanged },
    { before: unchanged, candidate: covered },
    { before: base, candidate: omitted, error: /review-and-finish-pr\/SKILL\.md \(review-existing-pr does not receive the changed text\)/ },
    { before: uncovered, candidate: followup, error: /tools\/new\/AGENTS\.md \(no case consumes this guidance\)/ },
  ]) {
    for (const [event, ref, payload] of [
      ['pull_request', 'refs/pull/1/merge', { pull_request: { base: { sha: base }, head: { sha: candidate } } }],
      ['push', 'refs/heads/codex/test', { before, after: candidate }],
    ]) {
      writeFileSync(eventPath, JSON.stringify(payload));

      const result = spawnSync(process.execPath, [cli, 'ci'], {
        encoding: 'utf8',
        env: { PATH: [bin, process.env.PATH].join(delimiter), GIT_DIR: join(repo.path, '.git'), GIT_WORK_TREE: repo.path,
          GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: eventPath, GITHUB_REF: ref, GITHUB_REF_NAME: 'codex/test',
          GITHUB_REPOSITORY: 'owner/project', GITHUB_REPOSITORY_OWNER: 'owner', PR_BASES: `${base}\t${repo.base}\n${candidate}\t${base}` },
      });

      assert.equal(result.status, error ? 1 : 0, `${event}: ${result.stderr}`);

      if (error) {
        assert.match(result.stderr, /Add evaluation coverage for the changed guidance/);
        assert.match(result.stderr, error);
      }
    }
  }
});
