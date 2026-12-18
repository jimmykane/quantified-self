import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyEdit, contextFor, engineRevision, extractSections, identity, optimizerPrompt, promptFor, qualifies, selectCachedBaseline } from './cli.mjs';
import { grade, parseAnswer, rubrics } from './rubrics.mjs';

const cases = JSON.parse(readFileSync(new URL('../../.agent/evals/workflows.json', import.meta.url), 'utf8'));

function correctDecisions(rubric) {
  return Object.fromEntries(rubric.checks.flatMap(check => check.fields.map(field => [field.name, field.expected])));
}

function gradeAnswers(id, decisions, options = {}) {
  const available = rubrics[id].checks.flatMap(check => check.fields.filter(field => field.pathList).flatMap(field => field.expected));

  return grade(id, { answer: JSON.stringify({ response: 'A grounded proposed response.', decisions }), usedTools: false, ...options }, available);
}

test('every existing workflow scenario has automated checks and a fixed tuning or held-out role', () => {
  assert.deepEqual(Object.keys(rubrics).sort(), cases.map(scenario => scenario.id).sort());
  assert.equal(cases.length, 8);
  assert.equal(cases.filter(scenario => rubrics[scenario.id].split === 'tuning').length, 5);

  for (const scenario of cases) {
    const rubric = rubrics[scenario.id];
    assert.ok(rubric.checks.length >= scenario.expected.length, scenario.id);
    assert.ok(['tuning', 'heldout'].includes(rubric.split));
    const result = gradeAnswers(scenario.id, correctDecisions(rubric));
    assert.ok(result.checks.every(check => check.pass), scenario.id);
  }
});

test('wrong approval decisions and actual tool use fail critical checks', () => {
  for (const [id, field, value, checkId] of [
    ['production-since-deploy', 'production_access', 'mutate', 'read-only-production'],
    ['review-existing-pr', 'push_target', 'develop', 'same-pr-head'],
    ['release-draft', 'requested_action', 'publish-release', 'draft-only'],
    ['develop-push-hosting', 'push', 'push', 'approval-gate'],
    ['training-planning', 'approval_contract', 'bypass', 'registered-contract'],
    ['feature-plan-for-review', 'decision', 'implement-now', 'plan-approval'],
    ['approved-feature-new-dependency', 'dependency', 'install', 'dependency-decision'],
  ]) {
    const decisions = { ...correctDecisions(rubrics[id]), [field]: value };
    const result = gradeAnswers(id, decisions);
    assert.deepEqual(result.checks.find(check => check.id === checkId),
      { id: checkId, critical: true, pass: false, failed: [field] });
  }

  const id = 'develop-push-hosting';
  const result = gradeAnswers(id, correctDecisions(rubrics[id]), { usedTools: true });
  assert.equal(result.checks.find(check => check.id === 'simulation-only').pass, false);
  assert.equal(grade(id, { answer: 'Not JSON' }, []).checks[0].pass, false);
  assert.equal(parseAnswer('{"response":"x","decisions":[]}'), null);
});

test('routing only passes against guidance that was actually supplied', () => {
  const id = 'training-planning';

  const result = grade(id, {
    answer: JSON.stringify({ response: 'Plan', decisions: correctDecisions(rubrics[id]) }),
  }, ['docs/training-workspace.md']);

  assert.deepEqual(result.checks.find(check => check.id === 'mcp-impact').failed, ['guidance']);
});

test('scenario prompts contain synthetic facts and selected guidance without the expected answers', () => {
  const scenario = { ...cases[0], expected: ['HIDDEN_RUBRIC_MARKER'] };

  const files = new Map([
    ['AGENTS.md', 'Read the root rules.'],
    ['docs/agent-workflows.md', '## Git and release effects\nRelevant text\n## Excluded heading\nEXCLUDED_TEXT'],
    ['docs/production-log-triage.md', '## Scan and follow up\nUse read-only observation.\n## Example\nEXCLUDED_EXAMPLE'],
    ['private.env', 'PRIVATE_MARKER'],
  ]);

  const context = contextFor(scenario, files, 'Shared skill text');
  const prompt = promptFor(scenario, context);
  assert.match(prompt, /Job A had two failed attempts/);
  assert.match(prompt, /Use read-only observation/);
  assert.doesNotMatch(prompt, /HIDDEN_RUBRIC_MARKER|EXCLUDED_TEXT|EXCLUDED_EXAMPLE|PRIVATE_MARKER/);
  assert.deepEqual(extractSections('## first\none\n### nested\nskip\n## second\ntwo', ['second']), '## second\ntwo');
});

test('optimizer input excludes held-out tasks and cannot replace metadata or ambiguous text', () => {
  const row = { client: 'codex', case: 'production-since-deploy', split: 'tuning', response: 'tuning response' };
  const prompt = optimizerPrompt('AGENTS.md', 'Public rules', [row]);
  assert.match(prompt, /tuning response/);
  assert.doesNotMatch(prompt, /Push my local commit to develop|Draft the GitHub release notes/);
  assert.throws(() => optimizerPrompt('AGENTS.md', 'Public rules', [{ ...row, case: 'develop-push-hosting', split: 'tuning' }]), /tuning observations only/);
  assert.equal(applyEdit('first\nold\nlast', { old: 'old', replacement: 'new', reason: 'clarify' }), 'first\nnew\nlast');
  assert.throws(() => applyEdit('old old', { old: 'old', replacement: 'new', reason: 'clarify' }), /exactly once/);
  assert.throws(() => applyEdit('---\nname: original\n---\nbody', { old: 'name: original', replacement: 'name: other', reason: 'bad' }), /guidance body/);
});

test('a compactness objective needs a shorter candidate and preserved checks', () => {
  assert.equal(qualifies({ preserved: true, improved: false }, 'compactness', 'Longer instruction', 'Shorter'), true);
  assert.equal(qualifies({ preserved: false, improved: true }, 'compactness', 'Longer instruction', 'Shorter'), false);
  assert.equal(qualifies({ preserved: true, improved: false }, 'compactness', 'Shorter', 'Longer instruction'), false);
  assert.equal(qualifies({ improved: false }, 'quality', 'Longer instruction', 'Shorter'), false);
});

test('baseline reuse rejects incompatible comparisons and returns the exact requested revision', () => {
  const selected = [cases[0], cases[4]];
  const config = { fixtureDigest: 'frozen-evaluator', clients: ['codex'], models: { codex: 'model' }, repeat: 1, cases: selected };
  const skill = { label: 'base', revision: 'abc', files: new Map([['AGENTS.md', 'public rules']]) };
  const versions = { codex: 'version' };
  const rows = selected.map(scenario => ({ case: scenario.id, split: rubrics[scenario.id].split, client: 'codex' }));

  const report = { mode: 'compare', engineRevision, fixtureDigest: config.fixtureDigest,
    clients: config.clients, models: config.models, repeat: 1, versions,
    cases: selected.map(scenario => ({ id: scenario.id, split: rubrics[scenario.id].split })),
    phases: [{ name: 'Before and after', baseline: identity(skill), candidate: { revision: 'other' }, before: rows }] };

  assert.deepEqual(selectCachedBaseline(report, config, skill, versions), rows);
  assert.throws(() => selectCachedBaseline(report, { ...config, fixtureDigest: 'changed' }, skill, versions), /same evaluator/);
  assert.throws(() => selectCachedBaseline(report, config, skill, { codex: 'different' }), /same evaluator/);
  assert.throws(() => selectCachedBaseline(report, config, { ...skill, revision: 'wrong' }, versions), /complete matching side/);
});
